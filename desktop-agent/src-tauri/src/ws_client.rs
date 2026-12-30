use crate::security::{
    clear_pairing_config, save_config, sign_nonce_b64, DevicePermissions, KillSwitch,
    PersistedConfig,
};
use crate::tools::{execute_tool, is_tool_permitted, ToolReceipt};
use ed25519_dalek::SigningKey;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, Mutex};
use tokio_tungstenite::{connect_async, tungstenite::Message};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmRequestPayload {
    pub command_id: String,
    pub tool: String,
    pub summary_ar: String,
    pub args: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAuditItem {
    pub id: String,
    pub tool: String,
    pub status: String,
    pub message: String,
    pub timestamp: String,
}

#[derive(Clone)]
pub struct AgentRuntime {
    pub config: Arc<Mutex<PersistedConfig>>,
    pub signing_key: Arc<SigningKey>,
    pub kill_switch: KillSwitch,
    pub connected: Arc<Mutex<bool>>,
    pub last_status: Arc<Mutex<String>>,
    pub active_command: Arc<Mutex<Option<String>>>,
    pub audit_log: Arc<Mutex<Vec<LocalAuditItem>>>,
    pub pending_confirms: Arc<Mutex<HashMap<String, oneshot::Sender<bool>>>>,
    pub outbound_tx: Arc<Mutex<Option<tokio::sync::mpsc::UnboundedSender<String>>>>,
}

impl AgentRuntime {
    pub async fn push_audit(&self, app: &AppHandle, tool: &str, status: &str, message: &str) {
        let item = LocalAuditItem {
            id: chrono::Utc::now().timestamp_millis().to_string(),
            tool: tool.to_string(),
            status: status.to_string(),
            message: message.to_string(),
            timestamp: chrono::Local::now().format("%H:%M:%S").to_string(),
        };
        let mut log = self.audit_log.lock().await;
        log.insert(0, item.clone());
        if log.len() > 80 {
            log.truncate(80);
        }
        let _ = app.emit("audit-update", log.clone());
    }

    pub async fn emit_status(&self, app: &AppHandle, is_connected: bool, status_text: &str) {
        *self.connected.lock().await = is_connected;
        *self.last_status.lock().await = status_text.to_string();
        let _ = app.emit(
            "connection-status",
            json!({ "connected": is_connected, "status": status_text }),
        );
    }

    pub async fn send_kill_switch_state(&self, paused: bool) {
        self.kill_switch.set_paused(paused);
        {
            let mut cfg = self.config.lock().await;
            cfg.control_paused = paused;
            let _ = save_config(&cfg);
        }
        if let Some(tx) = self.outbound_tx.lock().await.as_ref() {
            let _ = tx.send(
                json!({
                    "type": "local_kill_switch",
                    "controlPaused": paused,
                })
                .to_string(),
            );
        }
        // Cancel any pending Tier 2 confirmation dialogs immediately
        if paused {
            let mut map = self.pending_confirms.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(false);
            }
        }
    }
}

fn to_ws_url(http_url: &str) -> Option<String> {
    let trimmed = http_url.trim().trim_end_matches('/');
    if let Some(rest) = trimmed.strip_prefix("https://") {
        Some(format!("wss://{rest}/api/agent-ws"))
    } else if let Some(rest) = trimmed.strip_prefix("http://localhost") {
        Some(format!("ws://localhost{rest}/api/agent-ws"))
    } else if let Some(rest) = trimmed.strip_prefix("http://127.0.0.1") {
        Some(format!("ws://127.0.0.1{rest}/api/agent-ws"))
    } else {
        None
    }
}

