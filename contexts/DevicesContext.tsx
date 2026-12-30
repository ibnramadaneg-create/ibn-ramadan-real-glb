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
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth, googleProvider } from '@/lib/firebase';
import {
  TOOL_BY_GEMINI_FN,
  type DesktopCommandReceipt,
  type DeviceAuditEntry,
  type DevicePermissions,
  type PublicDeviceSummary,
} from '@/lib/desktop-tools';

export interface DevicesContextValue {
  user: FirebaseUser | null;
  signingIn: boolean;
  authError: string | null;
  signIn: () => Promise<void>;
  signOutAccount: () => Promise<void>;
  devices: PublicDeviceSummary[];
  auditLogs: DeviceAuditEntry[];
  storageMode: 'firestore' | 'memory' | null;
  loading: boolean;
  activeDeviceId: string | null;
  activeDevice: PublicDeviceSummary | null;
  setActiveDeviceId: (id: string | null) => void;
  refreshDevices: () => Promise<void>;
  refreshAudit: () => Promise<void>;
  approvePairing: (params: {
    pairingCode: string;
    deviceName?: string;
    permissions: DevicePermissions;
    allowedFolders: string[];
  }) => Promise<{ ok: boolean; error?: string; device?: PublicDeviceSummary }>;
  updateDevice: (
    deviceId: string,
    patch: {
      permissions?: DevicePermissions;
      allowedFolders?: string[];
      controlPaused?: boolean;
      deviceName?: string;
    }
  ) => Promise<{ ok: boolean; error?: string }>;
  revokeDevice: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  executeGeminiTool: (
    geminiFnName: string,
    args: Record<string, unknown>
  ) => Promise<DesktopCommandReceipt>;
}

const DevicesContext = createContext<DevicesContextValue | undefined>(undefined);

function mapAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'تم إلغاء تسجيل الدخول.';
  }
  if (code === 'auth/popup-blocked') {
    return 'حظر المتصفح نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'هذا النطاق غير مفعّل في إعدادات Firebase Authentication بعد.';
  }
  return 'تعذر تسجيل الدخول بحساب Google حالياً.';
}

