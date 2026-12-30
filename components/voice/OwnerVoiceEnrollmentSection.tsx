/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth, googleProvider } from '@/lib/firebase';
import { AudioRecorder, mapMediaErrorToArabic } from '@/lib/audio-recorder';
import { unlockAudioContextSync } from '@/lib/utils';

const MIN_SAMPLES = 3;
const MAX_SAMPLES = 5;
const MAX_RECORD_MS = 4500;
const MIN_RECORD_MS = 1900;

const SAMPLE_PROMPTS = [
  'أهلاً يا ابن رمضان، أنا صاحب المؤسسة وده تسجيل صوتي الأول.',
  'النهارده عندنا شغل مهم في الحملات وتطوير المواقع وخدمات العملاء.',
  'لما أكلمك بعد كده، عايزك تعرف صوتي وترحب بيا بشكل طبيعي.',
  'خلينا نراجع المهام ونرتب أولويات الشغل خطوة بخطوة.',
  'تمام، الصوت واضح والمايك شغال كويس ومستعدين نبدأ.',
];

interface VoiceprintStatus {
  enrolled: boolean;
  sampleCount: number;
  threshold: number;
  enrolledAt: string | null;
  updatedAt: string | null;
  storageMode: 'firestore' | 'memory' | 'none';
  ephemeralKey: boolean;
  modelReady: boolean;
  modelLoading: boolean;
  modelId: string;
  keyMismatch: boolean;
}

