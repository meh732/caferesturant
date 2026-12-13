#![allow(dead_code)]
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use serde::{Deserialize, Serialize};
use tauri::Manager;

#[cfg(feature = "server-edition")]
mod pg_store;

static ACTIVE_SERVER_PORT: AtomicU16 = AtomicU16::new(3000);
static LAST_FIREWALL_PORT: AtomicU16 = AtomicU16::new(0);
static LISTENING_PORTS: OnceLock<Mutex<HashSet<u16>>> = OnceLock::new();
static CACHED_MACHINE_ID: OnceLock<String> = OnceLock::new();
static CENTRAL_DB_LOCK: OnceLock<Mutex<serde_json::Value>> = OnceLock::new();
static GLOBAL_APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

const LICENSE_MASTER_SALT: &str = "ARKA_ENTERPRISE_OFFLINE_SECRET_2026_HARDWARE_LOCK_#POS_SALT!";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NetworkInfo {
    pub ip: String,
    pub all_ips: Vec<String>,
    pub port: u16,
    pub subnet_mask: String,
    pub default_gateway: String,
    pub dns_servers: Vec<String>,
    pub server_running: bool,
    pub url: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LicenseStatusInfo {
    #[serde(rename = "isActivated")]
    pub is_activated: bool,
    #[serde(rename = "machineId")]
    pub machine_id: String,
    #[serde(rename = "licenseKey")]
    pub license_key: Option<String>,
    #[serde(rename = "activatedAt")]
    pub activated_at: Option<String>,
}

// ============================================================================
// Pure Rust FIPS 180-4 SHA-256 & HMAC-SHA256 (100% compatible with keygen.html)
// ============================================================================
fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0x00);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }

        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut h_val = h[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h_val.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h_val = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(h_val);
    }

    let mut out = [0u8; 32];
    for (i, val) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&val.to_be_bytes());
    }
    out
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        k[..32].copy_from_slice(&hashed);
    } else {
        k[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0u8; 64];
    let mut opad = [0u8; 64];
    for i in 0..64 {
        ipad[i] = k[i] ^ 0x36;
        opad[i] = k[i] ^ 0x5c;
    }

    let mut inner = ipad.to_vec();
    inner.extend_from_slice(msg);
    let inner_hash = sha256(&inner);

    let mut outer = opad.to_vec();
    outer.extend_from_slice(&inner_hash);
    sha256(&outer)
}

fn bytes_to_upper_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02X}", b)).collect()
}

fn get_app_data_dir() -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data)
            .join("com.arka.restaurantpos")
            .join("data");
        if p.exists() || fs::create_dir_all(&p).is_ok() {
            return p;
        }
    }
    let cwd_data = PathBuf::from("data");
    let _ = fs::create_dir_all(&cwd_data);
    cwd_data
}

fn get_license_file_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    paths.push(get_app_data_dir().join("arka_server_license.json"));
    paths.push(PathBuf::from("data").join("arka_server_license.json"));
    paths.push(PathBuf::from("../data").join("arka_server_license.json"));
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        paths.push(
            PathBuf::from(&local_app_data)
                .join("com.arka.restaurantpos")
                .join("arka_server_license.json"),
        );
        paths.push(
            PathBuf::from(&local_app_data)
                .join("ArkaPOS")
                .join("arka_server_license.json"),
        );
    }
    if let Ok(app_data) = std::env::var("APPDATA") {
        paths.push(
            PathBuf::from(&app_data)
                .join("ArkaPOS")
                .join("arka_server_license.json"),
        );
    }
    if let Ok(prog_data) = std::env::var("PROGRAMDATA") {
        paths.push(
            PathBuf::from(&prog_data)
                .join("ArkaPOS")
                .join("arka_server_license.json"),
        );
    }
    paths
}

