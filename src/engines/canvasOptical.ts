export interface OpticalQualityReport {
  width: number;
  height: number;
  glareRatioPct: number;
  sharpnessScore: number;
  contrastSpread: number;
  passedGate: boolean;
  guidance: string;
}

/**
 * Runs deterministic grayscale luminance stretch, glare ratio detection (>245),
 * and discrete Laplacian variance sharpness scoring on an HTML5 Canvas.
 */
export function processBlisterCanvas(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
  options: { thickenDotMatrix?: boolean; suppressGlare?: boolean } = {}
): OpticalQualityReport {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  targetCanvas.width = w;
  targetCanvas.height = h;

  const sCtx = sourceCanvas.getContext('2d');
  const tCtx = targetCanvas.getContext('2d');
  if (!sCtx || !tCtx || w === 0 || h === 0) {
    return {
      width: 0,
      height: 0,
      glareRatioPct: 0,
      sharpnessScore: 0,
      contrastSpread: 0,
      passedGate: false,
      guidance: 'No image frame loaded.',
    };
  }

  const img = sCtx.getImageData(0, 0, w, h);
  const data = img.data;
  const totalPixels = w * h;
  const gray = new Uint8ClampedArray(totalPixels);

  let glarePixels = 0;
  let minL = 255;
  let maxL = 0;

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const lum = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
    gray[i] = lum;
    if (lum > 245) glarePixels++;
    if (lum < minL) minL = lum;
    if (lum > maxL) maxL = lum;
  }

  // Adaptive contrast stretch + optional specular glare clipping
  const spread = Math.max(1, maxL - minL);
  const enhanced = new Uint8ClampedArray(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    let val = gray[i];
    if (options.suppressGlare && val > 235) {
      val = 215; // Clip blown specular highlights to preserve surrounding edge contrast
    }
    enhanced[i] = Math.min(255, Math.max(0, Math.round(((val - minL) / spread) * 255)));
  }

  // Optional 3x3 dark-stroke dilation (erosion on luminance) for dot-matrix characters
  const finalBuf = new Uint8ClampedArray(enhanced);
  if (options.thickenDotMatrix) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        let minNeighbor = 255;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const v = enhanced[(y + dy) * w + (x + dx)];
            if (v < minNeighbor) minNeighbor = v;
          }
        }
        finalBuf[y * w + x] = Math.round(enhanced[y * w + x] * 0.45 + minNeighbor * 0.55);
      }
    }
  }

  // Discrete Laplacian variance for motion blur / focus gating (sample stride 2 for speed)
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 2) {
      const idx = y * w + x;
      const lap =
        4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - w] - gray[idx + w];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }
  const meanLap = lapCount ? lapSum / lapCount : 0;
  const sharpnessScore = lapCount ? Math.round(lapSqSum / lapCount - meanLap * meanLap) : 0;
  const glareRatioPct = Number(((glarePixels / totalPixels) * 100).toFixed(1));

  // Paint processed image to target canvas
  const outImg = tCtx.createImageData(w, h);
  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const v = finalBuf[i];
    outImg.data[p] = v;
    outImg.data[p + 1] = v;
    outImg.data[p + 2] = v;
    outImg.data[p + 3] = 255;
  }
  tCtx.putImageData(outImg, 0, 0);

  let guidance = 'Frame clear for OCR & QR extraction.';
  let passedGate = true;
  if (glareRatioPct > 18) {
    passedGate = false;
    guidance = `High foil glare (${glareRatioPct}% saturated). Tilt strip ~15° left to clear reflection.`;
  } else if (sharpnessScore < 45) {
    passedGate = false;
    guidance = `Motion blur or soft focus (sharpness ${sharpnessScore}). Hold steady 12 cm from blister.`;
  }

  return {
    width: w,
    height: h,
    glareRatioPct,
    sharpnessScore,
    contrastSpread: spread,
    passedGate,
    guidance,
  };
}

/**
 * Generates a realistic synthetic blister label onto a canvas for testing optical faults live.
 */
export function renderSyntheticBlisterLabel(
  canvas: HTMLCanvasElement,
  params: {
    batchText: string;
    productText: string;
    expText: string;
    fault: 'clean' | 'glare' | 'blur' | 'dot_matrix' | 'lookalike';
  }
): void {
  const w = 460;
  const h = 190;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Brushed aluminum foil backdrop
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#cfd6d5');
  grad.addColorStop(0.5, '#e6ebeb');
  grad.addColorStop(1, '#bcc6c5');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle blister foil crimp grid
  ctx.strokeStyle = 'rgba(16, 33, 37, 0.12)';
  ctx.lineWidth = 1;
  for (let x = 14; x < w; x += 18) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  ctx.save();
  if (params.fault === 'blur') {
    ctx.filter = 'blur(1.8px)';
  }

  ctx.fillStyle = '#142022';
  ctx.font = '600 18px "Public Sans", sans-serif';
  ctx.fillText(params.productText, 24, 44);

  ctx.font = params.fault === 'dot_matrix' ? '600 22px "IBM Plex Mono", monospace' : '600 24px "IBM Plex Mono", monospace';
  const batchLine = `B.NO: ${params.batchText}`;
  if (params.fault === 'dot_matrix') {
    // Draw faint dashed stroke effect to mimic worn dot-matrix print
    ctx.fillStyle = 'rgba(16, 33, 37, 0.65)';
    ctx.fillText(batchLine, 24, 98);
    ctx.strokeStyle = '#e6ebeb';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([2, 3]);
    ctx.strokeText(batchLine, 24, 98);
    ctx.setLineDash([]);
  } else {
    ctx.fillText(batchLine, 24, 98);
  }

  ctx.fillStyle = '#142022';
  ctx.font = '500 18px "IBM Plex Mono", monospace';
  ctx.fillText(`EXP: ${params.expText}   MFG: 04/24`, 24, 142);
  ctx.restore();

  if (params.fault === 'glare') {
    const glareGrad = ctx.createLinearGradient(80, 0, 290, h);
    glareGrad.addColorStop(0, 'rgba(255,255,255,0)');
    glareGrad.addColorStop(0.45, 'rgba(255,255,255,0.94)');
    glareGrad.addColorStop(0.55, 'rgba(255,255,255,0.96)');
    glareGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glareGrad;
    ctx.fillRect(0, 0, w, h);
  }
}