pub fn spawn_agent_ws_loop(app: AppHandle, rt: AgentRuntime) {
    tokio::spawn(async move {
        loop {
            let (server_url, device_id) = {
                let cfg = rt.config.lock().await;
                (cfg.server_url.clone(), cfg.device_id.clone())
            };

            let Some(dev_id) = device_id else {
                rt.emit_status(&app, false, "غير مرتبط بحساب بعد").await;
                tokio::time::sleep(Duration::from_secs(3)).await;
                continue;
            };

            let Some(ws_url) = to_ws_url(&server_url) else {
                rt.emit_status(&app, false, "رابط الخادم غير صالح (يجب استخدام https://)").await;
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };

            rt.emit_status(&app, false, "جارٍ الاتصال الآمن...").await;
            let connect_res = connect_async(&ws_url).await;
            let Ok((ws_stream, _)) = connect_res else {
                rt.emit_status(&app, false, "انقطع الاتصال — إعادة المحاولة").await;
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };

            let (mut write, mut read) = ws_stream.split();
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
            *rt.outbound_tx.lock().await = Some(tx.clone());

            // 1. Send agent_hello
            let hello = json!({ "type": "agent_hello", "deviceId": dev_id });
            if write.send(Message::Text(hello.to_string())).await.is_err() {
                *rt.outbound_tx.lock().await = None;
                tokio::time::sleep(Duration::from_secs(4)).await;
                continue;
            }

            // Heartbeat task
            let hb_tx = tx.clone();
            let hb_task = tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(25)).await;
                    if hb_tx.send(json!({ "type": "heartbeat" }).to_string()).is_err() {
                        break;
                    }
                }
            });

            // Writer task
            let writer_task = tokio::spawn(async move {
                while let Some(msg) = rx.recv().await {
                    if write.send(Message::Text(msg)).await.is_err() {
                        break;
                    }
                }
            });

            // Reader loop
            while let Some(Ok(frame)) = read.next().await {
                let Message::Text(text) = frame else { continue };
                let Ok(msg) = serde_json::from_str::<Value>(&text) else { continue };
                let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");

                match msg_type {
                    "challenge" => {
                        if let Some(nonce) = msg.get("nonce").and_then(|v| v.as_str()) {
                            match sign_nonce_b64(&rt.signing_key, nonce) {
                                Ok(sig) => {
                                    let _ = tx.send(
                                        json!({ "type": "challenge_response", "signatureB64": sig })
                                            .to_string(),
                                    );
                                }
                                Err(e) => {
                                    rt.emit_status(&app, false, &e).await;
                                    break;
                                }
                            }
                        }
                    }
                    "agent_authenticated" => {
                        {
                            let mut cfg = rt.config.lock().await;
                            if let Some(p) = msg.get("permissions") {
                                if let Ok(perms) = serde_json::from_value::<DevicePermissions>(p.clone()) {
                                    cfg.permissions = perms;
                                }
                            }
                            if let Some(f) = msg.get("allowedFolders") {
                                if let Ok(folders) = serde_json::from_value::<Vec<String>>(f.clone()) {
                                    if !folders.is_empty() {
                                        cfg.allowed_folders = folders;
                                    }
                                }
                            }
                            if let Some(paused) = msg.get("controlPaused").and_then(|v| v.as_bool()) {
                                cfg.control_paused = paused;
                                rt.kill_switch.set_paused(paused);
                            }
                            let _ = save_config(&cfg);
                            let _ = app.emit("config-update", cfg.clone());
                        }
                        rt.emit_status(&app, true, "متصل وجاهز").await;
                    }
                    "policy_update" => {
                        let mut cfg = rt.config.lock().await;
                        if let Some(p) = msg.get("permissions") {
                            if let Ok(perms) = serde_json::from_value::<DevicePermissions>(p.clone()) {
                                cfg.permissions = perms;
                            }
                        }
                        if let Some(f) = msg.get("allowedFolders") {
                            if let Ok(folders) = serde_json::from_value::<Vec<String>>(f.clone()) {
                                cfg.allowed_folders = folders;
                            }
                        }
                        if let Some(paused) = msg.get("controlPaused").and_then(|v| v.as_bool()) {
                            cfg.control_paused = paused;
                            rt.kill_switch.set_paused(paused);
                        }
                        let _ = save_config(&cfg);
                        let _ = app.emit("config-update", cfg.clone());
                    }
                    "device_revoked" => {
                        let mut cfg = rt.config.lock().await;
                        let _ = clear_pairing_config(&mut cfg);
                        let _ = app.emit("config-update", cfg.clone());
                        rt.push_audit(&app, "device.revoke", "cancelled", "تم فصل هذا الجهاز من الحساب.").await;
                        rt.emit_status(&app, false, "تم فصل الجهاز").await;
                        break;
                    }
                    "command" => {
                        let app_c = app.clone();
                        let rt_c = rt.clone();
                        let tx_c = tx.clone();
                        tokio::spawn(async move {
                            handle_incoming_command(app_c, rt_c, tx_c, msg).await;
                        });
                    }
                    _ => {}
                }
            }

            hb_task.abort();
            writer_task.abort();
            *rt.outbound_tx.lock().await = None;
            rt.emit_status(&app, false, "غير متصل — إعادة الاتصال تلقائياً").await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
}