interface CapturedSample {
  id: string;
  base64: string;
  durationSec: number;
  rmsOk: boolean;
  peak: number;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

function formatArabicDate(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('ar-EG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function mapOwnerAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'تم إلغاء تسجيل الدخول.';
  }
  if (code === 'auth/popup-blocked') {
    return 'حظر المتصفح نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى.';
  }
  if (code === 'auth/network-request-failed') {
    return 'تعذر الاتصال بخدمة تسجيل الدخول. تحقق من الإنترنت ثم حاول مرة أخرى.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'هذا النطاق غير مفعّل في إعدادات Firebase Authentication بعد.';
  }
  return 'تعذر إتمام تسجيل الدخول بحساب Google حالياً.';
}

export default function OwnerVoiceEnrollmentSection() {
  const [user, setUser] = useState<FirebaseUser | null>(auth.currentUser);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, nextUser => {
      setUser(nextUser);
    });
    return unsub;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setSignInError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setSignInError(mapOwnerAuthError(err));
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    await signOut(auth);
  }, []);

  const getIdToken = useCallback(async (): Promise<string | null> => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }, []);

  const [status, setStatus] = useState<VoiceprintStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [consentChecked, setConsentChecked] = useState(false);
  const [samples, setSamples] = useState<CapturedSample[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);
  const [liveVolume, setLiveVolume] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [thresholdDraft, setThresholdDraft] = useState(0.78);
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showEnrollForm, setShowEnrollForm] = useState(false);

  const recorderRef = useRef<AudioRecorder | null>(null);
  const pcmChunksRef = useRef<Uint8Array[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);

  const clearRecordingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopActiveRecorder = useCallback(
    (discard: boolean) => {
      clearRecordingTimer();
      const rec = recorderRef.current;
      if (rec) {
        rec.removeAllListeners();
        rec.stop();
        recorderRef.current = null;
      }
      setRecording(false);
      setLiveVolume(0);

      if (discard) {
        pcmChunksRef.current = [];
        setRecordElapsedMs(0);
        return;
      }

      const merged = concatUint8Arrays(pcmChunksRef.current);
      pcmChunksRef.current = [];
      const sampleCount = Math.floor(merged.byteLength / 2);
      const durationSec = sampleCount / 16000;
      const elapsedSec = (performance.now() - startedAtRef.current) / 1000;
      const finalDuration = durationSec > 0 ? durationSec : elapsedSec;

      if (finalDuration < MIN_RECORD_MS / 1000 || sampleCount < 16000 * 1.6) {
        setErrorMsg('التسجيل قصير جداً. تحدّث لمدة ثانيتين إلى أربع ثوانٍ بشكل واضح.');
        setRecordElapsedMs(0);
        return;
      }

      // Lightweight client-side RMS / peak feedback before server validation
      const view = new DataView(merged.buffer, merged.byteOffset, sampleCount * 2);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < sampleCount; i++) {
        const s = view.getInt16(i * 2, true) / 32768;
        sumSq += s * s;
        const av = Math.abs(s);
        if (av > peak) peak = av;
      }
      const rms = Math.sqrt(sumSq / sampleCount);
      const rmsOk = rms >= 0.015 && peak >= 0.05;

      const b64 = uint8ToBase64(merged.subarray(0, sampleCount * 2));
      setSamples(prev => {
        if (prev.length >= MAX_SAMPLES) return prev;
        return [
          ...prev,
          {
            id: `smp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            base64: b64,
            durationSec: Math.round(finalDuration * 10) / 10,
            rmsOk,
            peak: Math.round(peak * 100) / 100,
          },
        ];
      });
      if (!rmsOk) {
        setErrorMsg('الصوت منخفض جداً في هذه العينة. احذفها واقترب من الميكروفون ثم أعد التسجيل.');
      }
      setRecordElapsedMs(0);
    },
    [clearRecordingTimer]
  );

  // Release mic if drawer closes / unmounts mid-recording
  useEffect(() => {
    return () => {
      stopActiveRecorder(true);
    };
  }, [stopActiveRecorder]);

  const fetchStatus = useCallback(async () => {
    if (!user) {
      setStatus(null);
      setAccessDenied(false);
      return;
    }
    setLoadingStatus(true);
    setErrorMsg(null);
    setAccessDenied(false);
    try {
      const token = await getIdToken();
      if (!token) {
        setErrorMsg('تعذر التحقق من جلسة الدخول. يرجى تسجيل الدخول مرة أخرى.');
        return;
      }
      const res = await fetch('/api/voiceprint/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403) {
        setAccessDenied(true);
        setStatus(null);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.error || 'تعذر قراءة حالة البصمة الصوتية.');
        return;
      }
      setStatus(data as VoiceprintStatus);
      setThresholdDraft(typeof data.threshold === 'number' ? data.threshold : 0.78);
      if (!data.enrolled) {
        setShowEnrollForm(true);
      }
    } catch {
      setErrorMsg('تعذر الاتصال بالخادم لقراءة حالة البصمة الصوتية.');
    } finally {
      setLoadingStatus(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const startRecordingSample = useCallback(async () => {
    if (!consentChecked || recording || samples.length >= MAX_SAMPLES) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    pcmChunksRef.current = [];

    try {
      // Unlock AudioContext & request mic permission synchronously inside tap gesture (iOS Safari)
      const sharedCtx = unlockAudioContextSync();
      const rec = new AudioRecorder(16000);
      recorderRef.current = rec;

      rec.on('data', (b64: string) => {
        try {
          pcmChunksRef.current.push(base64ToUint8(b64));
        } catch {}
      });
      rec.on('volume', (v: number) => {
        setLiveVolume(Math.min(1, v * 4.5));
      });
      rec.on('error', (err: any) => {
        setErrorMsg(err?.arabicMessage || 'تعذر التقاط الصوت من الميكروفون.');
        stopActiveRecorder(true);
      });

      await rec.acquireStream();
      await rec.start(sharedCtx);

      startedAtRef.current = performance.now();
      setRecording(true);
      setRecordElapsedMs(0);

      timerRef.current = window.setInterval(() => {
        const elapsed = performance.now() - startedAtRef.current;
        setRecordElapsedMs(elapsed);
        if (elapsed >= MAX_RECORD_MS) {
          stopActiveRecorder(false);
        }
      }, 100);
    } catch (err) {
      const mapped = mapMediaErrorToArabic(err);
      setErrorMsg(mapped.arabicMessage);
      stopActiveRecorder(true);
    }
  }, [consentChecked, recording, samples.length, stopActiveRecorder]);

  const handleRemoveSample = (id: string) => {
    setSamples(prev => prev.filter(s => s.id !== id));
    setErrorMsg(null);
  };

  const handleEnrollSubmit = async () => {
    if (!consentChecked) {
      setErrorMsg('يرجى تأكيد الموافقة على معالجة البصمة الصوتية أولاً.');
      return;
    }
    if (samples.length < MIN_SAMPLES) {
      setErrorMsg(`يرجى تسجيل ${MIN_SAMPLES} عينات صوتية على الأقل.`);
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const token = await getIdToken();
      if (!token) {
        setErrorMsg('انتهت جلسة الدخول. يرجى إعادة تسجيل الدخول.');
        return;
      }
      const res = await fetch('/api/voiceprint/enroll', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          consent: true,
          samples: samples.map(s => s.base64),
          threshold: thresholdDraft,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'تعذر تسجيل البصمة الصوتية. تأكد من جودة العينات ثم أعد المحاولة.');
        return;
      }
      // Clear local raw audio buffers immediately after server confirmation
      setSamples([]);
      setShowEnrollForm(false);
      setSuccessMsg(
        data.ephemeralKey
          ? 'تم تسجيل البصمة الصوتية بنجاح! تنبيه: أضف VOICEPRINT_ENCRYPTION_KEY في إعدادات الخادم حتى تبقى البصمة محفوظة بعد إعادة التشغيل.'
          : 'تم استخراج البصمة الصوتية وتشفيرها وحفظها بنجاح. لن تُحفظ أي تسجيلات صوتية خام.'
      );
      await fetchStatus();
    } catch {
      setErrorMsg('تعذر إرسال العينات إلى الخادم. تحقق من الاتصال وأعد المحاولة.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveThreshold = async () => {
    setSavingThreshold(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/voiceprint/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ threshold: thresholdDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'تعذر حفظ حساسية المطابقة.');
        return;
      }
      setSuccessMsg(`تم حفظ حساسية المطابقة عند ${data.threshold}.`);
      await fetchStatus();
    } catch {
      setErrorMsg('تعذر الاتصال بالخادم.');
    } finally {
      setSavingThreshold(false);
    }
  };

  const handleDeleteVoiceprint = async () => {
    setDeleting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/voiceprint', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorMsg(data.error || 'تعذر حذف البصمة الصوتية.');
        return;
      }
      setConfirmDelete(false);
      setSamples([]);
      setShowEnrollForm(true);
      setSuccessMsg('تم حذف البصمة الصوتية نهائياً من الخادم.');
      await fetchStatus();
    } catch {
      setErrorMsg('تعذر الاتصال بالخادم.');
    } finally {
      setDeleting(false);
    }
  };

  if (!user) {
    return (
      <div className="owner-vp-pane">
        <div className="owner-vp-card">
          <div className="owner-vp-head">
            <span className="material-symbols-outlined owner-vp-icon" aria-hidden="true">
              fingerprint
            </span>
            <div>
              <h3 className="owner-vp-title">التعرف على صوت صاحب المؤسسة</h3>
              <p className="owner-vp-sub">إعدادات خاصة بالمالك فقط</p>
            </div>
          </div>
          <p className="owner-vp-desc">
            يتيح هذا القسم لصاحب المؤسسة تسجيل بصمته الصوتية بشكل مشفّر حتى يرحّب به المساعد شخصياً مرة واحدة في بداية الجلسة.
          </p>
          <p className="owner-vp-note">
            <span className="material-symbols-outlined" aria-hidden="true">
              info
            </span>
            <span>
              المحادثة الصوتية للعملاء متاحة مباشرة دون أي تسجيل دخول. تسجيل الدخول هنا مخصص فقط لإدارة بصمة صوت المالك.
            </span>
          </p>
          {signInError && <div className="owner-vp-alert is-error">{signInError}</div>}
          <button
            type="button"
            className="owner-vp-primary-btn"
            onClick={() => void signInWithGoogle()}
            disabled={signingIn}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              login
            </span>
            <span>{signingIn ? 'جارٍ تسجيل الدخول...' : 'تسجيل دخول المالك (Google)'}</span>
          </button>
        </div>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div className="owner-vp-pane">
        <div className="owner-vp-card">
          <div className="owner-vp-head">
            <span className="material-symbols-outlined owner-vp-icon is-warn" aria-hidden="true">
              lock
            </span>
            <div>
              <h3 className="owner-vp-title">صلاحية مقصورة على المالك</h3>
              <p className="owner-vp-sub" dir="ltr">
                {user.email}
              </p>
            </div>
          </div>
          <p className="owner-vp-desc">
            هذا الحساب غير مصرح له بإدارة بصمة صوت صاحب المؤسسة. يمكنك تسجيل الخروج أو متابعة المحادثة كزائر عادي.
          </p>
          <button
            type="button"
            className="owner-vp-secondary-btn"
            onClick={() => void signOutUser()}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              logout
            </span>
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </div>
    );
  }

  const nextPrompt = SAMPLE_PROMPTS[samples.length] || SAMPLE_PROMPTS[0];

  return (
    <div className="owner-vp-pane">
      <div className="owner-vp-card">
        <div className="owner-vp-head">
          <span className="material-symbols-outlined owner-vp-icon" aria-hidden="true">
            verified_user
          </span>
          <div className="owner-vp-head-text">
            <h3 className="owner-vp-title">بصمة صوت المالك</h3>
            <p className="owner-vp-sub" dir="ltr">
              {user.email}
            </p>
          </div>
          <button
            type="button"
            className="owner-vp-signout-mini"
            onClick={() => void signOutUser()}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
          >
            <span className="material-symbols-outlined">logout</span>
          </button>
        </div>

        {loadingStatus ? (
          <p className="owner-vp-muted">جارٍ تحميل حالة البصمة الصوتية...</p>
        ) : status ? (
          <div className="owner-vp-status-grid">
            <div className="owner-vp-stat">
              <span className="owner-vp-stat-label">الحالة</span>
              <span className={`owner-vp-stat-val${status.enrolled ? ' is-on' : ''}`}>
                {status.enrolled ? 'مفعّلة' : 'غير مسجلة'}
              </span>
            </div>
            <div className="owner-vp-stat">
              <span className="owner-vp-stat-label">العينات</span>
              <span className="owner-vp-stat-val">{status.sampleCount || 0}</span>
            </div>
            <div className="owner-vp-stat">
              <span className="owner-vp-stat-label">الحفظ</span>
              <span className="owner-vp-stat-val">
                {status.storageMode === 'firestore'
                  ? 'Firestore مشفر'
                  : status.storageMode === 'memory'
                    ? 'ذاكرة مؤقتة مشفرة'
                    : '—'}
              </span>
            </div>
            <div className="owner-vp-stat">
              <span className="owner-vp-stat-label">آخر تحديث</span>
              <span className="owner-vp-stat-val">{formatArabicDate(status.updatedAt)}</span>
            </div>
          </div>
        ) : null}

        {status?.ephemeralKey && (
          <div className="owner-vp-alert is-warn">
            مفتاح التشفير الدائم غير مضبوط بعد (VOICEPRINT_ENCRYPTION_KEY). يُنصح بإضافته في إعدادات الخادم حتى لا تُفقد البصمة عند إعادة التشغيل.
          </div>
        )}
        {status?.keyMismatch && (
          <div className="owner-vp-alert is-error">
            تغيّر مفتاح التشفير على الخادم. يرجى حذف البصمة الحالية وإعادة تسجيلها من جديد.
          </div>
        )}
        {status?.storageMode === 'memory' && (
          <div className="owner-vp-alert is-warn">
            الحفظ حالياً في ذاكرة الخادم المؤقتة المشفرة (صلاحيات Firestore Admin غير مفعّلة في بيئة المعاينة).
          </div>
        )}

        {errorMsg && <div className="owner-vp-alert is-error">{errorMsg}</div>}
        {successMsg && <div className="owner-vp-alert is-ok">{successMsg}</div>}
      </div>

      {status?.enrolled && !showEnrollForm && (
        <div className="owner-vp-card">
          <div className="owner-vp-threshold-row">
            <label htmlFor="vp-threshold-range" className="owner-vp-label">
              <span>حساسية المطابقة (Threshold)</span>
              <strong dir="ltr">{thresholdDraft.toFixed(2)}</strong>
            </label>
            <input
              id="vp-threshold-range"
              type="range"
              min={0.65}
              max={0.95}
              step={0.01}
              value={thresholdDraft}
              onChange={e => setThresholdDraft(Number(e.target.value))}
            />
            <p className="owner-vp-hint">
              القيمة الأعلى أكثر صرامة وتقلل أي خطأ في التعرف (الموصى به: 0.78).
            </p>
            <button
              type="button"
              className="owner-vp-secondary-btn"
              onClick={() => void handleSaveThreshold()}
              disabled={savingThreshold || thresholdDraft === status.threshold}
            >
              {savingThreshold ? 'جارٍ الحفظ...' : 'حفظ الحساسية'}
            </button>
          </div>

          <div className="owner-vp-actions-row">
            <button
              type="button"
              className="owner-vp-primary-btn"
              onClick={() => {
                setShowEnrollForm(true);
                setConfirmDelete(false);
                setErrorMsg(null);
                setSuccessMsg(null);
              }}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                mic
              </span>
              <span>إعادة تسجيل البصمة</span>
            </button>
            {!confirmDelete ? (
              <button
                type="button"
                className="owner-vp-danger-btn"
                onClick={() => setConfirmDelete(true)}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  delete
                </span>
                <span>حذف البصمة</span>
              </button>
            ) : (
              <div className="owner-vp-confirm-box">
                <span>هل تريد حذف البصمة الصوتية نهائياً؟</span>
                <div className="owner-vp-confirm-actions">
                  <button
                    type="button"
                    className="owner-vp-danger-btn"
                    onClick={() => void handleDeleteVoiceprint()}
                    disabled={deleting}
                  >
                    {deleting ? 'جارٍ الحذف...' : 'نعم، احذف'}
                  </button>
                  <button
                    type="button"
                    className="owner-vp-secondary-btn"
                    onClick={() => setConfirmDelete(false)}
                    disabled={deleting}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showEnrollForm && (
        <div className="owner-vp-card">
          <h4 className="owner-vp-section-title">
            تسجيل {MIN_SAMPLES} إلى {MAX_SAMPLES} عينات صوتية
          </h4>

          <label className="owner-vp-consent">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={e => setConsentChecked(e.target.checked)}
              disabled={recording || submitting}
            />
            <span>
              أوافق على استخراج بصمة صوتية رقمية مشفّرة محلياً على الخادم لغرض الترحيب الشخصي فقط (دون حفظ أي تسجيلات خام، ولا تُستخدم البصمة كبديل لتسجيل الدخول أو الصلاحيات).
            </span>
          </label>

          {samples.length < MAX_SAMPLES && (
            <div className="owner-vp-prompt-box">
              <span className="owner-vp-prompt-tag">
                الجملة المقترحة ({samples.length + 1} / {MIN_SAMPLES} على الأقل)
              </span>
              <p className="owner-vp-prompt-text">«{nextPrompt}»</p>
            </div>
          )}

          {recording && (
            <div className="owner-vp-meter-wrap" aria-live="polite">
              <div className="owner-vp-meter-bar">
                <div
                  className="owner-vp-meter-fill"
                  style={{ width: `${Math.round(liveVolume * 100)}%` }}
                />
              </div>
              <span className="owner-vp-meter-time" dir="ltr">
                {(recordElapsedMs / 1000).toFixed(1)}s / {(MAX_RECORD_MS / 1000).toFixed(1)}s
              </span>
            </div>
          )}

          <div className="owner-vp-record-controls">
            {!recording ? (
              <button
                type="button"
                className="owner-vp-primary-btn"
                onClick={() => void startRecordingSample()}
                disabled={!consentChecked || submitting || samples.length >= MAX_SAMPLES}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  mic
                </span>
                <span>
                  {samples.length >= MAX_SAMPLES
                    ? 'اكتمل الحد الأقصى للعينات'
                    : `تسجيل العينة ${samples.length + 1}`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="owner-vp-stop-btn"
                onClick={() => stopActiveRecorder(false)}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  stop_circle
                </span>
                <span>إيقاف وحفظ العينة</span>
              </button>
            )}
          </div>

          {samples.length > 0 && (
            <ul className="owner-vp-samples-list" aria-label="العينات المسجلة">
              {samples.map((smp, idx) => (
                <li
                  key={smp.id}
                  className={`owner-vp-sample-item${smp.rmsOk ? '' : ' is-weak'}`}
                >
                  <div className="owner-vp-sample-info">
                    <span className="material-symbols-outlined" aria-hidden="true">
                      {smp.rmsOk ? 'check_circle' : 'warning'}
                    </span>
                    <span>
                      عينة {idx + 1} — {smp.durationSec} ثانية ({smp.rmsOk ? 'جودة جيدة' : 'صوت ضعيف'})
                    </span>
                  </div>
                  <button
                    type="button"
                    className="owner-vp-sample-del"
                    onClick={() => handleRemoveSample(smp.id)}
                    aria-label={`حذف العينة ${idx + 1}`}
                    disabled={submitting}
                  >
                    <span className="material-symbols-outlined">close</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="owner-vp-actions-row">
            <button
              type="button"
              className="owner-vp-primary-btn is-save"
              onClick={() => void handleEnrollSubmit()}
              disabled={submitting || recording || !consentChecked || samples.length < MIN_SAMPLES}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                shield_lock
              </span>
              <span>
                {submitting ? 'جارٍ استخراج البصمة وتشفيرها...' : 'اعتماد وحفظ البصمة'}
              </span>
            </button>
            {status?.enrolled && (
              <button
                type="button"
                className="owner-vp-secondary-btn"
                onClick={() => {
                  stopActiveRecorder(true);
                  setSamples([]);
                  setShowEnrollForm(false);
                }}
                disabled={submitting}
              >
                إلغاء
              </button>
            )}
          </div>
        </div>
      )}

      <p className="owner-vp-footnote">
        تتم المعالجة باستخدام نموذج تحقق من المتحدث محلياً داخل الخادم (WavLM X-Vector) بدون إرسال الصوت إلى أي جهة خارجية. ملاحظة: الحماية ضد تقليد أو إعادة تشغيل الصوت هي أفضل جهد برمجي، لذلك لا تُستخدم البصمة أبداً لتسجيل الدخول أو منح صلاحيات.
      </p>
    </div>
  );
}