#[cfg(target_os = "windows")]
fn read_windows_registry_license() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let candidates = [
        "HKCU\\Software\\ArkaRestaurantPOS",
        "HKLM\\SOFTWARE\\ArkaRestaurantPOS",
    ];
    for reg_path in &candidates {
        if let Ok(output) = Command::new("reg")
            .args(&["query", reg_path, "/v", "LicenseKey"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if let Ok(text) = String::from_utf8(output.stdout) {
                for line in text.lines() {
                    let trimmed = line.trim();
                    if trimmed.starts_with("LicenseKey") {
                        if let Some(pos) = trimmed.rfind("REG_SZ") {
                            let key = trimmed[pos + 6..].trim().to_uppercase();
                            if !key.is_empty() {
                                return Some(key);
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn read_windows_registry_license() -> Option<String> {
    None
}


/// Ultra-fast, zero-PowerShell hardware fingerprint generator & cache
pub fn get_hardware_machine_id() -> String {
    if let Some(cached) = CACHED_MACHINE_ID.get() {
        return cached.clone();
    }

    let cache_file = get_app_data_dir().join("arka_machine_id.cache");
    if cache_file.exists() {
        if let Ok(cached_disk) = fs::read_to_string(&cache_file) {
            let clean = cached_disk.trim().to_string();
            if clean.starts_with("ARKA-SRV-") && clean.len() >= 23 {
                let _ = CACHED_MACHINE_ID.set(clean.clone());
                return clean;
            }
        }
    }

    // 2. Fast native hardware fingerprint without spawning heavy PowerShell/.NET processes
    let mut raw_tokens: Vec<String> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        // Native C binary `reg.exe` executes in ~2ms with zero CPU spike
        if let Ok(output) = Command::new("reg")
            .args(&[
                "query",
                "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
                "/v",
                "MachineGuid",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                if line.contains("MachineGuid") {
                    if let Some(guid) = line.split_whitespace().last() {
                        let clean_guid = guid.trim();
                        if clean_guid.len() > 6 {
                            raw_tokens.push(format!("MGUID:{}", clean_guid));
                        }
                    }
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(mid) = fs::read_to_string("/etc/machine-id") {
            let t = mid.trim();
            if !t.is_empty() {
                raw_tokens.push(format!("MID:{}", t));
            }
        }
    }

    if let Ok(host) = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")) {
        if !host.trim().is_empty() {
            raw_tokens.push(format!("HOST:{}", host.trim()));
        }
    }
    if let Ok(cpu) = std::env::var("PROCESSOR_IDENTIFIER") {
        if !cpu.trim().is_empty() {
            raw_tokens.push(format!("CPU:{}", cpu.trim()));
        }
    }

    if raw_tokens.is_empty() {
        raw_tokens.push("HOST:ARKA-POS-HOST".to_string());
    }

    let combined = raw_tokens.join("|");
    let digest = sha256(combined.as_bytes());
    let hex = bytes_to_upper_hex(&digest);

    let p1 = &hex[0..4];
    let p2 = &hex[4..8];
    let p3 = &hex[8..12];
    let p4 = &hex[12..16];

    let machine_id = format!("ARKA-SRV-{}-{}-{}-{}", p1, p2, p3, p4);
    let _ = fs::write(&cache_file, &machine_id);
    let _ = CACHED_MACHINE_ID.set(machine_id.clone());
    machine_id
}

pub fn compute_expected_activation_key(machine_id: &str) -> String {
    let clean_id = machine_id.trim().to_uppercase();
    let payload = format!("SERVER_LICENSE:{}", clean_id);
    let sig = hmac_sha256(LICENSE_MASTER_SALT.as_bytes(), payload.as_bytes());
    let hex = bytes_to_upper_hex(&sig);

    let k1 = &hex[0..4];
    let k2 = &hex[6..10];
    let k3 = &hex[12..16];
    let k4 = &hex[18..22];

    format!("ARKA-KEY-{}-{}-{}-{}", k1, k2, k3, k4)
}

pub fn verify_license_key(machine_id: &str, user_key: &str) -> bool {
    let clean_key = user_key.trim().to_uppercase();
    if clean_key.is_empty() {
        return false;
    }
    let expected = compute_expected_activation_key(machine_id);
    clean_key == expected
}

pub fn read_server_license_status() -> LicenseStatusInfo {
    let machine_id = get_hardware_machine_id();

    // 1. Check existing license files across directories
    for path in get_license_file_paths() {
        if path.exists() {
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                    let saved_key = json
                        .get("licenseKey")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if verify_license_key(&machine_id, saved_key) {
                        let activated_at = json
                            .get("activatedAt")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        return LicenseStatusInfo {
                            is_activated: true,
                            machine_id,
                            license_key: Some(saved_key.to_string()),
                            activated_at,
                        };
                    }
                }
            }
        }
    }

    // 2. Hardware Reinstallation Recovery: Check Windows Registry
    if let Some(reg_key) = read_windows_registry_license() {
        if verify_license_key(&machine_id, &reg_key) {
            // Recreate license file automatically on disk!
            let _ = save_server_license(&reg_key);
            return LicenseStatusInfo {
                is_activated: true,
                machine_id,
                license_key: Some(reg_key),
                activated_at: Some("restored_from_hardware_registry".to_string()),
            };
        }
    }

    LicenseStatusInfo {
        is_activated: false,
        machine_id,
        license_key: None,
        activated_at: None,
    }
}

pub fn save_server_license(license_key: &str) -> Result<LicenseStatusInfo, String> {
    let status = read_server_license_status();
    let machine_id = status.machine_id;
    let clean_key = license_key.trim().to_uppercase();

    if !verify_license_key(&machine_id, &clean_key) {
        return Err("کد فعال‌سازی وارد شده نامعتبر است یا مربوط به سخت‌افزار این سیستم نمی‌باشد.".to_string());
    }

    let now_ms = now_millis().to_string();
    let payload = serde_json::json!({
        "isActivated": true,
        "machineId": machine_id,
        "licenseKey": clean_key,
        "activatedAt": now_ms,
        "platform": std::env::consts::OS
    });

    let serialized = serde_json::to_string_pretty(&payload).unwrap_or_default();
    let mut saved_any = false;
    for path in get_license_file_paths() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&path, &serialized).is_ok() {
            saved_any = true;
        }
    }

    // Permanently store in Windows Registry so reinstallation on this machine never asks again
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("reg")
            .args(&[
                "add",
                "HKCU\\Software\\ArkaRestaurantPOS",
                "/v",
                "LicenseKey",
                "/t",
                "REG_SZ",
                "/d",
                &clean_key,
                "/f",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let _ = Command::new("reg")
            .args(&[
                "add",
                "HKCU\\Software\\ArkaRestaurantPOS",
                "/v",
                "MachineId",
                "/t",
                "REG_SZ",
                "/d",
                &machine_id,
                "/f",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let _ = Command::new("reg")
            .args(&[
                "add",
                "HKCU\\Software\\ArkaRestaurantPOS",
                "/v",
                "ActivatedAt",
                "/t",
                "REG_SZ",
                "/d",
                &now_ms,
                "/f",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }

    if !saved_any {
        return Err("خطا در ذخیره‌سازی فایل لایسنس روی دیسک.".to_string());
    }

    Ok(LicenseStatusInfo {
        is_activated: true,
        machine_id,
        license_key: Some(clean_key),
        activated_at: Some(now_ms),
    })
}


fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(1700000000000)
}

// ============================================================================
// Central Authoritative Database Engine (Shared by Windows Tauri & LAN Phones)
// ============================================================================
fn get_db_file_path() -> PathBuf {
    let candidates = [
        get_app_data_dir().join("arka_db.json"),
        PathBuf::from("data/arka_db.json"),
        PathBuf::from("../data/arka_db.json"),
    ];
    for c in &candidates {
        if c.exists() {
            return c.clone();
        }
    }
    get_app_data_dir().join("arka_db.json")
}

fn get_central_db_mutex() -> &'static Mutex<serde_json::Value> {
    CENTRAL_DB_LOCK.get_or_init(|| {
        let db_path = get_db_file_path();

        // In Server Edition, initialize PostgreSQL first & auto-migrate existing arka_db.json if PG is empty
        #[cfg(feature = "server-edition")]
        {
            if let Some(pg_state) = pg_store::init_and_load(&db_path) {
                return Mutex::new(pg_state);
            }
        }

        if db_path.exists() {
            if let Ok(raw) = fs::read_to_string(&db_path) {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if parsed.get("data").is_some() {
                        return Mutex::new(parsed);
                    }
                }
            }
        }
        Mutex::new(serde_json::json!({
            "version": 1,
            "lastUpdated": now_millis(),
            "data": {}
        }))
    })
}

fn persist_central_db_with_snapshot(state: &serde_json::Value, snapshot_type: Option<&str>) {
    #[cfg(feature = "server-edition")]
    {
        if pg_store::is_pg_active() && pg_store::save_state_to_pg(state, snapshot_type) {
            return;
        }
    }
    #[cfg(not(feature = "server-edition"))]
    {
        let _ = snapshot_type;
    }

    let db_path = get_db_file_path();
    if let Some(parent) = db_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(serialized) = serde_json::to_string(state) {
        let _ = fs::write(&db_path, serialized);
    }
}

fn persist_central_db(state: &serde_json::Value) {
    persist_central_db_with_snapshot(state, None);
}

fn parse_iso_or_epoch_ms(val: &serde_json::Value) -> i64 {
    match val {
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if i <= 0 {
                    return 0;
                }
                return if i < 100_000_000_000 { i * 1000 } else { i };
            }
            if let Some(f) = n.as_f64() {
                if f <= 0.0 || !f.is_finite() {
                    return 0;
                }
                let i = f as i64;
                return if i < 100_000_000_000 { i * 1000 } else { i };
            }
            0
        }
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return 0;
            }
            if let Ok(n) = trimmed.parse::<i64>() {
                if n <= 0 {
                    return 0;
                }
                return if n < 100_000_000_000 { n * 1000 } else { n };
            }
            // Parse YYYY-MM-DDTHH:MM:SS(.sss)?Z or +00:00 via Howard Hinnant civil-from-days formula
            let bytes = trimmed.as_bytes();
            if bytes.len() >= 19 && bytes[4] == b'-' && bytes[7] == b'-' {
                let year = trimmed[0..4].parse::<i64>().unwrap_or(0);
                let month = trimmed[5..7].parse::<i64>().unwrap_or(0);
                let day = trimmed[8..10].parse::<i64>().unwrap_or(0);
                let hour = trimmed[11..13].parse::<i64>().unwrap_or(0);
                let min = trimmed[14..16].parse::<i64>().unwrap_or(0);
                let sec = trimmed[17..19].parse::<i64>().unwrap_or(0);
                if (1970..=2200).contains(&year)
                    && (1..=12).contains(&month)
                    && (1..=31).contains(&day)
                    && (0..=23).contains(&hour)
                    && (0..=59).contains(&min)
                    && (0..=59).contains(&sec)
                {
                    let mut ms: i64 = 0;
                    if bytes.len() > 20 && bytes[19] == b'.' {
                        let rest = &trimmed[20..];
                        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).take(3).collect();
                        if !digits.is_empty() {
                            let padded = format!("{:0<3}", digits);
                            ms = padded.parse::<i64>().unwrap_or(0);
                        }
                    }
                    let y = if month <= 2 { year - 1 } else { year };
                    let era = y.div_euclid(400);
                    let yoe = y.rem_euclid(400);
                    let m_adj = if month > 2 { month - 3 } else { month + 9 };
                    let doy = (153 * m_adj + 2) / 5 + day - 1;
                    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
                    let days_since_epoch = era * 146097 + doe - 719468;
                    return (days_since_epoch * 86400 + hour * 3600 + min * 60 + sec) * 1000 + ms;
                }
            }
            0
        }
        _ => 0,
    }
}

fn extract_record_timestamp_ms(item: &serde_json::Value) -> i64 {
    if let Some(ts) = item.get("updatedAt") {
        let ms = parse_iso_or_epoch_ms(ts);
        if ms > 0 {
            return ms;
        }
    }
    if let Some(ts) = item.get("lastUpdated") {
        let ms = parse_iso_or_epoch_ms(ts);
        if ms > 0 {
            return ms;
        }
    }
    0
}

fn resolve_merge_key(table_name: &str, item: &serde_json::Value) -> Option<String> {
    if table_name == "warehouseStocks" {
        if let (Some(wh), Some(mat)) = (item.get("warehouseId"), item.get("materialId")) {
            let wh_str = wh.as_i64().map(|n| n.to_string()).unwrap_or_else(|| wh.to_string());
            let mat_str = mat.as_i64().map(|n| n.to_string()).unwrap_or_else(|| mat.to_string());
            return Some(format!("{}::{}", wh_str, mat_str));
        }
    }
    if let Some(id_val) = item.get("id").or_else(|| item.get("tempId")) {
        let key = match id_val {
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::String(s) => s.clone(),
            _ => id_val.to_string(),
        };
        return Some(key);
    }
    None
}

fn merge_central_db_payload(incoming_body: &serde_json::Value) -> (u64, u64) {
    let mutex = get_central_db_mutex();
    let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());

    if !guard.is_object() {
        *guard = serde_json::json!({
            "version": 1,
            "lastUpdated": now_millis(),
            "data": {}
        });
    }

    let replace_all = incoming_body
        .get("replaceAll")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let current_version = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
    let new_version = if replace_all {
        current_version + 100
    } else {
        current_version + 1
    };
    let now = now_millis();

    let incoming_data = incoming_body.get("data").unwrap_or(incoming_body);

    let deleted_ids_obj = incoming_body
        .get("deleted")
        .or_else(|| incoming_body.get("deletedIds"))
        .and_then(|v| v.as_object());

    if let Some(incoming_tables) = incoming_data.as_object() {
        if replace_all {
            let mut replaced_map = serde_json::Map::new();
            for (table_name, incoming_rows_val) in incoming_tables {
                if table_name == "version"
                    || table_name == "lastUpdated"
                    || table_name == "deletedIds"
                    || table_name == "deleted"
                    || table_name == "replaceAll"
                {
                    continue;
                }
                if incoming_rows_val.is_array() {
                    replaced_map.insert(table_name.clone(), incoming_rows_val.clone());
                }
            }
            guard["data"] = serde_json::Value::Object(replaced_map);
        } else {
            if guard.get("data").and_then(|d| d.as_object()).is_none() {
                guard["data"] = serde_json::json!({});
            }
            let server_data = guard.get_mut("data").unwrap().as_object_mut().unwrap();

            for (table_name, incoming_rows_val) in incoming_tables {
                if table_name == "version"
                    || table_name == "lastUpdated"
                    || table_name == "deletedIds"
                    || table_name == "deleted"
                {
                    continue;
                }
                if let Some(incoming_rows) = incoming_rows_val.as_array() {
                    if table_name == "settings" {
                        if !incoming_rows.is_empty() {
                            server_data.insert(
                                table_name.clone(),
                                serde_json::Value::Array(incoming_rows.clone()),
                            );
                        }
                        continue;
                    }

                let existing_rows = server_data
                    .entry(table_name.clone())
                    .or_insert_with(|| serde_json::Value::Array(Vec::new()));

                let mut merged_map: std::collections::BTreeMap<String, serde_json::Value> =
                    std::collections::BTreeMap::new();
                let mut unkeyed_rows: Vec<serde_json::Value> = Vec::new();

                if let Some(arr) = existing_rows.as_array() {
                    for item in arr {
                        if let Some(key) = resolve_merge_key(table_name, item) {
                            if let Some(prev) = merged_map.get(&key) {
                                let prev_ts = extract_record_timestamp_ms(prev);
                                let next_ts = extract_record_timestamp_ms(item);
                                if (prev_ts == 0 && next_ts == 0) || next_ts >= prev_ts {
                                    merged_map.insert(key, item.clone());
                                }
                            } else {
                                merged_map.insert(key, item.clone());
                            }
                        }
                    }
                }

                if let Some(del_map) = deleted_ids_obj {
                    if let Some(del_arr) = del_map.get(table_name).and_then(|v| v.as_array()) {
                        for del_id in del_arr {
                            let del_key = match del_id {
                                serde_json::Value::Number(n) => n.to_string(),
                                serde_json::Value::String(s) => s.clone(),
                                _ => del_id.to_string(),
                            };
                            merged_map.remove(&del_key);
                            if table_name == "warehouseStocks" {
                                merged_map.retain(|_, row| {
                                    let row_id = row.get("id").map(|id| match id {
                                        serde_json::Value::Number(n) => n.to_string(),
                                        serde_json::Value::String(s) => s.clone(),
                                        _ => id.to_string(),
                                    });
                                    row_id.as_deref() != Some(del_key.as_str())
                                });
                            }
                        }
                    }
                }

                for item in incoming_rows {
                    if let Some(key) = resolve_merge_key(table_name, item) {
                        if let Some(prev) = merged_map.get(&key) {
                            let prev_ts = extract_record_timestamp_ms(prev);
                            let next_ts = extract_record_timestamp_ms(item);
                            if (prev_ts == 0 && next_ts == 0) || next_ts >= prev_ts {
                                merged_map.insert(key, item.clone());
                            }
                        } else {
                            merged_map.insert(key, item.clone());
                        }
                    } else {
                        unkeyed_rows.push(item.clone());
                    }
                }

                let mut final_rows: Vec<serde_json::Value> = merged_map.into_values().collect();
                final_rows.extend(unkeyed_rows);
                server_data.insert(table_name.clone(), serde_json::Value::Array(final_rows));
                }
            }
        }
    }

    guard["version"] = serde_json::Value::Number(serde_json::Number::from(new_version));
    guard["lastUpdated"] = serde_json::Value::Number(serde_json::Number::from(now));

    let snapshot = guard.clone();
    drop(guard);
    // Persist to PostgreSQL (or JSON fallback) without holding the mutex lock
    let snap_label = if replace_all { Some("ui_restore_commit") } else { None };
    persist_central_db_with_snapshot(&snapshot, snap_label);
    (new_version, now)
}

fn is_valid_lan_ipv4(ip: &str) -> bool {
    let clean = ip.trim();
    if clean.is_empty() || clean == "127.0.0.1" || clean == "0.0.0.0" {
        return false;
    }
    if clean.starts_with("169.254.") {
        return false; // Filter APIPA
    }
    if clean.starts_with("192.168.56.") {
        return false; // Filter default VirtualBox host-only
    }
    let parts: Vec<&str> = clean.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    for p in parts {
        if p.parse::<u8>().is_err() {
            return false;
        }
    }
    true
}

fn get_lan_ips_and_gateway() -> (String, Vec<String>, String) {
    let mut detected_ips: Vec<String> = Vec::new();
    let mut best_gateway = String::new();
    let mut best_primary_ip = String::new();

    // 1. On Windows: Run `ipconfig` silently to find real adapter IPs & default gateways
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(output) = Command::new("ipconfig")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if let Ok(text) = String::from_utf8(output.stdout) {
                let mut current_ip = String::new();
                let mut current_gateway = String::new();

                for line in text.lines() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        if !current_ip.is_empty() {
                            if !current_gateway.is_empty() && best_primary_ip.is_empty() {
                                best_primary_ip = current_ip.clone();
                                best_gateway = current_gateway.clone();
                            }
                            if !detected_ips.contains(&current_ip) {
                                detected_ips.push(current_ip.clone());
                            }
                            current_ip.clear();
                            current_gateway.clear();
                        }
                        continue;
                    }

                    if trimmed.starts_with("IPv4") || trimmed.contains("IPv4 Address") {
                        if let Some(colon_pos) = trimmed.rfind(':') {
                            let candidate = trimmed[colon_pos + 1..].trim().replace("(Preferred)", "").trim().to_string();
                            if is_valid_lan_ipv4(&candidate) {
                                current_ip = candidate;
                            }
                        }
                    } else if trimmed.contains("Default Gateway") {
                        if let Some(colon_pos) = trimmed.rfind(':') {
                            let candidate = trimmed[colon_pos + 1..].trim().to_string();
                            if is_valid_lan_ipv4(&candidate) {
                                current_gateway = candidate;
                            }
                        }
                    }
                }

                if !current_ip.is_empty() {
                    if !current_gateway.is_empty() && best_primary_ip.is_empty() {
                        best_primary_ip = current_ip.clone();
                        best_gateway = current_gateway;
                    }
                    if !detected_ips.contains(&current_ip) {
                        detected_ips.push(current_ip);
                    }
                }
            }
        }
    }

    // 2. Pure UDP route probes across standard gateway candidates
    if best_primary_ip.is_empty() {
        let targets = ["192.168.1.1:80", "192.168.84.1:80", "192.168.0.1:80", "10.0.0.1:80", "8.8.8.8:80"];
        for target in &targets {
            if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
                if socket.connect(target).is_ok() {
                    if let Ok(addr) = socket.local_addr() {
                        let ip = addr.ip().to_string();
                        if is_valid_lan_ipv4(&ip) {
                            if best_primary_ip.is_empty() {
                                best_primary_ip = ip.clone();
                            }
                            if !detected_ips.contains(&ip) {
                                detected_ips.push(ip);
                            }
                        }
                    }
                }
            }
        }
    }

    if best_primary_ip.is_empty() {
        best_primary_ip = detected_ips.first().cloned().unwrap_or_else(|| "127.0.0.1".to_string());
    }

    if best_gateway.is_empty() && !best_primary_ip.is_empty() && best_primary_ip != "127.0.0.1" {
        if let Some(dot_idx) = best_primary_ip.rfind('.') {
            best_gateway = format!("{}.1", &best_primary_ip[..dot_idx]);
        }
    }

    if !detected_ips.contains(&best_primary_ip) && best_primary_ip != "127.0.0.1" {
        detected_ips.insert(0, best_primary_ip.clone());
    }
    if !detected_ips.contains(&"127.0.0.1".to_string()) {
        detected_ips.push("127.0.0.1".to_string());
    }

    (best_primary_ip, detected_ips, best_gateway)
}