export function DevicesProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<FirebaseUser | null>(auth.currentUser);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [devices, setDevices] = useState<PublicDeviceSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<DeviceAuditEntry[]>([]);
  const [storageMode, setStorageMode] = useState<'firestore' | 'memory' | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, nextUser => {
      setUser(nextUser);
      if (!nextUser) {
        setDevices([]);
        setAuditLogs([]);
        setActiveDeviceId(null);
        setStorageMode(null);
      }
    });
    return unsub;
  }, []);

  const getToken = useCallback(async (): Promise<string | null> => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    const token = await getToken();
    if (!token) return;
    setLoading(true);
    try {
      const res = await fetch('/api/devices', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data.devices) ? (data.devices as PublicDeviceSummary[]) : [];
      setDevices(list);
      if (data.storageMode === 'firestore' || data.storageMode === 'memory') {
        setStorageMode(data.storageMode);
      }
      setActiveDeviceId(prev => {
        if (prev && list.some(d => d.deviceId === prev)) return prev;
        const firstReady = list.find(d => d.online && !d.controlPaused);
        return firstReady ? firstReady.deviceId : null;
      });
    } catch {
      // Non-fatal; keep current UI state
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  const refreshAudit = useCallback(async () => {
    const token = await getToken();
    if (!token) return;
    try {
      const res = await fetch('/api/devices/audit', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await res.json();
      setAuditLogs(Array.isArray(data.entries) ? data.entries : []);
    } catch {}
  }, [getToken]);

  // Only fetch when a user is signed in (zero background calls for anonymous guests)
  useEffect(() => {
    if (!user) return;
    void refreshDevices();
    void refreshAudit();
  }, [user, refreshDevices, refreshAudit]);

  const signIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(mapAuthError(err));
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutAccount = useCallback(async () => {
    await signOut(auth);
  }, []);

  const approvePairing = useCallback(
    async (params: {
      pairingCode: string;
      deviceName?: string;
      permissions: DevicePermissions;
      allowedFolders: string[];
    }) => {
      const token = await getToken();
      if (!token) return { ok: false, error: 'يرجى تسجيل الدخول أولاً.' };
      try {
        const res = await fetch('/api/devices/pair/approve', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(params),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, error: data.error || 'تعذر ربط الجهاز.' };
        }
        await refreshDevices();
        await refreshAudit();
        if (data.device?.deviceId) {
          setActiveDeviceId(data.device.deviceId);
        }
        return { ok: true, device: data.device };
      } catch {
        return { ok: false, error: 'تعذر الاتصال بالخادم.' };
      }
    },
    [getToken, refreshDevices, refreshAudit]
  );

  const updateDevice = useCallback(
    async (
      deviceId: string,
      patch: {
        permissions?: DevicePermissions;
        allowedFolders?: string[];
        controlPaused?: boolean;
        deviceName?: string;
      }
    ) => {
      const token = await getToken();
      if (!token) return { ok: false, error: 'يرجى تسجيل الدخول أولاً.' };
      try {
        const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(patch),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data.error || 'تعذر حفظ التعديلات.' };
        await refreshDevices();
        await refreshAudit();
        return { ok: true };
      } catch {
        return { ok: false, error: 'تعذر الاتصال بالخادم.' };
      }
    },
    [getToken, refreshDevices, refreshAudit]
  );

  const revokeDevice = useCallback(
    async (deviceId: string) => {
      const token = await getToken();
      if (!token) return { ok: false, error: 'يرجى تسجيل الدخول أولاً.' };
      try {
        const res = await fetch(`/api/devices/${encodeURIComponent(deviceId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data.error || 'تعذر فصل الجهاز.' };
        if (activeDeviceId === deviceId) setActiveDeviceId(null);
        await refreshDevices();
        await refreshAudit();
        return { ok: true };
      } catch {
        return { ok: false, error: 'تعذر الاتصال بالخادم.' };
      }
    },
    [getToken, activeDeviceId, refreshDevices, refreshAudit]
  );

  const activeDevice = useMemo(
    () => devices.find(d => d.deviceId === activeDeviceId) || null,
    [devices, activeDeviceId]
  );

  const executeGeminiTool = useCallback(
    async (geminiFnName: string, args: Record<string, unknown>): Promise<DesktopCommandReceipt> => {
      const spec = TOOL_BY_GEMINI_FN.get(geminiFnName);
      const nowIso = new Date().toISOString();
      if (!spec) {
        return {
          commandId: 'invalid',
          tool: 'app.open',
          status: 'denied',
          message: 'أداة غير معترف بها أو غير مسموح بها.',
          executedAt: nowIso,
        };
      }
      if (!activeDeviceId) {
        return {
          commandId: 'no_device',
          tool: spec.name,
          status: 'offline',
          message: 'لم يتم اختيار جهاز Windows متصل للتحكم فيه من تبويب «أجهزتي».',
          executedAt: nowIso,
        };
      }
      const token = await getToken();
      if (!token) {
        return {
          commandId: 'no_auth',
          tool: spec.name,
          status: 'denied',
          message: 'يرجى تسجيل الدخول بحسابك أولاً للتحكم في أجهزتك.',
          executedAt: nowIso,
        };
      }
      try {
        const res = await fetch(`/api/devices/${encodeURIComponent(activeDeviceId)}/command`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            tool: spec.name,
            args: args || {},
          }),
        });
        const receipt = (await res.json()) as DesktopCommandReceipt;
        void refreshAudit();
        return receipt;
      } catch {
        return {
          commandId: 'net_err',
          tool: spec.name,
          status: 'error',
          message: 'تعذر الوصول إلى الخادم لتنفيذ الأمر على جهاز Windows.',
          executedAt: nowIso,
        };
      }
    },
    [activeDeviceId, getToken, refreshAudit]
  );

  return (
    <DevicesContext.Provider
      value={{
        user,
        signingIn,
        authError,
        signIn,
        signOutAccount,
        devices,
        auditLogs,
        storageMode,
        loading,
        activeDeviceId,
        activeDevice,
        setActiveDeviceId,
        refreshDevices,
        refreshAudit,
        approvePairing,
        updateDevice,
        revokeDevice,
        executeGeminiTool,
      }}
    >
      {children}
    </DevicesContext.Provider>
  );
}

export function useDevices(): DevicesContextValue {
  const ctx = useContext(DevicesContext);
  if (!ctx) {
    throw new Error('useDevices must be used within a DevicesProvider');
  }
  return ctx;
}
