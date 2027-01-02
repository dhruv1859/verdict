import { DbTextBox } from './dbPostProcess';

export type FoilChannelKind = 'original' | 'greyscale' | 'purple-ink';

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Crops a rectangle [x0, y0, x1, y1) out of an RGBA image without smoothing.
 */
export function cropRgba(
  src: RgbaImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): RgbaImage {
  const cx0 = Math.max(0, Math.min(src.width - 1, Math.floor(x0)));
  const cy0 = Math.max(0, Math.min(src.height - 1, Math.floor(y0)));
  const cx1 = Math.max(cx0 + 1, Math.min(src.width, Math.ceil(x1)));
  const cy1 = Math.max(cy0 + 1, Math.min(src.height, Math.ceil(y1)));
  const w = cx1 - cx0;
  const h = cy1 - cy0;
  const out = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    const srcOff = ((cy0 + y) * src.width + cx0) * 4;
    const dstOff = y * w * 4;
    out.set(src.data.subarray(srcOff, srcOff + w * 4), dstOff);
  }
  return { data: out, width: w, height: h };
}

/**
 * Exact orthogonal rotation (0, 90, 180, 270 degrees clockwise).
 */
export function rotateRgbaExact(src: RgbaImage, angleDeg: 0 | 90 | 180 | 270): RgbaImage {
  if (angleDeg === 0) {
    return { data: src.data, width: src.width, height: src.height };
  }
  const { width: w, height: h, data } = src;
  const outW = angleDeg === 180 ? w : h;
  const outH = angleDeg === 180 ? h : w;
  const out = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx = x;
      let ny = y;
      if (angleDeg === 90) {
        nx = h - 1 - y;
        ny = x;
      } else if (angleDeg === 180) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else if (angleDeg === 270) {
        nx = y;
        ny = w - 1 - x;
      }
      const si = (y * w + x) * 4;
      const di = (ny * outW + nx) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = 255;
    }
  }
  return { data: out, width: outW, height: outH };
}

/**
 * Bilinear small-angle deskew rotation around image center (for -15..+15 deg).
 */
