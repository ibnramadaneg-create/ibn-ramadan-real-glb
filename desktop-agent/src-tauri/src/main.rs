#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod security;
mod tools;
mod ws_client;

use security::{
    clear_pairing_config, export_spki_pem, load_config, load_or_create_signing_key,
    os_version_string, save_config, DevicePermissions, KillSwitch, PersistedConfig,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tokio::sync::Mutex;
use ws_client::{spawn_agent_ws_loop, AgentRuntime, LocalAuditItem};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentStateSnapshot {
    config: PersistedConfig,
    connected: bool,
    status: String,
    active_command: Option<String>,
    audit_log: Vec<LocalAuditItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairInitResponse {
    pairing_id: String,
    pairing_code: String,
    claim_secret: String,
    expires_in_sec: u64,
}

#[tauri::command]
async fn get_state(state: State<'_, AgentRuntime>) -> Result<AgentStateSnapshot, String> {
    Ok(AgentStateSnapshot {
        config: state.config.lock().await.clone(),
        connected: *state.connected.lock().await,
        status: state.last_status.lock().await.clone(),
        active_command: state.active_command.lock().await.clone(),
        audit_log: state.audit_log.lock().await.clone(),
    })
}

#[tauri::command]
async fn start_pairing(
    state: State<'_, AgentRuntime>,
    server_url: String,
    device_name: String,
) -> Result<PairInitResponse, String> {
    let clean_url = server_url.trim().trim_end_matches('/').to_string();
    if !(clean_url.starts_with("https://")
        || clean_url.starts_with("http://localhost")
        || clean_url.starts_with("http://127.0.0.1"))
    {
        return Err("يجب إدخال رابط IBN RAMADAN AI يبدأ بـ https://".to_string());
    }

    let pub_pem = export_spki_pem(&state.signing_key);
    let client = reqwest::Client::new();
    let res = client
        .post(format!("{clean_url}/api/devices/pair/init"))
        .json(&json!({
            "deviceName": device_name.trim(),
            "osVersion": os_version_string(),
            "agentVersion": env!("CARGO_PKG_VERSION"),
            "publicKeyPem": pub_pem,
        }))
        .send()
        .await
        .map_err(|e| format!("تعذر الاتصال بالخادم: {e}"))?;

    let body: Value = res.json().await.map_err(|e| format!("رد غير صالح من الخادم: {e}"))?;
    if body.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        return Err(body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("فشل إنشاء رمز الربط.")
            .to_string());
    }

    {
        let mut cfg = state.config.lock().await;
        cfg.server_url = clean_url;
        cfg.device_name = device_name.trim().to_string();
        let _ = save_config(&cfg);
    }

    Ok(PairInitResponse {
        pairing_id: body["pairingId"].as_str().unwrap_or_default().to_string(),
        pairing_code: body["pairingCode"].as_str().unwrap_or_default().to_string(),
        claim_secret: body["claimSecret"].as_str().unwrap_or_default().to_string(),
        expires_in_sec: body["expiresInSec"].as_u64().unwrap_or(300),
    })
}

#[tauri::command]
async fn poll_pairing(
    app: AppHandle,
    state: State<'_, AgentRuntime>,
    pairing_id: String,
    claim_secret: String,
) -> Result<String, String> {
    let server_url = state.config.lock().await.server_url.clone();
    let client = reqwest::Client::new();
    let res = client
        .post(format!("{server_url}/api/devices/pair/poll"))
        .json(&json!({
            "pairingId": pairing_id,
            "claimSecret": claim_secret,
        }))
        .send()
        .await
        .map_err(|e| format!("خطأ في فحص حالة الربط: {e}"))?;

    let body: Value = res.json().await.map_err(|e| format!("رد غير صالح: {e}"))?;
    let status = body.get("status").and_then(|v| v.as_str()).unwrap_or("pending");

    if status == "approved" {
        let device_id = body.get("deviceId").and_then(|v| v.as_str()).unwrap_or_default().to_string();
        if !device_id.is_empty() {
            let mut cfg = state.config.lock().await;
            cfg.device_id = Some(device_id);
            if let Some(name) = body.get("deviceName").and_then(|v| v.as_str()) {
                cfg.device_name = name.to_string();
            }
            if let Some(p) = body.get("permissions") {
                if let Ok(perms) = serde_json::from_value::<DevicePermissions>(p.clone()) {
                    cfg.permissions = perms;
                }
            }
            cfg.control_paused = false;
            save_config(&cfg)?;
            let _ = app.emit("config-update", cfg.clone());
            state
                .push_audit(&app, "device.pair", "ok", "تم ربط الجهاز بنجاح بحساب IBN RAMADAN AI.")
                .await;
        }
    }

    Ok(status.to_string())
}

#[tauri::command]
async fn set_kill_switch(
    app: AppHandle,
    state: State<'_, AgentRuntime>,
    paused: bool,
) -> Result<(), String> {
    state.send_kill_switch_state(paused).await;
    let cfg = state.config.lock().await.clone();
    let _ = app.emit("config-update", cfg);
    state
        .push_audit(
            &app,
            "control.stop",
            if paused { "stopped" } else { "ok" },
            if paused {
                "تم إيقاف التحكم الفوري على هذا الجهاز."
            } else {
                "تم استئناف التحكم المصرّح به."
            },
        )
        .await;
    Ok(())
}

#[tauri::command]
async fn resolve_confirmation(
    state: State<'_, AgentRuntime>,
    command_id: String,
    approved: bool,
) -> Result<(), String> {
    if let Some(tx) = state.pending_confirms.lock().await.remove(&command_id) {
        let _ = tx.send(approved);
    }
    Ok(())
}

#[tauri::command]
async fn update_allowed_folders(
    app: AppHandle,
    state: State<'_, AgentRuntime>,
    folders: Vec<String>,
) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    cfg.allowed_folders = folders
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !security::contains_blocked_pattern(s))
        .collect();
    save_config(&cfg)?;
    let _ = app.emit("config-update", cfg.clone());
    Ok(())
}