async fn handle_incoming_command(
    app: AppHandle,
    rt: AgentRuntime,
    tx: tokio::sync::mpsc::UnboundedSender<String>,
    msg: Value,
) {
    let command_id = msg.get("commandId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let tool = msg.get("tool").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let requires_confirm = msg.get("requiresConfirmation").and_then(|v| v.as_bool()).unwrap_or(false);
    let args = msg.get("args").cloned().unwrap_or_else(|| json!({}));

    if command_id.is_empty() || tool.is_empty() {
        return;
    }

    if rt.kill_switch.is_paused() {
        send_receipt(
            &app,
            &rt,
            &tx,
            ToolReceipt {
                command_id,
                tool,
                status: "stopped".to_string(),
                message: "تم إيقاف التحكم الفوري على الجهاز.".to_string(),
                data: None,
            },
        )
        .await;
        return;
    }

    let (perms, allowed_folders) = {
        let cfg = rt.config.lock().await;
        (cfg.permissions.clone(), cfg.allowed_folders.clone())
    };

    if !is_tool_permitted(&tool, &perms) {
        send_receipt(
            &app,
            &rt,
            &tx,
            ToolReceipt::denied(&command_id, &tool, "تم رفض الأمر: هذه الصلاحية مغلقة محلياً على الجهاز."),
        )
        .await;
        return;
    }

    // Tier 2 explicit confirmation modal on the Windows Desktop Agent
    if requires_confirm {
        let summary_ar = describe_tool_ar(&tool, &args);
        let (resp_tx, resp_rx) = oneshot::channel::<bool>();
        rt.pending_confirms.lock().await.insert(command_id.clone(), resp_tx);
        let _ = app.emit(
            "confirm-request",
            ConfirmRequestPayload {
                command_id: command_id.clone(),
                tool: tool.clone(),
                summary_ar,
                args: args.clone(),
            },
        );
        let approved = tokio::time::timeout(Duration::from_secs(55), resp_rx)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or(false);
        rt.pending_confirms.lock().await.remove(&command_id);

        if !approved || rt.kill_switch.is_paused() {
            send_receipt(
                &app,
                &rt,
                &tx,
                ToolReceipt {
                    command_id,
                    tool,
                    status: "cancelled".to_string(),
                    message: "تم إلغاء العملية أو لم تتم الموافقة عليها على الجهاز.".to_string(),
                    data: None,
                },
            )
            .await;
            return;
        }
    }

    *rt.active_command.lock().await = Some(tool.clone());
    let _ = app.emit("active-command", json!({ "tool": tool }));

    let cmd_id_clone = command_id.clone();
    let tool_clone = tool.clone();
    let receipt = tokio::task::spawn_blocking(move || {
        execute_tool(&cmd_id_clone, &tool_clone, &args, &allowed_folders)
    })
    .await
    .unwrap_or_else(|_| ToolReceipt::error(&command_id, &tool, "حدث خطأ داخلي أثناء التنفيذ."));

    *rt.active_command.lock().await = None;
    let _ = app.emit("active-command", json!({ "tool": Value::Null }));

    send_receipt(&app, &rt, &tx, receipt).await;
}

async fn send_receipt(
    app: &AppHandle,
    rt: &AgentRuntime,
    tx: &tokio::sync::mpsc::UnboundedSender<String>,
    receipt: ToolReceipt,
) {
    rt.push_audit(app, &receipt.tool, &receipt.status, &receipt.message)
        .await;
    let payload = json!({
        "type": "command_result",
        "commandId": receipt.command_id,
        "status": receipt.status,
        "message": receipt.message,
        "data": receipt.data,
    });
    let _ = tx.send(payload.to_string());
}

fn describe_tool_ar(tool: &str, args: &Value) -> String {
    match tool {
        "app.close" => format!("إغلاق البرنامج: {}", args.get("appName").and_then(|v| v.as_str()).unwrap_or("")),
        "fs.delete" => format!("نقل إلى سلة المحذوفات: {}", args.get("path").and_then(|v| v.as_str()).unwrap_or("")),
        "fs.move" => format!("نقل ملف إلى: {}", args.get("targetPath").and_then(|v| v.as_str()).unwrap_or("")),
        "input.mouse" => "تنفيذ حركة أو نقرة ماوس على الشاشة".to_string(),
        "input.keyboard" => "كتابة نص أو اختصار بلوحة المفاتيح".to_string(),
        "comms.send" => format!("تحضير رسالة إلى: {}", args.get("recipient").and_then(|v| v.as_str()).unwrap_or("")),
        _ => format!("تنفيذ الإجراء الحساس: {tool}"),
    }
}
