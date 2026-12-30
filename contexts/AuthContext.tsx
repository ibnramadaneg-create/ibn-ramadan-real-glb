/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth, googleProvider, testConnection } from '@/lib/firebase';
import {
  saveUserAddressPreference,
  syncUserProfile,
  type UserProfile,
} from '@/lib/conversations';
import type { AddressForm } from '@/lib/conversation-state';
import { useUser } from '@/lib/state';

export interface AuthContextValue {
  user: FirebaseUser | null;
  profile: UserProfile | null;
  authReady: boolean;
  signingIn: boolean;
  signInError: string | null;
  clearSignInError: () => void;
  authPromptOpen: boolean;
  setAuthPromptOpen: (open: boolean) => void;
  signInWithGoogle: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  requireAuth: (onAuthed?: () => void) => boolean;
  updateAddressPreference: (form: AddressForm) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function mapAuthErrorToArabic(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'تم إلغاء تسجيل الدخول. اضغط «المتابعة باستخدام Google» عند الاستعداد.';
  }
  if (code === 'auth/popup-blocked') {
    return 'حظر المتصفح نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى (على iPhone Safari: الإعدادات > Safari > إيقاف حظر النوافذ المنبثقة).';
  }
  if (code === 'auth/network-request-failed') {
    return 'تعذر الاتصال بخدمة تسجيل الدخول. تأكد من اتصالك بالإنترنت ثم حاول مرة أخرى.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'هذا النطاق غير مفعّل في إعدادات Firebase Authentication بعد.';
  }
  return 'تعذر إتمام تسجيل الدخول بحساب Google حالياً. يرجى المحاولة مرة أخرى.';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [authPromptOpen, setAuthPromptOpen] = useState(false);
  const pendingActionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    void testConnection();
    const unsubscribe = onAuthStateChanged(auth, async nextUser => {
      setUser(nextUser);
      if (nextUser) {
        useUser.getState().setName(nextUser.displayName || '');
        try {
          const synced = await syncUserProfile({
            uid: nextUser.uid,
            displayName: nextUser.displayName || '',
            email: nextUser.email || '',
            photoURL: nextUser.photoURL || '',
          });
          setProfile(synced);
        } catch (err) {
          console.error('[AuthContext] Failed to sync profile:', err);
          setProfile({
            uid: nextUser.uid,
            displayName: nextUser.displayName || 'مستخدم Google',
            email: nextUser.email || '',
            photoURL: nextUser.photoURL || '',
            addressForm: 'auto',
          });
        }
        setAuthPromptOpen(false);
        const pending = pendingActionRef.current;
        pendingActionRef.current = null;
        if (pending) {
          window.setTimeout(pending, 80);
        }
      } else {
        setProfile(null);
        useUser.getState().setName('');
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    setSigningIn(true);
    setSignInError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      return true;
    } catch (err) {
      setSignInError(mapAuthErrorToArabic(err));
      return false;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    pendingActionRef.current = null;
    await signOut(auth);
  }, []);

  const getIdToken = useCallback(async (forceRefresh = false): Promise<string | null> => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken(forceRefresh);
    } catch (err) {
      console.error('[AuthContext] Failed to retrieve ID token:', err);
      return null;
    }
  }, []);

  const requireAuth = useCallback(
    (onAuthed?: () => void): boolean => {
      if (auth.currentUser) {
        return true;
      }
      pendingActionRef.current = onAuthed || null;
      setSignInError(null);
      setAuthPromptOpen(true);
      return false;
    },
    []
  );

  const updateAddressPreference = useCallback(async (form: AddressForm) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setProfile(prev => (prev ? { ...prev, addressForm: form } : prev));
    await saveUserAddressPreference(uid, form);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        authReady,
        signingIn,
        signInError,
        clearSignInError: () => setSignInError(null),
        authPromptOpen,
        setAuthPromptOpen: (open: boolean) => {
          if (!open) pendingActionRef.current = null;
          setAuthPromptOpen(open);
        },
        signInWithGoogle,
        signOutUser,
        getIdToken,
        requireAuth,
        updateAddressPreference,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
