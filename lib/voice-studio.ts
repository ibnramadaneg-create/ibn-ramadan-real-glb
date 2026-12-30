/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import type { INTERLOCUTOR_VOICE } from './presets/agents';

export type VoiceProvider = 'browser' | 'gemini';
export type VoiceGender = 'male' | 'female' | 'unknown';

export const VOICE_SAMPLE_TEXT =
  'أهلاً بيك، معاك ابن رمضان، مساعدك الذكي في مؤسسة ابن رمضان.';

export const DEFAULT_GEMINI_VOICE: INTERLOCUTOR_VOICE = 'Fenrir';
export const DEFAULT_SPEECH_RATE = 1.0;
export const DEFAULT_SPEECH_PITCH = 1.0;
export const MIN_SPEECH_VALUE = 0.7;
export const MAX_SPEECH_VALUE = 1.3;

export const VOICE_STORAGE_KEYS = {
  selectedVoiceId: 'selectedVoiceId',
  voiceProvider: 'voiceProvider',
  speechRate: 'speechRate',
  speechPitch: 'speechPitch',
} as const;

export interface VoiceStylePreset {
  id: 'balanced' | 'deep' | 'calm' | 'fast';
  label: string;
  description: string;
  rate: number;
  pitch: number;
  icon: string;
}

/** Ready-made Web Speech API presets giving distinct tones even with a single Arabic browser voice. */
export const VOICE_STYLE_PRESETS: VoiceStylePreset[] = [
  {
    id: 'balanced',
    label: 'متوازن',
    description: 'طبيعي وواضح',
    rate: 1.0,
    pitch: 1.0,
    icon: 'tune',
  },
  {
    id: 'deep',
    label: 'صوت عميق',
    description: 'أثقل وأكثر هيبة',
    rate: 0.92,
    pitch: 0.72,
    icon: 'graphic_eq',
  },
  {
    id: 'calm',
    label: 'صوت هادئ',
    description: 'أبطأ ومريح',
    rate: 0.8,
    pitch: 0.92,
    icon: 'spa',
  },
  {
    id: 'fast',
    label: 'صوت سريع',
    description: 'نشيط وحيوي',
    rate: 1.25,
    pitch: 1.08,
    icon: 'bolt',
  },
];

export interface GeminiVoiceEntry {
  id: INTERLOCUTOR_VOICE;
  name: string;
  gender: Exclude<VoiceGender, 'unknown'>;
  tone: string;
  recommended?: boolean;
}

/** Real prebuilt Gemini voices supported by both ai.live.connect and /api/voice-preview. */
export const GEMINI_VOICES: GeminiVoiceEntry[] = [
  {
    id: 'Fenrir',
    name: 'Fenrir',
    gender: 'male',
    tone: 'صوت رجالي عميق وحازم، مناسب لهوية ابن رمضان الرسمية.',
    recommended: true,
  },
  {
    id: 'Charon',
    name: 'Charon',
    gender: 'male',
    tone: 'صوت رجالي هادئ ورزين ومريح للاستماع الطويل.',
  },
  {
    id: 'Orus',
    name: 'Orus',
    gender: 'male',
    tone: 'صوت رجالي واضح وواثق بنبرة احترافية متزنة.',
  },
  {
    id: 'Puck',
    name: 'Puck',
    gender: 'male',
    tone: 'صوت رجالي حيوي وودود بنبرة شبابية خفيفة.',
  },
  {
    id: 'Aoede',
    name: 'Aoede',
    gender: 'female',
    tone: 'صوت نسائي دافئ ومعبّر بوضوح عالٍ.',
  },
  {
    id: 'Kore',
    name: 'Kore',
    gender: 'female',
    tone: 'صوت نسائي واضح ومتوازن مناسب للشرح والخدمة.',
  },
  {
    id: 'Leda',
    name: 'Leda',
    gender: 'female',
    tone: 'صوت نسائي ناعم وهادئ ومريح للأذن.',
  },
  {
    id: 'Zephyr',
    name: 'Zephyr',
    gender: 'female',
    tone: 'صوت نسائي نشيط وعصري بنبرة مشرقة.',
  },
];

