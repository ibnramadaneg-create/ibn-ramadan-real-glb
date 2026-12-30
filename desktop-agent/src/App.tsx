import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

interface DevicePermissions {
  apps: boolean;
  web: boolean;
  filesRead: boolean;
  filesWrite: boolean;
  filesDelete: boolean;
  office: boolean;
  screenCapture: boolean;
  mouseKeyboard: boolean;
  comms: boolean;
}

interface PersistedConfig {
  serverUrl: string;
  deviceId: string | null;
  deviceName: string;
  permissions: DevicePermissions;
  allowedFolders: string[];
  controlPaused: boolean;
}

interface LocalAuditItem {
  id: string;
  tool: string;
  status: string;
  message: string;
  timestamp: string;
}

interface ConfirmRequest {
  commandId: string;
  tool: string;
  summaryAr: string;
  args: Record<string, unknown>;
}

const PERM_LABELS: Array<{ key: keyof DevicePermissions; label: string }> = [
  { key: "apps", label: "البرامج" },
  { key: "web", label: "الويب" },
  { key: "filesRead", label: "قراءة الملفات" },
  { key: "filesWrite", label: "إنشاء الملفات" },
  { key: "filesDelete", label: "حذف/نقل" },
  { key: "office", label: "Word/Excel" },
  { key: "screenCapture", label: "الشاشة" },
  { key: "mouseKeyboard", label: "الماوس/الكيبورد" },
  { key: "comms", label: "الرسائل" },
];

