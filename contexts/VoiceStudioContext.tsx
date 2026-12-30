/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAgent } from '@/lib/state';
import type { INTERLOCUTOR_VOICE } from '@/lib/presets/agents';
import {
  clampSpeechParam,
  DEFAULT_GEMINI_VOICE,
  DEFAULT_SPEECH_PITCH,
  DEFAULT_SPEECH_RATE,
  detectIsIosSafari,
  GEMINI_VOICES,
  isBrowserSpeechSupported,
  isValidGeminiVoice,
  loadPersistedVoiceSettings,
  pickBestArabicBrowserVoice,
  readRealBrowserVoices,
  savePersistedVoiceSettings,
  VOICE_SAMPLE_TEXT,
  type BrowserVoiceInfo,
  type VoiceProvider,
} from '@/lib/voice-studio';

export interface PreviewState {
  active: boolean;
  loading: boolean;
  provider: VoiceProvider | null;
  voiceId: string | null;
  error: string | null;
}

export interface VoiceStudioContextValue {
  studioOpen: boolean;
  setStudioOpen: (open: boolean) => void;
  toggleStudio: () => void;

  voiceProvider: VoiceProvider;
  selectedVoiceId: string;
  selectedGeminiVoice: INTERLOCUTOR_VOICE;
  activeBrowserVoice: BrowserVoiceInfo | null;
  speechRate: number;
  speechPitch: number;

  browserSupported: boolean;
  browserVoices: BrowserVoiceInfo[];
  arabicBrowserVoices: BrowserVoiceInfo[];
  voicesLoaded: boolean;
  isIosSafari: boolean;

  /** True ONLY when Browser Voice mode is selected AND a real Arabic voice is available on the device. */
  shouldMuteLiveOutput: boolean;
  fallbackNotice: string | null;
  dismissFallbackNotice: () => void;

  previewState: PreviewState;

  setVoiceProvider: (provider: VoiceProvider) => void;
  selectBrowserVoice: (voiceId: string) => void;
  selectGeminiVoice: (voiceId: INTERLOCUTOR_VOICE) => void;
  setSpeechRate: (rate: number) => void;
  setSpeechPitch: (pitch: number) => void;
  applyStylePreset: (rate: number, pitch: number, switchToBrowser?: boolean) => void;
  refreshBrowserVoices: () => void;
  resetDefaults: () => void;

  previewVoice: (provider: VoiceProvider, voiceId: string) => Promise<void>;
  stopPreview: () => void;

  /** Speaks assistant reply ONLY when Browser Voice output mode is active (never parallel with Gemini Live audio). */
  speakAssistantReply: (text: string) => void;
  cancelAssistantSpeech: () => void;
}

const VoiceStudioContext = createContext<VoiceStudioContextValue | undefined>(undefined);

