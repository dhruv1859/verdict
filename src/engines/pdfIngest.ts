import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

let workerConfigured = false;
function ensurePdfWorker(): void {
  if (!workerConfigured && typeof window !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    workerConfigured = true;
  }
}

interface PositionedToken {
  str: string;
  x: number;
  y: number;
}

/**
 * Reconstructs tabular rows from positioned PDF.js text items on a page
 * by grouping items with similar Y coordinates into rows and sorting left-to-right by X.
 */
function reconstructPageRows(tokens: PositionedToken[]): string[] {
  if (tokens.length === 0) return [];
  // Sort top-to-bottom (PDF Y goes upward, so descending Y is top-to-bottom)
  const sorted = [...tokens].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PositionedToken[][] = [];
  const Y_TOLERANCE = 4.5;

  for (const tok of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].y - tok.y) <= Y_TOLERANCE) {
      lastRow.push(tok);
    } else {
      rows.push([tok]);
    }
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    // Merge adjacent chunks that belong to the same column (small X gap), split wider column gaps with ' | '
    const cells: string[] = [];
    let currentCell = '';
    let prevRight = -Infinity;

    for (const item of row) {
      const gap = item.x - prevRight;
      if (currentCell && gap > 18) {
        cells.push(currentCell.trim());
        currentCell = item.str;
      } else {
        currentCell = currentCell ? `${currentCell} ${item.str}` : item.str;
      }
      prevRight = item.x + Math.max(4, item.str.length * 4.2);
    }
    if (currentCell.trim()) cells.push(currentCell.trim());
    if (cells.length > 0) {
      lines.push(cells.join(' | '));
    }
  }
  return lines;
}

/**
 * Fallback raw PDF stream reader for Node/Vitest or environments without DOM worker.
 */
function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, ' ')
    .replace(/\\r/g, ' ')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTextTokensFallback(buffer: ArrayBuffer): { rawExtractedText: string; streamsScanned: number; tokensFound: number } {
  const latin = new TextDecoder('latin1').decode(new Uint8Array(buffer));
  const tokens: string[] = [];
  const blockRe = /\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ|\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(latin)) !== null) {
    if (m[1]) {
      const innerRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let im: RegExpExecArray | null;
      let joined = '';
      while ((im = innerRe.exec(m[1])) !== null) joined += decodePdfLiteralString(im[1]);
      if (joined.trim()) tokens.push(joined.trim());
    } else if (m[2]) {
      const d = decodePdfLiteralString(m[2]);
      if (d) tokens.push(d);
    }
  }
  const lines: string[] = [];
  let row: string[] = [];
  for (const tok of tokens) {
    if (/^\d{1,3}$/.test(tok) && row.length >= 4) {
      lines.push(row.join(' | '));
      row = [tok];
    } else {
      row.push(tok);
    }
  }
  if (row.length > 0) lines.push(row.join(' | '));
  return { rawExtractedText: lines.join('\n'), streamsScanned: 1, tokensFound: tokens.length };
}

/**
 * Extracts multi-page tabular text from any official CDSCO / State NSQ PDF using PDF.js,
 * reconstructing columns by X/Y coordinates. Works 100% locally in-browser.
 */
export async function extractTextFromPdfBuffer(buffer: ArrayBuffer): Promise<{
  rawExtractedText: string;
  streamsScanned: number;
  tokensFound: number;
}> {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return extractTextTokensFallback(buffer);
  }

  try {
    ensurePdfWorker();
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    const pdf = await loadingTask.promise;
    const allLines: string[] = [];
    let totalTokens = 0;

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const positioned: PositionedToken[] = [];

      for (const item of textContent.items) {
        if ('str' in item && item.str.trim()) {
          const transform = item.transform as number[];
          positioned.push({
            str: item.str.trim(),
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
          });
          totalTokens++;
        }
      }
      allLines.push(...reconstructPageRows(positioned));
    }

    return {
      rawExtractedText: allLines.join('\n'),
      streamsScanned: pdf.numPages,
      tokensFound: totalTokens,
    };
  } catch {
    return extractTextTokensFallback(buffer);
  }
}
