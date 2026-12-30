import { MatchResult, RoleMode } from './types';

export type VoiceLanguageCode =
  | 'en-IN'
  | 'hi-IN'
  | 'mr-IN'
  | 'ta-IN'
  | 'te-IN'
  | 'bn-IN'
  | 'kn-IN'
  | 'gu-IN'
  | 'or-IN';

export const VOICE_LANGUAGES: Array<{ code: VoiceLanguageCode; label: string }> = [
  { code: 'en-IN', label: 'English (IN)' },
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
  { code: 'mr-IN', label: 'मराठी (Marathi)' },
  { code: 'ta-IN', label: 'தமிழ் (Tamil)' },
  { code: 'te-IN', label: 'తెలుగు (Telugu)' },
  { code: 'bn-IN', label: 'বাংলা (Bengali)' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ (Kannada)' },
  { code: 'gu-IN', label: 'ગુજરાતી (Gujarati)' },
  { code: 'or-IN', label: 'ଓଡ଼ିଆ (Odia)' },
];

export function buildSpokenVerdictScript(
  result: MatchResult,
  lang: VoiceLanguageCode,
  roleMode: RoleMode
): string {
  const entry = result.topCandidate?.entry;
  const batch = entry?.batchRaw ?? (result.queryCanonical || 'unknown batch');
  const isPediatricOrCritical =
    entry?.category === 'pediatric' || entry?.category === 'saline_iv' || entry?.category === 'vaccine';

  if (lang === 'hi-IN') {
    if (result.verdict === 'MATCH') {
      if (roleMode === 'Caregiver' && isPediatricOrCritical) {
        return `जरूरी चेतावनी: यह दवा बैच ${batch} जांच में विफल पाया गया है। बच्चे को यह दवा बिल्कुल न दें। पैकेट संभाल कर रखें और डॉक्टर या केमिस्ट से दूसरा बैच मांगें।`;
      }
      return `चेतावनी: बैच ${batch} मानक गुणवत्ता में विफल सूची से मेल खाता है। इसे न बेचें, तुरंत अलग क्वारंटीन में रखें और ड्रग कंट्रोल कार्यालय को सूचित करें।`;
    }
    if (result.verdict === 'NEAR MATCH') {
      return `सावधान: यह बैच सूचीबद्ध बैच ${batch} से मिलता-जुलता है। कृपया पट्टी पर छपा बैच नंबर और एक्सपायरी आंखों से दोबारा जांचें।`;
    }
    return `यह बैच स्थानीय रिकॉल सूची में नहीं मिला। ध्यान रहे, सूची में न होने का मतलब सुरक्षित होना नहीं है। ${result.coverageSnapshot.silentStates.length} राज्यों ने इस माह डेटा नहीं भेजा है। कृपया लाइसेंस और सील अवश्य जांचें।`;
  }

  if (lang === 'mr-IN') {
    if (result.verdict === 'MATCH') {
      return `सावधान: बॅच ${batch} मानक गुणवत्ता यादीत अपयशी ठरला आहे. हे औषध देऊ नका, वेगळे ठेवा आणि औषध नियंत्रण कार्यालयाला कळवा.`;
    }
    if (result.verdict === 'NEAR MATCH') {
      return `इशारा: बॅच ${batch} जवळचा आहे. कृपया पट्टीवरील बॅच क्रमांक व मुदत डोळ्यांनी तपासा.`;
    }
    return `हा बॅच यादीत नाही, म्हणजे सुरक्षित आहे असे नाही. कृपया परवाना आणि सील तपासा.`;
  }

  if (lang === 'ta-IN') {
    if (result.verdict === 'MATCH') {
      return `எச்சரிக்கை: பேட்ச் ${batch} தரமற்ற மருந்து பட்டியலில் உள்ளது. வழங்க வேண்டாம், தனியாக வைத்து மருந்து கட்டுப்பாட்டு அலுவலகத்திற்கு தெரிவிக்கவும்.`;
    }
    if (result.verdict === 'NEAR MATCH') {
      return `கவனம்: பேட்ச் ${batch} உடன் நெருக்கமான பொருத்தம் உள்ளது. அட்டையில் உள்ள பேட்ச் எண்ணை நேரடியாக சரிபார்க்கவும்.`;
    }
    return `பட்டியலில் இல்லை என்பது பாதுகாப்பானது என்று அர்த்தமல்ல. உரிமம் மற்றும் சீலை சரிபார்க்கவும்.`;
  }

  if (lang === 'bn-IN') {
    if (result.verdict === 'MATCH') {
      return `সতর্কতা: ব্যাচ ${batch} নিম্নমানের ওষুধের তালিকায় রয়েছে। এটি দেবেন না, আলাদা রাখুন এবং ড্রাগ কন্ট্রোল অফিসে জানান।`;
    }
    if (result.verdict === 'NEAR MATCH') {
      return `সাবধান: ব্যাচ ${batch}-এর সাথে মিল পাওয়া গেছে। স্ট্রিপে লেখা ব্যাচ নম্বর চোখে যাচাই করুন।`;
    }
    return `তালিকায় না থাকা মানে নিরাপদ নয়। লাইসেন্স ও সিল পরীক্ষা করুন।`;
  }

  // English (India) and graceful script fallback for other Indic locales
  if (result.verdict === 'MATCH') {
    if (roleMode === 'Caregiver' && isPediatricOrCritical) {
      return `Urgent safety alert. Stop giving this medicine to a child. Batch ${batch} failed laboratory quality testing. Keep the strip and ask your doctor or chemist for a different batch.`;
    }
    return `Alert. Listed substandard batch ${batch}. Do not dispense. Set this pack aside in quarantine immediately and notify the drug control office.`;
  }
  if (result.verdict === 'NEAR MATCH') {
    return `Warning. Close match found near listed batch ${batch}. Hold dispensing and verify the batch number and expiry printed on the strip visually.`;
  }
  return `Not found in current alert list. Remember, not listed never means safe. ${result.coverageSnapshot.silentStates.length} of ${result.coverageSnapshot.totalStatesUTs} states sent zero data this month. Check the seal and licence number.`;
}

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function stopVerdictSpeech(): void {
  if (isSpeechSupported()) {
    window.speechSynthesis.cancel();
  }
}

export function speakVerdict(
  text: string,
  lang: VoiceLanguageCode,
  onDone?: () => void
): { supported: boolean; speaking: boolean; notice: string } {
  if (!isSpeechSupported()) {
    return {
      supported: false,
      speaking: false,
      notice: 'Device TTS unavailable; read the offline spoken script below.',
    };
  }
  try {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = lang;
    utt.rate = 0.95;
    const voices = window.speechSynthesis.getVoices();
    const match =
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
    if (match) utt.voice = match;
    utt.onend = () => onDone?.();
    utt.onerror = () => onDone?.();
    window.speechSynthesis.speak(utt);
    return {
      supported: true,
      speaking: true,
      notice: `Speaking ${lang} alert offline…`,
    };
  } catch {
    return {
      supported: false,
      speaking: false,
      notice: 'Audio playback blocked; follow written counter steps.',
    };
  }
}