fn build_network_info_fast() -> NetworkInfo {
    let (primary_ip, all_ips, default_gateway) = get_lan_ips_and_gateway();

    let dns_servers = if !default_gateway.is_empty() {
        vec![default_gateway.clone(), "8.8.8.8".to_string()]
    } else {
        vec!["8.8.8.8".to_string()]
    };

    let port = ACTIVE_SERVER_PORT.load(Ordering::Relaxed);

    NetworkInfo {
        ip: primary_ip.clone(),
        all_ips,
        port,
        subnet_mask: "255.255.255.0".to_string(),
        default_gateway,
        dns_servers,
        server_running: true,
        url: format!("http://{}:{}", primary_ip, port),
    }
}

#[tauri::command]
async fn get_app_edition() -> String {
    #[cfg(all(feature = "client-edition", not(feature = "server-edition")))]
    {
        return "client".to_string();
    }
    #[cfg(feature = "server-edition")]
    {
        return "server".to_string();
    }
    #[cfg(not(any(feature = "server-edition", feature = "client-edition")))]
    {
        "server".to_string()
    }
}

#[tauri::command]
async fn get_installer_config() -> serde_json::Value {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        #[cfg(all(feature = "client-edition", not(feature = "server-edition")))]
        let cfg_path = PathBuf::from(&local_app_data)
            .join("ArkaPOS-Client")
            .join("client-config.json");

        #[cfg(feature = "server-edition")]
        let cfg_path = PathBuf::from(&local_app_data)
            .join("ArkaPOS")
            .join("installer-config.json");

        #[cfg(not(any(feature = "server-edition", feature = "client-edition")))]
        let cfg_path = PathBuf::from(&local_app_data)
            .join("ArkaPOS")
            .join("installer-config.json");

        if cfg_path.exists() {
            if let Ok(raw) = fs::read_to_string(&cfg_path) {
                let clean = raw.trim_start_matches('\u{feff}').trim();
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(clean) {
                    return val;
                }
            }
        }
    }
    serde_json::json!({
        "edition": if cfg!(all(feature = "client-edition", not(feature = "server-edition"))) { "client" } else { "server" },
        "serverPort": ACTIVE_SERVER_PORT.load(Ordering::Relaxed)
    })
}

#[tauri::command]
async fn get_postgres_status() -> serde_json::Value {
    #[cfg(feature = "server-edition")]
    {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let snap = guard.clone();
        drop(guard);
        return pg_store::get_status_json(&snap);
    }
    #[cfg(not(feature = "server-edition"))]
    {
        serde_json::json!({
            "status": "ok",
            "engine": "client-remote",
            "connected": false
        })
    }
}

#[tauri::command]
async fn get_system_network_info() -> NetworkInfo {
    build_network_info_fast()
}

#[tauri::command]
async fn get_server_license_info() -> LicenseStatusInfo {
    read_server_license_status()
}

#[tauri::command]
async fn activate_server_license(license_key: String) -> Result<LicenseStatusInfo, String> {
    save_server_license(&license_key)
}

