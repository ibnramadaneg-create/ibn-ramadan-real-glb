/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useState } from 'react';
import { useDevices } from '@/contexts/DevicesContext';
import {
  DEFAULT_DEVICE_PERMISSIONS,
  PERMISSION_LABELS_AR,
  type DevicePermissionKey,
  type DevicePermissions,
  type PublicDeviceSummary,
} from '@/lib/desktop-tools';

const PERM_KEYS = Object.keys(PERMISSION_LABELS_AR) as DevicePermissionKey[];

const STATUS_BADGE_AR: Record<string, { label: string; cls: string }> = {
  ok: { label: 'تم بنجاح', cls: 'is-ok' },
  denied: { label: 'مرفوض', cls: 'is-error' },
  stopped: { label: 'موقوف', cls: 'is-warn' },
  offline: { label: 'غير متصل', cls: 'is-muted' },
  timeout: { label: 'انتهت المهلة', cls: 'is-warn' },
  cancelled: { label: 'أُلغي', cls: 'is-muted' },
  confirmation_required: { label: 'ينتظر تأكيد', cls: 'is-warn' },
  error: { label: 'خطأ', cls: 'is-error' },
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ar-EG', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function MyDevicesPanel() {
  const {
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
    setActiveDeviceId,
    refreshDevices,
    refreshAudit,
    approvePairing,
    updateDevice,
    revokeDevice,
  } = useDevices();

  const [pairingCode, setPairingCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [foldersText, setFoldersText] = useState('');
  const [pairPerms, setPairPerms] = useState<DevicePermissions>({ ...DEFAULT_DEVICE_PERMISSIONS });
  const [showPairForm, setShowPairForm] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [editingDevice, setEditingDevice] = useState<PublicDeviceSummary | null>(null);
  const [editPerms, setEditPerms] = useState<DevicePermissions>({ ...DEFAULT_DEVICE_PERMISSIONS });
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  if (!user) {
    return (
      <div className="owner-vp-pane">
        <div className="owner-vp-card">
          <div className="owner-vp-head">
            <span className="material-symbols-outlined owner-vp-icon" aria-hidden="true">
              desktop_windows
            </span>
            <div>
              <h3 className="owner-vp-title">التحكم في أجهزة Windows</h3>
              <p className="owner-vp-sub">نظام مستقل متعدد المستخدمين</p>
            </div>
          </div>
          <p className="owner-vp-desc">
            ثبّت برنامج <strong>IBN RAMADAN Desktop Agent</strong> على أي جهاز Windows 10/11، ثم سجّل دخولك لربط جهازك والتحكم فيه صوتياً بأمان وصلاحيات كاملة تحت سيطرتك.
          </p>
          <p className="owner-vp-note">
            <span className="material-symbols-outlined" aria-hidden="true">
              shield
            </span>
            <span>
              المحادثة الصوتية للزوار تعمل مباشرة بدون تسجيل دخول. تسجيل الدخول هنا يحمي أجهزتك ويعزلها عن باقي المستخدمين تماماً.
            </span>
          </p>
          {authError && <div className="owner-vp-alert is-error">{authError}</div>}
          <button
            type="button"
            className="owner-vp-primary-btn"
            onClick={() => void signIn()}
            disabled={signingIn}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              login
            </span>
            <span>{signingIn ? 'جارٍ تسجيل الدخول...' : 'تسجيل الدخول لإدارة أجهزتي'}</span>
          </button>
        </div>
      </div>
    );
  }

  const handleApprovePair = async () => {
    setMsg(null);
    setPairingBusy(true);
    const allowedFolders = foldersText
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
    const res = await approvePairing({
      pairingCode,
      deviceName: deviceName.trim() || undefined,
      permissions: pairPerms,
      allowedFolders,
    });
    setPairingBusy(false);
    if (!res.ok) {
      setMsg({ kind: 'error', text: res.error || 'تعذر ربط الجهاز.' });
      return;
    }
    setPairingCode('');
    setDeviceName('');
    setFoldersText('');
    setShowPairForm(false);
    setMsg({ kind: 'ok', text: `تم ربط جهاز "${res.device?.deviceName || 'Windows PC'}" بنجاح.` });
  };

  const handleSaveEditPerms = async () => {
    if (!editingDevice) return;
    const res = await updateDevice(editingDevice.deviceId, { permissions: editPerms });
    if (!res.ok) {
      setMsg({ kind: 'error', text: res.error || 'تعذر حفظ الصلاحيات.' });
      return;
    }
    setEditingDevice(null);
    setMsg({ kind: 'ok', text: 'تم تحديث صلاحيات الجهاز فوراً.' });
  };

  return (
    <div className="owner-vp-pane">
      <div className="owner-vp-card">
        <div className="owner-vp-head">
          <span className="material-symbols-outlined owner-vp-icon" aria-hidden="true">
            devices
          </span>
          <div className="owner-vp-head-text">
            <h3 className="owner-vp-title">أجهزتي المرتبطة</h3>
            <p className="owner-vp-sub" dir="ltr">
              {user.email}
            </p>
          </div>
          <button
            type="button"
            className="owner-vp-signout-mini"
            onClick={() => {
              void refreshDevices();
              void refreshAudit();
            }}
            title="تحديث الحالة"
            aria-label="تحديث حالة الأجهزة"
          >
            <span className="material-symbols-outlined">refresh</span>
          </button>
          <button
            type="button"
            className="owner-vp-signout-mini"
            onClick={() => void signOutAccount()}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
          >
            <span className="material-symbols-outlined">logout</span>
          </button>
        </div>

        {storageMode === 'memory' && (
          <div className="owner-vp-alert is-warn">
            التخزين حالياً في ذاكرة الخادم المؤقتة (بانتظار تفعيل صلاحية Firestore Admin لحفظ الأجهزة بشكل دائم عبر عمليات إعادة التشغيل).
          </div>
        )}
        {msg && <div className={`owner-vp-alert ${msg.kind === 'ok' ? 'is-ok' : 'is-error'}`}>{msg.text}</div>}

        <button
          type="button"
          className="owner-vp-primary-btn"
          onClick={() => {
            setShowPairForm(v => !v);
            setMsg(null);
          }}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            {showPairForm ? 'close' : 'add_link'}
          </span>
          <span>{showPairForm ? 'إغلاق نموذج الربط' : 'ربط جهاز Windows جديد'}</span>
        </button>
      </div>

      {showPairForm && (
        <div className="owner-vp-card">
          <h4 className="owner-vp-section-title">الموافقة الصريحة وربط الجهاز</h4>
          <p className="owner-vp-hint">
            افتح برنامج <strong>IBN RAMADAN Desktop Agent</strong> على جهاز Windows وأدخل رمز الربط المكوّن من 8 خانات:
          </p>
          <input
            type="text"
            className="dev-input"
            dir="ltr"
            maxLength={9}
            placeholder="ABCD-2345"
            value={pairingCode}
            onChange={e => setPairingCode(e.target.value.toUpperCase())}
          />
          <input
            type="text"
            className="dev-input"
            placeholder="اسم الجهاز (اختياري، مثل: لابتوب العمل)"
            value={deviceName}
            onChange={e => setDeviceName(e.target.value)}
          />
          <textarea
            className="dev-input dev-textarea"
            dir="ltr"
            rows={2}
            placeholder="المجلدات المسموح بها (مسار بكل سطر، مثل C:\Users\Name\Documents)"
            value={foldersText}
            onChange={e => setFoldersText(e.target.value)}
          />
          <div className="dev-perm-list">
            {PERM_KEYS.map(key => {
              const info = PERMISSION_LABELS_AR[key];
              return (
                <label key={key} className="dev-perm-item">
                  <input
                    type="checkbox"
                    checked={pairPerms[key]}
                    onChange={e => setPairPerms(prev => ({ ...prev, [key]: e.target.checked }))}
                  />
                  <div>
                    <span className="dev-perm-title">
                      {info.title}
                      {info.sensitive && <em className="dev-perm-tag">حساس</em>}
                    </span>
                    <span className="dev-perm-desc">{info.desc}</span>
                  </div>
                </label>
              );
            })}
          </div>
          <button
            type="button"
            className="owner-vp-primary-btn is-save"
            onClick={() => void handleApprovePair()}
            disabled={pairingBusy || pairingCode.replace(/[^A-Za-z0-9]/g, '').length !== 8}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              verified_user
            </span>
            <span>{pairingBusy ? 'جارٍ التحقق والربط...' : 'موافقة وربط الجهاز'}</span>
          </button>
        </div>
      )}

      {loading && devices.length === 0 ? (
        <div className="owner-vp-card">
          <p className="owner-vp-muted">جارٍ تحميل الأجهزة...</p>
        </div>
      ) : devices.length === 0 ? (
        <div className="owner-vp-card">
          <p className="owner-vp-muted">لا توجد أجهزة Windows مرتبطة بحسابك حتى الآن.</p>
        </div>
      ) : (
        devices.map(dev => {
          const isSelected = activeDeviceId === dev.deviceId;
          const isEditing = editingDevice?.deviceId === dev.deviceId;
          return (
            <div key={dev.deviceId} className={`owner-vp-card dev-card${isSelected ? ' is-selected' : ''}`}>
              <div className="dev-card-top">
                <div className="dev-card-identity">
                  <span className={`dev-status-dot${dev.online ? ' is-online' : ''}`} aria-hidden="true" />
                  <div>
                    <strong className="dev-card-name">{dev.deviceName}</strong>
                    <span className="dev-card-meta">
                      {dev.osVersion} · {dev.online ? 'متصل الآن' : 'غير متصل'} · v{dev.agentVersion}
                    </span>
                  </div>
                </div>
                {dev.controlPaused && <span className="dev-paused-badge">متوقف</span>}
              </div>

              <div className="dev-card-btns">
                <button
                  type="button"
                  className={isSelected ? 'owner-vp-primary-btn is-save' : 'owner-vp-secondary-btn'}
                  onClick={() => setActiveDeviceId(isSelected ? null : dev.deviceId)}
                >
                  <span className="material-symbols-outlined" aria-hidden="true">
                    {isSelected ? 'check_circle' : 'radio_button_unchecked'}
                  </span>
                  <span>{isSelected ? 'نشط للمحادثة الصوتية' : 'اختيار للتحكم الصوتي'}</span>
                </button>

                <button
                  type="button"
                  className={dev.controlPaused ? 'owner-vp-secondary-btn' : 'owner-vp-stop-btn'}
                  onClick={() =>
                    void updateDevice(dev.deviceId, { controlPaused: !dev.controlPaused })
                  }
                >
                  <span className="material-symbols-outlined" aria-hidden="true">
                    {dev.controlPaused ? 'play_arrow' : 'pan_tool'}
                  </span>
                  <span>{dev.controlPaused ? 'استئناف التحكم' : 'إيقاف التحكم فوراً'}</span>
                </button>
              </div>

              <div className="dev-mini-actions">
                <button
                  type="button"
                  className="owner-vp-secondary-btn"
                  onClick={() => {
                    if (isEditing) {
                      setEditingDevice(null);
                    } else {
                      setEditingDevice(dev);
                      setEditPerms({ ...dev.permissions });
                    }
                  }}
                >
                  الصلاحيات
                </button>
                <button
                  type="button"
                  className="owner-vp-danger-btn"
                  onClick={() => setConfirmRevokeId(dev.deviceId)}
                >
                  فصل الجهاز
                </button>
              </div>

              {isEditing && (
                <div className="dev-edit-box">
                  <div className="dev-perm-list">
                    {PERM_KEYS.map(key => (
                      <label key={key} className="dev-perm-item">
                        <input
                          type="checkbox"
                          checked={editPerms[key]}
                          onChange={e =>
                            setEditPerms(prev => ({ ...prev, [key]: e.target.checked }))
                          }
                        />
                        <div>
                          <span className="dev-perm-title">{PERMISSION_LABELS_AR[key].title}</span>
                        </div>
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="owner-vp-primary-btn is-save"
                    onClick={() => void handleSaveEditPerms()}
                  >
                    حفظ الصلاحيات
                  </button>
                </div>
              )}

              {confirmRevokeId === dev.deviceId && (
                <div className="owner-vp-confirm-box">
                  <span>هل تريد فصل «{dev.deviceName}» وإلغاء جميع صلاحياته فوراً؟</span>
                  <div className="owner-vp-confirm-actions">
                    <button
                      type="button"
                      className="owner-vp-danger-btn"
                      onClick={() => {
                        setConfirmRevokeId(null);
                        void revokeDevice(dev.deviceId);
                      }}
                    >
                      نعم، افصل
                    </button>
                    <button
                      type="button"
                      className="owner-vp-secondary-btn"
                      onClick={() => setConfirmRevokeId(null)}
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}

      {auditLogs.length > 0 && (
        <div className="owner-vp-card">
          <h4 className="owner-vp-section-title">سجل العمليات الفعلي</h4>
          <ul className="dev-audit-list">
            {auditLogs.slice(0, 12).map(entry => {
              const badge = STATUS_BADGE_AR[entry.status] || { label: entry.status, cls: 'is-muted' };
              return (
                <li key={entry.id} className="dev-audit-item">
                  <div className="dev-audit-head">
                    <span className="dev-audit-tool" dir="ltr">
                      {entry.tool}
                    </span>
                    <span className={`dev-audit-badge ${badge.cls}`}>{badge.label}</span>
                  </div>
                  <p className="dev-audit-summary">{entry.summary}</p>
                  <span className="dev-audit-time">
                    {entry.deviceName} · {formatTime(entry.createdAt)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <p className="owner-vp-footnote">
        برنامج سطح المكتب (Tauri v2 + Rust) مرفق كمصدر مستقل في مجلد <code>desktop-agent/</code> مع ملف GitHub Actions لبناء مثبت Windows موقّع وتحديثات تلقائية.
      </p>
    </div>
  );
}
