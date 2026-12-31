import React, { useEffect, useMemo, useRef, useState } from 'react';
import { IScannerControls } from '@zxing/browser';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  ClipboardCheck,
  Flashlight,
  Globe,
  HeartHandshake,
  KeyRound,
  Loader2,
  Play,
  RotateCcw,
  ScanText,
  Send,
  ShieldAlert,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { SisterAdvisoryBadge, VerdictBadge } from '../components/VerdictBadge';
import { OpticalQualityReport, processBlisterCanvas } from '../engines/canvasOptical';
import { toBatchCanonical } from '../engines/dateNormalizer';
import { matchAgainstLedger } from '../engines/fuzzyMatcher';
import { parseGs1AndCompare } from '../engines/gs1Parser';
import { LiveLookupResult, lookupLiveDrugAndRecalls, upcToProductNdcCandidates } from '../engines/liveLookup';
import {
  ComponentKind,
  decodeBarcodeFromCanvas,
  decodeBarcodeFromNormalizedBox,
  DetectedRegion,
  getZxingReader,
  locateBarcodeCandidateBoxes,
  OcrExtractionResult,
  runCanvasOcr,
} from '../engines/ocrEngine';
import {
  CaregiverTip,
  CoverageInfo,
  LedgerEntry,
  QuarantineRecord,
  RoleMode,
  VerdictType,
} from '../engines/types';
import { analyzeMedicinePhotoWithGemini, getSavedGeminiKey, saveGeminiKey } from '../engines/visionAi';
import {
  buildSpokenVerdictScript,
  speakVerdict,
  stopVerdictSpeech,
  VOICE_LANGUAGES,
  VoiceLanguageCode,
} from '../engines/voiceAlert';

interface ScanScreenProps {
  ledger: LedgerEntry[];
  coverage: CoverageInfo;
  roleMode: RoleMode;
  onChangeRoleMode: (m: RoleMode) => void;
  voiceLang: VoiceLanguageCode;
  onChangeVoiceLang: (l: VoiceLanguageCode) => void;
  onAddQuarantine: (rec: Omit<QuarantineRecord, 'id' | 'timestamp'>) => void;
  onCommitBatchQuarantine: (items: Array<Omit<QuarantineRecord, 'id' | 'timestamp'>>) => void;
  onAddCaregiverTip: (tip: Omit<CaregiverTip, 'id' | 'timestamp' | 'syncStatus'>) => void;
  onRecordLatency: (ms: number) => void;
}

interface ShelfTrayItem {
  batchCanon: string;
  batchRaw: string;
  product: string;
  verdict: VerdictType | 'SISTER ADVISORY';
  reason: string;
  hits: number;
}

const DEMO_SHELF_PACKS = [
  { id: 'sp-1', slot: 'Bay A1', product: 'Paracetamol 500 mg', batch: 'PCM-99Z12', expiry: '12/2027' },
  { id: 'sp-2', slot: 'Bay A2', product: 'Calcium + Vitamin D3', batch: 'MT-25D55', expiry: '04/2026' },
  { id: 'sp-3', slot: 'Bay A3', product: 'Calcium + Vitamin D3', batch: 'MT-25D5S', expiry: '04/2026' },
  { id: 'sp-4', slot: 'Bay A4', product: 'Sodium Chloride 0.9%', batch: 'NS-24L08', expiry: '10/2026' },
  { id: 'sp-5', slot: 'Bay A5', product: 'Calcium + Vitamin D3', batch: 'MT-25D91', expiry: '04/2026' },
  { id: 'sp-6', slot: 'Bay A6', product: 'Amoxycillin Oral Susp', batch: 'AMX-24B08', expiry: '01/2026' },
];