export function rotateRgbaDeskew(src: RgbaImage, angleDeg: number): RgbaImage {
  if (Math.abs(angleDeg) < 0.75) return src;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const { width: w, height: h, data } = src;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const out = new Uint8ClampedArray(w * h * 4);

  // Estimate border background median intensity so exposed corners match foil
  let bgR = 200;
  let bgG = 200;
  let bgB = 200;
  if (w > 2 && h > 2) {
    const corners = [0, (w - 1) * 4, ((h - 1) * w) * 4, ((h - 1) * w + (w - 1)) * 4];
    bgR = Math.round(corners.reduce((s, i) => s + data[i], 0) / 4);
    bgG = Math.round(corners.reduce((s, i) => s + data[i + 1], 0) / 4);
    bgB = Math.round(corners.reduce((s, i) => s + data[i + 2], 0) / 4);
  }

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const sx = cos * dx + sin * dy + cx;
      const sy = -sin * dx + cos * dy + cy;
      const di = (y * w + x) * 4;

      if (sx < 0 || sx >= w - 1 || sy < 0 || sy >= h - 1) {
        out[di] = bgR;
        out[di + 1] = bgG;
        out[di + 2] = bgB;
        out[di + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const wx = sx - x0;
      const wy = sy - y0;
      const wx0 = 1 - wx;
      const wy0 = 1 - wy;

      const i00 = (y0 * w + x0) * 4;
      const i10 = (y0 * w + x0 + 1) * 4;
      const i01 = ((y0 + 1) * w + x0) * 4;
      const i11 = ((y0 + 1) * w + x0 + 1) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      out[di] = Math.round(data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11);
      out[di + 1] = Math.round(
        data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11
      );
      out[di + 2] = Math.round(
        data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11
      );
      out[di + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** Builds a percentile-stretched single-channel image stored back into RGBA. */
function stretchScalarToRgba(scores: Float32Array, width: number, height: number, invert: boolean): RgbaImage {
  const n = scores.length;
  const hist = new Uint32Array(256);
  let maxVal = 1e-3;
  let minVal = Infinity;
  for (let i = 0; i < n; i++) {
    if (scores[i] > maxVal) maxVal = scores[i];
    if (scores[i] < minVal) minVal = scores[i];
  }
  const range = Math.max(1e-3, maxVal - minVal);
  for (let i = 0; i < n; i++) {
    const bin = Math.max(0, Math.min(255, Math.round(((scores[i] - minVal) / range) * 255)));
    hist[bin]++;
  }

  // Locate 2nd and 98th percentiles
  const lowTarget = Math.floor(n * 0.02);
  const highTarget = Math.ceil(n * 0.98);
  let acc = 0;
  let p2 = 0;
  let p98 = 255;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= lowTarget) {
      p2 = b;
      break;
    }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= highTarget) {
      p98 = b;
      break;
    }
  }

  const lo = minVal + (p2 / 255) * range;
  const hi = Math.max(lo + 18, minVal + (p98 / 255) * range);
  const span = hi - lo;
  const out = new Uint8ClampedArray(width * height * 4);

  for (let i = 0; i < n; i++) {
    const norm = Math.max(0, Math.min(255, Math.round(((scores[i] - lo) / span) * 255)));
    const val = invert ? 255 - norm : norm;
    const p = i * 4;
    out[p] = val;
    out[p + 1] = val;
    out[p + 2] = val;
    out[p + 3] = 255;
  }

  return { data: out, width, height };
}

/**
 * Glare-resistant local contrast greyscale using a 2D integral-image background estimator.
 * Preserves dark dot-matrix strokes even under bright diagonal foil glare (e.g. washed-out digits/letters).
 */
export function toGreyscaleRgba(src: RgbaImage): RgbaImage {
  const { width: w, height: h, data: d } = src;
  const n = w * h;
  const lum = new Float32Array(n);
  let minL = 255;
  let maxL = 0;

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const v = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    lum[i] = v;
    if (v < minL) minL = v;
    if (v > maxL) maxL = v;
  }

  // Fast 2D prefix sum for O(1) local window mean background estimation
  const stride = w + 1;
  const integ = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = y * w;
    const iCur = (y + 1) * stride;
    const iPrev = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += lum[rowOff + x];
      integ[iCur + x + 1] = integ[iPrev + x + 1] + rowSum;
    }
  }

  const rad = Math.max(5, Math.min(10, Math.round(Math.min(w, h) * 0.2)));
  const out = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - rad);
    const y1 = Math.min(h - 1, y + rad);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - rad);
      const x1 = Math.min(w - 1, x + rad);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integ[(y1 + 1) * stride + (x1 + 1)] -
        integ[y0 * stride + (x1 + 1)] -
        integ[(y1 + 1) * stride + x0] +
        integ[y0 * stride + x0];
      const localMean = sum / Math.max(1, area);
      const px = lum[y * w + x];
      const localDark = Math.max(0, localMean - px);
      // Combine local anti-glare contrast with global ink darkness so bold letters stay solid and glared dot-matrix digits hit full ink
      const localInk = (localDark / 36) * 255;
      const globalInk = (Math.max(0, 165 - px) / 115) * 255;
      const inkVal = Math.min(255, Math.round(Math.max(localInk, globalInk)));
      const v = 255 - inkVal;
      const p = (y * w + x) * 4;
      out[p] = v;
      out[p + 1] = v;
      out[p + 2] = v;
      out[p + 3] = 255;
    }
  }

  return { data: out, width: w, height: h };
}

/**
 * Suppresses silver/grey glare on foil (where R≈G≈B) and isolates purple/blue stamped ink
 * by scoring blue/violet chroma above green + green-channel darkness, returning crisp dark-on-light text.
 */