export interface BrowserVoiceInfo {
  id: string;
  name: string;
  lang: string;
  localeLabel: string;
  isArabic: boolean;
  localService: boolean;
  gender: VoiceGender;
  raw: SpeechSynthesisVoice;
}

export function clampSpeechParam(val: unknown, fallback = 1.0): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(MAX_SPEECH_VALUE, Math.max(MIN_SPEECH_VALUE, num));
  return Math.round(clamped * 100) / 100;
}

export function isValidGeminiVoice(id: string | null | undefined): id is INTERLOCUTOR_VOICE {
  return Boolean(id && GEMINI_VOICES.some(v => v.id === id));
}

export function isBrowserSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

export function isArabicLang(lang: string, name = ''): boolean {
  const l = (lang || '').trim().toLowerCase();
  if (l.startsWith('ar') || l.includes('ar-') || l.includes('ar_')) return true;
  return /\b(arabic|عربي|عربية|العربية)\b/i.test(name || '');
}

const ARABIC_LOCALE_LABELS: Record<string, string> = {
  'ar-eg': 'العربية — مصر',
  'ar-sa': 'العربية — السعودية',
  'ar-ae': 'العربية — الإمارات',
  'ar-kw': 'العربية — الكويت',
  'ar-qa': 'العربية — قطر',
  'ar-bh': 'العربية — البحرين',
  'ar-om': 'العربية — عُمان',
  'ar-jo': 'العربية — الأردن',
  'ar-lb': 'العربية — لبنان',
  'ar-sy': 'العربية — سوريا',
  'ar-iq': 'العربية — العراق',
  'ar-ye': 'العربية — اليمن',
  'ar-ps': 'العربية — فلسطين',
  'ar-sd': 'العربية — السودان',
  'ar-ly': 'العربية — ليبيا',
  'ar-tn': 'العربية — تونس',
  'ar-dz': 'العربية — الجزائر',
  'ar-ma': 'العربية — المغرب',
  'ar-001': 'العربية الفصحى',
  ar: 'العربية',
};

export function formatVoiceLocale(lang: string): string {
  const norm = (lang || '').trim().toLowerCase().replace(/_/g, '-');
  if (ARABIC_LOCALE_LABELS[norm]) return ARABIC_LOCALE_LABELS[norm];
  if (isArabicLang(norm)) return `العربية (${lang})`;
  if (!norm) return 'لغة غير محددة';
  try {
    const display = new Intl.DisplayNames(['ar'], { type: 'language' }).of(norm);
    if (display) return display;
  } catch {}
  return lang;
}

const RELIABLE_MALE_NAMES =
  /\b(maged|majed|tariq|tarek|naayf|hamdan|shakir|hamed|fahed|bassel|moaz|omar|karim|ramy|tamer|laith|raed|male|daniel|david|mark|george|alex|aaron|fred|gordon|lee|oliver|rishi|thomas|guy|christopher|eric|andrew|brian|steffan|roger|ryan|sam|james|matthew|william|fenrir|charon|orus|puck)\b/i;

const RELIABLE_FEMALE_NAMES =
  /\b(hoda|laila|layla|mariam|zaynab|zariyah|salma|amina|fatima|noura|rana|sana|reem|amal|tala|maha|lara|female|samantha|karen|moira|tessa|victoria|kate|susan|zira|hazel|jenny|aria|ava|emma|sonia|libby|natasha|neerja|allison|shelley|sandy|kathy|aoede|kore|leda|zephyr)\b/i;

/**
 * Classifies gender conservatively using verified well-known voice names only.
 * Returns 'unknown' when the OS/browser provides no reliable indicator.
 */
export function inferVoiceGender(voiceName: string): VoiceGender {
  const name = voiceName || '';
  if (RELIABLE_FEMALE_NAMES.test(name)) return 'female';
  if (RELIABLE_MALE_NAMES.test(name)) return 'male';
  return 'unknown';
}

export function genderLabelAr(gender: VoiceGender): string | null {
  if (gender === 'male') return 'رجالي';
  if (gender === 'female') return 'نسائي';
  return null;
}

export function getBrowserVoiceId(voice: SpeechSynthesisVoice): string {
  return `${voice.voiceURI || voice.name}::${voice.lang || ''}`;
}

