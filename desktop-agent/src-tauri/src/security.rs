use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use ed25519_dalek::{Signature, Signer, SigningKey};
use keyring::Entry;
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const KEYRING_SERVICE: &str = "ai.ibnramadan.desktopagent";
const KEYRING_KEY_ENTRY: &str = "ed25519_signing_key_b64";
const KEYRING_CONFIG_ENTRY: &str = "device_config_json";

/// RFC 8410 ASN.1 DER prefix for an Ed25519 SubjectPublicKeyInfo (12 bytes + 32-byte raw key).
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePermissions {
    pub apps: bool,
    pub web: bool,
    pub files_read: bool,
    pub files_write: bool,
    pub files_delete: bool,
    pub office: bool,
    pub screen_capture: bool,
    pub mouse_keyboard: bool,
    pub comms: bool,
}

impl Default for DevicePermissions {
    fn default() -> Self {
        Self {
            apps: true,
            web: true,
            files_read: true,
            files_write: true,
            files_delete: false,
            office: true,
            screen_capture: false,
            mouse_keyboard: false,
            comms: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedConfig {
    pub server_url: String,
    pub device_id: Option<String>,
    pub device_name: String,
    pub permissions: DevicePermissions,
    pub allowed_folders: Vec<String>,
    pub control_paused: bool,
}

impl Default for PersistedConfig {
    fn default() -> Self {
        let mut default_folders = Vec::new();
        if let Some(docs) = dirs::document_dir() {
            default_folders.push(docs.join("IBN RAMADAN Workspace").to_string_lossy().to_string());
        }
        Self {
            server_url: "https://YOUR_IBN_RAMADAN_DOMAIN".to_string(),
            device_id: None,
            device_name: default_device_name(),
            permissions: DevicePermissions::default(),
            allowed_folders: default_folders,
            control_paused: false,
        }
    }
}

pub fn default_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Windows PC".to_string())
}

pub fn os_version_string() -> String {
    sysinfo::System::long_os_version().unwrap_or_else(|| "Windows 10/11".to_string())
}

/// Loads or creates the device's Ed25519 private key inside Windows Credential Manager (DPAPI).
pub fn load_or_create_signing_key() -> Result<SigningKey, String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_KEY_ENTRY)
        .map_err(|e| format!("Keyring init failed: {e}"))?;

    if let Ok(existing_b64) = entry.get_password() {
        if let Ok(bytes) = B64.decode(existing_b64.trim()) {
            if bytes.len() == 32 {
                let mut arr = [0u8; 32];
                arr.copy_from_slice(&bytes);
                return Ok(SigningKey::from_bytes(&arr));
            }
        }
    }

    let mut csprng = OsRng;
    let key = SigningKey::generate(&mut csprng);
    let encoded = B64.encode(key.to_bytes());
    entry
        .set_password(&encoded)
        .map_err(|e| format!("Failed to store Ed25519 key in Credential Manager: {e}"))?;
    Ok(key)
}

/// Exports the verifying key as standard RFC 8410 SPKI PEM accepted by Node crypto.createPublicKey.
pub fn export_spki_pem(signing_key: &SigningKey) -> String {
    let pub_bytes = signing_key.verifying_key().to_bytes();
    let mut der = Vec::with_capacity(44);
    der.extend_from_slice(&ED25519_SPKI_PREFIX);
    der.extend_from_slice(&pub_bytes);
    let b64 = B64.encode(&der);
    format!("-----BEGIN PUBLIC KEY-----\n{b64}\n-----END PUBLIC KEY-----\n")
}

/// Signs the server-issued base64 nonce bytes with the device Ed25519 key.
pub fn sign_nonce_b64(signing_key: &SigningKey, nonce_b64: &str) -> Result<String, String> {
    let raw = B64
        .decode(nonce_b64.trim())
        .map_err(|e| format!("Invalid challenge nonce: {e}"))?;
    let sig: Signature = signing_key.sign(&raw);
    Ok(B64.encode(sig.to_bytes()))
}

pub fn load_config() -> PersistedConfig {
    if let Ok(entry) = Entry::new(KEYRING_SERVICE, KEYRING_CONFIG_ENTRY) {
        if let Ok(raw) = entry.get_password() {
            if let Ok(cfg) = serde_json::from_str::<PersistedConfig>(&raw) {
                return cfg;
            }
        }
    }
    PersistedConfig::default()
}

pub fn save_config(cfg: &PersistedConfig) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_CONFIG_ENTRY)
        .map_err(|e| format!("Keyring init failed: {e}"))?;
    let json = serde_json::to_string(cfg).map_err(|e| format!("Serialize config failed: {e}"))?;
    entry
        .set_password(&json)
        .map_err(|e| format!("Save config failed: {e}"))
}