export function toPurpleInkBoostRgba(src: RgbaImage): RgbaImage {
  const n = src.width * src.height;
  const ink = new Float32Array(n);
  const d = src.data;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const r = d[p];
    const g = d[p + 1];
    const b = d[p + 2];
    const blueChroma = Math.max(0, b - g);
    const violetChroma = Math.max(0, (b + r) * 0.5 - g);
    const darkGreen = Math.max(0, 220 - g);
    ink[i] = blueChroma * 2.2 + violetChroma * 1.4 + darkGreen * 0.45;
  }
  return stretchScalarToRgba(ink, src.width, src.height, true);
}

/**
 * Maps a DBNet box detected in a 90-degree clockwise rotated image back into original 0-deg coordinates.
 */
export function mapBoxFrom90CwToOrig(box: DbTextBox, origW: number, origH: number): DbTextBox {
  const mapPt = (rx: number, ry: number): [number, number] => [
    Math.max(0, Math.min(origW, Math.round(ry))),
    Math.max(0, Math.min(origH, Math.round(origH - rx))),
  ];
  const mappedPts = box.points.map(([rx, ry]) => mapPt(rx, ry));
  const xs = mappedPts.map((p) => p[0]);
  const ys = mappedPts.map((p) => p[1]);
  const x0 = Math.max(0, Math.min(...xs));
  const x1 = Math.min(origW, Math.max(...xs));
  const y0 = Math.max(0, Math.min(...ys));
  const y1 = Math.min(origH, Math.max(...ys));

  return {
    x0,
    y0,
    x1,
    y1,
    points: mappedPts,
    angleDeg: box.angleDeg,
    boxWidth: x1 - x0,
    boxHeight: y1 - y0,
    score: box.score,
  };
}

/**
 * Deduplicates text boxes across multiple detection passes using IoU and containment ratio.
 */
export function mergeDetectedBoxes(primary: DbTextBox[], secondary: DbTextBox[]): DbTextBox[] {
  const merged = [...primary];
  for (const cand of secondary) {
    const cw = Math.max(1, cand.x1 - cand.x0);
    const ch = Math.max(1, cand.y1 - cand.y0);
    const cArea = cw * ch;

    const dup = merged.some((ex) => {
      const ix0 = Math.max(ex.x0, cand.x0);
      const iy0 = Math.max(ex.y0, cand.y0);
      const ix1 = Math.min(ex.x1, cand.x1);
      const iy1 = Math.min(ex.y1, cand.y1);
      if (ix1 <= ix0 || iy1 <= iy0) return false;
      const inter = (ix1 - ix0) * (iy1 - iy0);
      const exArea = Math.max(1, (ex.x1 - ex.x0) * (ex.y1 - ex.y0));
      const iou = inter / (exArea + cArea - inter);
      const minContain = inter / Math.min(exArea, cArea);
      return iou > 0.42 || minContain > 0.72;
    });

    if (!dup) {
      merged.push(cand);
    }
  }
  return merged;
}

/**
 * Scores a candidate OCR read across angle + channel variants, favoring clean alphanumeric
 * strings with high CTC probability over single-punctuation/upside-down false positives.
 */
export function scoreOcrCandidate(text: string, confidence: number): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const alnumCount = (trimmed.match(/[A-Za-z0-9]/g) ?? []).length;
  if (alnumCount === 0) return confidence * 0.1;
  const weirdCount = (trimmed.match(/[^A-Za-z0-9\s.,:/+\-()%]/g) ?? []).length;
  const shortLen = Math.min(1.0, alnumCount / 5);
  const extraLen = Math.min(1.0, Math.max(0, alnumCount - 5) / 12);
  const labelBonus = /(?:B\.?\s*N|BATCH|LOT|MFG|EXP|\d{2}\/\d{4})/i.test(trimmed) ? 0.22 : 0;
  // Favor clean label punctuation/spacing (e.g. "B.N0: MT-25055") over merged colon artifacts ("B.NO1MT-5055")
  const cleanLabelSepBonus = /(?:B\.?\s*N[O0]|BATCH|LOT|MFG|EXP)\s*[:\-]\s*[A-Z0-9]/i.test(trimmed) ? 0.05 : 0;
  return confidence * (0.5 + 0.38 * shortLen + 0.12 * extraLen) + labelBonus + cleanLabelSepBonus - weirdCount * 0.08;
}