export const ScanScreen: React.FC<ScanScreenProps> = ({
  ledger,
  coverage,
  roleMode,
  onChangeRoleMode,
  voiceLang,
  onChangeVoiceLang,
  onAddQuarantine,
  onCommitBatchQuarantine,
  onAddCaregiverTip,
  onRecordLatency,
}) => {
  const [scanMode, setScanMode] = useState<'single' | 'sweep'>('single');

  // Pack inputs (never pre-seeded with fake values)
  const [batch, setBatch] = useState('');
  const [product, setProduct] = useState('');
  const [expiry, setExpiry] = useState('');
  const [mfg, setMfg] = useState('');
  const [ndc, setNdc] = useState('');
  const [maker, setMaker] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [barcodeFormat, setBarcodeFormat] = useState('');
  const [ocrConf, setOcrConf] = useState(0.92);

  // Camera, Optical & Real OCR state
  const rawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const procCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const zxingControlsRef = useRef<IScannerControls | null>(null);
  const originalImageBlobRef = useRef<Blob | null>(null);

  const [hasImageLoaded, setHasImageLoaded] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [suppressGlare, setSuppressGlare] = useState(true);
  const [thickenDots, setThickenDots] = useState(false);
  const [opticalReport, setOpticalReport] = useState<OpticalQualityReport | null>(null);

  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrStatus, setOcrStatus] = useState('');
  const [ocrResult, setOcrResult] = useState<OcrExtractionResult | null>(null);
  const [barcodeStatus, setBarcodeStatus] = useState('');

  // Real Live Online Verification (OpenFDA + RxNorm)
  const [liveLookupBusy, setLiveLookupBusy] = useState(false);
  const [liveLookup, setLiveLookup] = useState<LiveLookupResult | null>(null);

  // Spatial bounding-box detections (YOLO-style visual boxes over strip/box)
  const [detectedRegions, setDetectedRegions] = useState<DetectedRegion[]>([]);
  const [showBoxes, setShowBoxes] = useState(true);
  const [highlightedRegionId, setHighlightedRegionId] = useState<string | null>(null);

  // Optional Gemini Vision API key (stored locally in browser)
  const [geminiKey, setGeminiKey] = useState(() => getSavedGeminiKey());
  const [showKeyPrompt, setShowKeyPrompt] = useState(false);
  const [ocrWeakHint, setOcrWeakHint] = useState(false);

  // Voice & actions
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceNote, setVoiceNote] = useState('');
  const [quarantineFeedback, setQuarantineFeedback] = useState('');

  // Caregiver tip
  const [tipDistrict, setTipDistrict] = useState('');
  const [tipObs, setTipObs] = useState('');
  const [tipSavedMsg, setTipSavedMsg] = useState('');

  // Shelf Sweep state
  const sweepVideoRef = useRef<HTMLVideoElement | null>(null);
  const sweepCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sweepProcRef = useRef<HTMLCanvasElement | null>(null);
  const sweepControlsRef = useRef<IScannerControls | null>(null);
  const [sweepCamActive, setSweepCamActive] = useState(false);
  const [sweepAutoOcr, setSweepAutoOcr] = useState(false);
  const [sweepMsg, setSweepMsg] = useState('');
  const [sweepTray, setSweepTray] = useState<ShelfTrayItem[]>([]);
  const [sweepScannedCount, setSweepScannedCount] = useState(0);
  const [sweepCommitMsg, setSweepCommitMsg] = useState('');
  const [simRunning, setSimRunning] = useState(false);
  const [simIdx, setSimIdx] = useState(-1);

  const stopAllCameras = () => {
    zxingControlsRef.current?.stop();
    zxingControlsRef.current = null;
    sweepControlsRef.current?.stop();
    sweepControlsRef.current = null;
    if (videoRef.current?.srcObject) {
      (videoRef.current.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      videoRef.current.srcObject = null;
    }
    if (sweepVideoRef.current?.srcObject) {
      (sweepVideoRef.current.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      sweepVideoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchSupported(false);
    setTorchOn(false);
    setSweepCamActive(false);
  };

  useEffect(() => {
    return () => stopAllCameras();
  }, []);

  const gs1Parsed = useMemo(() => {
    if (!qrInput.trim()) return null;
    // Skip GS1 parser error noise for plain 1D retail barcodes (UPC-A / EAN-13)
    if (/^\d{8,14}$/.test(qrInput.trim())) return null;
    return parseGs1AndCompare(qrInput, {
      printedBatch: batch,
      printedExpiry: expiry,
      printedMfg: mfg,
    });
  }, [qrInput, batch, expiry, mfg]);

  const effectiveBatch = batch.trim() || gs1Parsed?.batch || '';
  const effectiveExpiry = expiry.trim() || gs1Parsed?.expiryISO || '';
  const hasQrMismatch = Boolean(gs1Parsed?.forensicFlags.some((f) => f.code === 'QR_VS_PRINTED_MISMATCH'));

  const result = useMemo(
    () =>
      matchAgainstLedger(
        {
          batch: effectiveBatch,
          product,
          expiry: effectiveExpiry,
          maker,
          ocrConfidence: ocrConf,
          qrMismatch: hasQrMismatch,
        },
        ledger,
        coverage,
        gs1Parsed?.forensicFlags ?? []
      ),
    [effectiveBatch, product, effectiveExpiry, maker, ocrConf, hasQrMismatch, ledger, coverage, gs1Parsed]
  );

  useEffect(() => {
    if (effectiveBatch) {
      onRecordLatency(result.latencyMs);
    }
  }, [effectiveBatch, result.latencyMs, onRecordLatency]);

  const triggerLiveLookup = async (params: {
    ndc?: string | null;
    barcode?: string | null;
    productName?: string | null;
    batch?: string | null;
  }) => {
    if (!params.ndc && !params.barcode && !params.productName && !params.batch) return;
    setLiveLookupBusy(true);
    try {
      const live = await lookupLiveDrugAndRecalls(params);
      setLiveLookup(live);
      // Auto-enrich blank product/maker from real OpenFDA NDC record if OCR missed the brand line
      if (live.drugIdentity) {
        if (!params.productName && live.drugIdentity.brandName) {
          setProduct(
            live.drugIdentity.strength
              ? `${live.drugIdentity.brandName} (${live.drugIdentity.strength})`
              : live.drugIdentity.brandName
          );
        }
        if (live.drugIdentity.manufacturer && !maker) {
          setMaker(live.drugIdentity.manufacturer);
        }
      }
    } finally {
      setLiveLookupBusy(false);
    }
  };

  const resetAllInputs = () => {
    setBatch('');
    setProduct('');
    setExpiry('');
    setMfg('');
    setNdc('');
    setMaker('');
    setQrInput('');
    setBarcodeFormat('');
    setOcrStatus('');
    setBarcodeStatus('');
    setOcrResult(null);
    setLiveLookup(null);
    setQuarantineFeedback('');
    setOcrWeakHint(false);
    setDetectedRegions([]);
    setHighlightedRegionId(null);
  };

  const runImageAnalysis = async (autoRunOcr = true) => {
    if (!rawCanvasRef.current || !procCanvasRef.current) return;
    const report = processBlisterCanvas(rawCanvasRef.current, procCanvasRef.current, {
      suppressGlare,
      thickenDotMatrix: thickenDots,
    });
    setOpticalReport(report);

    let detectedCode = '';
    let detectedFmt = '';
    const collectedRegions: DetectedRegion[] = [];

    // 1. Decode 1D/2D barcode directly from crisp raw canvas (using edge-density boxes + regions)
    const codeHit = await decodeBarcodeFromCanvas(rawCanvasRef.current);
    if (codeHit) {
      detectedCode = codeHit.text;
      detectedFmt = codeHit.format;
      if (codeHit.region) collectedRegions.push(codeHit.region);
    } else {
      // Even if foil glare obscured bar widths, mark candidate barcode box if edge-density found one
      const barCands = locateBarcodeCandidateBoxes(rawCanvasRef.current);
      if (barCands.length > 0) {
        collectedRegions.push({
          id: 'cand-bar-0',
          kind: 'barcode',
          label: 'Barcode Region',
          text: 'Detected barcode area',
          bbox: barCands[0],
          confidence: 0.7,
          source: 'barcode-detector',
        });
      }
    }
    setDetectedRegions([...collectedRegions]);

    let nextQr = detectedCode;
    let nextBatch = '';
    let nextExpiry = '';
    let nextNdc = '';

    if (detectedCode) {
      setQrInput(detectedCode);
      setBarcodeFormat(detectedFmt);
      const is1DNumeric = /^\d{8,14}$/.test(detectedCode.trim());
      if (is1DNumeric) {
        const ndcCands = upcToProductNdcCandidates(detectedCode);
        if (ndcCands.length > 0) {
          nextNdc = ndcCands[0];
          setNdc(nextNdc);
          setBarcodeStatus(`${detectedFmt} decoded: ${detectedCode} (FDA NDC ${nextNdc}-xx)`);
        } else {
          setBarcodeStatus(`${detectedFmt} retail barcode decoded: ${detectedCode}`);
        }
      } else {
        setBarcodeStatus(`${detectedFmt || '2D'} code decoded: ${detectedCode.slice(0, 48)}${detectedCode.length > 48 ? '…' : ''}`);
        const parsed = parseGs1AndCompare(detectedCode);
        if (parsed.batch) {
          nextBatch = parsed.batch;
          setBatch(parsed.batch);
        }
        if (parsed.expiryISO) {
          nextExpiry = parsed.expiryISO;
          setExpiry(parsed.expiryISO);
        }
      }
    } else {
      setBarcodeStatus('No 1D/2D barcode decoded from frame — reading printed text.');
    }

    if (!autoRunOcr) {
      if (nextNdc || nextQr || nextBatch) {
        void triggerLiveLookup({ ndc: nextNdc || null, barcode: nextQr || null, batch: nextBatch || null });
      }
      return;
    }

    setOcrRunning(true);
    setOcrResult(null);
    setOcrWeakHint(false);

    // 2A. Try Local Offline Python PaddleOCR (RapidOCR ONNX) + OpenCV BarcodeDetector first!
    try {
      const blob =
        originalImageBlobRef.current ??
        (await new Promise<Blob | null>((resolve) =>
          rawCanvasRef.current!.toBlob((b) => resolve(b), 'image/jpeg', 0.96)
        ));
      if (blob) {
        setOcrStatus('Reading label & barcodes with local PaddleOCR engine…');
        const fd = new FormData();
        fd.append('file', blob, 'scan.jpg');
        const pyRes = await fetch('/api/ocr', { method: 'POST', body: fd });
        if (pyRes.ok) {
          const pyData = (await pyRes.json()) as {
            engine: string;
            barcodeText: string | null;
            barcodeFormat: string | null;
            rawText: string;
            confidence: number;
            parsedProduct: string | null;
            parsedBatch: string | null;
            parsedExpiry: string | null;
            parsedMfg: string | null;
            parsedNdc: string | null;
            parsedMaker: string | null;
            parsedSerial: string | null;
            parsedGtin: string | null;
            regions: DetectedRegion[];
            elapsedMs: number;
          };

          if (pyData.parsedProduct) setProduct(pyData.parsedProduct);
          if (pyData.parsedBatch && !nextBatch) {
            nextBatch = pyData.parsedBatch;
            setBatch(pyData.parsedBatch);
          }
          if (pyData.parsedExpiry && !nextExpiry) {
            nextExpiry = pyData.parsedExpiry;
            setExpiry(pyData.parsedExpiry);
          }
          if (pyData.parsedMfg) setMfg(pyData.parsedMfg);
          if (pyData.parsedNdc && !nextNdc) {
            nextNdc = pyData.parsedNdc;
            setNdc(pyData.parsedNdc);
          }
          if (pyData.parsedMaker) setMaker(pyData.parsedMaker);

          let finalBarcode = pyData.barcodeText || nextQr;
          let finalBarcodeFmt = pyData.barcodeFormat || detectedFmt;

          // If backend located a barcode box without decoding digits, try ZXing on that tight crop!
          const barBox = pyData.regions.find((r) => r.kind === 'barcode');
          if (!finalBarcode && barBox) {
            const zHit = decodeBarcodeFromNormalizedBox(rawCanvasRef.current, barBox.bbox);
            if (zHit) {
              finalBarcode = zHit.text;
              finalBarcodeFmt = zHit.format;
            }
          }

          if (finalBarcode) {
            nextQr = finalBarcode;
            setQrInput(finalBarcode);
            setBarcodeFormat(finalBarcodeFmt || 'BARCODE');
            const cands = upcToProductNdcCandidates(finalBarcode);
            if (cands[0] && !nextNdc) {
              nextNdc = cands[0];
              setNdc(cands[0]);
            }
            setBarcodeStatus(`${finalBarcodeFmt || 'Barcode'} decoded: ${finalBarcode}`);
          }

          const mergedPyRegions = pyData.regions.length > 0 ? pyData.regions : collectedRegions;
          setDetectedRegions(mergedPyRegions);
          setOcrResult({
            rawText: pyData.rawText,
            confidence: pyData.confidence,
            parsedBatch: pyData.parsedBatch,
            parsedExpiry: pyData.parsedExpiry,
            parsedMfg: pyData.parsedMfg,
            parsedProduct: pyData.parsedProduct,
            parsedNdc: pyData.parsedNdc,
            parsedMaker: pyData.parsedMaker,
            parsedSerial: pyData.parsedSerial,
            parsedGtin: pyData.parsedGtin,
            regions: mergedPyRegions,
            elapsedMs: pyData.elapsedMs,
          });
          setOcrConf(pyData.confidence || 0.85);
          const bits: string[] = [];
          if (pyData.parsedProduct) bits.push(pyData.parsedProduct);
          if (pyData.parsedNdc) bits.push(`NDC ${pyData.parsedNdc}`);
          if (pyData.parsedBatch) bits.push(`Batch ${pyData.parsedBatch}`);
          setOcrStatus(
            `PaddleOCR read in ${pyData.elapsedMs} ms${bits.length ? ` — ${bits.join(' · ')}` : ''}`
          );
          setOcrRunning(false);
          void triggerLiveLookup({
            ndc: pyData.parsedNdc || nextNdc || null,
            barcode: finalBarcode || null,
            productName: pyData.parsedProduct || null,
            batch: pyData.parsedBatch || nextBatch || null,
          });
          return;
        }
      }
    } catch {
      /* Python backend not running — fall back cleanly to browser OCR */
    }

    // 2B. If user saved a Gemini Vision key and is online, use Gemini Vision (handles 3D/angled boxes accurately)
    const activeKey = geminiKey.trim() || getSavedGeminiKey();
    if (activeKey && navigator.onLine) {
      try {
        setOcrStatus('Reading packaging with Gemini Vision AI…');
        const aiRes = await analyzeMedicinePhotoWithGemini(rawCanvasRef.current, activeKey);
        if (aiRes.product) setProduct(aiRes.product);
        if (aiRes.batch && !nextBatch) {
          nextBatch = aiRes.batch;
          setBatch(aiRes.batch);
        }
        if (aiRes.expiry && !nextExpiry) {
          nextExpiry = aiRes.expiry;
          setExpiry(aiRes.expiry);
        }
        if (aiRes.mfg) setMfg(aiRes.mfg);
        if (aiRes.ndc && !nextNdc) {
          nextNdc = aiRes.ndc;
          setNdc(aiRes.ndc);
        }
        if (aiRes.manufacturer) setMaker(aiRes.manufacturer);
        if (aiRes.barcodeText && !nextQr) {
          nextQr = aiRes.barcodeText;
          setQrInput(aiRes.barcodeText);
        }

        // If Gemini spotted a barcode box and ZXing missed full-frame, decode tight crop from Gemini's box!
        const aiBar = aiRes.regions.find((r) => r.kind === 'barcode');
        if (aiBar && !detectedCode) {
          const tightHit = decodeBarcodeFromNormalizedBox(rawCanvasRef.current, aiBar.bbox);
          if (tightHit) {
            detectedCode = tightHit.text;
            nextQr = tightHit.text;
            setQrInput(tightHit.text);
            setBarcodeFormat(tightHit.format);
            setBarcodeStatus(`${tightHit.format} decoded from detected box: ${tightHit.text}`);
            const ndcCands = upcToProductNdcCandidates(tightHit.text);
            if (ndcCands[0] && !nextNdc) {
              nextNdc = ndcCands[0];
              setNdc(ndcCands[0]);
            }
          }
        }

        const mergedRegions = [...aiRes.regions];
        for (const cr of collectedRegions) {
          if (cr.kind === 'barcode' && !mergedRegions.some((m) => m.kind === 'barcode')) {
            mergedRegions.push(cr);
          }
        }
        setDetectedRegions(mergedRegions);

        setOcrResult({
          rawText: aiRes.rawText,
          confidence: 0.96,
          parsedBatch: aiRes.batch,
          parsedExpiry: aiRes.expiry,
          parsedMfg: aiRes.mfg,
          parsedProduct: aiRes.product,
          parsedNdc: aiRes.ndc,
          parsedMaker: aiRes.manufacturer,
          parsedSerial: null,
          parsedGtin: aiRes.barcodeText,
          regions: mergedRegions,
          elapsedMs: aiRes.elapsedMs,
        });
        setOcrConf(0.96);
        setOcrStatus(
          `AI Vision read pack in ${aiRes.elapsedMs} ms${aiRes.product ? ` — ${aiRes.product}` : ''}.`
        );
        setOcrRunning(false);
        void triggerLiveLookup({
          ndc: aiRes.ndc || nextNdc || null,
          barcode: aiRes.barcodeText || nextQr || null,
          productName: aiRes.product || null,
          batch: aiRes.batch || nextBatch || null,
        });
        return;
      } catch (err) {
        setOcrStatus(`Gemini Vision fallback to offline OCR (${err instanceof Error ? err.message : 'error'})…`);
      }
    }

    // 2B. Pure local offline Tesseract OCR (always runs on crisp rawCanvasRef unless dot-matrix thickening requested)
    try {
      const sourceForOcr = thickenDots ? procCanvasRef.current : rawCanvasRef.current;
      const res = await runCanvasOcr(sourceForOcr, setOcrStatus);
      setOcrResult(res);
      setOcrConf(res.confidence);

      if (res.parsedBatch && !nextBatch) {
        nextBatch = res.parsedBatch;
        setBatch(res.parsedBatch);
      }
      if (res.parsedExpiry && !nextExpiry) {
        nextExpiry = res.parsedExpiry;
        setExpiry(res.parsedExpiry);
      }
      if (res.parsedMfg) setMfg(res.parsedMfg);
      if (res.parsedNdc) {
        nextNdc = res.parsedNdc;
        setNdc(res.parsedNdc);
      }
      if (res.parsedMaker) setMaker(res.parsedMaker);
      if (res.parsedProduct) setProduct(res.parsedProduct);
      if (res.parsedGtin && !nextQr) {
        nextQr = res.parsedGtin;
        setQrInput(res.parsedGtin);
        setBarcodeFormat('OCR-EAN');
      }

      const mergedOfflineRegions = [...collectedRegions];
      for (const r of res.regions) {
        if (!(r.kind === 'barcode' && mergedOfflineRegions.some((m) => m.kind === 'barcode'))) {
          mergedOfflineRegions.push(r);
        }
      }
      setDetectedRegions(mergedOfflineRegions);

      const alphaCount = (res.rawText.match(/[A-Za-z]/g) ?? []).length;
      if (alphaCount < 8 && !res.parsedProduct && !res.parsedBatch) {
        setOcrWeakHint(true);
        setOcrStatus(
          `Offline OCR could not read angled/3D box text (${res.elapsedMs} ms). Take a flat close-up, type the medicine/batch below, or enable AI Vision.`
        );
      } else {
        const summaryBits: string[] = [];
        if (res.parsedProduct) summaryBits.push(`Medicine: ${res.parsedProduct}`);
        if (res.parsedNdc) summaryBits.push(`NDC ${res.parsedNdc}`);
        if (res.parsedBatch) summaryBits.push(`Batch/Lot ${res.parsedBatch}`);
        setOcrStatus(
          summaryBits.length > 0
            ? `Read in ${res.elapsedMs} ms (${Math.round(res.confidence * 100)}% conf) — ${summaryBits.join(' · ')}`
            : `OCR finished in ${res.elapsedMs} ms (${Math.round(res.confidence * 100)}% conf) — see raw text below.`
        );
      }

      void triggerLiveLookup({
        ndc: res.parsedNdc || nextNdc || null,
        barcode: nextQr || null,
        productName: res.parsedProduct || null,
        batch: res.parsedBatch || nextBatch || null,
      });
    } catch {
      setOcrStatus(
        navigator.onLine
          ? 'OCR could not read text from this image. Try a flat close-up photo or type the details.'
          : 'Offline and OCR language pack not yet cached — connect once to cache OCR, or type/scan QR.'
      );
      void triggerLiveLookup({
        ndc: nextNdc || null,
        barcode: nextQr || null,
      });
    } finally {
      setOcrRunning(false);
    }
  };

  useEffect(() => {
    if (!hasImageLoaded || !rawCanvasRef.current || !procCanvasRef.current) return;
    const report = processBlisterCanvas(rawCanvasRef.current, procCanvasRef.current, {
      suppressGlare,
      thickenDotMatrix: thickenDots,
    });
    setOpticalReport(report);
  }, [suppressGlare, thickenDots, hasImageLoaded]);

  const loadImageBlobIntoPipeline = (blob: Blob) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      const c = rawCanvasRef.current;
      if (!c) {
        URL.revokeObjectURL(url);
        return;
      }
      // Keep up to 2200px so mobile 12MP-200MP photos stay razor sharp
      const maxDim = Math.max(img.width, img.height, 1);
      const scale = Math.min(1, 2200 / maxDim);
      c.width = Math.max(160, Math.round(img.width * scale));
      c.height = Math.max(100, Math.round(img.height * scale));
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);

      // Store high-res <= 8MB JPEG/original blob for backend OCR
      if (blob.size <= 8 * 1024 * 1024 && scale === 1) {
        originalImageBlobRef.current = blob;
        setHasImageLoaded(true);
        URL.revokeObjectURL(url);
        void runImageAnalysis(true);
      } else {
        c.toBlob(
          (hqBlob) => {
            originalImageBlobRef.current = hqBlob;
            setHasImageLoaded(true);
            URL.revokeObjectURL(url);
            void runImageAnalysis(true);
          },
          'image/jpeg',
          0.96
        );
      }
    };
    img.src = url;
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !rawCanvasRef.current) return;
    e.target.value = '';
    setThickenDots(false);
    originalImageBlobRef.current = null;
    resetAllInputs();
    loadImageBlobIntoPipeline(file);
  };

  const toggleSingleCamera = async () => {
    if (cameraActive) {
      stopAllCameras();
      return;
    }
    setCameraError('');
    setBarcodeStatus('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is not supported in this browser. Use "Native Camera" or "Upload Photo".');
      return;
    }
    try {
      // Request 4K / 1080p rear camera stream instead of defaulting to 640x480 VGA
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 3840, min: 1280 },
          height: { ideal: 2160, min: 720 },
        },
        audio: false,
      });
      setCameraActive(true);
      const track = stream.getVideoTracks()[0];
      const caps = (track?.getCapabilities?.() ?? {}) as { torch?: boolean; focusMode?: string[] };
      setTorchSupported(Boolean(caps.torch));
      setTorchOn(false);

      // Enable continuous hardware autofocus if supported by the phone
      if (caps.focusMode?.includes('continuous')) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => undefined);
      }

      setTimeout(async () => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);

        try {
          const reader = getZxingReader();
          zxingControlsRef.current = await reader.decodeFromStream(stream, videoRef.current, (res) => {
            if (res) {
              const txt = res.getText();
              setQrInput(txt);
              setBarcodeStatus(`Live barcode read: ${txt.slice(0, 44)}`);
              if (/^\d{8,14}$/.test(txt)) {
                const cands = upcToProductNdcCandidates(txt);
                if (cands[0]) setNdc(cands[0]);
                void triggerLiveLookup({ barcode: txt, ndc: cands[0] ?? null });
              } else {
                const parsed = parseGs1AndCompare(txt);
                if (parsed.batch) setBatch(parsed.batch);
                if (parsed.expiryISO) setExpiry(parsed.expiryISO);
                void triggerLiveLookup({ barcode: txt, batch: parsed.batch });
              }
            }
          });
        } catch {
          /* live ZXing loop optional */
        }
      }, 60);
    } catch {
      setCameraError('Could not open live camera. Use "Native Camera" or "Upload Photo" instead.');
    }
  };

  const toggleTorch = async () => {
    const stream = videoRef.current?.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks()?.[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleSnapAndReadCamera = async () => {
    if (!videoRef.current || !rawCanvasRef.current) return;
    setThickenDots(false);
    originalImageBlobRef.current = null;
    resetAllInputs();

    const v = videoRef.current;
    const stream = v.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks()?.[0];

    // Prefer hardware ImageCapture.takePhoto() for full-sensor autofocused still photo on Android/Chrome
    const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto: () => Promise<Blob> } }).ImageCapture;
    if (IC && track) {
      try {
        setOcrStatus('Capturing full-resolution autofocus photo…');
        const photoBlob = await new IC(track).takePhoto();
        loadImageBlobIntoPipeline(photoBlob);
        return;
      } catch {
        /* Fallback to high-res video frame below */
      }
    }

    const c = rawCanvasRef.current;
    c.width = v.videoWidth || 1280;
    c.height = v.videoHeight || 720;
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    setHasImageLoaded(true);
    void runImageAnalysis(true);
  };

  // Shelf Sweep helpers
  const flagCandidateToSweepTray = (rawBatch: string, prod: string, exp: string) => {
    const canon = toBatchCanonical(rawBatch);
    if (!canon) return;
    setSweepScannedCount((n) => n + 1);
    const match = matchAgainstLedger({ batch: rawBatch, product: prod, expiry: exp, ocrConfidence: 0.9 }, ledger, coverage);
    const hasSister = match.verdict === 'NOT LISTED' && match.sisterBatchAdvisories.length > 0;
    if (match.verdict === 'NOT LISTED' && !hasSister) return;

    const trayVerdict: ShelfTrayItem['verdict'] = hasSister ? 'SISTER ADVISORY' : match.verdict;
    const reason = hasSister
      ? match.sisterBatchAdvisories[0].message
      : match.topCandidate?.entry.failedTest ?? match.safetyPromise;

    setSweepTray((prev) => {
      const existing = prev.find((p) => p.batchCanon === canon);
      if (existing) {
        return prev.map((p) => (p.batchCanon === canon ? { ...p, hits: p.hits + 1 } : p));
      }
      return [
        {
          batchCanon: canon,
          batchRaw: rawBatch,
          product: match.topCandidate?.entry.product ?? (prod || 'Scanned Medicine'),
          verdict: trayVerdict,
          reason,
          hits: 1,
        },
        ...prev,
      ];
    });
  };

  const toggleSweepCamera = async () => {
    if (sweepCamActive) {
      stopAllCameras();
      return;
    }
    setSweepMsg('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      setSweepCamActive(true);
      setTimeout(async () => {
        if (!sweepVideoRef.current) return;
        sweepVideoRef.current.srcObject = stream;
        await sweepVideoRef.current.play().catch(() => undefined);

        try {
          const reader = getZxingReader();
          sweepControlsRef.current = await reader.decodeFromStream(stream, sweepVideoRef.current, (res) => {
            if (res) {
              const parsed = parseGs1AndCompare(res.getText());
              const candidateBatch = parsed.batch || res.getText();
              setSweepMsg(`Barcode read: ${candidateBatch}`);
              flagCandidateToSweepTray(candidateBatch, '', parsed.expiryISO ?? '');
            }
          });
        } catch {
          /* live ZXing optional */
        }
      }, 60);
    } catch {
      setSweepMsg('Camera unavailable here — use "Run Sample Shelf" below to test multi-pack flagging.');
    }
  };

  const readSweepFrameWithOcr = async () => {
    if (!sweepVideoRef.current || !sweepCanvasRef.current || !sweepProcRef.current) return;
    const v = sweepVideoRef.current;
    if (v.readyState < 2) return;
    const c = sweepCanvasRef.current;
    c.width = Math.min(960, v.videoWidth || 640);
    c.height = Math.round((c.width * (v.videoHeight || 480)) / (v.videoWidth || 640));
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    try {
      setSweepMsg('Reading shelf frame text…');
      const res = await runCanvasOcr(c);
      if (res.parsedBatch) {
        setSweepMsg(`OCR read batch ${res.parsedBatch}`);
        flagCandidateToSweepTray(res.parsedBatch, res.parsedProduct ?? '', res.parsedExpiry ?? '');
      } else {
        setSweepMsg('No batch number spotted in this frame. Hold closer or scan QR.');
      }
    } catch {
      setSweepMsg('OCR unavailable right now; live QR/barcode scanning remains active.');
    }
  };

  useEffect(() => {
    if (!sweepCamActive || !sweepAutoOcr) return;
    const timer = window.setInterval(() => {
      void readSweepFrameWithOcr();
    }, 2400);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sweepCamActive, sweepAutoOcr, ledger]);

  useEffect(() => {
    if (!simRunning) return;
    const timer = window.setInterval(() => {
      setSimIdx((prev) => {
        const next = prev + 1;
        if (next >= DEMO_SHELF_PACKS.length) {
          setSimRunning(false);
          return prev;
        }
        const p = DEMO_SHELF_PACKS[next];
        flagCandidateToSweepTray(p.batch, p.product, p.expiry);
        return next;
      });
    }, 450);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simRunning, ledger]);

  const spokenScript = buildSpokenVerdictScript(result, voiceLang, roleMode);

  const handleSpeak = () => {
    const res = speakVerdict(spokenScript, voiceLang, () => {
      setIsSpeaking(false);
      setVoiceNote('Finished reading alert.');
    });
    setIsSpeaking(res.speaking);
    setVoiceNote(res.notice);
  };

  const handleLogQuarantine = () => {
    const labelRef = effectiveBatch || ndc || qrInput;
    if (!labelRef && !product) return;
    onAddQuarantine({
      batchRaw: labelRef || '(no batch)',
      product: result.topCandidate?.entry.product ?? (product || 'Medicine pack'),
      verdict:
        result.verdict === 'NOT LISTED' && result.sisterBatchAdvisories.length > 0
          ? 'SISTER ADVISORY'
          : result.verdict,
      failedTest:
        result.topCandidate?.entry.failedTest ??
        (result.forensicFlags[0]?.message || result.sisterBatchAdvisories[0]?.message || 'Manual hold'),
      qtyHeld: 1,
      source: 'scan',
      status: 'set_aside',
      inspectorRef: 'COUNTER-HOLD',
      notes: `OCR confidence ${Math.round(ocrConf * 100)}%`,
    });
    setQuarantineFeedback('Saved to Quarantine Log.');
  };

  const handleSubmitCaregiverTip = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tipObs.trim()) return;
    const isPed = result.topCandidate?.entry.category === 'pediatric' || /syrup|susp|drop/i.test(product);
    onAddCaregiverTip({
      batchRaw: effectiveBatch || '(unprinted)',
      product: product || 'Medicine pack',
      district: tipDistrict.trim() || 'Unspecified',
      observation: tipObs.trim(),
      severity: isPed ? 'pediatric_urgent' : 'standard',
    });
    setTipObs('');
    setTipSavedMsg('Report saved offline. You can review it under History & Settings.');
  };

  const verdictBoxClass =
    result.verdict === 'MATCH' ? 'is-match' : result.verdict === 'NEAR MATCH' ? 'is-near' : 'is-unlisted';

  const isPediatric =
    result.topCandidate?.entry.category === 'pediatric' ||
    result.topCandidate?.entry.category === 'saline_iv' ||
    /syrup|susp|drop|saline/i.test(product);

  const productMatchesInLedger = useMemo(() => {
    const term = (product || liveLookup?.drugIdentity?.genericName || '').toLowerCase();
    const keywords = term
      .replace(/\b(tablets?|capsules?|syrup|suspension|injection|usp|ip|bp|oral)\b/gi, ' ')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    if (keywords.length === 0) return [];
    return ledger.filter((e) => {
      const hay = `${e.product} ${e.genericName}`.toLowerCase();
      return keywords.some((kw) => hay.includes(kw));
    });
  }, [product, liveLookup, ledger]);

  const hasAnyScanData = Boolean(
    hasImageLoaded || effectiveBatch || product || expiry || ndc || maker || qrInput || ocrResult || liveLookup
  );

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">
            {roleMode === 'Caregiver' ? 'Check Home Medicine' : 'Scan Medicine Batch'}
          </h1>
          <p className="page-subtitle">
            {roleMode === 'Caregiver'
              ? 'Upload a photo, scan a barcode, or type the batch number printed on the pack.'
              : 'Upload a bottle/box/strip photo, scan with your camera, or enter details manually to check local & live recalls.'}
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <div className="segmented" role="group" aria-label="Scan mode">
            <button
              type="button"
              className={scanMode === 'single' ? 'is-selected' : ''}
              onClick={() => {
                stopAllCameras();
                setScanMode('single');
              }}
            >
              Single Pack
            </button>
            <button
              type="button"
              className={scanMode === 'sweep' ? 'is-selected' : ''}
              onClick={() => {
                stopAllCameras();
                setScanMode('sweep');
              }}
            >
              Shelf Sweep
            </button>
          </div>

          <div className="segmented" role="group" aria-label="User role">
            <button
              type="button"
              className={roleMode === 'Counter' ? 'is-selected' : ''}
              onClick={() => onChangeRoleMode('Counter')}
            >
              Pharmacist / Counter
            </button>
            <button
              type="button"
              className={roleMode === 'Caregiver' ? 'is-selected' : ''}
              onClick={() => onChangeRoleMode('Caregiver')}
            >
              Caregiver (Simple)
            </button>
          </div>
        </div>
      </div>

      {scanMode === 'single' ? (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          {/* LEFT: CAMERA / PHOTO / MANUAL ENTRY */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>1 · Photo or Camera (OCR + Barcode)</h2>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <label className="btn btn-primary btn-sm btn-touch" style={{ cursor: 'pointer' }}>
                    <Camera size={15} /> Native Camera
                    <input type="file" accept="image/*" capture="environment" onChange={handleUploadImage} style={{ display: 'none' }} />
                  </label>
                  <button type="button" className="btn btn-sm btn-touch" onClick={toggleSingleCamera}>
                    {cameraActive ? <CameraOff size={15} /> : <Camera size={15} />}
                    {cameraActive ? 'Stop Live Cam' : 'Live Viewfinder'}
                  </button>
                  <label className="btn btn-sm btn-touch" style={{ cursor: 'pointer' }}>
                    <Upload size={15} /> Gallery
                    <input type="file" accept="image/*" onChange={handleUploadImage} style={{ display: 'none' }} />
                  </label>
                </div>
              </div>

              {cameraError && (
                <div style={{ fontSize: '13px', color: 'var(--near-fg)', marginBottom: '10px' }}>{cameraError}</div>
              )}

              {cameraActive && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ position: 'relative', width: '100%' }}>
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      style={{ width: '100%', maxHeight: '280px', objectFit: 'cover', borderRadius: '6px', background: '#102125' }}
                    />
                    <div
                      style={{
                        position: 'absolute',
                        inset: '18% 10%',
                        border: '2px dashed rgba(255,255,255,0.85)',
                        borderRadius: '6px',
                        pointerEvents: 'none',
                        display: 'flex',
                        alignItems: 'flex-end',
                        justifyContent: 'center',
                        paddingBottom: '6px',
                      }}
                    >
                      <span
                        className="font-mono"
                        style={{
                          fontSize: '10.5px',
                          background: 'rgba(8, 64, 75, 0.85)',
                          color: '#fff',
                          padding: '2px 7px',
                          borderRadius: '3px',
                        }}
                      >
                        Hold 12cm away · Align strip or barcode here
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-touch"
                      disabled={ocrRunning}
                      onClick={() => void handleSnapAndReadCamera()}
                    >
                      {ocrRunning ? <Loader2 size={15} /> : <ScanText size={15} />}
                      Snap &amp; Read Label (OCR)
                    </button>
                    {torchSupported && (
                      <button
                        type="button"
                        className={`btn btn-touch ${torchOn ? 'btn-primary' : ''}`}
                        onClick={() => void toggleTorch()}
                      >
                        <Flashlight size={15} /> {torchOn ? 'Flash On' : 'Flash'}
                      </button>
                    )}
                    <span style={{ fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                      Barcodes &amp; QR scan automatically.
                    </span>
                  </div>
                </div>
              )}

              {(ocrRunning || ocrStatus || barcodeStatus) && (
                <div
                  className="panel-muted"
                  style={{ padding: '10px 12px', marginBottom: hasImageLoaded ? '12px' : '0', fontSize: '13px' }}
                >
                  {ocrRunning && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--teal)', fontWeight: 600 }}>
                      <Loader2 size={14} /> {ocrStatus || 'Running OCR…'}
                    </div>
                  )}
                  {!ocrRunning && ocrStatus && <div style={{ color: 'var(--ink)' }}>{ocrStatus}</div>}
                  {barcodeStatus && (
                    <div className="font-mono" style={{ fontSize: '12px', color: 'var(--teal)', marginTop: '4px' }}>
                      {barcodeStatus}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: hasImageLoaded ? 'block' : 'none' }}>
                <div className="grid-2" style={{ gap: '10px', marginBottom: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                        YOUR PHOTO ({detectedRegions.length} REGIONS)
                      </span>
                      {detectedRegions.length > 0 && (
                        <label style={{ fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                          <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} />
                          Show Boxes
                        </label>
                      )}
                    </div>
                    <div style={{ position: 'relative', width: '100%', lineHeight: 0 }}>
                      <canvas
                        ref={rawCanvasRef}
                        style={{ width: '100%', height: 'auto', borderRadius: '4px', border: '1px solid var(--border)' }}
                      />
                      {showBoxes &&
                        detectedRegions.map((reg) => {
                          const colorMap: Record<ComponentKind, string> = {
                            product: '#08404b',
                            barcode: '#7c3aed',
                            batch: '#c84628',
                            expiry: '#a66306',
                            mfg: '#a66306',
                            maker: '#0f766e',
                            ndc: '#2563eb',
                          };
                          const col = colorMap[reg.kind] ?? '#08404b';
                          const active = highlightedRegionId === reg.id;
                          return (
                            <div
                              key={reg.id}
                              title={`${reg.label}: ${reg.text}`}
                              style={{
                                position: 'absolute',
                                left: `${reg.bbox.x * 100}%`,
                                top: `${reg.bbox.y * 100}%`,
                                width: `${reg.bbox.w * 100}%`,
                                height: `${reg.bbox.h * 100}%`,
                                border: `${active ? 3 : 2}px solid ${col}`,
                                background: active ? `${col}26` : `${col}12`,
                                borderRadius: '3px',
                                pointerEvents: 'none',
                                boxSizing: 'border-box',
                              }}
                            >
                              <span
                                className="font-mono"
                                style={{
                                  position: 'absolute',
                                  top: '-17px',
                                  left: '-1px',
                                  background: col,
                                  color: '#ffffff',
                                  fontSize: '9.5px',
                                  fontWeight: 600,
                                  lineHeight: '15px',
                                  padding: '0 4px',
                                  borderRadius: '2px',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {reg.label}
                              </span>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono" style={{ fontSize: '11px', color: 'var(--teal)', marginBottom: '4px' }}>
                      CONTRAST / ANTI-GLARE VIEW
                    </div>
                    <canvas
                      ref={procCanvasRef}
                      style={{ width: '100%', height: 'auto', borderRadius: '4px', border: '1px solid var(--border)' }}
                    />
                  </div>
                </div>

                {detectedRegions.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
                    {detectedRegions.map((reg) => (
                      <button
                        key={reg.id}
                        type="button"
                        className="btn btn-sm"
                        style={{
                          minHeight: '26px',
                          padding: '2px 8px',
                          fontSize: '11.5px',
                          borderColor: highlightedRegionId === reg.id ? 'var(--teal)' : undefined,
                          background: highlightedRegionId === reg.id ? 'var(--teal-tint)' : undefined,
                        }}
                        onMouseEnter={() => setHighlightedRegionId(reg.id)}
                        onMouseLeave={() => setHighlightedRegionId(null)}
                        onClick={() => setHighlightedRegionId((prev) => (prev === reg.id ? null : reg.id))}
                      >
                        <strong>{reg.label}:</strong> {reg.text.slice(0, 28)}
                      </button>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', fontSize: '13px' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={suppressGlare} onChange={(e) => setSuppressGlare(e.target.checked)} />
                    Reduce Foil Glare
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={thickenDots} onChange={(e) => setThickenDots(e.target.checked)} />
                    Faint Dot-Matrix Mode
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={ocrRunning}
                    onClick={() => {
                      resetAllInputs();
                      void runImageAnalysis(true);
                    }}
                  >
                    <ScanText size={14} /> Re-Read Image
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowKeyPrompt((v) => !v)}
                  >
                    <Sparkles size={13} /> {geminiKey ? 'AI Vision On' : 'Enable AI Vision'}
                  </button>
                </div>

                {(ocrWeakHint || showKeyPrompt) && (
                  <div className="panel-muted" style={{ marginTop: '10px', padding: '10px 12px', fontSize: '12.5px' }}>
                    <div style={{ fontWeight: 600, marginBottom: '4px' }}>
                      <KeyRound size={13} style={{ verticalAlign: 'text-bottom', marginRight: '5px' }} />
                      3D / Angled Box Photo Support (Optional Gemini Vision Key)
                    </div>
                    <p style={{ margin: '0 0 8px', color: 'var(--ink-muted)' }}>
                      Offline browser OCR (Tesseract) cannot read perspective-tilted 3D boxes well. Paste a free Google
                      Gemini API key (stored only in your browser) to read angled boxes instantly, or type the medicine
                      name below.
                    </p>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <input
                        type="password"
                        className="input font-mono"
                        style={{ flex: '1 1 180px', minHeight: '34px' }}
                        placeholder="Paste Gemini API key (AIza...)"
                        value={geminiKey}
                        onChange={(e) => setGeminiKey(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          saveGeminiKey(geminiKey);
                          setShowKeyPrompt(false);
                          if (hasImageLoaded) {
                            resetAllInputs();
                            void runImageAnalysis(true);
                          }
                        }}
                      >
                        Save &amp; Read Photo
                      </button>
                    </div>
                  </div>
                )}

                {opticalReport && (
                  <div className="font-mono" style={{ fontSize: '11.5px', color: 'var(--ink-muted)', marginTop: '8px' }}>
                    Sharpness: {opticalReport.sharpnessScore} · Bright pixels: {opticalReport.glareRatioPct}%
                  </div>
                )}

                {ocrResult?.rawText && (
                  <details style={{ marginTop: '8px', fontSize: '12.5px' }}>
                    <summary style={{ cursor: 'pointer', color: 'var(--teal)', fontWeight: 600 }}>
                      View full raw text read from image ({Math.round(ocrResult.confidence * 100)}% confidence)
                    </summary>
                    <pre
                      className="font-mono"
                      style={{
                        marginTop: '6px',
                        padding: '8px',
                        background: 'var(--canvas)',
                        border: '1px solid var(--border)',
                        borderRadius: '4px',
                        whiteSpace: 'pre-wrap',
                        fontSize: '11.5px',
                        maxHeight: '200px',
                        overflowY: 'auto',
                      }}
                    >
                      {ocrResult.rawText}
                    </pre>
                  </details>
                )}
              </div>

              {!hasImageLoaded && !cameraActive && (
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--ink-muted)' }}>
                  Supports bottle labels, medicine cartons, blister strips, UPC/EAN barcodes, DataMatrix, and GS1 QR codes.
                </p>
              )}
            </div>

            {/* Step 2: Confirm / Edit Pack Details */}
            <div className="panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>2 · Extracted &amp; Editable Details</h2>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {(product || batch || ndc || qrInput) && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={liveLookupBusy}
                      onClick={() =>
                        void triggerLiveLookup({
                          ndc: ndc || null,
                          barcode: qrInput || null,
                          productName: product || null,
                          batch: batch || null,
                        })
                      }
                    >
                      <Globe size={13} /> {liveLookupBusy ? 'Searching…' : 'Check Online'}
                    </button>
                  )}
                  {(batch || product || expiry || ndc || maker || qrInput || hasImageLoaded) && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        originalImageBlobRef.current = null;
                        resetAllInputs();
                        setHasImageLoaded(false);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div style={{ display: 'grid', gap: '10px' }}>
                <label>
                  <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                    MEDICINE / PRODUCT NAME
                  </span>
                  <input
                    className="input"
                    value={product}
                    onChange={(e) => setProduct(e.target.value)}
                    placeholder="Auto-filled from photo or type medicine name"
                  />
                </label>

                <div className="grid-2" style={{ gap: '8px' }}>
                  <label>
                    <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                      BATCH / LOT NUMBER
                    </span>
                    <input
                      className="input font-mono"
                      value={batch}
                      onChange={(e) => setBatch(e.target.value)}
                      placeholder="e.g. MT-25D55 or LOT"
                    />
                  </label>
                  <label>
                    <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                      NDC / PRODUCT CODE
                    </span>
                    <input
                      className="input font-mono"
                      value={ndc}
                      onChange={(e) => setNdc(e.target.value)}
                      placeholder="e.g. 81964-350-98"
                    />
                  </label>
                </div>

                <div className="grid-3" style={{ gap: '8px' }}>
                  <label>
                    <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                      EXPIRY DATE
                    </span>
                    <input
                      className="input font-mono"
                      value={expiry}
                      onChange={(e) => setExpiry(e.target.value)}
                      placeholder="MM/YYYY"
                    />
                  </label>
                  <label>
                    <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                      MFG DATE
                    </span>
                    <input
                      className="input font-mono"
                      value={mfg}
                      onChange={(e) => setMfg(e.target.value)}
                      placeholder="MM/YYYY"
                    />
                  </label>
                  <label>
                    <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                      MANUFACTURER
                    </span>
                    <input
                      className="input"
                      value={maker}
                      onChange={(e) => setMaker(e.target.value)}
                      placeholder="Auto-filled if printed"
                    />
                  </label>
                </div>

                <label>
                  <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>
                    BARCODE / QR PAYLOAD {barcodeFormat ? `(${barcodeFormat})` : ''}
                  </span>
                  <input
                    className="input font-mono"
                    value={qrInput}
                    onChange={(e) => setQrInput(e.target.value)}
                    placeholder="Auto-filled when barcode or QR is scanned"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* RIGHT: WHAT WAS READ + LOCAL & LIVE VERIFICATION */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {!hasAnyScanData ? (
              <div className="panel" style={{ padding: '28px 22px' }}>
                <h2 style={{ marginBottom: '8px', fontSize: '1.2rem' }}>Upload a Photo or Scan a Barcode</h2>
                <p style={{ margin: '0 0 12px', color: 'var(--ink-muted)' }}>
                  Upload a picture of any medicine bottle, box, or foil strip on the left. The app will read the label
                  text and barcode locally, identify the medicine, and check both your offline recall database and live
                  online drug recall records.
                </p>
                <p style={{ margin: 0, fontSize: '12px', color: 'var(--ink-muted)' }}>
                  Note: Decision-support aid referencing public CDSCO alerts. Always inspect the physical foil seal,
                  manufacturing licence, and printed batch number before dispensing.
                </p>
              </div>
            ) : (
              <>
                {/* Card A: Transparent Summary of What Was Extracted */}
                <div className="panel">
                  <h2 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>What We Detected From Your Pack</h2>
                  <div style={{ display: 'grid', gap: '6px', fontSize: '13.5px' }}>
                    <div>
                      <strong>Medicine:</strong>{' '}
                      {product || liveLookup?.drugIdentity?.brandName || <span style={{ color: 'var(--ink-muted)' }}>Not identified yet</span>}
                    </div>
                    {liveLookup?.drugIdentity && (
                      <div style={{ fontSize: '12.5px', color: 'var(--teal)' }}>
                        Verified via {liveLookup.drugIdentity.source}: <strong>{liveLookup.drugIdentity.genericName}</strong>
                        {liveLookup.drugIdentity.dosageForm ? ` · ${liveLookup.drugIdentity.dosageForm}` : ''}
                      </div>
                    )}
                    <div>
                      <strong>Manufacturer:</strong>{' '}
                      {maker || liveLookup?.drugIdentity?.manufacturer || <span style={{ color: 'var(--ink-muted)' }}>Not detected</span>}
                    </div>
                    <div className="font-mono" style={{ fontSize: '12.5px' }}>
                      <strong>Batch / Lot:</strong>{' '}
                      {effectiveBatch ? (
                        effectiveBatch
                      ) : (
                        <span style={{ color: 'var(--near-fg)', fontFamily: 'var(--font-sans)' }}>
                          Not visible on this label/side — check the bottle cap/crimp or enter manually to match a specific batch.
                        </span>
                      )}
                    </div>
                    {(ndc || qrInput || expiry) && (
                      <div className="font-mono" style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                        {ndc ? `NDC: ${ndc}  ` : ''}
                        {qrInput ? `· Barcode: ${qrInput}  ` : ''}
                        {expiry ? `· Exp: ${expiry}` : ''}
                      </div>
                    )}
                  </div>
                </div>

                {/* Card B: Offline Recall Ledger Check (Slide 2 & 9: NOT LISTED never means safe) */}
                {!effectiveBatch && result.forensicFlags.length === 0 ? (
                  <div className={`verdict-box ${productMatchesInLedger.length > 0 ? 'is-near' : 'is-unlisted'}`}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                      <span className={`verdict-pill ${productMatchesInLedger.length > 0 ? 'verdict-near' : 'verdict-unlisted'}`}>
                        {productMatchesInLedger.length > 0
                          ? `CAUTION · ${productMatchesInLedger.length} RECALLED BATCH(ES) FOR THIS MEDICINE`
                          : 'NOT LISTED (NO BATCH CHECKED)'}
                      </span>
                      <span className="font-mono" style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                        Offline Ledger ({ledger.length} entries)
                      </span>
                    </div>

                    {productMatchesInLedger.length > 0 ? (
                      <div style={{ fontSize: '13.5px' }}>
                        <p style={{ margin: '0 0 8px' }}>
                          Your local CDSCO recall list has <strong>{productMatchesInLedger.length} recalled batch(es)</strong>{' '}
                          matching <strong>{product || liveLookup?.drugIdentity?.genericName}</strong> (such as{' '}
                          <span className="font-mono">
                            {productMatchesInLedger.slice(0, 3).map((m) => m.batchRaw).join(', ')}
                          </span>
                          ). Enter the Batch / Lot number on the left to verify whether your pack is affected.
                        </p>
                      </div>
                    ) : (
                      <div style={{ fontSize: '13.5px' }}>
                        <p style={{ margin: '0 0 6px' }}>
                          <strong>NOT LISTED never means safe.</strong>{' '}
                          {product
                            ? `0 recalled batches matched "${product}" in your loaded alert data`
                            : 'No batch number entered yet'}
                          {' '}({coverage.reportingStates.length}/{coverage.totalStatesUTs} states reporting ·{' '}
                          {coverage.silentStates.length} states silent).
                        </p>
                        <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                          A missing listing is never a green light. Flip the strip/box to the crimped edge or back and
                          enter the Batch / Lot number, and verify the seal and manufacturer licence.
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className={`verdict-box ${verdictBoxClass}`}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                      <VerdictBadge verdict={result.verdict} />
                      <span className="font-mono" style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                        Offline Ledger · {result.latencyMs} ms
                      </span>
                    </div>

                    {roleMode === 'Caregiver' && isPediatric && result.verdict !== 'NOT LISTED' && (
                      <div
                        style={{
                          background: 'var(--surface)',
                          border: '1px solid var(--match-bd)',
                          borderRadius: '5px',
                          padding: '10px 12px',
                          marginBottom: '12px',
                          display: 'flex',
                          gap: '8px',
                          alignItems: 'flex-start',
                        }}
                      >
                        <HeartHandshake size={18} color="#c84628" style={{ flexShrink: 0, marginTop: '2px' }} />
                        <div style={{ fontSize: '13.5px' }}>
                          <strong>Important for Children / Critical Care:</strong> Stop giving this medicine right away.
                          Keep the pack and ask your doctor or pharmacist for another batch.
                        </div>
                      </div>
                    )}

                    {result.topCandidate ? (
                      <div>
                        <h3 style={{ margin: '0 0 4px', fontSize: '1.15rem' }}>{result.topCandidate.entry.product}</h3>
                        <div className="font-mono" style={{ fontSize: '12px', color: 'var(--ink-muted)', marginBottom: '8px' }}>
                          Listed Batch: <strong>{result.topCandidate.entry.batchRaw}</strong> ·{' '}
                          {result.topCandidate.entry.reportingLab} ({result.topCandidate.entry.state})
                        </div>
                        <p style={{ margin: '0 0 10px', fontSize: '14px' }}>
                          {roleMode === 'Caregiver'
                            ? result.verdict === 'MATCH'
                              ? 'This batch failed government lab testing. Do not take or give this medicine.'
                              : 'Your batch number looks close to a recalled batch. Double-check with your pharmacist.'
                            : result.topCandidate.explanation}
                        </p>
                        <div className="panel-muted" style={{ padding: '8px 10px', fontSize: '13px', marginBottom: '10px' }}>
                          <strong>What Failed:</strong> {result.topCandidate.entry.failedTest}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <h3 style={{ margin: '0 0 4px', fontSize: '1.1rem' }}>Not Found in Local Recall List</h3>
                        <p style={{ margin: '0 0 10px', fontSize: '13.5px' }}>
                          <strong>Not listed does not guarantee safety.</strong> Your offline database currently holds{' '}
                          {ledger.length} entries from {coverage.reportingStates.length}/{coverage.totalStatesUTs} states
                          ({coverage.silentStates.length} states silent).
                        </p>
                      </div>
                    )}

                    {result.forensicFlags.map((flag) => (
                      <div
                        key={flag.code}
                        style={{
                          background: 'var(--surface)',
                          border: '1px solid var(--match-bd)',
                          color: 'var(--match-fg)',
                          borderRadius: '5px',
                          padding: '9px 11px',
                          marginBottom: '10px',
                          fontSize: '13px',
                          display: 'flex',
                          gap: '8px',
                          alignItems: 'flex-start',
                        }}
                      >
                        <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                        <div>{flag.message}</div>
                      </div>
                    ))}

                    {result.sisterBatchAdvisories.map((adv) => (
                      <div
                        key={adv.clusterKey}
                        style={{
                          background: 'var(--sister-bg)',
                          border: '1px solid var(--sister-bd)',
                          borderRadius: '5px',
                          padding: '10px 12px',
                          marginBottom: '10px',
                        }}
                      >
                        <div style={{ marginBottom: '6px' }}>
                          <SisterAdvisoryBadge />
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--sister-fg)' }}>{adv.message}</div>
                      </div>
                    ))}

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      <button type="button" className="btn btn-primary btn-touch" onClick={handleLogQuarantine}>
                        <ClipboardCheck size={15} /> Save to Quarantine
                      </button>
                      {!isSpeaking ? (
                        <button type="button" className="btn btn-touch" onClick={handleSpeak}>
                          <Volume2 size={15} /> Listen
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-touch"
                          onClick={() => {
                            stopVerdictSpeech();
                            setIsSpeaking(false);
                          }}
                        >
                          <VolumeX size={15} /> Stop Audio
                        </button>
                      )}
                      <select
                        aria-label="Voice language"
                        className="select"
                        style={{ width: '160px', minHeight: '44px' }}
                        value={voiceLang}
                        onChange={(e) => onChangeVoiceLang(e.target.value as VoiceLanguageCode)}
                      >
                        {VOICE_LANGUAGES.map((v) => (
                          <option key={v.code} value={v.code}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {quarantineFeedback && (
                      <div style={{ marginTop: '8px', fontSize: '12.5px', color: 'var(--teal)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <CheckCircle2 size={14} /> {quarantineFeedback}
                      </div>
                    )}
                    {voiceNote && (
                      <div className="font-mono" style={{ marginTop: '6px', fontSize: '11.5px', color: 'var(--teal)' }}>
                        {voiceNote}
                      </div>
                    )}
                  </div>
                )}

                {/* Card C: Live Online Drug & Recall Lookup (OpenFDA + RxNorm) */}
                <div className="panel">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <h3 style={{ margin: 0, fontSize: '1rem' }}>
                      <Globe size={15} style={{ verticalAlign: 'text-bottom', marginRight: '6px', color: 'var(--teal)' }} />
                      Live Online Verification (OpenFDA &amp; RxNorm)
                    </h3>
                    {liveLookupBusy && <Loader2 size={15} />}
                  </div>

                  {!liveLookup && !liveLookupBusy && (
                    <p style={{ margin: 0, fontSize: '13px', color: 'var(--ink-muted)' }}>
                      Click <strong>Check Online</strong> on the left to query live FDA drug identity &amp; recall enforcement records.
                    </p>
                  )}

                  {liveLookup && (
                    <div style={{ fontSize: '13px', display: 'grid', gap: '8px' }}>
                      <div className="font-mono" style={{ fontSize: '11.5px', color: 'var(--ink-muted)' }}>
                        {liveLookup.querySummary}
                      </div>

                      {liveLookup.recalls.length === 0 ? (
                        <div className="panel-muted" style={{ fontSize: '13px' }}>
                          0 matching recall enforcement reports returned for this query in the live OpenFDA database.
                        </div>
                      ) : (
                        <div style={{ display: 'grid', gap: '8px' }}>
                          <div style={{ fontWeight: 600, color: 'var(--near-fg)' }}>
                            {liveLookup.recalls.length} related FDA recall report(s) found for this drug/NDC (compare lot numbers below):
                          </div>
                          {liveLookup.recalls.map((r) => (
                            <div key={r.recallNumber} className="panel-muted" style={{ padding: '8px 10px', fontSize: '12.5px' }}>
                              <div className="font-mono" style={{ fontSize: '11.5px', color: 'var(--teal)', fontWeight: 600 }}>
                                {r.recallNumber} · {r.classification} · {r.status} · {r.recallInitiationDate}
                              </div>
                              <div><strong>{r.recallingFirm}</strong></div>
                              <div style={{ marginTop: '3px' }}>{r.reasonForRecall}</div>
                              {r.codeInfo && (
                                <div className="font-mono" style={{ fontSize: '11.5px', color: 'var(--ink-muted)', marginTop: '3px' }}>
                                  Recalled lots: {r.codeInfo}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}

            {roleMode === 'Caregiver' && (
              <div className="panel">
                <h3 style={{ marginBottom: '6px', fontSize: '1rem' }}>
                  <AlertTriangle size={15} style={{ verticalAlign: 'text-bottom', marginRight: '6px', color: 'var(--near-fg)' }} />
                  Report a Suspicious Pack (Saved Offline)
                </h3>
                <form onSubmit={handleSubmitCaregiverTip} style={{ display: 'grid', gap: '8px' }}>
                  <input
                    className="input"
                    value={tipDistrict}
                    onChange={(e) => setTipDistrict(e.target.value)}
                    placeholder="City / District"
                  />
                  <textarea
                    className="textarea"
                    value={tipObs}
                    onChange={(e) => setTipObs(e.target.value)}
                    placeholder="Describe broken seal, strange smell/color, or smudged batch…"
                  />
                  <button type="submit" className="btn btn-primary btn-sm" style={{ justifySelf: 'start' }}>
                    <Send size={13} /> Save Report Offline
                  </button>
                </form>
                {tipSavedMsg && <div style={{ marginTop: '8px', fontSize: '12.5px', color: 'var(--teal)' }}>{tipSavedMsg}</div>}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* SHELF SWEEP MODE */
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <div className="panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Shelf Camera Scanner</h2>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary btn-sm btn-touch" onClick={toggleSweepCamera}>
                  {sweepCamActive ? <CameraOff size={15} /> : <Camera size={15} />}
                  {sweepCamActive ? 'Stop Camera' : 'Start Camera Sweep'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-touch"
                  onClick={() => {
                    setSweepTray([]);
                    setSweepScannedCount(0);
                    setSweepCommitMsg('');
                    setSimIdx(-1);
                    setSimRunning(true);
                  }}
                >
                  <Play size={14} /> Run Sample Shelf
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-touch"
                  onClick={() => {
                    setSimRunning(false);
                    setSimIdx(-1);
                    setSweepTray([]);
                    setSweepScannedCount(0);
                    setSweepCommitMsg('');
                  }}
                >
                  <RotateCcw size={14} /> Reset
                </button>
              </div>
            </div>

            {sweepMsg && <div style={{ fontSize: '13px', color: 'var(--teal)', marginBottom: '8px' }}>{sweepMsg}</div>}

            {sweepCamActive && (
              <div style={{ marginBottom: '12px' }}>
                <video
                  ref={sweepVideoRef}
                  playsInline
                  muted
                  style={{ width: '100%', maxHeight: '260px', objectFit: 'cover', borderRadius: '6px', background: '#102125' }}
                />
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void readSweepFrameWithOcr()}>
                    <ScanText size={14} /> Read Current Frame (OCR)
                  </button>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '13px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={sweepAutoOcr} onChange={(e) => setSweepAutoOcr(e.target.checked)} />
                    Auto-read text every 2.4s
                  </label>
                </div>
                <canvas ref={sweepCanvasRef} style={{ display: 'none' }} />
                <canvas ref={sweepProcRef} style={{ display: 'none' }} />
              </div>
            )}

            <div className="panel-muted font-mono" style={{ fontSize: '12px', marginBottom: '12px' }}>
              Items checked: <strong>{sweepScannedCount}</strong> · Flagged: <strong>{sweepTray.length}</strong>
              {simRunning && simIdx >= 0 ? ` · Checking ${DEMO_SHELF_PACKS[simIdx]?.slot}…` : ''}
            </div>

            <div className="grid-2" style={{ gap: '8px' }}>
              {DEMO_SHELF_PACKS.map((p, idx) => {
                const isFlagged = sweepTray.some((t) => t.batchCanon === toBatchCanonical(p.batch));
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => flagCandidateToSweepTray(p.batch, p.product, p.expiry)}
                    style={{
                      textAlign: 'left',
                      padding: '10px',
                      borderRadius: '5px',
                      cursor: 'pointer',
                      border: simIdx === idx ? '2px solid var(--teal)' : isFlagged ? '1px solid var(--match-bd)' : '1px solid var(--border)',
                      background: isFlagged ? 'var(--match-bg)' : 'var(--surface)',
                    }}
                  >
                    <div className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>{p.slot}</div>
                    <div style={{ fontWeight: 600, fontSize: '13.5px' }}>{p.product}</div>
                    <div className="font-mono" style={{ fontSize: '12px' }}>{p.batch}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Flagged Items ({sweepTray.length})</h2>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={sweepTray.length === 0}
                onClick={() => {
                  onCommitBatchQuarantine(
                    sweepTray.map((item) => ({
                      batchRaw: item.batchRaw,
                      product: item.product,
                      verdict: item.verdict,
                      failedTest: item.reason,
                      qtyHeld: 1,
                      source: 'sweep',
                      status: 'set_aside',
                      inspectorRef: 'SHELF-SWEEP',
                      notes: `Flagged during Shelf Sweep`,
                    }))
                  );
                  setSweepCommitMsg(`Saved ${sweepTray.length} item(s) to Quarantine Log.`);
                }}
              >
                <ClipboardCheck size={14} /> Save All to Quarantine
              </button>
            </div>

            {sweepCommitMsg && (
              <div style={{ marginBottom: '10px', fontSize: '13px', color: 'var(--teal)' }}>{sweepCommitMsg}</div>
            )}

            {sweepTray.length === 0 ? (
              <div className="panel-muted" style={{ textAlign: 'center', padding: '28px 16px', color: 'var(--ink-muted)' }}>
                No recalled items flagged yet. Point the camera at barcodes/labels or run the sample shelf.
              </div>
            ) : (
              <div style={{ display: 'grid', gap: '10px' }}>
                {sweepTray.map((item) => (
                  <div key={item.batchCanon} className="panel-muted" style={{ padding: '12px' }}>
                    <div style={{ marginBottom: '6px' }}>
                      {item.verdict === 'SISTER ADVISORY' ? <SisterAdvisoryBadge /> : <VerdictBadge verdict={item.verdict} />}
                    </div>
                    <div style={{ fontWeight: 600 }}>{item.product}</div>
                    <div className="font-mono" style={{ fontSize: '12.5px', marginBottom: '4px' }}>Batch: {item.batchRaw}</div>
                    <div style={{ fontSize: '13px', color: 'var(--ink-muted)' }}>{item.reason}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