#[tauri::command]
async fn replace_central_db_direct(json_payload: String) -> Result<u64, String> {
    let parsed: serde_json::Value = serde_json::from_str(&json_payload)
        .map_err(|e| format!("Invalid backup JSON: {}", e))?;
    let wrapper = serde_json::json!({
        "replaceAll": true,
        "data": parsed.get("data").cloned().unwrap_or(parsed)
    });
    let (new_ver, _) = merge_central_db_payload(&wrapper);
    Ok(new_ver)
}

fn decode_base64_bytes(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    let val = |c: u8| -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("Invalid base64 char".to_string()),
        }
    };
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks(4) {
        let b0 = val(chunk[0])?;
        let b1 = val(chunk[1])?;
        let p2 = chunk[2] == b'=';
        let p3 = chunk[3] == b'=';
        let b2 = if p2 { 0 } else { val(chunk[2])? };
        let b3 = if p3 { 0 } else { val(chunk[3])? };
        out.push((b0 << 2) | (b1 >> 4));
        if !p2 {
            out.push(((b1 & 0x0f) << 4) | (b2 >> 2));
        }
        if !p3 {
            out.push(((b2 & 0x03) << 6) | b3);
        }
    }
    Ok(out)
}

#[tauri::command]
async fn save_local_backup_file(
    file_name: String,
    content: String,
    is_base64: Option<bool>,
) -> Result<String, String> {
    let clean_name = file_name
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
        .collect::<String>();
    let lower = clean_name.to_ascii_lowercase();
    let final_name = if lower.ends_with(".sql.gz")
        || lower.ends_with(".gz")
        || lower.ends_with(".sql")
        || lower.ends_with(".json")
    {
        clean_name
    } else {
        format!("{}.sql", clean_name)
    };

    let bytes_to_write: Vec<u8> = if is_base64.unwrap_or(false) {
        decode_base64_bytes(&content)?
    } else {
        content.into_bytes()
    };

    let mut saved_paths: Vec<String> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let desktop_path = PathBuf::from(&user_profile).join("Desktop").join(&final_name);
            if fs::write(&desktop_path, &bytes_to_write).is_ok() {
                saved_paths.push(desktop_path.to_string_lossy().to_string());
            }
            let downloads_path = PathBuf::from(&user_profile).join("Downloads").join(&final_name);
            if fs::write(&downloads_path, &bytes_to_write).is_ok() {
                saved_paths.push(downloads_path.to_string_lossy().to_string());
            }
        }
    }

    let app_backup_dir = get_app_data_dir().join("backups");
    let _ = fs::create_dir_all(&app_backup_dir);
    let app_backup_file = app_backup_dir.join(&final_name);
    if fs::write(&app_backup_file, &bytes_to_write).is_ok() {
        saved_paths.push(app_backup_file.to_string_lossy().to_string());
    }

    if let Some(first) = saved_paths.first() {
        Ok(first.clone())
    } else {
        Err("Failed to write backup file to disk".to_string())
    }
}

#[tauri::command]
async fn exit_app_completely() {
    std::process::exit(0);
}

#[tauri::command]
async fn show_main_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        Ok(())
    } else {
        Err("Main window not found".to_string())
    }
}

#[tauri::command]
async fn get_windows_autostart_status() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(output) = Command::new("reg")
            .args(&[
                "query",
                "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                "/v",
                "ArkaRestaurantPOSServer",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            return output.status.success();
        }
    }
    false
}

#[tauri::command]
async fn set_windows_autostart(enable: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if enable {
            if let Ok(exe_path) = std::env::current_exe() {
                let cmd_val = format!("\"{}\" --autostart", exe_path.to_string_lossy());
                let res = Command::new("reg")
                    .args(&[
                        "add",
                        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                        "/v",
                        "ArkaRestaurantPOSServer",
                        "/t",
                        "REG_SZ",
                        "/d",
                        &cmd_val,
                        "/f",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
                return Ok(res.map(|o| o.status.success()).unwrap_or(false));
            }
        } else {
            let res = Command::new("reg")
                .args(&[
                    "delete",
                    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                    "/v",
                    "ArkaRestaurantPOSServer",
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            return Ok(res.map(|o| o.status.success()).unwrap_or(false));
        }
    }
    Ok(false)
}

fn persist_server_port_configs(port: u16) {
    let config_dir = get_app_data_dir();
    let _ = fs::create_dir_all(&config_dir);
    let config_path = config_dir.join("arka-network-config.json");
    let _ = fs::write(&config_path, format!("{{\"port\": {}}}", port));

    // Also keep %LOCALAPPDATA%\ArkaPOS\installer-config.json synchronized so future restarts & upgrades use the updated port
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let arka_dir = PathBuf::from(&local_app_data).join("ArkaPOS");
        let _ = fs::create_dir_all(&arka_dir);
        let inst_cfg_path = arka_dir.join("installer-config.json");
        let mut cfg_obj = if let Ok(raw) = fs::read_to_string(&inst_cfg_path) {
            let clean = raw.trim_start_matches('\u{feff}').trim();
            serde_json::from_str::<serde_json::Value>(clean).unwrap_or_else(|_| serde_json::json!({}))
        } else {
            serde_json::json!({})
        };
        if !cfg_obj.is_object() {
            cfg_obj = serde_json::json!({});
        }
        cfg_obj["edition"] = serde_json::json!("server");
        cfg_obj["serverPort"] = serde_json::json!(port);
        cfg_obj["updatedAt"] = serde_json::json!(now_millis());
        if let Ok(serialized) = serde_json::to_string_pretty(&cfg_obj) {
            let _ = fs::write(&inst_cfg_path, serialized);
        }
    }
}

fn ensure_lan_server_listening_checked(port: u16) -> Result<(), String> {
    if port < 80 {
        return Err("شماره پورت باید بین 80 تا 65535 باشد.".to_string());
    }
    let mutex = LISTENING_PORTS.get_or_init(|| Mutex::new(HashSet::new()));
    {
        let set = mutex.lock().unwrap_or_else(|e| e.into_inner());
        if set.contains(&port) {
            return Ok(());
        }
    }

    let bind_addr = format!("0.0.0.0:{}", port);
    let listener = TcpListener::bind(&bind_addr).map_err(|e| {
        format!(
            "پورت {} قابل باز کردن نیست یا توسط برنامه دیگری اشغال شده است ({})",
            port, e
        )
    })?;

    {
        let mut set = mutex.lock().unwrap_or_else(|e| e.into_inner());
        set.insert(port);
    }

    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                handle_lan_http_client(stream, port);
            });
        }
        if let Some(m) = LISTENING_PORTS.get() {
            if let Ok(mut set) = m.lock() {
                set.remove(&port);
            }
        }
    });

    Ok(())
}

#[tauri::command]
async fn start_lan_server(port: u16) -> Result<NetworkInfo, String> {
    #[cfg(all(feature = "client-edition", not(feature = "server-edition")))]
    {
        let _ = port;
        return Err("نسخه کلاینت سرور محلی ندارد و فقط به سرور مرکزی متصل می‌شود.".to_string());
    }

    #[cfg(not(all(feature = "client-edition", not(feature = "server-edition"))))]
    {
        if port < 80 {
            return Err("شماره پورت سرور باید عددی بین 80 تا 65535 باشد.".to_string());
        }

        // Bind synchronously first so if another app occupies this port, user gets a real error immediately
        ensure_lan_server_listening_checked(port)?;

        ACTIVE_SERVER_PORT.store(port, Ordering::Relaxed);
        persist_server_port_configs(port);

        // Add/update Windows firewall rule in background thread only when port changes
        #[cfg(target_os = "windows")]
        {
            let prev_fw = LAST_FIREWALL_PORT.swap(port, Ordering::Relaxed);
            if prev_fw != port {
                std::thread::spawn(move || {
                    use std::os::windows::process::CommandExt;
                    const CREATE_NO_WINDOW: u32 = 0x08000000;
                    let rule_name = format!("ArkaPOS_LAN_Port_{}", port);
                    let _ = Command::new("netsh")
                        .args(&[
                            "advfirewall",
                            "firewall",
                            "delete",
                            "rule",
                            &format!("name={}", rule_name),
                        ])
                        .creation_flags(CREATE_NO_WINDOW)
                        .output();
                    let _ = Command::new("netsh")
                        .args(&[
                            "advfirewall",
                            "firewall",
                            "add",
                            "rule",
                            &format!("name={}", rule_name),
                            "dir=in",
                            "action=allow",
                            "protocol=TCP",
                            &format!("localport={}", port),
                        ])
                        .creation_flags(CREATE_NO_WINDOW)
                        .output();
                });
            }
        }

        Ok(build_network_info_fast())
    }
}

fn find_dist_dir() -> Option<PathBuf> {
    let mut candidates = vec![
        PathBuf::from("dist"),
        PathBuf::from("../dist"),
        PathBuf::from("_up_/dist"),
        PathBuf::from("resources/dist"),
        PathBuf::from("resources/_up_/dist"),
    ];
    if let Some(app_handle) = GLOBAL_APP_HANDLE.get() {
        if let Ok(res_dir) = app_handle.path().resource_dir() {
            candidates.push(res_dir.clone());
            candidates.push(res_dir.join("dist"));
            candidates.push(res_dir.join("_up_/dist"));
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("dist"));
            candidates.push(exe_dir.join("../dist"));
            candidates.push(exe_dir.join("_up_/dist"));
            candidates.push(exe_dir.join("resources"));
            candidates.push(exe_dir.join("resources/dist"));
            candidates.push(exe_dir.join("resources/_up_/dist"));
        }
    }
    for c in candidates {
        if c.join("index.html").exists() {
            return Some(c);
        }
    }
    None
}

fn get_mime_for_path(path_str: &str) -> &'static str {
    let ext = path_str.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

