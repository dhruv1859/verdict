import { ComponentKind, DetectedRegion } from './ocrEngine';

const GEMINI_KEY_STORAGE = 'lmr_gemini_api_key';

export function getSavedGeminiKey(): string {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function saveGeminiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    else localStorage.removeItem(GEMINI_KEY_STORAGE);
  } catch {
    /* ignore storage errors */
  }
}

export interface VisionAiExtraction {
  product: string | null;
  batch: string | null;
  expiry: string | null;
  mfg: string | null;
  ndc: string | null;
  manufacturer: string | null;
  barcodeText: string | null;
  rawText: string;
  regions: DetectedRegion[];
  elapsedMs: number;
}

/**
 * Calls Google Gemini 2.5 Flash multimodal vision with native box_2d spatial grounding ([ymin, xmin, ymax, xmax] 0..1000).
 * Identifies and draws bounding boxes around Medicine Name, Barcode/QR, Manufacturer, Batch/Lot, Expiry, and NDC/Licence.
 */
export async function analyzeMedicinePhotoWithGemini(
  canvas: HTMLCanvasElement,
  apiKey: string
): Promise<VisionAiExtraction> {
  const t0 = performance.now();
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = dataUrl.split(',')[1] ?? '';

  const prompt = `Inspect this medicine strip, box, or bottle label.
Extract all visible details AND locate bounding boxes ("box_2d": [ymin, xmin, ymax, xmax] normalized 0 to 1000) for every visible component (Medicine Name, Barcode/QR, Manufacturer, Batch/Lot, Expiry, Mfg Date, NDC/Licence).
Return ONLY valid JSON with this exact schema (use null when a field is not visible on this side—never invent values):
{
  "product": "Brand and/or generic medicine name + strength (e.g. Paracetamol Tablets IP 500 mg)",
  "batch": "Batch or Lot number (null if not visible)",
  "expiry": "Expiry date (null if not visible)",
  "mfg": "Manufacturing date (null if not visible)",
  "ndc": "NDC or Licence number if printed, else null",
  "manufacturer": "Manufacturer name if visible",
  "barcodeText": "Digits printed under barcode or decoded QR if readable, else null",
  "rawText": "Concise transcription of the visible pack text",
  "regions": [
    {
      "kind": "product | barcode | batch | expiry | mfg | maker | ndc",
      "label": "Short human label e.g. Medicine Name, Barcode, Manufacturer, Batch / Lot",
      "text": "Text inside this box",
      "box_2d": [0, 0, 100, 100]
    }
  ]
}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: base64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
        },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini Vision API error (${res.status}): ${errText.slice(0, 140)}`);
  }

  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawJsonText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  const parsed = JSON.parse(rawJsonText) as Omit<Partial<VisionAiExtraction>, 'regions'> & {
    regions?: Array<{
      kind?: ComponentKind;
      label?: string;
      text?: string;
      box_2d?: [number, number, number, number];
    }>;
  };

  const validKinds = new Set<ComponentKind>(['product', 'barcode', 'batch', 'expiry', 'mfg', 'maker', 'ndc']);
  const regions: DetectedRegion[] = (parsed.regions ?? [])
    .filter((r) => Array.isArray(r.box_2d) && r.box_2d.length === 4)
    .map((r, idx) => {
      const [ymin, xmin, ymax, xmax] = r.box_2d!;
      const kind: ComponentKind = r.kind && validKinds.has(r.kind) ? r.kind : 'product';
      return {
        id: `ai-reg-${idx}`,
        kind,
        label: r.label || kind.toUpperCase(),
        text: r.text || '',
        bbox: {
          x: Math.max(0, Math.min(1, xmin / 1000)),
          y: Math.max(0, Math.min(1, ymin / 1000)),
          w: Math.max(0.02, Math.min(1, (xmax - xmin) / 1000)),
          h: Math.max(0.02, Math.min(1, (ymax - ymin) / 1000)),
        },
        confidence: 0.96,
        source: 'gemini-vision',
      };
    });

  return {
    product: parsed.product || null,
    batch: parsed.batch || null,
    expiry: parsed.expiry || null,
    mfg: parsed.mfg || null,
    ndc: parsed.ndc || null,
    manufacturer: parsed.manufacturer || null,
    barcodeText: parsed.barcodeText || null,
    rawText: parsed.rawText || rawJsonText,
    regions,
    elapsedMs: Math.round(performance.now() - t0),
  };
}