export function VoiceStudioProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef(loadPersistedVoiceSettings());

  const [studioOpen, setStudioOpen] = useState(false);
  const [voiceProvider, setVoiceProviderState] = useState<VoiceProvider>(
    initialRef.current.voiceProvider
  );
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>(
    initialRef.current.selectedVoiceId
  );
  const [speechRate, setSpeechRateState] = useState<number>(initialRef.current.speechRate);
  const [speechPitch, setSpeechPitchState] = useState<number>(initialRef.current.speechPitch);

  const [browserVoices, setBrowserVoices] = useState<BrowserVoiceInfo[]>([]);
  const [voicesLoaded, setVoicesLoaded] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<PreviewState>({
    active: false,
    loading: false,
    provider: null,
    voiceId: null,
    error: null,
  });

  const browserSupported = useMemo(() => isBrowserSpeechSupported(), []);
  const isIosSafari = useMemo(() => detectIsIosSafari(), []);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const blobCacheRef = useRef<Map<string, string>>(new Map());
  const previewSeqRef = useRef(0);
  const savedBrowserFallbackCheckedRef = useRef(false);
  const currentAgentVoiceRef = useRef<INTERLOCUTOR_VOICE>(DEFAULT_GEMINI_VOICE);

  const arabicBrowserVoices = useMemo(
    () => browserVoices.filter(v => v.isArabic),
    [browserVoices]
  );

  // Sync Gemini voice selection directly with the active agent used by Gemini Live
  const applyGeminiVoiceToAgent = useCallback((voiceId: INTERLOCUTOR_VOICE) => {
    currentAgentVoiceRef.current = voiceId;
    const store = useAgent.getState();
    if (store.current && store.current.voice !== voiceId) {
      store.update(store.current.id, { voice: voiceId });
    }
  }, []);

  // Load saved Gemini voice into active agent on initial mount
  useEffect(() => {
    const savedGemini =
      initialRef.current.voiceProvider === 'gemini' &&
      isValidGeminiVoice(initialRef.current.selectedVoiceId)
        ? initialRef.current.selectedVoiceId
        : DEFAULT_GEMINI_VOICE;
    applyGeminiVoiceToAgent(savedGemini);
  }, [applyGeminiVoiceToAgent]);

  // Persist user settings automatically in localStorage
  useEffect(() => {
    savePersistedVoiceSettings({
      selectedVoiceId,
      voiceProvider,
      speechRate,
      speechPitch,
    });
  }, [selectedVoiceId, voiceProvider, speechRate, speechPitch]);

  const refreshBrowserVoices = useCallback(() => {
    if (!browserSupported) {
      setVoicesLoaded(true);
      return;
    }
    const list = readRealBrowserVoices();
    setBrowserVoices(list);
    if (list.length > 0) {
      setVoicesLoaded(true);
    }
  }, [browserSupported]);

  // Load real device voices using window.speechSynthesis.onvoiceschanged
  // plus automatic retries at 500ms and 1500ms so getVoices() never stays stuck at [].
  useEffect(() => {
    if (!browserSupported) {
      setVoicesLoaded(true);
      return;
    }

    const syncVoices = () => {
      const list = readRealBrowserVoices();
      setBrowserVoices(list);
      if (list.length > 0) {
        setVoicesLoaded(true);
      }
    };

    syncVoices();
    const synth = window.speechSynthesis;
    synth.onvoiceschanged = syncVoices;

    const t500 = window.setTimeout(syncVoices, 500);
    const t1500 = window.setTimeout(() => {
      syncVoices();
      setVoicesLoaded(true);
    }, 1500);

    return () => {
      window.clearTimeout(t500);
      window.clearTimeout(t1500);
      if (synth.onvoiceschanged === syncVoices) {
        synth.onvoiceschanged = null;
      }
    };
  }, [browserSupported]);

  // Re-scan voices whenever the user opens the Voice Studio panel
  useEffect(() => {
    if (!studioOpen || !browserSupported) return;
    refreshBrowserVoices();
    const retry = window.setTimeout(refreshBrowserVoices, 500);
    return () => window.clearTimeout(retry);
  }, [studioOpen, browserSupported, refreshBrowserVoices]);

  // Restore saved browser voice or gently fall back if it disappeared from the device
  useEffect(() => {
    if (!voicesLoaded || voiceProvider !== 'browser') return;
    if (browserVoices.length === 0) {
      if (!savedBrowserFallbackCheckedRef.current) {
        savedBrowserFallbackCheckedRef.current = true;
        setFallbackNotice(
          'لا توجد أصوات متاحة من المتصفح على هذا الجهاز حالياً. يستمر صوت Gemini Live تلقائياً.'
        );
      }
      return;
    }

    const existingMatch = browserVoices.find(v => v.id === selectedVoiceId);
    if (existingMatch) {
      if (fallbackNotice && fallbackNotice.includes('لم يعد الصوت')) {
        setFallbackNotice(null);
      }
      return;
    }

    const bestArabic = pickBestArabicBrowserVoice(browserVoices);
    if (bestArabic) {
      const hadSavedVoice = Boolean(selectedVoiceId && !isValidGeminiVoice(selectedVoiceId));
      setSelectedVoiceId(bestArabic.id);
      if (hadSavedVoice && !savedBrowserFallbackCheckedRef.current) {
        savedBrowserFallbackCheckedRef.current = true;
        setFallbackNotice(
          `لم يعد الصوت المحفوظ متاحاً على هذا الجهاز؛ تم التحويل مؤقتاً إلى "${bestArabic.name}".`
        );
      }
    } else if (!savedBrowserFallbackCheckedRef.current) {
      savedBrowserFallbackCheckedRef.current = true;
      setFallbackNotice(
        'لا يتوفر صوت عربي مثبت على هذا الجهاز حالياً. سيستمر صوت Gemini Live تلقائياً أثناء المحادثة لتجنّب الصمت.'
      );
    }
  }, [voicesLoaded, voiceProvider, browserVoices, selectedVoiceId, fallbackNotice]);

  const activeBrowserVoice = useMemo(() => {
    if (voiceProvider !== 'browser' || browserVoices.length === 0) return null;
    return (
      browserVoices.find(v => v.id === selectedVoiceId) ||
      pickBestArabicBrowserVoice(browserVoices) ||
      null
    );
  }, [voiceProvider, browserVoices, selectedVoiceId]);

  const selectedGeminiVoice: INTERLOCUTOR_VOICE = useMemo(() => {
    if (voiceProvider === 'gemini' && isValidGeminiVoice(selectedVoiceId)) {
      return selectedVoiceId;
    }
    return currentAgentVoiceRef.current || DEFAULT_GEMINI_VOICE;
  }, [voiceProvider, selectedVoiceId]);

  // Only mute Gemini Live output when Browser Voice mode is chosen AND a real Arabic browser voice exists
  const shouldMuteLiveOutput = useMemo(() => {
    return voiceProvider === 'browser' && Boolean(activeBrowserVoice?.isArabic);
  }, [voiceProvider, activeBrowserVoice]);

  const stopPreview = useCallback(() => {
    previewSeqRef.current += 1;
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.currentTime = 0;
      } catch {}
    }
    if (browserSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    setPreviewState({
      active: false,
      loading: false,
      provider: null,
      voiceId: null,
      error: null,
    });
  }, [browserSupported]);

  const cancelAssistantSpeech = useCallback(() => {
    if (browserSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
  }, [browserSupported]);

  const speakAssistantReply = useCallback(
    (text: string) => {
      if (!shouldMuteLiveOutput || !browserSupported || !activeBrowserVoice) return;
      const cleaned = (text || '').trim();
      if (!cleaned) return;
      try {
        // Cancel any lingering preview or utterance so speech never overlaps
        stopPreview();
        const utterance = new SpeechSynthesisUtterance(cleaned);
        utterance.voice = activeBrowserVoice.raw;
        utterance.lang = activeBrowserVoice.lang || 'ar-EG';
        utterance.rate = speechRate;
        utterance.pitch = speechPitch;
        window.speechSynthesis.speak(utterance);
      } catch {
        // Gracefully ignore iOS Safari autoplay restrictions without breaking the session
      }
    },
    [shouldMuteLiveOutput, browserSupported, activeBrowserVoice, speechRate, speechPitch, stopPreview]
  );

  const previewVoice = useCallback(
    async (provider: VoiceProvider, voiceId: string) => {
      stopPreview();
      const seq = ++previewSeqRef.current;

      if (provider === 'browser') {
        if (!browserSupported) {
          setPreviewState({
            active: false,
            loading: false,
            provider,
            voiceId,
            error: 'متصفحك لا يدعم تشغيل أصوات الجهاز (Web Speech API).',
          });
          return;
        }
        const target = browserVoices.find(v => v.id === voiceId);
        if (!target) {
          setPreviewState({
            active: false,
            loading: false,
            provider,
            voiceId,
            error: 'هذا الصوت لم يعد متاحاً على الجهاز.',
          });
          return;
        }
        try {
          const utterance = new SpeechSynthesisUtterance(VOICE_SAMPLE_TEXT);
          utterance.voice = target.raw;
          utterance.lang = target.lang || 'ar-EG';
          utterance.rate = speechRate;
          utterance.pitch = speechPitch;

          setPreviewState({
            active: true,
            loading: false,
            provider: 'browser',
            voiceId,
            error: null,
          });

          utterance.onend = () => {
            if (previewSeqRef.current !== seq) return;
            setPreviewState({
              active: false,
              loading: false,
              provider: null,
              voiceId: null,
              error: null,
            });
          };
          utterance.onerror = () => {
            if (previewSeqRef.current !== seq) return;
            setPreviewState({
              active: false,
              loading: false,
              provider: 'browser',
              voiceId,
              error: 'تعذر تشغيل عينة هذا الصوت على المتصفح الحالي.',
            });
          };

          window.speechSynthesis.speak(utterance);
        } catch {
          setPreviewState({
            active: false,
            loading: false,
            provider: 'browser',
            voiceId,
            error: 'تعذر بدء تشغيل العينة الصوتية.',
          });
        }
        return;
      }

      // Gemini real server-side TTS preview (/api/voice-preview)
      if (!isValidGeminiVoice(voiceId)) return;
      setPreviewState({
        active: false,
        loading: true,
        provider: 'gemini',
        voiceId,
        error: null,
      });

      try {
        let blobUrl = blobCacheRef.current.get(voiceId);
        if (!blobUrl) {
          const res = await fetch('/api/voice-preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ voiceName: voiceId }),
          });
          if (previewSeqRef.current !== seq) return;
          if (!res.ok) {
            let errMsg = 'تعذر تحميل عينة صوت Gemini حالياً.';
            try {
              const errJson = await res.json();
              if (errJson?.error) errMsg = String(errJson.error).replace(/^RATE_LIMITED:\s*/, '');
            } catch {}
            setPreviewState({
              active: false,
              loading: false,
              provider: 'gemini',
              voiceId,
              error: errMsg,
            });
            return;
          }
          const blob = await res.blob();
          if (previewSeqRef.current !== seq) return;
          blobUrl = URL.createObjectURL(blob);
          blobCacheRef.current.set(voiceId, blobUrl);
        }

        if (!audioElRef.current) {
          audioElRef.current = new Audio();
        }
        const audio = audioElRef.current;
        audio.src = blobUrl;
        audio.onended = () => {
          if (previewSeqRef.current !== seq) return;
          setPreviewState({
            active: false,
            loading: false,
            provider: null,
            voiceId: null,
            error: null,
          });
        };
        audio.onerror = () => {
          if (previewSeqRef.current !== seq) return;
          setPreviewState({
            active: false,
            loading: false,
            provider: 'gemini',
            voiceId,
            error: 'تعذر تشغيل ملف العينة الصوتية.',
          });
        };

        setPreviewState({
          active: true,
          loading: false,
          provider: 'gemini',
          voiceId,
          error: null,
        });
        await audio.play();
      } catch {
        if (previewSeqRef.current !== seq) return;
        setPreviewState({
          active: false,
          loading: false,
          provider: 'gemini',
          voiceId,
          error: 'تعذر تشغيل عينة الصوت. قد يتطلب المتصفح نقرة مباشرة للتشغيل.',
        });
      }
    },
    [stopPreview, browserSupported, browserVoices, speechRate, speechPitch]
  );

  // Clean up blob URLs and audio on unmount
  useEffect(() => {
    const cache = blobCacheRef.current;
    return () => {
      if (audioElRef.current) {
        try {
          audioElRef.current.pause();
        } catch {}
      }
      if (isBrowserSpeechSupported()) {
        try {
          window.speechSynthesis.cancel();
        } catch {}
      }
      cache.forEach(url => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

  const setVoiceProvider = useCallback(
    (provider: VoiceProvider) => {
      stopPreview();
      setVoiceProviderState(provider);
      setFallbackNotice(null);
      if (provider === 'gemini') {
        const nextGemini = isValidGeminiVoice(selectedVoiceId)
          ? selectedVoiceId
          : currentAgentVoiceRef.current || DEFAULT_GEMINI_VOICE;
        setSelectedVoiceId(nextGemini);
        applyGeminiVoiceToAgent(nextGemini);
      } else {
        const existingBrowser = browserVoices.find(v => v.id === selectedVoiceId);
        if (!existingBrowser) {
          const best = pickBestArabicBrowserVoice(browserVoices);
          if (best) setSelectedVoiceId(best.id);
        }
      }
    },
    [stopPreview, selectedVoiceId, browserVoices, applyGeminiVoiceToAgent]
  );

  const selectBrowserVoice = useCallback(
    (voiceId: string) => {
      stopPreview();
      setVoiceProviderState('browser');
      setSelectedVoiceId(voiceId);
      setFallbackNotice(null);
      savedBrowserFallbackCheckedRef.current = true;
    },
    [stopPreview]
  );

  const selectGeminiVoice = useCallback(
    (voiceId: INTERLOCUTOR_VOICE) => {
      stopPreview();
      setVoiceProviderState('gemini');
      setSelectedVoiceId(voiceId);
      setFallbackNotice(null);
      applyGeminiVoiceToAgent(voiceId);
    },
    [stopPreview, applyGeminiVoiceToAgent]
  );

  const setSpeechRate = useCallback((rate: number) => {
    setSpeechRateState(clampSpeechParam(rate, DEFAULT_SPEECH_RATE));
  }, []);

  const setSpeechPitch = useCallback((pitch: number) => {
    setSpeechPitchState(clampSpeechParam(pitch, DEFAULT_SPEECH_PITCH));
  }, []);

  const applyStylePreset = useCallback(
    (rate: number, pitch: number, switchToBrowser = false) => {
      setSpeechRateState(clampSpeechParam(rate, DEFAULT_SPEECH_RATE));
      setSpeechPitchState(clampSpeechParam(pitch, DEFAULT_SPEECH_PITCH));
      if (switchToBrowser && browserVoices.length > 0) {
        setVoiceProviderState('browser');
        const currentOk = browserVoices.some(v => v.id === selectedVoiceId);
        if (!currentOk) {
          const best = pickBestArabicBrowserVoice(browserVoices) || browserVoices[0];
          if (best) setSelectedVoiceId(best.id);
        }
      }
    },
    [browserVoices, selectedVoiceId]
  );

  const resetDefaults = useCallback(() => {
    stopPreview();
    setSpeechRateState(DEFAULT_SPEECH_RATE);
    setSpeechPitchState(DEFAULT_SPEECH_PITCH);
    setVoiceProviderState('gemini');
    setSelectedVoiceId(DEFAULT_GEMINI_VOICE);
    setFallbackNotice(null);
    applyGeminiVoiceToAgent(DEFAULT_GEMINI_VOICE);
  }, [stopPreview, applyGeminiVoiceToAgent]);

  const toggleStudio = useCallback(() => setStudioOpen(prev => !prev), []);
  const dismissFallbackNotice = useCallback(() => setFallbackNotice(null), []);

  // Ensure Gemini voice catalog stays referenced cleanly
  useEffect(() => {
    if (voiceProvider === 'gemini' && !GEMINI_VOICES.some(v => v.id === selectedVoiceId)) {
      setSelectedVoiceId(DEFAULT_GEMINI_VOICE);
    }
  }, [voiceProvider, selectedVoiceId]);

  return (
    <VoiceStudioContext.Provider
      value={{
        studioOpen,
        setStudioOpen,
        toggleStudio,
        voiceProvider,
        selectedVoiceId,
        selectedGeminiVoice,
        activeBrowserVoice,
        speechRate,
        speechPitch,
        browserSupported,
        browserVoices,
        arabicBrowserVoices,
        voicesLoaded,
        isIosSafari,
        shouldMuteLiveOutput,
        fallbackNotice,
        dismissFallbackNotice,
        previewState,
        setVoiceProvider,
        selectBrowserVoice,
        selectGeminiVoice,
        setSpeechRate,
        setSpeechPitch,
        applyStylePreset,
        refreshBrowserVoices,
        resetDefaults,
        previewVoice,
        stopPreview,
        speakAssistantReply,
        cancelAssistantSpeech,
      }}
    >
      {children}
    </VoiceStudioContext.Provider>
  );
}

export function useVoiceStudio(): VoiceStudioContextValue {
  const ctx = useContext(VoiceStudioContext);
  if (!ctx) {
    throw new Error('useVoiceStudio must be used within a VoiceStudioProvider');
  }
  return ctx;
}