/// Read static frontend asset from disk `dist` folder OR directly from Tauri's embedded binary assets
fn resolve_frontend_asset(clean_path: &str) -> Option<(Vec<u8>, &'static str)> {
    let rel_path = if clean_path == "/" || clean_path.is_empty() {
        "index.html"
    } else {
        clean_path.trim_start_matches('/')
    };

    // 1. Try reading from filesystem dist directory if available
    if let Some(dist_dir) = find_dist_dir() {
        let candidate = dist_dir.join(rel_path);
        if candidate.exists() && candidate.is_file() {
            if let Ok(bytes) = fs::read(&candidate) {
                return Some((bytes, get_mime_for_path(rel_path)));
            }
        }
    }

    // 2. Read directly from Tauri's compiled-in binary AssetResolver (works in installed .exe without loose files!)
    if let Some(app_handle) = GLOBAL_APP_HANDLE.get() {
        let resolver = app_handle.asset_resolver();
        let lookup_paths = [
            rel_path.to_string(),
            format!("/{}", rel_path),
        ];
        for lp in &lookup_paths {
            if let Some(asset) = resolver.get(lp.clone()) {
                let mime = get_mime_for_path(lp);
                return Some((asset.bytes, mime));
            }
        }
    }

    // 3. SPA client routing (index.html) for non-asset route paths (e.g. /pos, /tables, /settings)
    let is_asset_extension = rel_path.contains('.') && !rel_path.ends_with(".html");
    if !is_asset_extension {
        if let Some(dist_dir) = find_dist_dir() {
            let index_file = dist_dir.join("index.html");
            if let Ok(bytes) = fs::read(&index_file) {
                return Some((bytes, "text/html; charset=utf-8"));
            }
        }
        if let Some(app_handle) = GLOBAL_APP_HANDLE.get() {
            let resolver = app_handle.asset_resolver();
            if let Some(asset) = resolver.get("index.html".to_string()).or_else(|| resolver.get("/index.html".to_string())) {
                return Some((asset.bytes, "text/html; charset=utf-8"));
            }
        }
    }

    // 4. Dev-server fallback (if Vite dev server is running on 127.0.0.1:3000): fetch from local dev server
    if let Ok(mut dev_stream) = TcpStream::connect("127.0.0.1:3000") {
        let _ = dev_stream.set_read_timeout(Some(std::time::Duration::from_millis(1500)));
        let req = format!("GET /{} HTTP/1.1\r\nHost: 127.0.0.1:3000\r\nConnection: close\r\n\r\n", rel_path);
        if dev_stream.write_all(req.as_bytes()).is_ok() {
            let mut resp_buf = Vec::new();
            if dev_stream.read_to_end(&mut resp_buf).is_ok() {
                if let Some(pos) = resp_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let header_part = String::from_utf8_lossy(&resp_buf[..pos]);
                    if header_part.starts_with("HTTP/1.1 200") || header_part.starts_with("HTTP/1.0 200") {
                        let body = resp_buf[pos + 4..].to_vec();
                        let mime = if rel_path.ends_with(".html") || !rel_path.contains('.') {
                            "text/html; charset=utf-8"
                        } else {
                            get_mime_for_path(rel_path)
                        };
                        return Some((body, mime));
                    }
                }
            }
        }
    }

    None
}

fn ensure_lan_server_listening(port: u16) {
    let _ = ensure_lan_server_listening_checked(port);
}

fn read_full_http_request(stream: &mut TcpStream) -> Option<(String, String, String, String)> {
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(15000)));
    let mut buf = Vec::with_capacity(65536);
    let mut temp = [0u8; 65536];
    let mut header_end_idx: Option<usize> = None;
    let mut expected_content_len: usize = 0;

    loop {
        match stream.read(&mut temp) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&temp[..n]);
                if header_end_idx.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let end = pos + 4;
                        header_end_idx = Some(end);
                        let header_str = String::from_utf8_lossy(&buf[..end]);
                        for line in header_str.lines() {
                            let lower = line.to_ascii_lowercase();
                            if lower.starts_with("content-length:") {
                                if let Some(val_str) = line.split(':').nth(1) {
                                    expected_content_len = val_str.trim().parse::<usize>().unwrap_or(0);
                                }
                            }
                        }
                    }
                }

                if let Some(hdr_end) = header_end_idx {
                    if buf.len() >= hdr_end + expected_content_len {
                        break;
                    }
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(_) => break,
        }
    }

    if buf.is_empty() {
        return None;
    }

    let hdr_end = header_end_idx.unwrap_or(buf.len());
    let header_str = String::from_utf8_lossy(&buf[..hdr_end]).to_string();
    let first_line = header_str.lines().next().unwrap_or("");
    let parts: Vec<&str> = first_line.split_whitespace().collect();
    let method = parts.first().copied().unwrap_or("GET").to_uppercase();
    let raw_path = parts.get(1).copied().unwrap_or("/");
    let clean_path = raw_path.split('?').next().unwrap_or("/").to_string();
    let query_str = raw_path.split('?').nth(1).unwrap_or("").to_string();

    let body_str = if hdr_end < buf.len() {
        let end = std::cmp::min(buf.len(), hdr_end + expected_content_len.max(buf.len() - hdr_end));
        String::from_utf8_lossy(&buf[hdr_end..end]).to_string()
    } else {
        String::new()
    };

    Some((method, clean_path, query_str, body_str))
}

