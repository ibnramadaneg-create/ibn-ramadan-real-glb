/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import BrandLogo from '../brand/BrandLogo';

function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.1-1.6H12z"
      />
      <path
        fill="#4285F4"
        d="M21.1 12.2c0-.6-.1-1.1-.1-1.6H12v3.9h5.5c-.2 1.2-1 2.2-2.1 2.9l3.2 2.5c1.9-1.7 2.5-4.3 2.5-7.7z"
      />
      <path
        fill="#FBBC05"
        d="M6 12c0-.7.1-1.3.3-1.9L3.1 7.6C2.7 8.9 2.5 10.4 2.5 12s.2 3.1.6 4.4l3.2-2.5C6.1 13.3 6 12.7 6 12z"
      />
      <path
        fill="#34A853"
        d="M12 21.5c2.6 0 4.8-.9 6.4-2.3l-3.2-2.5c-.9.6-2 1-3.2 1-2.5 0-4.6-1.7-5.4-4L3.4 16.2C5 19.4 8.3 21.5 12 21.5z"
      />
    </svg>
  );
}

export default function GoogleSignInModal() {
  const {
    authPromptOpen,
    setAuthPromptOpen,
    signInWithGoogle,
    signingIn,
    signInError,
  } = useAuth();

  useEffect(() => {
    if (!authPromptOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !signingIn) setAuthPromptOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authPromptOpen, signingIn, setAuthPromptOpen]);

  if (!authPromptOpen) return null;

  return (
    <div
      className="auth-modal-backdrop"
      role="presentation"
      onClick={ev => {
        if (ev.target === ev.currentTarget && !signingIn) {
          setAuthPromptOpen(false);
        }
      }}
    >
      <div
        className="auth-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="google-signin-title"
        dir="rtl"
      >
        <button
          type="button"
          className="auth-modal-close"
          onClick={() => setAuthPromptOpen(false)}
          disabled={signingIn}
          aria-label="إغلاق نافذة تسجيل الدخول"
        >
          <span className="material-symbols-outlined">close</span>
        </button>

        <div className="auth-modal-logo">
          <BrandLogo size={58} />
        </div>

        <h2 id="google-signin-title" className="auth-modal-title">
          سجّل دخولك لبدء المحادثة
        </h2>

        <p className="auth-modal-desc">
          استخدم حساب Google الخاص بك لتشغيل «ابن رمضان AI» وحفظ سجل محادثاتك ومشاريعك
          بشكل خاص وآمن على جميع أجهزتك.
        </p>

        <div className="auth-modal-privacy">
          <span className="material-symbols-outlined" aria-hidden="true">
            lock
          </span>
          <span>محادثاتك خاصة بحسابك فقط ولا يمكن لأي مستخدم آخر الوصول إليها.</span>
        </div>

        {signInError && (
          <div className="auth-modal-error" role="alert">
            {signInError}
          </div>
        )}

        <button
          type="button"
          className="google-signin-btn"
          onClick={() => void signInWithGoogle()}
          disabled={signingIn}
        >
          <GoogleMark />
          <span>{signingIn ? 'جاري تسجيل الدخول...' : 'المتابعة باستخدام Google'}</span>
        </button>

        <button
          type="button"
          className="auth-modal-secondary-btn"
          onClick={() => setAuthPromptOpen(false)}
          disabled={signingIn}
        >
          تصفح الخدمات بدون تسجيل
        </button>
      </div>
    </div>
  );
}
