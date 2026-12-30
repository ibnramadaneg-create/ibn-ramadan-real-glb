/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useState } from 'react';
import { useVoiceStudio } from '@/contexts/VoiceStudioContext';
import { useLiveAPIContext } from '@/contexts/LiveAPIContext';
import {
  GEMINI_VOICES,
  genderLabelAr,
  MAX_SPEECH_VALUE,
  MIN_SPEECH_VALUE,
  VOICE_SAMPLE_TEXT,
  VOICE_STYLE_PRESETS,
} from '@/lib/voice-studio';

type StudioTab = 'browser' | 'gemini';

/**
 * Non-blocking Voice Studio side panel (desktop) / bottom sheet (mobile).
 * Positioned to the side so the centered 3D character.glb remains fully visible.
 */
export default function VoiceStudioPanel() {
  const {
    studioOpen,
    setStudioOpen,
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
  } = useVoiceStudio();

  const { connected, endSession } = useLiveAPIContext();
  const [activeTab, setActiveTab] = useState<StudioTab>(voiceProvider);
  const [showAllBrowserLangs, setShowAllBrowserLangs] = useState(false);

  // Keep active tab aligned whenever studio opens
  useEffect(() => {
    if (studioOpen) {
      setActiveTab(voiceProvider);
    }
  }, [studioOpen, voiceProvider]);

  useEffect(() => {
    if (!studioOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        stopPreview();
        setStudioOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [studioOpen, setStudioOpen, stopPreview]);

  if (!studioOpen) return null;

  const displayedBrowserVoices = showAllBrowserLangs
    ? browserVoices
    : arabicBrowserVoices.length > 0
      ? arabicBrowserVoices
      : browserVoices;

  const isGeminiTab = activeTab === 'gemini';
  const currentActiveLabel =
    voiceProvider === 'gemini'
      ? `Gemini: ${selectedGeminiVoice}`
      : activeBrowserVoice
        ? `المتصفح: ${activeBrowserVoice.name}`
        : 'المتصفح (لم يُعثر على صوت عربي — Gemini Live فعّال)';

  return (
    <aside
      className="voice-studio-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="voice-studio-title"
      dir="rtl"
    >
      <div className="voice-studio-handle" aria-hidden="true" />

      <div className="voice-studio-header">
        <div className="voice-studio-heading">
          <span className="voice-studio-badge-icon" aria-hidden="true">
            <span className="material-symbols-outlined">graphic_eq</span>
          </span>
          <div>
            <h2 id="voice-studio-title" className="voice-studio-title">
              استوديو الأصوات
            </h2>
            <p className="voice-studio-subtitle">
              الصوت الفعّال: <strong dir="auto">{currentActiveLabel}</strong>
            </p>
          </div>
        </div>
        <button
          type="button"
          className="voice-studio-close"
          onClick={() => {
            stopPreview();
            setStudioOpen(false);
          }}
          aria-label="إغلاق استوديو الأصوات"
          title="إغلاق"
        >
          <span className="material-symbols-outlined">close</span>
        </button>
      </div>

      {/* Unified Sample Phrase Preview Card */}
      <div className="voice-sample-box">
        <div className="voice-sample-top">
          <span className="voice-sample-label">
            <span className="material-symbols-outlined" aria-hidden="true">
              format_quote
            </span>
            <span>عينة التجربة الموحّدة</span>
          </span>
          {(previewState.active || previewState.loading) && (
            <button
              type="button"
              className="voice-stop-preview-btn"
              onClick={stopPreview}
              aria-label="إيقاف تجربة الصوت"
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                stop_circle
              </span>
              <span>إيقاف التجربة</span>
            </button>
          )}
        </div>
        <p className="voice-sample-text">{VOICE_SAMPLE_TEXT}</p>
      </div>

      {fallbackNotice && (
        <div className="voice-studio-notice is-warn" role="status">
          <span className="material-symbols-outlined" aria-hidden="true">
            info
          </span>
          <span>{fallbackNotice}</span>
          <button
            type="button"
            className="voice-notice-dismiss"
            onClick={dismissFallbackNotice}
            aria-label="إغلاق التنبيه"
          >
            ×
          </button>
        </div>
      )}

      {previewState.error && (
        <div className="voice-studio-notice is-error" role="alert">
          <span className="material-symbols-outlined" aria-hidden="true">
            error_outline
          </span>
          <span>{previewState.error}</span>
        </div>
      )}

      {/* Provider Tabs */}
      <div className="voice-studio-tabs" role="tablist" aria-label="مصادر الأصوات">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'browser'}
          className={`voice-studio-tab${activeTab === 'browser' ? ' is-active' : ''}`}
          onClick={() => {
            stopPreview();
            setActiveTab('browser');
          }}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            record_voice_over
          </span>
          <span>أصوات المتصفح</span>
          <span className="voice-tab-count">{arabicBrowserVoices.length || browserVoices.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'gemini'}
          className={`voice-studio-tab${activeTab === 'gemini' ? ' is-active' : ''}`}
          onClick={() => {
            stopPreview();
            setActiveTab('gemini');
          }}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            auto_awesome
          </span>
          <span>أصوات Gemini</span>
          <span className="voice-tab-count">{GEMINI_VOICES.length}</span>
        </button>
      </div>

      {/* Scrollable Voice Library */}
      <div className="voice-studio-body">
        {activeTab === 'browser' ? (
          <>
            <div className="voice-found-bar" role="status" aria-live="polite">
              <span className="voice-found-text">
                عدد الأصوات المكتشفة: <strong>{browserVoices.length}</strong>
                {arabicBrowserVoices.length > 0 && (
                  <>
                    {' '}· عربي: <strong>{arabicBrowserVoices.length}</strong>
                  </>
                )}
                <span className="voice-found-en" dir="ltr">
                  {' '}(Voices found: {browserVoices.length})
                </span>
              </span>
              <button
                type="button"
                className="voice-refresh-btn"
                onClick={refreshBrowserVoices}
                title="إعادة تحميل الأصوات من المتصفح"
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  refresh
                </span>
                <span>تحديث</span>
              </button>
            </div>

            {!browserSupported ? (
              <div className="voice-empty-state">
                <span className="material-symbols-outlined" aria-hidden="true">
                  voice_over_off
                </span>
                <p>متصفحك لا يدعم واجهة Web Speech API. يمكنك استخدام تبويب أصوات Gemini.</p>
              </div>
            ) : !voicesLoaded && browserVoices.length === 0 ? (
              <div className="voice-empty-state">
                <span className="material-symbols-outlined" aria-hidden="true">
                  hourglass_top
                </span>
                <p>جاري قراءة الأصوات المتاحة فعلياً على جهازك...</p>
              </div>
            ) : browserVoices.length === 0 ? (
              <div className="voice-empty-state">
                <span className="material-symbols-outlined" aria-hidden="true">
                  volume_off
                </span>
                <p>
                  لم يعثر المتصفح على أي أصوات مثبتة حالياً (Voices found: 0). يمكنك الضغط على
                  «تحديث» أو استخدام أصوات Gemini المدمجة.
                </p>
                <button
                  type="button"
                  className="voice-switch-btn"
                  onClick={() => setActiveTab('gemini')}
                >
                  تصفح أصوات Gemini
                </button>
              </div>
            ) : (
              <>
                {arabicBrowserVoices.length === 0 && (
                  <div className="voice-studio-notice is-warn" role="status">
                    <span className="material-symbols-outlined" aria-hidden="true">
                      translate
                    </span>
                    <span>
                      لم يعثر المتصفح على أصوات عربية — تم عرض جميع الأصوات المتاحة على الجهاز
                      (Voices found: {browserVoices.length}). يستمر صوت Gemini Live تلقائياً أثناء
                      المحادثة لتجنّب الصمت.
                    </span>
                  </div>
                )}

                {isIosSafari && (
                  <div className="voice-studio-notice is-info">
                    <span className="material-symbols-outlined" aria-hidden="true">
                      phone_iphone
                    </span>
                    <span>
                      ملاحظة لـ iPhone Safari: قد يقيّد المتصفح التشغيل التلقائي لأصوات المتصفح أثناء
                      فتح الميكروفون؛ يُنصح بأصوات Gemini لأفضل تجربة محادثة حية.
                    </span>
                  </div>
                )}

                {shouldMuteLiveOutput && (
                  <div className="voice-studio-notice is-ok">
                    <span className="material-symbols-outlined" aria-hidden="true">
                      verified
                    </span>
                    <span>
                      مرتبط بالمحادثة: سيتم كتم صوت Gemini Live تلقائياً وتشغيل رد المساعد بهذا الصوت
                      لمنع تكرار الكلام.
                    </span>
                  </div>
                )}

                <ul className="voice-card-list" aria-label="أصوات المتصفح المتاحة على الجهاز">
                  {displayedBrowserVoices.map(voice => {
                    const isSelected =
                      voiceProvider === 'browser' && selectedVoiceId === voice.id;
                    const isPlaying =
                      previewState.active &&
                      previewState.provider === 'browser' &&
                      previewState.voiceId === voice.id;
                    const genderText = genderLabelAr(voice.gender);

                    return (
                      <li
                        key={voice.id}
                        className={`voice-card${isSelected ? ' is-selected' : ''}${isPlaying ? ' is-playing' : ''}`}
                      >
                        <button
                          type="button"
                          className="voice-card-select"
                          onClick={() => selectBrowserVoice(voice.id)}
                          aria-pressed={isSelected}
                        >
                          <div className="voice-card-top">
                            <span className="voice-card-name" dir="auto">
                              {voice.name}
                            </span>
                            {isSelected && (
                              <span className="voice-selected-chip">
                                <span className="material-symbols-outlined" aria-hidden="true">
                                  check_circle
                                </span>
                                <span>محدد</span>
                              </span>
                            )}
                          </div>
                          <div className="voice-card-meta">
                            <span className={`voice-meta-tag${voice.isArabic ? ' is-ar' : ''}`}>
                              {voice.localeLabel}
                            </span>
                            {genderText && <span className="voice-meta-tag">{genderText}</span>}
                            <span className="voice-meta-tag is-subtle">
                              {voice.localService ? 'محلي' : 'متصل'}
                            </span>
                          </div>
                        </button>

                        <div className="voice-card-actions">
                          <button
                            type="button"
                            className={`voice-preview-btn${isPlaying ? ' is-playing' : ''}`}
                            onClick={() =>
                              isPlaying
                                ? stopPreview()
                                : void previewVoice('browser', voice.id)
                            }
                            aria-label={isPlaying ? `إيقاف تجربة ${voice.name}` : `تجربة ${voice.name}`}
                          >
                            <span className="material-symbols-outlined" aria-hidden="true">
                              {isPlaying ? 'stop' : 'play_arrow'}
                            </span>
                            <span>{isPlaying ? 'إيقاف' : 'تجربة'}</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {arabicBrowserVoices.length > 0 &&
                  browserVoices.length > arabicBrowserVoices.length && (
                    <button
                      type="button"
                      className="voice-toggle-langs-btn"
                      onClick={() => setShowAllBrowserLangs(prev => !prev)}
                    >
                      {showAllBrowserLangs
                        ? 'عرض الأصوات العربية فقط'
                        : `عرض جميع أصوات الجهاز (${browserVoices.length})`}
                    </button>
                  )}
              </>
            )}
          </>
        ) : (
          <>
            <div className="voice-studio-notice is-ok">
              <span className="material-symbols-outlined" aria-hidden="true">
                bolt
              </span>
              <span>
                {connected
                  ? 'مرتبط مباشرةً بـ Gemini Live. تغيير الصوت سيُطبَّق عند بدء المحادثة القادمة.'
                  : 'مرتبط مباشرةً بـ Gemini Live: الصوت الذي تختاره سيُستخدم فعلياً في المحادثة الصوتية.'}
              </span>
              {connected && (
                <button
                  type="button"
                  className="voice-reconnect-hint"
                  onClick={() => endSession()}
                  title="إنهاء الجلسة الحالية لتطبيق الصوت الجديد"
                >
                  إنهاء للتطبيق
                </button>
              )}
            </div>

            <ul className="voice-card-list" aria-label="أصوات Gemini المدمجة">
              {GEMINI_VOICES.map(voice => {
                const isSelected =
                  voiceProvider === 'gemini' && selectedGeminiVoice === voice.id;
                const isLoading =
                  previewState.loading &&
                  previewState.provider === 'gemini' &&
                  previewState.voiceId === voice.id;
                const isPlaying =
                  previewState.active &&
                  previewState.provider === 'gemini' &&
                  previewState.voiceId === voice.id;

                return (
                  <li
                    key={voice.id}
                    className={`voice-card${isSelected ? ' is-selected' : ''}${isPlaying ? ' is-playing' : ''}`}
                  >
                    <button
                      type="button"
                      className="voice-card-select"
                      onClick={() => selectGeminiVoice(voice.id)}
                      aria-pressed={isSelected}
                    >
                      <div className="voice-card-top">
                        <span className="voice-card-name" dir="ltr">
                          {voice.name}
                        </span>
                        {voice.recommended && !isSelected && (
                          <span className="voice-recommended-chip">موصى به</span>
                        )}
                        {isSelected && (
                          <span className="voice-selected-chip">
                            <span className="material-symbols-outlined" aria-hidden="true">
                              check_circle
                            </span>
                            <span>محدد</span>
                          </span>
                        )}
                      </div>
                      <p className="voice-card-desc">{voice.tone}</p>
                      <div className="voice-card-meta">
                        <span className="voice-meta-tag is-ar">عربي طبيعي (Gemini Live)</span>
                        <span className="voice-meta-tag">{genderLabelAr(voice.gender)}</span>
                      </div>
                    </button>

                    <div className="voice-card-actions">
                      <button
                        type="button"
                        className={`voice-preview-btn${isPlaying ? ' is-playing' : ''}`}
                        onClick={() =>
                          isPlaying || isLoading
                            ? stopPreview()
                            : void previewVoice('gemini', voice.id)
                        }
                        disabled={previewState.loading && !isLoading}
                        aria-label={isPlaying ? `إيقاف تجربة ${voice.name}` : `تجربة ${voice.name}`}
                      >
                        <span className="material-symbols-outlined" aria-hidden="true">
                          {isLoading ? 'hourglass_top' : isPlaying ? 'stop' : 'play_arrow'}
                        </span>
                        <span>{isLoading ? 'تحميل...' : isPlaying ? 'إيقاف' : 'تجربة'}</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      {/* Ready-made Tone Presets + Rate & Pitch Controls Footer */}
      <div className="voice-studio-controls">
        <div className="voice-controls-header">
          <span className="voice-controls-title">أنماط صوت جاهزة وإعدادات النطق</span>
          <button
            type="button"
            className="voice-reset-btn"
            onClick={resetDefaults}
            title="إعادة الإعدادات الافتراضية"
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              restart_alt
            </span>
            <span>الافتراضي</span>
          </button>
        </div>

        <div className="voice-preset-grid" role="group" aria-label="أنماط صوت جاهزة">
          {VOICE_STYLE_PRESETS.map(preset => {
            const isActivePreset =
              Math.abs(speechRate - preset.rate) < 0.01 &&
              Math.abs(speechPitch - preset.pitch) < 0.01;
            return (
              <button
                key={preset.id}
                type="button"
                className={`voice-preset-btn${isActivePreset ? ' is-active' : ''}`}
                onClick={() => {
                  applyStylePreset(preset.rate, preset.pitch, isGeminiTab && browserVoices.length > 0);
                  if (isGeminiTab && browserVoices.length > 0) {
                    setActiveTab('browser');
                  }
                }}
                aria-pressed={isActivePreset}
                title={`السرعة ${preset.rate.toFixed(2)}× — النبرة ${preset.pitch.toFixed(2)}`}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  {preset.icon}
                </span>
                <span className="voice-preset-label">{preset.label}</span>
              </button>
            );
          })}
        </div>

        {isGeminiTab && (
          <p className="voice-controls-note">
            تُطبّق الأنماط الجاهزة والسرعة والنبرة (Rate / Pitch) على أصوات المتصفح (Web Speech
            API) فقط؛ واجهة Gemini Live الحالية لا تدعم تعديلهما.
          </p>
        )}

        <div className={`voice-slider-row${isGeminiTab ? ' is-disabled' : ''}`}>
          <div className="voice-slider-label-wrap">
            <label htmlFor="voice-rate-slider">السرعة (Rate)</label>
            <span className="voice-slider-val" dir="ltr">
              {speechRate.toFixed(2)}×
            </span>
          </div>
          <input
            id="voice-rate-slider"
            type="range"
            min={MIN_SPEECH_VALUE}
            max={MAX_SPEECH_VALUE}
            step={0.05}
            value={speechRate}
            disabled={isGeminiTab}
            onChange={ev => setSpeechRate(Number(ev.target.value))}
          />
        </div>

        <div className={`voice-slider-row${isGeminiTab ? ' is-disabled' : ''}`}>
          <div className="voice-slider-label-wrap">
            <label htmlFor="voice-pitch-slider">النبرة (Pitch)</label>
            <span className="voice-slider-val" dir="ltr">
              {speechPitch.toFixed(2)}
            </span>
          </div>
          <input
            id="voice-pitch-slider"
            type="range"
            min={MIN_SPEECH_VALUE}
            max={MAX_SPEECH_VALUE}
            step={0.05}
            value={speechPitch}
            disabled={isGeminiTab}
            onChange={ev => setSpeechPitch(Number(ev.target.value))}
          />
        </div>

        {voiceProvider !== activeTab && (
          <button
            type="button"
            className="voice-activate-provider-btn"
            onClick={() => setVoiceProvider(activeTab)}
          >
            {activeTab === 'gemini'
              ? `تفعيل أصوات Gemini (${selectedGeminiVoice})`
              : 'تفعيل أصوات المتصفح للمحادثة'}
          </button>
        )}
      </div>
    </aside>
  );
}
