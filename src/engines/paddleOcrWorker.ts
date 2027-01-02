import * as ort from 'onnxruntime-web/wasm';
import { DbTextBox, extractDbBoxesFromProbMap } from './dbPostProcess';
import {
  cropRgba,
  FoilChannelKind,
  mapBoxFrom90CwToOrig,
  mergeDetectedBoxes,
  RgbaImage,
  rotateRgbaDeskew,
  rotateRgbaExact,
  scoreOcrCandidate,
  toGreyscaleRgba,
  toPurpleInkBoostRgba,
} from './foilPreprocess';

export interface WorkerRecognizeRequest {
  id: number;
  type: 'recognize';
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
}

export interface ChannelReadResult {
  text: string;
  confidence: number;
  angleDeg: number;
  score: number;
}

export interface WorkerRecognizedLine {
  text: string;
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  boxWidth: number;
  boxHeight: number;
  angleDeg: number;
  bestAngle: number;
  bestChannel: FoilChannelKind;
  channelComparison: Record<FoilChannelKind, ChannelReadResult>;
}

export interface ChannelAggregateStats {
  linesWon: number;
  avgConfidence: number;
  batchLikeHits: string[];
}

export interface WorkerRecognizeResponse {
  id: number;
  type: 'result';
  lines: WorkerRecognizedLine[];
  rawText: string;
  confidence: number;
  modelLoadMs: number;
  detMs: number;
  recMs: number;
  totalMs: number;
  detInputSize: [number, number];
  fullResSize: [number, number];
  channelSummary: Record<FoilChannelKind, ChannelAggregateStats>;
}

export interface WorkerStatusMessage {
  id: number;
  type: 'status';
  message: string;
}

export interface WorkerErrorMessage {
  id: number;
  type: 'error';
  message: string;
}

interface LoadedModels {
  detSession: ort.InferenceSession;
  recSession: ort.InferenceSession;
  dictChars: string[];
  loadMs: number;
}

let modelsPromise: Promise<LoadedModels> | null = null;

function assetUrl(relPath: string): string {
  return `${self.location.origin}/${relPath.replace(/^\/+/, '')}`;
}

async function ensureModelsLoaded(reqId: number): Promise<LoadedModels> {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      const t0 = performance.now();
      ort.env.wasm.wasmPaths = assetUrl('ocr/ort/');
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;

      const postStatus = (message: string) => {
        const msg: WorkerStatusMessage = { id: reqId, type: 'status', message };
        self.postMessage(msg);
      };

      postStatus('Loading local PP-OCRv4 dictionary & detection model…');
      const [dictRes, detRes, recRes] = await Promise.all([
        fetch(assetUrl('ocr/models/en_dict.txt')),
        fetch(assetUrl('ocr/models/ch_PP-OCRv4_det_infer.onnx')),
        fetch(assetUrl('ocr/models/en_PP-OCRv4_rec_infer.onnx')),
      ]);

      if (!dictRes.ok) throw new Error(`Failed to load en_dict.txt (${dictRes.status})`);
      if (!detRes.ok) throw new Error(`Failed to load PP-OCRv4 det model (${detRes.status})`);
      if (!recRes.ok) throw new Error(`Failed to load PP-OCRv4 rec model (${recRes.status})`);

      const [dictText, detBuf, recBuf] = await Promise.all([
        dictRes.text(),
        detRes.arrayBuffer(),
        recRes.arrayBuffer(),
      ]);

      const rawLines = dictText.replace(/\r/g, '').split('\n');
      if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
        rawLines.pop();
      }
      const dictChars = ['blank', ...rawLines, ' '];

      postStatus('Initializing ONNX Runtime Web WASM sessions…');
      const detSession = await ort.InferenceSession.create(new Uint8Array(detBuf), {
        executionProviders: ['wasm'],
      });
      const recSession = await ort.InferenceSession.create(new Uint8Array(recBuf), {
        executionProviders: ['wasm'],
      });

      return {
        detSession,
        recSession,
        dictChars,
        loadMs: Math.round(performance.now() - t0),
      };
    })().catch((err) => {
      modelsPromise = null;
      throw err;
    });
  }
  return modelsPromise;
}