#[tauri::command]
async fn unpair_local(app: AppHandle, state: State<'_, AgentRuntime>) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    clear_pairing_config(&mut cfg)?;
    let _ = app.emit("config-update", cfg.clone());
    state
        .push_audit(&app, "device.unpair", "ok", "تم إلغاء ربط الجهاز محلياً.")
        .await;
    Ok(())
}

fn main() {
    let signing_key = load_or_create_signing_key().expect("Failed to initialize Ed25519 keypair");
    let cfg = load_config();
    let kill_switch = KillSwitch::new(cfg.control_paused);

    let runtime = AgentRuntime {
        config: Arc::new(Mutex::new(cfg)),
        signing_key: Arc::new(signing_key),
        kill_switch,
        connected: Arc::new(Mutex::new(false)),
        last_status: Arc::new(Mutex::new("جارٍ التهيئة...".to_string())),
        active_command: Arc::new(Mutex::new(None)),
        audit_log: Arc::new(Mutex::new(Vec::new())),
        pending_confirms: Arc::new(Mutex::new(HashMap::new())),
        outbound_tx: Arc::new(Mutex::new(None)),
    };

    let rt_setup = runtime.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(runtime)
        .setup(move |app| {
            let handle = app.handle().clone();

            // System Tray with quick Kill Switch
            let open_item = MenuItem::with_id(app, "open", "فتح IBN RAMADAN Agent", true, None::<&str>)?;
            let stop_item = MenuItem::with_id(app, "stop", "إيقاف التحكم الفوري", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "خروج", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &stop_item, &quit_item])?;

            let rt_tray = rt_setup.clone();
            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("IBN RAMADAN Desktop Agent")
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "stop" => {
                        let rt_c = rt_tray.clone();
                        let h = app.clone();
                        tauri::async_runtime::spawn(async move {
                            rt_c.send_kill_switch_state(true).await;
                            let _ = h.emit("config-update", rt_c.config.lock().await.clone());
                            rt_c.push_audit(&h, "control.stop", "stopped", "تم الإيقاف الفوري من أيقونة النظام.").await;
                        });
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left, ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            // Global Emergency Kill Switch Hotkey: Ctrl+Shift+Escape
            let rt_hk = rt_setup.clone();
            let h_hk = handle.clone();
            let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Escape);
            let _ = app.global_shortcut().on_shortcut(hotkey, move |_app, _sc, ev| {
                if ev.state() == ShortcutState::Pressed {
                    let rt_c = rt_hk.clone();
                    let h = h_hk.clone();
                    tauri::async_runtime::spawn(async move {
                        rt_c.send_kill_switch_state(true).await;
                        let _ = h.emit("config-update", rt_c.config.lock().await.clone());
                        rt_c.push_audit(&h, "control.stop", "stopped", "تم الإيقاف الفوري عبر Ctrl+Shift+Esc.").await;
                    });
                }
            });

            // Start outbound WSS relay loop
            spawn_agent_ws_loop(handle, rt_setup);
            Ok(())
        })
        // Closing window hides to system tray so the agent keeps running without a browser
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            start_pairing,
            poll_pairing,
            set_kill_switch,
            resolve_confirmation,
            update_allowed_folders,
            unpair_local,
        ])
        .run(tauri::generate_context!())
        .expect("error while running IBN RAMADAN Desktop Agent");
}
