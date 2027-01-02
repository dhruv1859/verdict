export interface DbTextBox {
  /** Axis-aligned bounding box in source pixel coordinates [x0, y0, x1, y1] */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Four corner points [tl, tr, br, bl] in source pixel coordinates */
  points: Array<[number, number]>;
  /** Dominant orientation angle in degrees (-90..90) */
  angleDeg: number;
  /** Box width / height in pixels before clamping */
  boxWidth: number;
  boxHeight: number;
  score: number;
}

export interface DbPostProcessOptions {
  thresh?: number;
  boxThresh?: number;
  unclipRatio?: number;
  maxCandidates?: number;
  minSize?: number;
  useDilation?: boolean;
}

interface Point2D {
  x: number;
  y: number;
}

/** Andrew's monotone chain 2D convex hull in O(n log n). */
function convexHull(pts: Point2D[]): Point2D[] {
  if (pts.length <= 3) return pts;
  const sorted = [...pts].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Point2D, a: Point2D, b: Point2D) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Computes minimum-area oriented bounding rectangle over hull points using rotating calipers. */
function minAreaRect(hull: Point2D[]): {
  center: Point2D;
  width: number;
  height: number;
  angleRad: number;
  corners: Array<[number, number]>;
} {
  if (hull.length === 0) {
    return {
      center: { x: 0, y: 0 },
      width: 0,
      height: 0,
      angleRad: 0,
      corners: [
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
      ],
    };
  }
  if (hull.length === 1) {
    const p = hull[0];
    return {
      center: p,
      width: 1,
      height: 1,
      angleRad: 0,
      corners: [
        [p.x, p.y],
        [p.x + 1, p.y],
        [p.x + 1, p.y + 1],
        [p.x, p.y + 1],
      ],
    };
  }

  let bestArea = Infinity;
  let bestAngle = 0;
  let bestMinU = 0;
  let bestMaxU = 0;
  let bestMinV = 0;
  let bestMaxV = 0;

  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const p0 = hull[i];
    const p1 = hull[(i + 1) % n];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    if (dx === 0 && dy === 0) continue;
    const angle = Math.atan2(dy, dx);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let j = 0; j < n; j++) {
      const q = hull[j];
      const u = q.x * cos + q.y * sin;
      const v = -q.x * sin + q.y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (area < bestArea) {
      bestArea = area;
      bestAngle = angle;
      bestMinU = minU;
      bestMaxU = maxU;
      bestMinV = minV;
      bestMaxV = maxV;
    }
  }

  const cos = Math.cos(bestAngle);
  const sin = Math.sin(bestAngle);
  const toXY = (u: number, v: number): [number, number] => [u * cos - v * sin, u * sin + v * cos];

  const w = bestMaxU - bestMinU;
  const h = bestMaxV - bestMinV;
  const cu = (bestMinU + bestMaxU) / 2;
  const cv = (bestMinV + bestMaxV) / 2;
  const [cx, cy] = toXY(cu, cv);

  return {
    center: { x: cx, y: cy },
    width: w,
    height: h,
    angleRad: bestAngle,
    corners: [
      toXY(bestMinU, bestMinV),
      toXY(bestMaxU, bestMinV),
      toXY(bestMaxU, bestMaxV),
      toXY(bestMinU, bestMaxV),
    ],
  };
}

/** Order 4 corners as top-left, top-right, bottom-right, bottom-left. */
function orderPointsClockwise(pts: Array<[number, number]>): Array<[number, number]> {
  const byX = [...pts].sort((a, b) => a[0] - b[0]);
  const left = byX.slice(0, 2).sort((a, b) => a[1] - b[1]);
  const right = byX.slice(2, 4).sort((a, b) => a[1] - b[1]);
  return [left[0], right[0], right[1], left[1]];
}

/**
 * Pure TypeScript DBNet probability-map post-processor matching PaddleOCR DBPostProcess.
 */