/**
 * Resizes RGBA image into BGR CHW Float32 tensor normalized with ImageNet mean/std for DBNet detection.
 */
function buildDetTensor(img: RgbaImage, detW: number, detH: number): ort.Tensor {
  const { data: rgba, width: srcW, height: srcH } = img;
  const plane = detW * detH;
  const data = new Float32Array(3 * plane);
  const scaleX = srcW / detW;
  const scaleY = srcH / detH;
  const inv255 = 1 / 255;

  const m0 = 0.485;
  const m1 = 0.456;
  const m2 = 0.406;
  const s0 = 0.229;
  const s1 = 0.224;
  const s2 = 0.225;

  for (let dy = 0; dy < detH; dy++) {
    const fy = (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
    const wy = Math.max(0, fy - y0);
    const wy0 = 1 - wy;

    for (let dx = 0; dx < detW; dx++) {
      const fx = (dx + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const wx = Math.max(0, fx - x0);
      const wx0 = 1 - wx;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const outIdx = dy * detW + dx;
      data[outIdx] = (b * inv255 - m0) / s0;
      data[plane + outIdx] = (g * inv255 - m1) / s1;
      data[2 * plane + outIdx] = (r * inv255 - m2) / s2;
    }
  }

  return new ort.Tensor('float32', data, [1, 3, detH, detW]);
}

/**
 * Resizes an oriented RGBA region crop directly into BGR CHW tensor [1, 3, 48, rw] normalized to [-1, 1].
 */
function buildRecTensor(crop: RgbaImage): ort.Tensor {
  const { data: rgba, width: cropW, height: cropH } = crop;
  const recH = 48;
  const recW = Math.min(1024, Math.max(16, Math.ceil((recH * cropW) / Math.max(1, cropH))));
  const plane = recH * recW;
  const data = new Float32Array(3 * plane);
  const scaleX = cropW / recW;
  const scaleY = cropH / recH;

  for (let dy = 0; dy < recH; dy++) {
    const fy = (dy + 0.5) * scaleY - 0.5;
    const sy0 = Math.max(0, Math.min(cropH - 1, Math.floor(fy)));
    const sy1 = Math.max(0, Math.min(cropH - 1, sy0 + 1));
    const wy = Math.max(0, fy - sy0);
    const wy0 = 1 - wy;

    for (let dx = 0; dx < recW; dx++) {
      const fx = (dx + 0.5) * scaleX - 0.5;
      const sx0 = Math.max(0, Math.min(cropW - 1, Math.floor(fx)));
      const sx1 = Math.max(0, Math.min(cropW - 1, sx0 + 1));
      const wx = Math.max(0, fx - sx0);
      const wx0 = 1 - wx;

      const i00 = (sy0 * cropW + sx0) * 4;
      const i10 = (sy0 * cropW + sx1) * 4;
      const i01 = (sy1 * cropW + sx0) * 4;
      const i11 = (sy1 * cropW + sx1) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const outIdx = dy * recW + dx;
      data[outIdx] = (b / 255 - 0.5) / 0.5;
      data[plane + outIdx] = (g / 255 - 0.5) / 0.5;
      data[2 * plane + outIdx] = (r / 255 - 0.5) / 0.5;
    }
  }

  return new ort.Tensor('float32', data, [1, 3, recH, recW]);
}

function decodeCtc(
  probs: Float32Array,
  seqLen: number,
  vocabSize: number,
  dictChars: string[]
): { text: string; confidence: number } {
  const chars: string[] = [];
  let confSum = 0;
  let confCnt = 0;
  let prevIdx = -1;

  for (let t = 0; t < seqLen; t++) {
    const off = t * vocabSize;
    let bestIdx = 0;
    let bestProb = probs[off];
    for (let c = 1; c < vocabSize; c++) {
      if (probs[off + c] > bestProb) {
        bestProb = probs[off + c];
        bestIdx = c;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prevIdx) {
      const ch = dictChars[bestIdx] ?? '';
      if (ch) {
        chars.push(ch);
        confSum += bestProb;
        confCnt++;
      }
    }
    prevIdx = bestIdx;
  }

  return {
    text: chars.join('').trim(),
    confidence: confCnt > 0 ? confSum / confCnt : 0,
  };
}

function chooseDetectionDimensions(srcW: number, srcH: number, maxCap = 768): [number, number] {
  const maxSide = Math.max(srcW, srcH, 1);
  let scale = 1;
  if (maxSide > maxCap) {
    scale = maxCap / maxSide;
  } else if (maxSide < 640) {
    scale = Math.min(3, 640 / maxSide);
  }
  const detW = Math.max(32, Math.round((srcW * scale) / 32) * 32);
  const detH = Math.max(32, Math.round((srcH * scale) / 32) * 32);
  return [detW, detH];
}

async function runDetPass(
  detSession: ort.InferenceSession,
  img: RgbaImage,
  detW: number,
  detH: number,
  thresh: number,
  boxThresh: number
): Promise<DbTextBox[]> {
  const detTensor = buildDetTensor(img, detW, detH);
  const detOutMap = await detSession.run({ [detSession.inputNames[0]]: detTensor });
  const detOut = detOutMap[detSession.outputNames[0]];
  const probMap = new Float32Array(detOut.data as Float32Array);
  detTensor.dispose();
  detOut.dispose();
  return extractDbBoxesFromProbMap(probMap, detW, detH, img.width, img.height, {
    thresh,
    boxThresh,
    unclipRatio: 1.65,
    maxCandidates: 120,
    minSize: 3,
    useDilation: true,
  });
}

async function runRecOnce(
  recSession: ort.InferenceSession,
  dictChars: string[],
  crop: RgbaImage
): Promise<{ text: string; confidence: number }> {
  const recTensor = buildRecTensor(crop);
  const recOutMap = await recSession.run({ [recSession.inputNames[0]]: recTensor });
  const recOut = recOutMap[recSession.outputNames[0]];
  const seqLen = recOut.dims[1] ?? 0;
  const vocabSize = recOut.dims[2] ?? dictChars.length;
  const decoded = decodeCtc(recOut.data as Float32Array, seqLen, vocabSize, dictChars);
  recTensor.dispose();
  recOut.dispose();
  return decoded;
}

self.onmessage = async (ev: MessageEvent<WorkerRecognizeRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'recognize') return;
  const tStart = performance.now();

  try {
    const models = await ensureModelsLoaded(msg.id);
    const fullImg: RgbaImage = {
      data: new Uint8ClampedArray(msg.rgbaBuffer),
      width: msg.width,
      height: msg.height,
    };

    const [detW, detH] = chooseDetectionDimensions(msg.width, msg.height, 896);

    const statusDet: WorkerStatusMessage = {
      id: msg.id,
      type: 'status',
      message: `Detecting regions across colour (0°) and purple-ink foil (90°) maps…`,
    };
    self.postMessage(statusDet);

    const tDet0 = performance.now();

    // Pass 1: DBNet on 0-deg full original colour frame
    const origBoxes = await runDetPass(models.detSession, fullImg, detW, detH, 0.28, 0.46);

    // Pass 2: DBNet on 90-deg CW purple-ink foil boosted frame (catches rotated vertical purple crimp stamps)
    const purpleFull = toPurpleInkBoostRgba(fullImg);
    const purpleRot90 = rotateRgbaExact(purpleFull, 90);
    const [rotDetW, rotDetH] = chooseDetectionDimensions(purpleRot90.width, purpleRot90.height, 768);
    const rotBoxes = await runDetPass(models.detSession, purpleRot90, rotDetW, rotDetH, 0.28, 0.46);
    const mappedRotBoxes = rotBoxes.map((b) => mapBoxFrom90CwToOrig(b, msg.width, msg.height));

    let boxes = mergeDetectedBoxes(origBoxes, mappedRotBoxes);

    // Pass 3: Only if no vertical edge boxes were detected yet on high-res photos, inspect right/left 20% margin
    const hasVerticalEdge = boxes.some(
      (b) => b.y1 - b.y0 > (b.x1 - b.x0) * 1.3 && (b.x0 > msg.width * 0.7 || b.x1 < msg.width * 0.3)
    );
    if (!hasVerticalEdge && Math.max(msg.width, msg.height) >= 900) {
      const stripW = Math.max(120, Math.round(msg.width * 0.22));
      const rightStartX = Math.max(0, msg.width - stripW);
      const rightCrop = cropRgba(purpleFull, rightStartX, 0, msg.width, msg.height);
      const rightRot = rotateRgbaExact(rightCrop, 90);
      const [rw, rh] = chooseDetectionDimensions(rightRot.width, rightRot.height, 768);
      const rightBoxes = await runDetPass(models.detSession, rightRot, rw, rh, 0.26, 0.44);
      const mappedRight = rightBoxes.map((b) => {
        const mapped = mapBoxFrom90CwToOrig(b, rightCrop.width, rightCrop.height);
        return {
          ...mapped,
          x0: mapped.x0 + rightStartX,
          x1: mapped.x1 + rightStartX,
          points: mapped.points.map(([px, py]): [number, number] => [px + rightStartX, py]),
        };
      });
      boxes = mergeDetectedBoxes(boxes, mappedRight);
    }

    // Filter out tiny textured-foil noise boxes and keep top 24 boxes by score (prioritizing vertical/wide boxes)
    const cleanBoxes = boxes
      .filter((b) => b.x1 - b.x0 >= 8 && b.y1 - b.y0 >= 8 && (b.x1 - b.x0) * (b.y1 - b.y0) >= 140)
      .sort((a, b) => b.score - a.score)
      .slice(0, 24);
    cleanBoxes.sort((a, b) => (Math.abs(a.y0 - b.y0) > 18 ? a.y0 - b.y0 : a.x0 - b.x0));
    const cappedBoxes = cleanBoxes;
    const detMs = Math.round(performance.now() - tDet0);

    const statusRec: WorkerStatusMessage = {
      id: msg.id,
      type: 'status',
      message: `Testing 0/90/180/270° + original/greyscale/purple-ink on ${cappedBoxes.length} regions…`,
    };
    self.postMessage(statusRec);

    const tRec0 = performance.now();
    const lines: WorkerRecognizedLine[] = [];

    const channelSummary: Record<FoilChannelKind, ChannelAggregateStats> = {
      original: { linesWon: 0, avgConfidence: 0, batchLikeHits: [] },
      greyscale: { linesWon: 0, avgConfidence: 0, batchLikeHits: [] },
      'purple-ink': { linesWon: 0, avgConfidence: 0, batchLikeHits: [] },
    };
    const chConfAcc: Record<FoilChannelKind, number[]> = {
      original: [],
      greyscale: [],
      'purple-ink': [],
    };

    const batchLikeRe = /(?:B\.?\s*N|BATCH|LOT|MFG|EXP|\d{2}\/\d{4}|[A-Z]\d[A-Z0-9]{4,})/i;

    for (const box of cappedBoxes) {
      // Pad full-resolution crop by ~12% of short side so stamped edge strokes are never clipped
      const bw = Math.max(1, box.x1 - box.x0);
      const bh = Math.max(1, box.y1 - box.y0);
      const pad = Math.max(4, Math.round(Math.min(bw, bh) * 0.12));
      const baseCrop = cropRgba(
        fullImg,
        box.x0 - pad,
        box.y0 - pad,
        box.x1 + pad,
        box.y1 + pad
      );

      // Build all 3 foil channel representations for this crop (plus small box-angle deskew if tilted)
      const needsDeskew = Math.abs(box.angleDeg) >= 1.5 && Math.abs(box.angleDeg) <= 15;
      const origBase = needsDeskew ? rotateRgbaDeskew(baseCrop, -box.angleDeg) : baseCrop;
      const channels: Record<FoilChannelKind, RgbaImage> = {
        original: origBase,
        greyscale: toGreyscaleRgba(origBase),
        'purple-ink': toPurpleInkBoostRgba(origBase),
      };

      const isHorizontalBox = bw >= bh * 1.45;
      const isVerticalBox = bh >= bw * 1.45;
      const isEdgeBox = box.x0 > msg.width * 0.72 || box.x1 < msg.width * 0.28 || box.y0 > msg.height * 0.75;

      // Primary orientations from box geometry, plus orthogonal fallback when non-wide or low-confidence
      const primaryAngles: Array<0 | 90 | 180 | 270> = isHorizontalBox
        ? [0, 180]
        : isVerticalBox
          ? [270, 90]
          : [0, 90, 180, 270];

      const chResults: Record<FoilChannelKind, ChannelReadResult> = {
        original: { text: '', confidence: 0, angleDeg: primaryAngles[0], score: 0 },
        greyscale: { text: '', confidence: 0, angleDeg: primaryAngles[0], score: 0 },
        'purple-ink': { text: '', confidence: 0, angleDeg: primaryAngles[0], score: 0 },
      };

      // Step 1: Find best orientation on original first across primaryAngles (and all 4 if score < 0.88 or edgeBox)
      let origBestAngle: 0 | 90 | 180 | 270 = primaryAngles[0];

      for (const ang of primaryAngles) {
        const rotated = rotateRgbaExact(channels.original, ang);
        const res = await runRecOnce(models.recSession, models.dictChars, rotated);
        const sc = scoreOcrCandidate(res.text, res.confidence);
        if (sc > chResults.original.score) {
          chResults.original = { text: res.text, confidence: res.confidence, angleDeg: ang, score: sc };
          origBestAngle = ang;
        }
      }

      if ((chResults.original.confidence < 0.88 || isEdgeBox) && primaryAngles.length < 4) {
        const remaining: Array<0 | 90 | 180 | 270> = ([0, 90, 180, 270] as const).filter(
          (a) => !primaryAngles.includes(a)
        );
        for (const ang of remaining) {
          const rotated = rotateRgbaExact(channels.original, ang);
          const res = await runRecOnce(models.recSession, models.dictChars, rotated);
          const sc = scoreOcrCandidate(res.text, res.confidence);
          if (sc > chResults.original.score) {
            chResults.original = { text: res.text, confidence: res.confidence, angleDeg: ang, score: sc };
            origBestAngle = ang;
          }
        }
      }

      // Step 2: Compare Greyscale & Purple-Ink on candidate upright axis (plus all 4 only if very weak < 0.72 on edge)
      const axisFlip = ((origBestAngle + 180) % 360) as 0 | 90 | 180 | 270;
      const compareAngles: Array<0 | 90 | 180 | 270> =
        chResults.original.confidence >= 0.92 && !isEdgeBox
          ? [origBestAngle]
          : chResults.original.confidence < 0.72 && isEdgeBox
            ? [0, 90, 180, 270]
            : [origBestAngle, axisFlip];

      for (const chKind of ['greyscale', 'purple-ink'] as const) {
        for (const ang of compareAngles) {
          const rotated = rotateRgbaExact(channels[chKind], ang);
          const res = await runRecOnce(models.recSession, models.dictChars, rotated);
          const sc = scoreOcrCandidate(res.text, res.confidence);
          if (sc > chResults[chKind].score) {
            chResults[chKind] = { text: res.text, confidence: res.confidence, angleDeg: ang, score: sc };
          }
        }
      }

      // Step 3: Pick winning channel; if edge/uncertain (< 0.88), also try +-5 deg small fine deskew
      let bestChannel: FoilChannelKind = 'original';
      let bestResult = chResults.original;
      for (const chKind of ['greyscale', 'purple-ink'] as const) {
        if (chResults[chKind].score > bestResult.score) {
          bestChannel = chKind;
          bestResult = chResults[chKind];
        }
      }

      if (bestResult.confidence > 0.15 && bestResult.confidence < 0.88) {
        const upright = rotateRgbaExact(
          channels[bestChannel],
          bestResult.angleDeg as 0 | 90 | 180 | 270
        );
        for (const delta of [-5, 5]) {
          const tweaked = rotateRgbaDeskew(upright, delta);
          const res = await runRecOnce(models.recSession, models.dictChars, tweaked);
          const sc = scoreOcrCandidate(res.text, res.confidence);
          if (sc > bestResult.score) {
            bestResult = {
              text: res.text,
              confidence: res.confidence,
              angleDeg: bestResult.angleDeg + delta,
              score: sc,
            };
            chResults[bestChannel] = bestResult;
          }
        }
      }

      for (const k of ['original', 'greyscale', 'purple-ink'] as const) {
        if (chResults[k].text) {
          chConfAcc[k].push(chResults[k].confidence);
          if (batchLikeRe.test(chResults[k].text) && !channelSummary[k].batchLikeHits.includes(chResults[k].text)) {
            channelSummary[k].batchLikeHits.push(chResults[k].text);
          }
        }
      }

      if (bestResult.text) {
        channelSummary[bestChannel].linesWon += 1;
        lines.push({
          text: bestResult.text,
          confidence: Number(bestResult.confidence.toFixed(3)),
          x0: box.x0,
          y0: box.y0,
          x1: box.x1,
          y1: box.y1,
          boxWidth: bw,
          boxHeight: bh,
          angleDeg: box.angleDeg,
          bestAngle: bestResult.angleDeg,
          bestChannel,
          channelComparison: {
            original: {
              ...chResults.original,
              confidence: Number(chResults.original.confidence.toFixed(2)),
              score: Number(chResults.original.score.toFixed(2)),
            },
            greyscale: {
              ...chResults.greyscale,
              confidence: Number(chResults.greyscale.confidence.toFixed(2)),
              score: Number(chResults.greyscale.score.toFixed(2)),
            },
            'purple-ink': {
              ...chResults['purple-ink'],
              confidence: Number(chResults['purple-ink'].confidence.toFixed(2)),
              score: Number(chResults['purple-ink'].score.toFixed(2)),
            },
          },
        });
      }
    }

    for (const k of ['original', 'greyscale', 'purple-ink'] as const) {
      const arr = chConfAcc[k];
      channelSummary[k].avgConfidence = arr.length
        ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2))
        : 0;
    }

    const recMs = Math.round(performance.now() - tRec0);
    const rawText = lines.map((l) => l.text).join('\n');
    const avgConf = lines.length > 0 ? lines.reduce((s, l) => s + l.confidence, 0) / lines.length : 0;

    const response: WorkerRecognizeResponse = {
      id: msg.id,
      type: 'result',
      lines,
      rawText,
      confidence: Number(avgConf.toFixed(2)),
      modelLoadMs: models.loadMs,
      detMs,
      recMs,
      totalMs: Math.round(performance.now() - tStart),
      detInputSize: [detW, detH],
      fullResSize: [msg.width, msg.height],
      channelSummary,
    };
    self.postMessage(response);
  } catch (err) {
    const errMsg: WorkerErrorMessage = {
      id: msg.id,
      type: 'error',
      message: err instanceof Error ? err.message : 'PaddleOCR Web Worker failed.',
    };
    self.postMessage(errMsg);
  }
};
