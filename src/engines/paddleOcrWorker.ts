import * as ort from 'onnxruntime-web/wasm';
import { DbTextBox, extractDbBoxesFromProbMap } from './dbPostProcess';

export interface WorkerRecognizeRequest {
  id: number;
  type: 'recognize';
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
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
  const origin = self.location.origin;
  return `${origin}/${relPath.replace(/^\/+/, '')}`;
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
 * Resizes full RGBA image into BGR CHW Float32 tensor with ImageNet mean/std for DBNet detection.
 */
function buildDetTensor(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  detW: number,
  detH: number
): ort.Tensor {
  const plane = detW * detH;
  const data = new Float32Array(3 * plane);
  const scaleX = srcW / detW;
  const scaleY = srcH / detH;
  const inv255 = 1 / 255;

  // BGR channel order matching OpenCV/PaddleOCR training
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
 * Crops box directly from full-resolution RGBA pixels into BGR CHW tensor [1, 3, 48, rw] normalized to [-1, 1].
 */
function buildRecCropTensor(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  box: DbTextBox
): ort.Tensor {
  const x0 = Math.max(0, box.x0);
  const y0 = Math.max(0, box.y0);
  const x1 = Math.min(srcW, box.x1);
  const y1 = Math.min(srcH, box.y1);
  const cropW = Math.max(1, x1 - x0);
  const cropH = Math.max(1, y1 - y0);

  const recH = 48;
  const recW = Math.min(1024, Math.max(16, Math.ceil((recH * cropW) / cropH)));
  const plane = recH * recW;
  const data = new Float32Array(3 * plane);
  const scaleX = cropW / recW;
  const scaleY = cropH / recH;

  for (let dy = 0; dy < recH; dy++) {
    const fy = y0 + (dy + 0.5) * scaleY - 0.5;
    const sy0 = Math.max(y0, Math.min(y1 - 1, Math.floor(fy)));
    const sy1 = Math.max(y0, Math.min(y1 - 1, sy0 + 1));
    const wy = Math.max(0, fy - sy0);
    const wy0 = 1 - wy;

    for (let dx = 0; dx < recW; dx++) {
      const fx = x0 + (dx + 0.5) * scaleX - 0.5;
      const sx0 = Math.max(x0, Math.min(x1 - 1, Math.floor(fx)));
      const sx1 = Math.max(x0, Math.min(x1 - 1, sx0 + 1));
      const wx = Math.max(0, fx - sx0);
      const wx0 = 1 - wx;

      const i00 = (sy0 * srcW + sx0) * 4;
      const i10 = (sy0 * srcW + sx1) * 4;
      const i01 = (sy1 * srcW + sx0) * 4;
      const i11 = (sy1 * srcW + sx1) * 4;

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

function decodeCtc(probs: Float32Array, seqLen: number, vocabSize: number, dictChars: string[]): { text: string; confidence: number } {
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

function chooseDetectionDimensions(srcW: number, srcH: number): [number, number] {
  const maxSide = Math.max(srcW, srcH, 1);
  let scale = 1;
  if (maxSide > 960) {
    scale = 960 / maxSide;
  } else if (maxSide < 640) {
    scale = Math.min(3, 640 / maxSide);
  }
  const detW = Math.max(32, Math.round((srcW * scale) / 32) * 32);
  const detH = Math.max(32, Math.round((srcH * scale) / 32) * 32);
  return [detW, detH];
}

self.onmessage = async (ev: MessageEvent<WorkerRecognizeRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'recognize') return;
  const tStart = performance.now();

  try {
    const models = await ensureModelsLoaded(msg.id);
    const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
    const [detW, detH] = chooseDetectionDimensions(msg.width, msg.height);

    const statusDet: WorkerStatusMessage = {
      id: msg.id,
      type: 'status',
      message: `Detecting text boxes with PP-OCRv4 (${detW}x${detH} map, full-res ${msg.width}x${msg.height})…`,
    };
    self.postMessage(statusDet);

    const tDet0 = performance.now();
    const detTensor = buildDetTensor(rgba, msg.width, msg.height, detW, detH);
    const detOutMap = await models.detSession.run({ [models.detSession.inputNames[0]]: detTensor });
    const detOut = detOutMap[models.detSession.outputNames[0]];
    const probMap = new Float32Array(detOut.data as Float32Array);
    detTensor.dispose();
    detOut.dispose();
    const boxes = extractDbBoxesFromProbMap(probMap, detW, detH, msg.width, msg.height, {
      thresh: 0.3,
      boxThresh: 0.5,
      unclipRatio: 1.6,
      maxCandidates: 120,
      minSize: 3,
      useDilation: true,
    });
    const detMs = Math.round(performance.now() - tDet0);

    const statusRec: WorkerStatusMessage = {
      id: msg.id,
      type: 'status',
      message: `Reading ${boxes.length} text region${boxes.length === 1 ? '' : 's'} at full resolution…`,
    };
    self.postMessage(statusRec);

    const tRec0 = performance.now();
    const lines: WorkerRecognizedLine[] = [];
    for (const box of boxes) {
      const recTensor = buildRecCropTensor(rgba, msg.width, msg.height, box);
      const recOutMap = await models.recSession.run({ [models.recSession.inputNames[0]]: recTensor });
      const recOut = recOutMap[models.recSession.outputNames[0]];
      const seqLen = recOut.dims[1] ?? 0;
      const vocabSize = recOut.dims[2] ?? models.dictChars.length;
      const decoded = decodeCtc(recOut.data as Float32Array, seqLen, vocabSize, models.dictChars);
      recTensor.dispose();
      recOut.dispose();
      if (decoded.text) {
        lines.push({
          text: decoded.text,
          confidence: Number(decoded.confidence.toFixed(3)),
          x0: box.x0,
          y0: box.y0,
          x1: box.x1,
          y1: box.y1,
          boxWidth: box.boxWidth,
          boxHeight: box.boxHeight,
          angleDeg: box.angleDeg,
        });
      }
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