export function extractDbBoxesFromProbMap(
  probMap: Float32Array,
  mapW: number,
  mapH: number,
  destW: number,
  destH: number,
  options: DbPostProcessOptions = {}
): DbTextBox[] {
  const thresh = options.thresh ?? 0.3;
  const boxThresh = options.boxThresh ?? 0.5;
  const unclipRatio = options.unclipRatio ?? 1.6;
  const maxCandidates = options.maxCandidates ?? 1000;
  const minSize = options.minSize ?? 3;
  const useDilation = options.useDilation ?? true;

  const total = mapW * mapH;
  const rawMask = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (probMap[i] > thresh) rawMask[i] = 1;
  }

  let bitmap = rawMask;
  if (useDilation) {
    bitmap = new Uint8Array(total);
    for (let y = 0; y < mapH; y++) {
      const y1 = Math.min(mapH - 1, y + 1);
      for (let x = 0; x < mapW; x++) {
        const x1 = Math.min(mapW - 1, x + 1);
        if (
          rawMask[y * mapW + x] ||
          rawMask[y * mapW + x1] ||
          rawMask[y1 * mapW + x] ||
          rawMask[y1 * mapW + x1]
        ) {
          bitmap[y * mapW + x] = 1;
        }
      }
    }
  }

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const candidates: Array<{
    hull: Point2D[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    score: number;
  }> = [];

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (!bitmap[startIdx] || visited[startIdx]) continue;

    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = startIdx;
    visited[startIdx] = 1;

    let minX = mapW;
    let maxX = 0;
    let minY = mapH;
    let maxY = 0;
    const boundaryPts: Point2D[] = [];
    let count = 0;

    while (qHead < qTail) {
      const idx = queue[qHead++];
      const cx = idx % mapW;
      const cy = (idx / mapW) | 0;
      count++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      let isEdge = cx === 0 || cx === mapW - 1 || cy === 0 || cy === mapH - 1;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= mapH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= mapW) continue;
          const nIdx = ny * mapW + nx;
          if (bitmap[nIdx]) {
            if (!visited[nIdx]) {
              visited[nIdx] = 1;
              queue[qTail++] = nIdx;
            }
          } else {
            isEdge = true;
          }
        }
      }
      if (isEdge) {
        boundaryPts.push({ x: cx, y: cy });
      }
    }

    if (count < 4 || maxX - minX < 2 || maxY - minY < 2) continue;

    // Fast box mean score inside bounding rectangle of component
    let sumProb = 0;
    let sumCnt = 0;
    for (let y = minY; y <= maxY; y++) {
      const rowOff = y * mapW;
      for (let x = minX; x <= maxX; x++) {
        sumProb += probMap[rowOff + x];
        sumCnt++;
      }
    }
    const score = sumCnt > 0 ? sumProb / sumCnt : 0;
    if (score < boxThresh) continue;

    candidates.push({
      hull: convexHull(boundaryPts),
      minX,
      maxX,
      minY,
      maxY,
      score,
    });
    if (candidates.length >= maxCandidates) break;
  }

  const sx = destW / Math.max(1, mapW);
  const sy = destH / Math.max(1, mapH);
  const results: DbTextBox[] = [];

  for (const cand of candidates) {
    const rect = minAreaRect(cand.hull);
    const shortSide = Math.min(rect.width, rect.height);
    if (shortSide < minSize) continue;

    // Exact DBNet polygon offset expansion d = (area * unclip_ratio) / perimeter
    const rw = Math.max(1, rect.width);
    const rh = Math.max(1, rect.height);
    const area = rw * rh;
    const perim = 2 * (rw + rh);
    const expandDist = perim > 0 ? (area * unclipRatio) / perim : 0;

    const expW = rw + 2 * expandDist;
    const expH = rh + 2 * expandDist;
    if (Math.min(expW, expH) < minSize + 2) continue;

    const cos = Math.cos(rect.angleRad);
    const sin = Math.sin(rect.angleRad);
    const halfW = expW / 2;
    const halfH = expH / 2;

    const mapCorner = (du: number, dv: number): [number, number] => {
      const mx = rect.center.x + du * cos - dv * sin;
      const my = rect.center.y + du * sin + dv * cos;
      return [
        Math.max(0, Math.min(destW, Math.round(mx * sx))),
        Math.max(0, Math.min(destH, Math.round(my * sy))),
      ];
    };

    const corners = orderPointsClockwise([
      mapCorner(-halfW, -halfH),
      mapCorner(halfW, -halfH),
      mapCorner(halfW, halfH),
      mapCorner(-halfW, halfH),
    ]);

    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const x0 = Math.max(0, Math.min(...xs));
    const x1 = Math.min(destW, Math.max(...xs));
    const y0 = Math.max(0, Math.min(...ys));
    const y1 = Math.min(destH, Math.max(...ys));
    if (x1 - x0 < 4 || y1 - y0 < 4) continue;

    let angleDeg = (rect.angleRad * 180) / Math.PI;
    if (angleDeg > 45) angleDeg -= 90;
    if (angleDeg < -45) angleDeg += 90;

    results.push({
      x0,
      y0,
      x1,
      y1,
      points: corners,
      angleDeg: Number(angleDeg.toFixed(1)),
      boxWidth: Math.round(expW * sx),
      boxHeight: Math.round(expH * sy),
      score: cand.score,
    });
  }

  // Reading order: top-to-bottom bands (tolerance 15px), left-to-right
  results.sort((a, b) => (Math.abs(a.y0 - b.y0) > 15 ? a.y0 - b.y0 : a.x0 - b.x0));
  return results;
}