export function readRealBrowserVoices(): BrowserVoiceInfo[] {
  if (!isBrowserSpeechSupported()) return [];
  let rawList: SpeechSynthesisVoice[] = [];
  try {
    rawList = window.speechSynthesis.getVoices() || [];
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const mapped: BrowserVoiceInfo[] = [];

  for (const raw of rawList) {
    if (!raw || !raw.name) continue;
    const id = getBrowserVoiceId(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    const arabic = isArabicLang(raw.lang, raw.name);
    mapped.push({
      id,
      name: raw.name,
      lang: raw.lang || '',
      localeLabel: formatVoiceLocale(raw.lang || ''),
      isArabic: arabic,
      localService: Boolean(raw.localService),
      gender: inferVoiceGender(raw.name),
      raw,
    });
  }

  // Sort: Arabic first (prefer Egyptian Arabic, then Saudi/MSA, then others), then alphabetically
  mapped.sort((a, b) => {
    if (a.isArabic !== b.isArabic) return a.isArabic ? -1 : 1;
    if (a.isArabic && b.isArabic) {
      const aEg = /ar[-_]eg/i.test(a.lang) ? 0 : 1;
      const bEg = /ar[-_]eg/i.test(b.lang) ? 0 : 1;
      if (aEg !== bEg) return aEg - bEg;
    }
    return a.name.localeCompare(b.name);
  });

  return mapped;
}

export function pickBestArabicBrowserVoice(voices: BrowserVoiceInfo[]): BrowserVoiceInfo | null {
  const arabic = voices.filter(v => v.isArabic);
  if (arabic.length === 0) return null;
  const egyptian = arabic.find(v => /ar[-_]eg/i.test(v.lang));
  if (egyptian) return egyptian;
  const male = arabic.find(v => v.gender === 'male');
  if (male) return male;
  return arabic[0];
}

export function detectIsIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
  return isIos && isSafari;
}

export interface PersistedVoiceSettings {
  selectedVoiceId: string;
  voiceProvider: VoiceProvider;
  speechRate: number;
  speechPitch: number;
}

export function loadPersistedVoiceSettings(): PersistedVoiceSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {
        selectedVoiceId: DEFAULT_GEMINI_VOICE,
        voiceProvider: 'gemini',
        speechRate: DEFAULT_SPEECH_RATE,
        speechPitch: DEFAULT_SPEECH_PITCH,
      };
    }
    const rawProvider = window.localStorage.getItem(VOICE_STORAGE_KEYS.voiceProvider);
    const voiceProvider: VoiceProvider =
      rawProvider === 'browser' || rawProvider === 'gemini' ? rawProvider : 'gemini';
    const rawId = window.localStorage.getItem(VOICE_STORAGE_KEYS.selectedVoiceId) || '';
    const selectedVoiceId =
      voiceProvider === 'gemini'
        ? isValidGeminiVoice(rawId)
          ? rawId
          : DEFAULT_GEMINI_VOICE
        : rawId;
    const speechRate = clampSpeechParam(
      window.localStorage.getItem(VOICE_STORAGE_KEYS.speechRate),
      DEFAULT_SPEECH_RATE
    );
    const speechPitch = clampSpeechParam(
      window.localStorage.getItem(VOICE_STORAGE_KEYS.speechPitch),
      DEFAULT_SPEECH_PITCH
    );
    return { selectedVoiceId, voiceProvider, speechRate, speechPitch };
  } catch {
    return {
      selectedVoiceId: DEFAULT_GEMINI_VOICE,
      voiceProvider: 'gemini',
      speechRate: DEFAULT_SPEECH_RATE,
      speechPitch: DEFAULT_SPEECH_PITCH,
    };
  }
}

export function savePersistedVoiceSettings(settings: PersistedVoiceSettings): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(VOICE_STORAGE_KEYS.voiceProvider, settings.voiceProvider);
    window.localStorage.setItem(VOICE_STORAGE_KEYS.selectedVoiceId, settings.selectedVoiceId);
    window.localStorage.setItem(VOICE_STORAGE_KEYS.speechRate, String(settings.speechRate));
    window.localStorage.setItem(VOICE_STORAGE_KEYS.speechPitch, String(settings.speechPitch));
  } catch {}
}