pub fn clear_pairing_config(cfg: &mut PersistedConfig) -> Result<(), String> {
    cfg.device_id = None;
    cfg.control_paused = false;
    save_config(cfg)
}

/// Shared atomic kill-switch guard.
#[derive(Clone)]
pub struct KillSwitch {
    paused: Arc<AtomicBool>,
}

impl KillSwitch {
    pub fn new(initial_paused: bool) -> Self {
        Self {
            paused: Arc::new(AtomicBool::new(initial_paused)),
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }
}

/// Hard-blocked Tier 3 patterns (never allowed on Windows regardless of permissions).
const BLOCKED_SUBSTRINGS: &[&str] = &[
    "powershell",
    "pwsh",
    "cmd.exe",
    "wscript",
    "cscript",
    "regedit",
    "reg.exe",
    "rundll32",
    "mshta",
    "certutil",
    "lsass",
    "\\windows\\system32",
    "\\windows\\syswow64",
    "\\appdata\\local\\google\\chrome\\user data",
    "\\appdata\\roaming\\mozilla\\firefox",
    "\\appdata\\local\\microsoft\\edge\\user data",
    "\\.ssh\\",
    "\\credentials\\",
];

pub fn contains_blocked_pattern(input: &str) -> bool {
    let lower = input.to_lowercase();
    let normalized = lower.replace('/', "\\");
    BLOCKED_SUBSTRINGS.iter().any(|pat| normalized.contains(pat))
}

pub fn is_safe_https_url(url: &str) -> bool {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://localhost")) {
        return false;
    }
    if trimmed.len() > 1024 || contains_blocked_pattern(trimmed) {
        return false;
    }
    true
}

/// Ensures any requested file path stays strictly inside one of the user's allowed folders
/// and never traverses into Windows system or browser credential directories.
pub fn resolve_allowed_path(
    raw_path: &str,
    allowed_folders: &[String],
    must_exist: bool,
) -> Result<PathBuf, String> {
    if raw_path.trim().is_empty() {
        return Err("المسار فارغ.".to_string());
    }
    if contains_blocked_pattern(raw_path) {
        return Err("تم حظر المسار أمنياً: لا يُسمح بالوصول إلى ملفات النظام أو المتصفح الحساسة.".to_string());
    }
    if allowed_folders.is_empty() {
        return Err("لم يتم تحديد مجلدات مصرّح بها بعد داخل البرنامج.".to_string());
    }

    let candidate_input = PathBuf::from(raw_path.trim());
    // Reject parent-dir traversal in relative paths
    if !candidate_input.is_absolute()
        && candidate_input
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("مسار غير آمن: غير مسموح باستخدام '..' للخروج من المجلد.".to_string());
    }

    let full_candidate = if candidate_input.is_absolute() {
        candidate_input
    } else {
        PathBuf::from(&allowed_folders[0]).join(candidate_input)
    };

    // Ensure target parent exists when creating files inside workspace
    if !must_exist && !full_candidate.exists() {
        if let Some(parent) = full_candidate.parent() {
            if !parent.exists() {
                // Only create missing parent if its raw normalized prefix belongs to an allowed root
                let p_norm = normalize_lexical(parent);
                let inside = allowed_folders
                    .iter()
                    .any(|root| p_norm.starts_with(normalize_lexical(Path::new(root))));
                if !inside {
                    return Err("المسار خارج المجلدات المصرّح بها.".to_string());
                }
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("تعذر إنشاء المجلد الأب: {e}"))?;
            }
        }
    }

    let canonical_target = if full_candidate.exists() {
        std::fs::canonicalize(&full_candidate)
            .map_err(|e| format!("تعذر التحقق من المسار: {e}"))?
    } else {
        let parent = full_candidate
            .parent()
            .ok_or_else(|| "مسار غير صالح.".to_string())?;
        let fname = full_candidate
            .file_name()
            .ok_or_else(|| "اسم الملف غير صالح.".to_string())?;
        let canon_parent = std::fs::canonicalize(parent)
            .map_err(|e| format!("المجلد الأب غير موجود: {e}"))?;
        canon_parent.join(fname)
    };

    let target_str = canonical_target.to_string_lossy();
    if contains_blocked_pattern(&target_str) {
        return Err("تم حظر المسار أمنياً بعد فحصه.".to_string());
    }

    let allowed = allowed_folders.iter().any(|root| {
        let root_path = Path::new(root);
        if let Ok(canon_root) = std::fs::canonicalize(root_path) {
            canonical_target.starts_with(canon_root)
        } else {
            normalize_lexical(&canonical_target).starts_with(normalize_lexical(root_path))
        }
    });

    if !allowed {
        return Err("المسار خارج المجلدات المصرّح بها على هذا الجهاز.".to_string());
    }

    Ok(canonical_target)
}

fn normalize_lexical(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    PathBuf::from(out.to_string_lossy().to_lowercase())
}