export default function App() {
  const [config, setConfig] = useState<PersistedConfig | null>(null);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState("جارٍ التشغيل...");
  const [activeCommand, setActiveCommand] = useState<string | null>(null);
  const [auditLog, setAuditLog] = useState<LocalAuditItem[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  const [serverUrl, setServerUrl] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingId, setPairingId] = useState<string | null>(null);
  const [claimSecret, setClaimSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<{
      config: PersistedConfig;
      connected: boolean;
      status: string;
      activeCommand: string | null;
      auditLog: LocalAuditItem[];
    }>("get_state").then((snap) => {
      setConfig(snap.config);
      setConnected(snap.connected);
      setStatus(snap.status);
      setActiveCommand(snap.activeCommand);
      setAuditLog(snap.auditLog);
      setServerUrl(snap.config.serverUrl);
      setDeviceName(snap.config.deviceName);
    });

    const unlistenPromises = [
      listen<{ connected: boolean; status: string }>("connection-status", (ev) => {
        setConnected(ev.payload.connected);
        setStatus(ev.payload.status);
      }),
      listen<PersistedConfig>("config-update", (ev) => {
        setConfig(ev.payload);
      }),
      listen<{ tool: string | null }>("active-command", (ev) => {
        setActiveCommand(ev.payload.tool);
      }),
      listen<LocalAuditItem[]>("audit-update", (ev) => {
        setAuditLog(ev.payload);
      }),
      listen<ConfirmRequest>("confirm-request", (ev) => {
        setConfirmReq(ev.payload);
      }),
    ];

    return () => {
      unlistenPromises.forEach((p) => p.then((fn) => fn()));
    };
  }, []);

  // Poll pairing approval while waiting for the user to approve on the website
  useEffect(() => {
    if (!pairingId || !claimSecret) return;
    const timer = setInterval(async () => {
      try {
        const st = await invoke<string>("poll_pairing", { pairingId, claimSecret });
        if (st === "approved") {
          setPairingCode(null);
          setPairingId(null);
          setClaimSecret(null);
        } else if (st === "expired" || st === "invalid") {
          setPairingCode(null);
          setPairingId(null);
          setClaimSecret(null);
          setError("انتهت صلاحية رمز الربط. أنشئ رمزاً جديداً.");
        }
      } catch {
        // Retry on next interval
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [pairingId, claimSecret]);

  async function handleStartPairing() {
    setError(null);
    setBusy(true);
    try {
      const res = await invoke<{
        pairingId: string;
        pairingCode: string;
        claimSecret: string;
      }>("start_pairing", { serverUrl, deviceName });
      setPairingId(res.pairingId);
      setPairingCode(res.pairingCode);
      setClaimSecret(res.claimSecret);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleKillSwitch(paused: boolean) {
    await invoke("set_kill_switch", { paused });
  }

  async function handleAddFolder() {
    if (!config) return;
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string" && !config.allowedFolders.includes(picked)) {
      await invoke("update_allowed_folders", {
        folders: [...config.allowedFolders, picked],
      });
    }
  }

  async function handleRemoveFolder(folder: string) {
    if (!config) return;
    await invoke("update_allowed_folders", {
      folders: config.allowedFolders.filter((f) => f !== folder),
    });
  }

  async function handleResolveConfirm(approved: boolean) {
    if (!confirmReq) return;
    await invoke("resolve_confirmation", {
      commandId: confirmReq.commandId,
      approved,
    });
    setConfirmReq(null);
  }

  const isPaired = Boolean(config?.deviceId);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <div className="brand-title">IBN RAMADAN Desktop Agent</div>
          <div className="brand-sub">برنامج التحكم الآمن لأجهزة Windows 10 / 11</div>
        </div>
        <div className="status-badge">
          <span
            className={`status-dot ${
              config?.controlPaused ? "paused" : connected ? "online" : ""
            }`}
          />
          <span>{config?.controlPaused ? "موقوف" : status}</span>
        </div>
      </header>

      {!isPaired ? (
        <section className="card">
          <div className="card-title">ربط هذا الجهاز بحسابك على IBN RAMADAN AI</div>
          {!pairingCode ? (
            <>
              <div>
                <label className="field-label">رابط موقع IBN RAMADAN AI</label>
                <input
                  className="text-input"
                  dir="ltr"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://your-site.run.app"
                />
              </div>
              <div>
                <label className="field-label">اسم الجهاز</label>
                <input
                  className="text-input"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="مثال: جهاز المكتب"
                />
              </div>
              <button
                className="btn btn-primary"
                onClick={handleStartPairing}
                disabled={busy || !serverUrl.trim()}
              >
                {busy ? "جارٍ إنشاء رمز الربط..." : "إنشاء رمز ربط لمرة واحدة"}
              </button>
              <p className="hint">
                لا يخزّن البرنامج أي كلمة مرور أو مفاتيح ذكاء اصطناعي. يتم التوثيق بمفتاح Ed25519
                محفوظ محلياً في Windows Credential Manager.
              </p>
            </>
          ) : (
            <>
              <p className="hint">
                افتح الموقع → القائمة الجانبية → <strong>أجهزتي</strong> → أدخل الرمز التالي
                ووافق على الصلاحيات:
              </p>
              <div className="pair-code-box">{pairingCode}</div>
              <p className="hint" style={{ textAlign: "center" }}>
                بانتظار موافقتك من المتصفح...
              </p>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setPairingCode(null);
                  setPairingId(null);
                  setClaimSecret(null);
                }}
              >
                إلغاء
              </button>
            </>
          )}
          {error && <div className="error-text">{error}</div>}
        </section>
      ) : (
        <>
          <section className="card">
            <div className="row-gap" style={{ alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <div className="card-title">{config?.deviceName}</div>
                <div className="hint">
                  {activeCommand ? `جارٍ تنفيذ: ${activeCommand}` : "اختصار الطوارئ: Ctrl + Shift + Esc"}
                </div>
              </div>
              <button
                className="btn btn-ghost"
                onClick={() => invoke("unpair_local")}
              >
                فصل محلي
              </button>
            </div>

            {config?.controlPaused ? (
              <button className="btn btn-ok" onClick={() => handleToggleKillSwitch(false)}>
                استئناف التحكم المصرّح به
              </button>
            ) : (
              <button className="btn btn-danger" onClick={() => handleToggleKillSwitch(true)}>
                إيقاف التحكم الفوري
              </button>
            )}
          </section>

          <section className="card">
            <div className="card-title">الصلاحيات المفعّلة لهذا الجهاز</div>
            <div className="perm-grid">
              {PERM_LABELS.map((item) => (
                <span
                  key={item.key}
                  className={`perm-chip ${config?.permissions[item.key] ? "on" : ""}`}
                >
                  {config?.permissions[item.key] ? "✓ " : "✕ "}
                  {item.label}
                </span>
              ))}
            </div>
            <p className="hint">يمكنك تعديل الصلاحيات في أي وقت من تبويب «أجهزتي» بالموقع.</p>
          </section>

          <section className="card">
            <div className="row-gap" style={{ alignItems: "center", justifyContent: "space-between" }}>
              <div className="card-title">المجلدات المصرّح بها</div>
              <button className="btn btn-ghost" onClick={handleAddFolder}>
                + إضافة مجلد
              </button>
            </div>
            {config?.allowedFolders.length === 0 ? (
              <p className="hint">لا توجد مجلدات مصرّح بها — لن يتم الوصول إلى أي ملف.</p>
            ) : (
              config?.allowedFolders.map((folder) => (
                <div className="folder-item" key={folder}>
                  <span>{folder}</span>
                  <button
                    className="btn btn-ghost"
                    style={{ padding: "2px 8px", fontSize: "10px" }}
                    onClick={() => handleRemoveFolder(folder)}
                  >
                    حذف
                  </button>
                </div>
              ))
            )}
          </section>
        </>
      )}

      <section className="card">
        <div className="card-title">سجل العمليات المحلي</div>
        {auditLog.length === 0 ? (
          <p className="hint">لا توجد عمليات مسجلة حتى الآن.</p>
        ) : (
          <div className="audit-list">
            {auditLog.map((entry) => (
              <div className={`audit-item ${entry.status}`} key={entry.id}>
                <div className="audit-meta">
                  <span>{entry.tool}</span>
                  <span>{entry.timestamp}</span>
                </div>
                <div>{entry.message}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {confirmReq && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div className="card-title" style={{ color: "#ffa502" }}>
              طلب تأكيد قبل تنفيذ أمر حساس
            </div>
            <div className="hint" style={{ color: "#fff", fontSize: "13px" }}>
              {confirmReq.summaryAr}
            </div>
            <div className="row-gap">
              <button
                className="btn btn-ok"
                style={{ flex: 1 }}
                onClick={() => handleResolveConfirm(true)}
              >
                موافق — نفّذ
              </button>
              <button
                className="btn btn-danger"
                style={{ flex: 1, padding: "10px" }}
                onClick={() => handleResolveConfirm(false)}
              >
                رفض وإلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