fn send_json_response(stream: &mut TcpStream, status_line: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Authorization\r\nCache-Control: no-store, no-cache, must-revalidate\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status_line,
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn handle_lan_http_client(mut stream: TcpStream, port: u16) {
    let Some((method, clean_path, query_str, body_str)) = read_full_http_request(&mut stream) else {
        return;
    };

    if method == "OPTIONS" {
        send_json_response(&mut stream, "204 No Content", "");
        return;
    }

    // 1. Hardware License Endpoints
    if clean_path == "/api/license/status" {
        let status = read_server_license_status();
        let body = serde_json::to_string(&status).unwrap_or_else(|_| "{}".to_string());
        send_json_response(&mut stream, "200 OK", &body);
        return;
    }

    if clean_path == "/api/license/activate" && method == "POST" {
        let parsed: serde_json::Value = serde_json::from_str(&body_str).unwrap_or_default();
        let key = parsed.get("licenseKey").and_then(|v| v.as_str()).unwrap_or("");
        match save_server_license(key) {
            Ok(info) => {
                let resp = serde_json::json!({
                    "success": true,
                    "message": "لایسنس سرور با موفقیت فعال و روی سخت‌افزار این سیستم قفل شد.",
                    "isActivated": info.is_activated,
                    "machineId": info.machine_id,
                    "licenseKey": info.license_key,
                    "activatedAt": info.activated_at
                });
                send_json_response(&mut stream, "200 OK", &resp.to_string());
            }
            Err(err_msg) => {
                let resp = serde_json::json!({
                    "success": false,
                    "message": err_msg
                });
                send_json_response(&mut stream, "400 Bad Request", &resp.to_string());
            }
        }
        return;
    }

    // 2. Central Database Status, PostgreSQL Backups & Sync Endpoints
    if clean_path == "/api/db/status" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let snap = guard.clone();
        drop(guard);
        #[cfg(feature = "server-edition")]
        let status_json = pg_store::get_status_json(&snap);
        #[cfg(not(feature = "server-edition"))]
        let status_json = serde_json::json!({ "status": "ok", "engine": "json-fallback", "connected": false });
        send_json_response(&mut stream, "200 OK", &status_json.to_string());
        return;
    }

    if clean_path == "/api/db/backup/json" && method == "GET" {
        let resp = serde_json::json!({
            "error": "JSON_BACKUP_RETIRED",
            "message": "بکاپ با فرمت JSON لغو شده است. لطفاً از بکاپ رسمی PostgreSQL (.sql) استفاده نمایید."
        });
        send_json_response(&mut stream, "410 Gone", &resp.to_string());
        return;
    }

    if clean_path == "/api/db/backup/sql" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let snap = guard.clone();
        drop(guard);

        #[cfg(feature = "server-edition")]
        let dump_res = pg_store::export_sql_dump(&snap);
        #[cfg(not(feature = "server-edition"))]
        let dump_res: Result<String, String> = Err("نسخه کلاینت سرور PostgreSQL محلی ندارد.".to_string());

        match dump_res {
            Ok(sql) => {
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/sql; charset=utf-8\r\nContent-Disposition: attachment; filename=\"ArkaPos_PostgreSQL_Backup.sql\"\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sql.len(),
                    sql
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
                return;
            }
            Err(err_msg) => {
                let resp = serde_json::json!({ "error": "POSTGRES_NOT_ACTIVE", "message": err_msg });
                send_json_response(&mut stream, "503 Service Unavailable", &resp.to_string());
                return;
            }
        }
    }

    if clean_path == "/api/db/restore/sql" && method == "POST" {
        let sql_text = if let Ok(parsed_body) = serde_json::from_str::<serde_json::Value>(&body_str) {
            parsed_body
                .get("sql")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        } else {
            body_str.clone()
        };

        if sql_text.trim().is_empty() {
            let resp = serde_json::json!({ "status": "error", "error": "محتوای فایل بکاپ SQL خالی است." });
            send_json_response(&mut stream, "400 Bad Request", &resp.to_string());
            return;
        }

        let mutex = get_central_db_mutex();
        let current_ver = {
            let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
            guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1)
        };
        let now = now_millis();

        #[cfg(feature = "server-edition")]
        let restore_res = pg_store::restore_sql_dump(&sql_text, current_ver, now);
        #[cfg(not(feature = "server-edition"))]
        let restore_res: Result<(serde_json::Value, usize, usize), String> =
            Err("بازیابی SQL فقط روی سرور PostgreSQL مجاز است.".to_string());

        match restore_res {
            Ok((new_state, restored_tables, total_records)) => {
                let new_ver = new_state.get("version").and_then(|v| v.as_u64()).unwrap_or(current_ver + 100);
                {
                    let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
                    *guard = new_state.clone();
                }
                #[cfg(feature = "server-edition")]
                let engine = if pg_store::is_pg_active() { "postgresql" } else { "local-fallback" };
                #[cfg(not(feature = "server-edition"))]
                let engine = "local-fallback";

                if engine != "postgresql" {
                    persist_central_db(&new_state);
                }

                let resp = serde_json::json!({
                    "status": "ok",
                    "version": new_ver,
                    "lastUpdated": now,
                    "restoredTables": restored_tables,
                    "totalRecords": total_records,
                    "storageEngine": engine
                });
                send_json_response(&mut stream, "200 OK", &resp.to_string());
            }
            Err(err_msg) => {
                let resp = serde_json::json!({ "status": "error", "error": err_msg });
                send_json_response(&mut stream, "400 Bad Request", &resp.to_string());
            }
        }
        return;
    }

    if clean_path == "/api/db/compact" && method == "POST" {
        let mut compacted_records: usize = 0;
        let mut purged_snapshots: u64 = 0;
        let mut before_bytes: i64 = 0;
        let mut after_bytes: i64 = 0;
        let mut engine = "json-fallback";

        #[cfg(feature = "server-edition")]
        {
            if pg_store::is_pg_active() {
                engine = "postgresql";
                let mutex = get_central_db_mutex();
                let snapshot = {
                    let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(data) = guard.get_mut("data").and_then(|d| d.as_object_mut()) {
                        for (_tbl, rows_val) in data.iter_mut() {
                            if let Some(arr) = rows_val.as_array_mut() {
                                for item in arr.iter_mut() {
                                    *item = pg_store::compact_json_value(item);
                                }
                            }
                        }
                    }
                    let ver = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1) + 1;
                    guard["version"] = serde_json::json!(ver);
                    guard["lastUpdated"] = serde_json::json!(now_millis());
                    guard.clone()
                };
                let _ = pg_store::save_state_to_pg(&snapshot, None);
                if let Ok(pg_res) = pg_store::compact_pg_storage() {
                    before_bytes = pg_res.get("beforeBytes").and_then(|v| v.as_i64()).unwrap_or(0);
                    after_bytes = pg_res.get("afterBytes").and_then(|v| v.as_i64()).unwrap_or(0);
                    compacted_records = pg_res.get("compactedRecords").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                    purged_snapshots = pg_res.get("purgedSnapshots").and_then(|v| v.as_u64()).unwrap_or(0);
                }
            }
        }

        if engine != "postgresql" {
            let mutex = get_central_db_mutex();
            let snapshot = {
                let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
                before_bytes = guard.to_string().len() as i64;
                let ver = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1) + 1;
                guard["version"] = serde_json::json!(ver);
                guard["lastUpdated"] = serde_json::json!(now_millis());
                after_bytes = guard.to_string().len() as i64;
                guard.clone()
            };
            persist_central_db(&snapshot);
        }

        let resp = serde_json::json!({
            "ok": true,
            "engine": engine,
            "beforeBytes": before_bytes,
            "afterBytes": after_bytes,
            "compactedRecords": compacted_records,
            "purgedSnapshots": purged_snapshots
        });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if clean_path == "/api/db/version" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let version = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
        let last_updated = guard.get("lastUpdated").and_then(|v| v.as_u64()).unwrap_or(0);
        #[cfg(feature = "server-edition")]
        let engine = if pg_store::is_pg_active() { "postgresql" } else { "json-fallback" };
        #[cfg(not(feature = "server-edition"))]
        let engine = "json-fallback";
        let resp = serde_json::json!({
            "status": "ok",
            "version": version,
            "lastUpdated": last_updated,
            "storageEngine": engine
        });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if clean_path == "/api/db/sync" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let version = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
        let last_updated = guard.get("lastUpdated").and_then(|v| v.as_u64()).unwrap_or(0);
        let default_empty = serde_json::json!({});
        let data = guard.get("data").unwrap_or(&default_empty);
        let resp = serde_json::json!({
            "status": "ok",
            "version": version,
            "lastUpdated": last_updated,
            "data": data
        });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if clean_path == "/api/db/sync" && method == "POST" {
        if let Ok(incoming_json) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let (new_version, now) = merge_central_db_payload(&incoming_json);
            let resp = serde_json::json!({
                "status": "ok",
                "version": new_version,
                "lastUpdated": now
            });
            send_json_response(&mut stream, "200 OK", &resp.to_string());
        } else {
            let resp = serde_json::json!({ "status": "error", "message": "Invalid JSON body" });
            send_json_response(&mut stream, "400 Bad Request", &resp.to_string());
        }
        return;
    }

    if clean_path == "/api/db/reset" && method == "POST" {
        let mutex = get_central_db_mutex();
        let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let new_version = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1) + 1;
        let now = now_millis();
        *guard = serde_json::json!({
            "version": new_version,
            "lastUpdated": now,
            "data": {}
        });
        let snapshot = guard.clone();
        drop(guard);
        persist_central_db(&snapshot);
        let resp = serde_json::json!({
            "status": "ok",
            "version": new_version,
            "lastUpdated": now
        });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if clean_path == "/api/settings" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let settings_val = guard
            .get("data")
            .and_then(|d| d.get("settings"))
            .and_then(|s| s.as_array())
            .and_then(|arr| arr.last())
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        send_json_response(&mut stream, "200 OK", &settings_val.to_string());
        return;
    }

    if clean_path == "/api/server/port" && method == "GET" {
        let active_port = ACTIVE_SERVER_PORT.load(Ordering::Relaxed);
        let net_info = build_network_info_fast();
        let resp = serde_json::json!({
            "ok": true,
            "port": active_port,
            "localIps": net_info.all_ips,
            "url": net_info.url
        });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if clean_path == "/api/server/port" && method == "POST" {
        if let Ok(body_json) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let requested = body_json.get("port").and_then(|v| v.as_u64()).unwrap_or(0);
            if requested < 80 || requested > 65535 {
                let resp = serde_json::json!({ "ok": false, "error": "شماره پورت باید بین 80 تا 65535 باشد." });
                send_json_response(&mut stream, "400 Bad Request", &resp.to_string());
                return;
            }
            let new_port = requested as u16;
            match ensure_lan_server_listening_checked(new_port) {
                Ok(()) => {
                    ACTIVE_SERVER_PORT.store(new_port, Ordering::Relaxed);
                    persist_server_port_configs(new_port);
                    let net_info = build_network_info_fast();
                    let resp = serde_json::json!({
                        "ok": true,
                        "port": new_port,
                        "liveBound": true,
                        "localIps": net_info.all_ips,
                        "url": net_info.url,
                        "message": format!("پورت سرور با موفقیت به {} تغییر یافت و بلافاصله فعال شد.", new_port)
                    });
                    send_json_response(&mut stream, "200 OK", &resp.to_string());
                }
                Err(err_msg) => {
                    let resp = serde_json::json!({ "ok": false, "error": err_msg });
                    send_json_response(&mut stream, "409 Conflict", &resp.to_string());
                }
            }
        } else {
            send_json_response(&mut stream, "400 Bad Request", "{\"ok\":false,\"error\":\"Invalid JSON\"}");
        }
        return;
    }

    if clean_path == "/api/settings" && method == "POST" {
        if let Ok(settings_obj) = serde_json::from_str::<serde_json::Value>(&body_str) {
            if let Some(p) = settings_obj.get("localServerPort").and_then(|v| v.as_u64()) {
                if p >= 80 && p <= 65535 {
                    let new_port = p as u16;
                    if ensure_lan_server_listening_checked(new_port).is_ok() {
                        ACTIVE_SERVER_PORT.store(new_port, Ordering::Relaxed);
                        persist_server_port_configs(new_port);
                    }
                }
            }
            let payload = serde_json::json!({
                "data": {
                    "settings": [settings_obj]
                }
            });
            let (new_version, _) = merge_central_db_payload(&payload);
            let resp = serde_json::json!({ "status": "ok", "version": new_version });
            send_json_response(&mut stream, "200 OK", &resp.to_string());
        } else {
            send_json_response(&mut stream, "200 OK", "{\"status\":\"ok\"}");
        }
        return;
    }

    if clean_path == "/api/orders" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let orders = guard
            .get("data")
            .and_then(|d| d.get("orders"))
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        send_json_response(&mut stream, "200 OK", &orders.to_string());
        return;
    }

    if clean_path == "/api/orders" && method == "POST" {
        if let Ok(order_obj) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let payload = serde_json::json!({
                "data": {
                    "orders": [order_obj]
                }
            });
            let (new_version, _) = merge_central_db_payload(&payload);
            let resp = serde_json::json!({ "status": "ok", "version": new_version });
            send_json_response(&mut stream, "200 OK", &resp.to_string());
        } else {
            send_json_response(&mut stream, "200 OK", "{\"status\":\"ok\"}");
        }
        return;
    }

    // 2b. Network Menu, Orders, Waiter Call & Customer Club Portal Endpoints for LAN Tablets/Phones
    if clean_path == "/api/network/menu" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let categories = guard
            .get("data")
            .and_then(|d| d.get("categories"))
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        let menu_items = guard
            .get("data")
            .and_then(|d| d.get("menuItems"))
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        let recipes = guard
            .get("data")
            .and_then(|d| d.get("recipes"))
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        let resp = serde_json::json!({
            "categories": categories,
            "menuItems": menu_items,
            "recipes": recipes
        });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if clean_path == "/api/network/menu" && method == "POST" {
        if let Ok(body_json) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let payload = serde_json::json!({
                "data": {
                    "categories": body_json.get("categories").cloned().unwrap_or_else(|| serde_json::json!([])),
                    "menuItems": body_json.get("menuItems").cloned().unwrap_or_else(|| serde_json::json!([]))
                }
            });
            let (new_version, _) = merge_central_db_payload(&payload);
            let resp = serde_json::json!({ "status": "ok", "version": new_version });
            send_json_response(&mut stream, "200 OK", &resp.to_string());
        } else {
            send_json_response(&mut stream, "400 Bad Request", "{\"error\":\"Invalid JSON\"}");
        }
        return;
    }

    if clean_path == "/api/network/orders" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let net_orders = guard
            .get("data")
            .and_then(|d| d.get("networkOrders"))
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        send_json_response(&mut stream, "200 OK", &net_orders.to_string());
        return;
    }

    if clean_path == "/api/network/orders" && method == "POST" {
        if let Ok(mut order_data) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let now = now_millis();
            if order_data.get("id").is_none() {
                order_data["id"] = serde_json::json!(now);
            }
            if order_data.get("status").is_none() {
                order_data["status"] = serde_json::json!("pending");
            }
            let payload = serde_json::json!({
                "data": {
                    "networkOrders": [order_data]
                }
            });
            let _ = merge_central_db_payload(&payload);
            let resp = serde_json::json!({ "status": "ok", "order": order_data });
            send_json_response(&mut stream, "201 Created", &resp.to_string());
        } else {
            send_json_response(&mut stream, "400 Bad Request", "{\"error\":\"Invalid JSON\"}");
        }
        return;
    }

    if clean_path == "/api/network/orders/status" && method == "POST" {
        if let Ok(req_json) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let target_id = req_json.get("id").cloned().unwrap_or_default();
            let new_status = req_json.get("status").and_then(|v| v.as_str()).unwrap_or("accepted");
            let mutex = get_central_db_mutex();
            let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(arr) = guard
                .get_mut("data")
                .and_then(|d| d.get_mut("networkOrders"))
                .and_then(|n| n.as_array_mut())
            {
                for item in arr.iter_mut() {
                    if item.get("id") == Some(&target_id) || item.get("tempId") == Some(&target_id) {
                        item["status"] = serde_json::json!(new_status);
                    }
                }
            }
            let new_version = guard.get("version").and_then(|v| v.as_u64()).unwrap_or(1) + 1;
            let now = now_millis();
            guard["version"] = serde_json::json!(new_version);
            guard["lastUpdated"] = serde_json::json!(now);
            let snapshot = guard.clone();
            drop(guard);
            persist_central_db(&snapshot);
        }
        send_json_response(&mut stream, "200 OK", "{\"status\":\"ok\"}");
        return;
    }

    if clean_path == "/api/network/waiter-call" && method == "GET" {
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let calls = guard
            .get("data")
            .and_then(|d| d.get("waiterCalls"))
            .cloned()
            .unwrap_or_else(|| serde_json::json!([]));
        send_json_response(&mut stream, "200 OK", &calls.to_string());
        return;
    }

    if clean_path == "/api/network/waiter-call" && method == "POST" {
        if let Ok(mut call_data) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let now = now_millis();
            call_data["id"] = serde_json::json!(now);
            let payload = serde_json::json!({
                "data": {
                    "waiterCalls": [call_data]
                }
            });
            let _ = merge_central_db_payload(&payload);
            send_json_response(&mut stream, "201 Created", "{\"status\":\"ok\"}");
        } else {
            send_json_response(&mut stream, "400 Bad Request", "{\"error\":\"Invalid JSON\"}");
        }
        return;
    }

    if clean_path == "/api/network/customer-portal" && method == "GET" {
        let mut q_val = String::new();
        for pair in query_str.split('&') {
            if let Some(rest) = pair.strip_prefix("q=") {
                q_val = rest.trim().to_string();
            }
        }
        let mutex = get_central_db_mutex();
        let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        let empty_arr = vec![];
        let customers = guard
            .get("data")
            .and_then(|d| d.get("customers"))
            .and_then(|c| c.as_array())
            .unwrap_or(&empty_arr);

        let found_customer = customers.iter().find(|c| {
            let sub = c.get("subscriptionCode").and_then(|v| v.as_str()).unwrap_or("").trim();
            let ph = c.get("phone").and_then(|v| v.as_str()).unwrap_or("").trim();
            !q_val.is_empty() && (sub == q_val || ph == q_val)
        });

        if let Some(cust) = found_customer {
            let cust_id = cust.get("id").cloned().unwrap_or_default();
            let cust_phone = cust.get("phone").and_then(|v| v.as_str()).unwrap_or("");
            let cust_sub = cust.get("subscriptionCode").and_then(|v| v.as_str()).unwrap_or("");

            let orders: Vec<serde_json::Value> = guard
                .get("data")
                .and_then(|d| d.get("orders"))
                .and_then(|o| o.as_array())
                .unwrap_or(&empty_arr)
                .iter()
                .filter(|o| {
                    let o_cid = o.get("customerId");
                    let o_ph = o.get("customerPhone").and_then(|v| v.as_str()).unwrap_or("");
                    let o_sub = o.get("customerSubscriptionCode").and_then(|v| v.as_str()).unwrap_or("");
                    (o_cid == Some(&cust_id) && !cust_id.is_null())
                        || (!cust_phone.is_empty() && o_ph == cust_phone)
                        || (!cust_sub.is_empty() && o_sub == cust_sub)
                })
                .cloned()
                .collect();

            let wallet_txns: Vec<serde_json::Value> = guard
                .get("data")
                .and_then(|d| d.get("customerWalletTransactions"))
                .and_then(|t| t.as_array())
                .unwrap_or(&empty_arr)
                .iter()
                .filter(|t| t.get("customerId") == Some(&cust_id) && !cust_id.is_null())
                .cloned()
                .collect();

            let resp = serde_json::json!({
                "customer": cust,
                "orders": orders,
                "walletTransactions": wallet_txns
            });
            send_json_response(&mut stream, "200 OK", &resp.to_string());
        } else {
            let resp = serde_json::json!({
                "customer": null,
                "orders": [],
                "walletTransactions": []
            });
            send_json_response(&mut stream, "200 OK", &resp.to_string());
        }
        return;
    }

    if clean_path == "/api/network/customer-portal/request" && method == "POST" {
        if let Ok(req_body) = serde_json::from_str::<serde_json::Value>(&body_str) {
            let now = now_millis();
            let sub = req_body.get("subscriptionCode").and_then(|v| v.as_str()).unwrap_or("");
            let name = req_body.get("name").and_then(|v| v.as_str()).unwrap_or("مشترک");
            let phone = req_body.get("phone").and_then(|v| v.as_str()).unwrap_or("");
            let amount = req_body.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
            let notif = serde_json::json!({
                "id": now,
                "type": "new_order",
                "title": format!("درخواست شارژ کیف پول مشترک #{}", sub),
                "message": format!("{} ({}) درخواست شارژ کیف پول به مبلغ {} ثبت کرد.", name, phone, amount),
                "category": format!("club-{}", sub),
                "targetTab": "customers",
                "isRead": false,
                "createdAt": now.to_string()
            });
            let payload = serde_json::json!({
                "data": {
                    "systemNotifications": [notif]
                }
            });
            let _ = merge_central_db_payload(&payload);
        }
        send_json_response(&mut stream, "200 OK", "{\"status\":\"ok\"}");
        return;
    }

    // 3. Health & Network Info Endpoints
    if clean_path == "/api/health" || clean_path == "/api/network/info" {
        let (primary_ip, all_ips, _) = get_lan_ips_and_gateway();
        let ips_json = serde_json::to_string(&all_ips).unwrap_or_else(|_| "[]".to_string());
        let body = format!(
            "{{\"status\":\"ok\",\"ip\":\"{}\",\"ips\":{},\"localIps\":{},\"port\":{},\"host\":\"{}:{}\",\"platform\":\"windows-tauri\"}}",
            primary_ip, ips_json, ips_json, port, primary_ip, port
        );
        send_json_response(&mut stream, "200 OK", &body);
        return;
    }

    // 3b. Native Bot Proxy Endpoints for Bale & Telegram (bypasses WebView2 CORS on Windows Tauri Server)
    if (clean_path == "/api/bot/bale/test" || clean_path == "/api/bot/telegram/test") && method == "POST" {
        let parsed: serde_json::Value = serde_json::from_str(&body_str).unwrap_or_default();
        let token = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("").trim();
        let api_base = if clean_path.contains("/bale/") {
            "https://tapi.bale.ai"
        } else {
            "https://api.telegram.org"
        };
        let url = format!("{}/bot{}/getMe", api_base, token);
        let mut cmd = Command::new("curl");
        cmd.args(&["-s", "-k", "--max-time", "10", &url]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            let raw = String::from_utf8_lossy(&out.stdout);
            if let Ok(j) = serde_json::from_str::<serde_json::Value>(&raw) {
                if j.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                    let resp = serde_json::json!({
                        "ok": true,
                        "bot": j.get("result").cloned().unwrap_or_default()
                    });
                    send_json_response(&mut stream, "200 OK", &resp.to_string());
                    return;
                }
            }
        }
        let resp = serde_json::json!({ "ok": false, "error": "خطا در ارتباط با سرور ربات" });
        send_json_response(&mut stream, "200 OK", &resp.to_string());
        return;
    }

    if (clean_path == "/api/bot/bale/send" || clean_path == "/api/bot/telegram/send") && method == "POST" {
        let parsed: serde_json::Value = serde_json::from_str(&body_str).unwrap_or_default();
        let token = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("").trim();
        let chat_id = parsed.get("chatId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let text = parsed.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let is_bale = clean_path.contains("/bale/");
        let api_base = if is_bale { "https://tapi.bale.ai" } else { "https://api.telegram.org" };
        let url = format!("{}/bot{}/sendMessage", api_base, token);
        let payload = if is_bale {
            serde_json::json!({ "chat_id": chat_id, "text": text })
        } else {
            serde_json::json!({ "chat_id": chat_id, "text": text, "parse_mode": "HTML" })
        };
        let payload_str = payload.to_string();
        let mut cmd = Command::new("curl");
        cmd.args(&[
            "-s",
            "-k",
            "--max-time",
            "12",
            "-X",
            "POST",
            "-H",
            "Content-Type: application/json",
            "-d",
            &payload_str,
            &url,
        ]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            let raw = String::from_utf8_lossy(&out.stdout);
            if let Ok(j) = serde_json::from_str::<serde_json::Value>(&raw) {
                if j.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                    send_json_response(&mut stream, "200 OK", "{\"ok\":true}");
                    return;
                }
            }
        }
        send_json_response(&mut stream, "200 OK", "{\"ok\":false,\"error\":\"ارسال پیام ناموفق بود\"}");
        return;
    }

    if (clean_path == "/api/bot/bale/document" || clean_path == "/api/bot/telegram/document") && method == "POST" {
        let parsed: serde_json::Value = serde_json::from_str(&body_str).unwrap_or_default();
        let token = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("").trim();
        let chat_id = parsed.get("chatId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let file_content = parsed.get("fileContent").and_then(|v| v.as_str()).unwrap_or("");
        let file_name = parsed
            .get("fileName")
            .and_then(|v| v.as_str())
            .unwrap_or("ArkaPos_PostgreSQL_Backup.sql");
        let caption = parsed.get("caption").and_then(|v| v.as_str()).unwrap_or("");
        let is_bale = clean_path.contains("/bale/");
        let api_base = if is_bale { "https://tapi.bale.ai" } else { "https://api.telegram.org" };
        let url = format!("{}/bot{}/sendDocument", api_base, token);

        let temp_dir = get_app_data_dir().join("temp_bot");
        let _ = fs::create_dir_all(&temp_dir);
        let safe_name = file_name
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
            .collect::<String>();
        let temp_file = temp_dir.join(if safe_name.is_empty() {
            "ArkaPos_PostgreSQL_Backup.sql".to_string()
        } else {
            safe_name
        });
        let _ = fs::write(&temp_file, file_content.as_bytes());

        let doc_arg = format!("document=@{}", temp_file.to_string_lossy());
        let chat_arg = format!("chat_id={}", chat_id);
        let caption_arg = format!("caption={}", caption);

        let mut cmd = Command::new("curl");
        cmd.args(&[
            "-s",
            "-k",
            "--max-time",
            "30",
            "-X",
            "POST",
            "-F",
            &chat_arg,
            "-F",
            &doc_arg,
            "-F",
            &caption_arg,
            &url,
        ]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut sent_ok = false;
        if let Ok(out) = cmd.output() {
            let raw = String::from_utf8_lossy(&out.stdout);
            if let Ok(j) = serde_json::from_str::<serde_json::Value>(&raw) {
                if j.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                    sent_ok = true;
                }
            }
        }
        let _ = fs::remove_file(&temp_file);
        if sent_ok {
            send_json_response(&mut stream, "200 OK", "{\"ok\":true}");
        } else {
            send_json_response(&mut stream, "200 OK", "{\"ok\":false,\"error\":\"آپلود فایل بکاپ به ربات ناموفق بود\"}");
        }
        return;
    }

    // 4. Serve Static Frontend Assets (from disk dist OR embedded Tauri binary assets)
    if let Some((bytes, mime)) = resolve_frontend_asset(&clean_path) {
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            mime,
            bytes.len()
        );
        let _ = stream.write_all(header.as_bytes());
        let _ = stream.write_all(&bytes);
        let _ = stream.flush();
    } else {
        let not_found = b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found";
        let _ = stream.write_all(not_found);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(feature = "client-edition", not(feature = "server-edition")))]
    {
        // LIGHTWEIGHT CLIENT EDITION:
        // No PostgreSQL, No LAN HTTP Server, No Firewall modification, No hidden background server!
        tauri::Builder::default()
            .setup(|app| {
                let _ = GLOBAL_APP_HANDLE.set(app.handle().clone());
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                get_app_edition,
                get_installer_config,
                get_postgres_status,
                get_system_network_info,
                start_lan_server,
                get_server_license_info,
                activate_server_license,
                replace_central_db_direct,
                save_local_backup_file,
                exit_app_completely,
                show_main_window,
                get_windows_autostart_status,
                set_windows_autostart
            ])
            .run(tauri::generate_context!())
            .expect("error while running Arka POS Client application");
        return;
    }

    #[cfg(not(all(feature = "client-edition", not(feature = "server-edition"))))]
    {
        let mut initial_port: u16 = 3000;
        let mut has_host_port_config = false;

        // 1. Check Windows Server Installer config first (user-chosen port during setup or updated in Settings)
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let inst_cfg = PathBuf::from(&local_app_data)
                .join("ArkaPOS")
                .join("installer-config.json");
            if let Ok(raw) = fs::read_to_string(&inst_cfg) {
                let clean = raw.trim_start_matches('\u{feff}').trim();
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(clean) {
                    if let Some(p) = json.get("serverPort").and_then(|v| v.as_u64()) {
                        if p >= 80 && p <= 65535 {
                            initial_port = p as u16;
                            has_host_port_config = true;
                        }
                    }
                }
            }
        }

        // 2. Check runtime network config override if installer-config wasn't present
        if !has_host_port_config {
            let config_candidates = [
                get_app_data_dir().join("arka-network-config.json"),
                PathBuf::from("data/arka-network-config.json"),
            ];
            for cfg_path in &config_candidates {
                if let Ok(raw) = fs::read_to_string(cfg_path) {
                    let clean = raw.trim_start_matches('\u{feff}').trim();
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(clean) {
                        if let Some(p) = json.get("port").and_then(|v| v.as_u64()) {
                            if p >= 80 && p <= 65535 {
                                initial_port = p as u16;
                                has_host_port_config = true;
                                break;
                            }
                        }
                    }
                }
            }
        }

        // 3. Initialize PostgreSQL (auto-migrating any legacy arka_db.json).
        // Use DB saved localServerPort ONLY if no explicit installer/host port config exists yet.
        {
            let mutex = get_central_db_mutex();
            let guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
            if !has_host_port_config {
                if let Some(settings_arr) = guard.get("data").and_then(|d| d.get("settings")).and_then(|s| s.as_array()) {
                    if let Some(first_setting) = settings_arr.last() {
                        if let Some(p) = first_setting.get("localServerPort").and_then(|v| v.as_u64()) {
                            if p >= 80 && p <= 65535 {
                                initial_port = p as u16;
                            }
                        }
                    }
                }
            }
        }

        ACTIVE_SERVER_PORT.store(initial_port, Ordering::Relaxed);

        // Warm up hardware ID in a background thread so window startup is 100% instant
        std::thread::spawn(|| {
            let _ = get_hardware_machine_id();
        });

        // Listen on both configured initial_port and default 3000 so local & LAN requests never miss
        ensure_lan_server_listening(initial_port);
        if initial_port != 3000 {
            ensure_lan_server_listening(3000);
        }

        tauri::Builder::default()
            .setup(|app| {
                let _ = GLOBAL_APP_HANDLE.set(app.handle().clone());

                // 1. Check if launched on Windows reboot (--autostart / --minimized)
                let args: Vec<String> = std::env::args().collect();
                let is_background = args.iter().any(|a| a == "--autostart" || a == "--minimized" || a == "--background");
                if is_background {
                    if let Some(main_win) = app.get_webview_window("main") {
                        let _ = main_win.hide();
                    }
                }

                // 2. Ensure Windows autostart is automatically configured on first run so PC restart guarantees server availability
                #[cfg(target_os = "windows")]
                {
                    if let Ok(exe_path) = std::env::current_exe() {
                        let cmd_val = format!("\"{}\" --autostart", exe_path.to_string_lossy());
                        use std::os::windows::process::CommandExt;
                        const CREATE_NO_WINDOW: u32 = 0x08000000;
                        let _ = Command::new("reg")
                            .args(&[
                                "add",
                                "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                                "/v",
                                "ArkaRestaurantPOSServer",
                                "/t",
                                "REG_SZ",
                                "/d",
                                &cmd_val,
                                "/f",
                            ])
                            .creation_flags(CREATE_NO_WINDOW)
                            .output();
                    }
                }

                Ok(())
            })
            .on_window_event(|window, event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // DO NOT TERMINATE THE PROCESS!
                    // Closing the window only hides it. The background LAN HTTP server, PostgreSQL database, and client connections continue running 24/7!
                    if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                        let _ = webview.eval("try{window.dispatchEvent(new Event('arka_app_closed'));}catch(e){}");
                    }
                    api.prevent_close();
                    let _ = window.hide();
                }
            })
            .invoke_handler(tauri::generate_handler![
                get_app_edition,
                get_installer_config,
                get_postgres_status,
                get_system_network_info,
                start_lan_server,
                get_server_license_info,
                activate_server_license,
                replace_central_db_direct,
                save_local_backup_file,
                exit_app_completely,
                show_main_window,
                get_windows_autostart_status,
                set_windows_autostart
            ])
            .run(tauri::generate_context!())
            .expect("error while running Arka POS Server application");
    }
}

