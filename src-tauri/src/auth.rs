use anyhow::{anyhow, Context, Result};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock};
use tokio::time::{timeout, Duration};
use uuid::Uuid;

use crate::models::AuthStatus;

const API_BASE: &str = "https://webapi.futunn.com";
const REDIRECT_URI: &str = "http://127.0.0.1:60355/callback";
const KEYCHAIN_SERVICE: &str = "HnStockViewOAuth";
const KEYCHAIN_USER: &str = "futu-oauth-token-v2";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ClientConfig {
    client_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredToken {
    #[serde(default)]
    client_id: Option<String>,
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<i64>,
    scope: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct AuthState {
    client_id: Option<String>,
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_at: Option<i64>,
    scope: Option<String>,
    manual_token: bool,
}

pub struct AuthManager {
    http: Client,
    config_path: PathBuf,
    state: RwLock<AuthState>,
    oauth_lock: Mutex<()>,
    refresh_lock: Mutex<()>,
}

impl AuthManager {
    pub fn new(http: Client, config_dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(config_dir).context("创建应用配置目录失败")?;
        let config_path = config_dir.join("futu_oauth_client.json");
        let mut config = load_client_config_with_migration(&config_path);
        let stored = load_stored_token().ok().flatten();
        if config.client_id.is_none() {
            if let Some(client_id) = stored.as_ref().and_then(|token| token.client_id.clone()) {
                config.client_id = Some(client_id);
                let _ = write_client_config(&config_path, &config);
            }
        }
        let state = AuthState {
            client_id: config.client_id,
            access_token: stored.as_ref().map(|x| x.access_token.clone()),
            refresh_token: stored.as_ref().and_then(|x| x.refresh_token.clone()),
            expires_at: stored.as_ref().and_then(|x| x.expires_at),
            scope: stored.as_ref().and_then(|x| x.scope.clone()),
            manual_token: false,
        };
        Ok(Self {
            http,
            config_path,
            state: RwLock::new(state),
            oauth_lock: Mutex::new(()),
            refresh_lock: Mutex::new(()),
        })
    }

    pub async fn status(&self) -> AuthStatus {
        let state = self.state.read().await;
        AuthStatus {
            authenticated: state.access_token.is_some(),
            has_refresh_token: state.refresh_token.is_some(),
            scope: state.scope.clone(),
            expires_at: state.expires_at,
            message: if state.access_token.is_some() {
                if state.manual_token {
                    "已使用手动 Token".to_string()
                } else {
                    "已完成授权".to_string()
                }
            } else {
                "未授权".to_string()
            },
        }
    }

    pub async fn set_manual_token(&self, token: String) -> Result<AuthStatus> {
        let token = token
            .trim()
            .trim_start_matches("Bearer ")
            .trim()
            .to_string();
        if token.len() < 12 {
            return Err(anyhow!("Token 长度过短，请确认粘贴的是 access_token"));
        }
        let mut state = self.state.write().await;
        state.access_token = Some(token);
        state.refresh_token = None;
        state.expires_at = None;
        state.scope = None;
        state.manual_token = true;
        drop(state);
        Ok(self.status().await)
    }

    pub async fn clear(&self) -> Result<AuthStatus> {
        let mut state = self.state.write().await;
        state.access_token = None;
        state.refresh_token = None;
        state.expires_at = None;
        state.scope = None;
        state.manual_token = false;
        let _ = delete_stored_token();
        drop(state);
        Ok(self.status().await)
    }

    pub async fn begin_oauth(&self) -> Result<AuthStatus> {
        let _oauth_guard = self.oauth_lock.lock().await;
        let client_id = self.get_or_register_client().await?;
        let state_token = random_hex(32);
        let verifier = random_hex(64);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let authorize_url = format!(
            "{}/oauth2/authorize/confirm?client_id={}&code_challenge={}&code_challenge_method=S256&redirect_uri={}&response_type=code&state={}",
            API_BASE,
            urlencoding::encode(&client_id),
            urlencoding::encode(&challenge),
            urlencoding::encode(REDIRECT_URI),
            urlencoding::encode(&state_token)
        );

        let listener = TcpListener::bind("127.0.0.1:60355")
            .await
            .context("无法监听 127.0.0.1:60355；请关闭占用该端口的程序后重试")?;
        webbrowser::open(&authorize_url).context("无法打开系统浏览器进行授权")?;

        let (code, callback_state) = timeout(Duration::from_secs(300), wait_for_callback(listener))
            .await
            .context("等待授权回调超时")??;
        if callback_state != state_token {
            return Err(anyhow!("OAuth state 校验失败，已中止授权"));
        }
        self.exchange_code(&client_id, &code, &verifier).await?;
        Ok(self.status().await)
    }

    async fn get_or_register_client(&self) -> Result<String> {
        if let Some(client_id) = self.state.read().await.client_id.clone() {
            return Ok(client_id);
        }
        let body = serde_json::json!({
            "redirect_uris": [REDIRECT_URI],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "client_name": "HnStockView"
        });
        let response = self
            .http
            .post(format!("{}/oauth2/register", API_BASE))
            .json(&body)
            .send()
            .await
            .context("注册 OAuth Client 请求失败")?;
        let status = response.status();
        let text = response
            .text()
            .await
            .context("读取 OAuth Client 注册响应失败")?;
        if !status.is_success() {
            return Err(anyhow!("注册 OAuth Client 失败：HTTP {} {}", status, text));
        }
        let value: serde_json::Value =
            serde_json::from_str(&text).context("OAuth Client 注册响应不是有效 JSON")?;
        let client_id = value
            .get("client_id")
            .and_then(|x| x.as_str())
            .ok_or_else(|| anyhow!("OAuth Client 注册响应缺少 client_id"))?
            .to_string();
        let config = ClientConfig {
            client_id: Some(client_id.clone()),
        };
        write_client_config(&self.config_path, &config)?;
        self.state.write().await.client_id = Some(client_id.clone());
        Ok(client_id)
    }

    async fn exchange_code(&self, client_id: &str, code: &str, verifier: &str) -> Result<()> {
        let params = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("code_verifier", verifier),
        ];
        let response = self
            .http
            .post(format!("{}/oauth2/token", API_BASE))
            .form(&params)
            .send()
            .await
            .context("换取 access_token 请求失败")?;
        let status = response.status();
        let text = response.text().await.context("读取 Token 响应失败")?;
        if !status.is_success() {
            return Err(anyhow!("换取 access_token 失败：HTTP {} {}", status, text));
        }
        let value: serde_json::Value =
            serde_json::from_str(&text).context("Token 响应不是有效 JSON")?;
        if let Some(error) = value.get("error").and_then(|x| x.as_str()) {
            let description = value
                .get("error_description")
                .and_then(|x| x.as_str())
                .unwrap_or(error);
            return Err(anyhow!("换取 access_token 失败：{}", description));
        }
        let access_token = value
            .get("access_token")
            .and_then(|x| x.as_str())
            .ok_or_else(|| anyhow!("Token 响应缺少 access_token"))?
            .to_string();
        let refresh_token = value
            .get("refresh_token")
            .and_then(|x| x.as_str())
            .map(str::to_string);
        let expires_in = value
            .get("expires_in")
            .and_then(|x| x.as_i64())
            .unwrap_or(7200);
        let scope = value
            .get("scope")
            .and_then(|x| x.as_str())
            .map(str::to_string);
        let stored = StoredToken {
            client_id: Some(client_id.to_string()),
            access_token,
            refresh_token,
            expires_at: Some(now_ms() + expires_in * 1000),
            scope,
        };
        if let Err(error) = save_stored_token(&stored) {
            eprintln!(
                "warning: unable to store OAuth token in system keychain: {}",
                error
            );
        }
        let mut state = self.state.write().await;
        state.access_token = Some(stored.access_token);
        state.refresh_token = stored.refresh_token;
        state.expires_at = stored.expires_at;
        state.scope = stored.scope;
        state.manual_token = false;
        Ok(())
    }

    pub async fn access_token(&self) -> Result<String> {
        let snapshot = self.state.read().await.clone();
        if let Some(token) = snapshot.access_token.clone() {
            let expiring = snapshot
                .expires_at
                .map(|expires_at| expires_at <= now_ms() + 120_000)
                .unwrap_or(false);
            if !expiring {
                return Ok(token);
            }
        }
        if snapshot.refresh_token.is_some() {
            return self.refresh_access_token().await;
        }
        if let Some(token) = snapshot.access_token {
            if snapshot.expires_at.is_none() {
                return Ok(token);
            }
        }
        Err(anyhow!(
            "没有可用 access_token；请先完成 OAuth 授权或粘贴手动 Token"
        ))
    }

    async fn refresh_access_token(&self) -> Result<String> {
        let _refresh_guard = self.refresh_lock.lock().await;
        let snapshot = self.state.read().await.clone();
        if let Some(token) = snapshot.access_token.clone() {
            let expiring = snapshot
                .expires_at
                .map(|expires_at| expires_at <= now_ms() + 120_000)
                .unwrap_or(false);
            if !expiring {
                return Ok(token);
            }
        }
        let refresh_token = snapshot
            .refresh_token
            .clone()
            .ok_or_else(|| anyhow!("缺少 refresh_token，请重新授权"))?;
        let client_id = snapshot
            .client_id
            .clone()
            .ok_or_else(|| anyhow!("缺少 OAuth client_id，请重新授权"))?;
        let params = [
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.as_str()),
            ("client_id", client_id.as_str()),
        ];
        let response = self
            .http
            .post(format!("{}/oauth2/token", API_BASE))
            .form(&params)
            .send()
            .await
            .context("刷新 access_token 请求失败")?;
        let status = response.status();
        let text = response.text().await.context("读取刷新 Token 响应失败")?;
        if !status.is_success() {
            return Err(anyhow!("刷新 access_token 失败：HTTP {} {}", status, text));
        }
        let value: serde_json::Value =
            serde_json::from_str(&text).context("刷新 Token 响应不是有效 JSON")?;
        if let Some(error) = value.get("error").and_then(|x| x.as_str()) {
            let description = value
                .get("error_description")
                .and_then(|x| x.as_str())
                .unwrap_or(error);
            return Err(anyhow!("刷新 access_token 失败：{}", description));
        }
        let access_token = value
            .get("access_token")
            .and_then(|x| x.as_str())
            .ok_or_else(|| anyhow!("刷新 Token 响应缺少 access_token"))?
            .to_string();
        let expires_in = value
            .get("expires_in")
            .and_then(|x| x.as_i64())
            .unwrap_or(7200);
        let scope = value
            .get("scope")
            .and_then(|x| x.as_str())
            .map(str::to_string)
            .or(snapshot.scope);
        let rotated_refresh_token = value
            .get("refresh_token")
            .and_then(|x| x.as_str())
            .map(str::to_string)
            .unwrap_or(refresh_token);
        let stored = StoredToken {
            client_id: Some(client_id),
            access_token: access_token.clone(),
            refresh_token: Some(rotated_refresh_token),
            expires_at: Some(now_ms() + expires_in * 1000),
            scope,
        };
        if let Err(error) = save_stored_token(&stored) {
            eprintln!(
                "warning: unable to store refreshed OAuth token in system keychain: {}",
                error
            );
        }
        let mut state = self.state.write().await;
        state.access_token = Some(access_token.clone());
        state.refresh_token = stored.refresh_token;
        state.expires_at = stored.expires_at;
        state.scope = stored.scope;
        state.manual_token = false;
        Ok(access_token)
    }
}

fn load_client_config_with_migration(path: &Path) -> ClientConfig {
    let direct = load_client_config(path);
    if direct.client_id.is_some() {
        return direct;
    }
    let Some(config_dir) = path.parent() else {
        return direct;
    };
    let config_root = config_dir.parent().unwrap_or(config_dir);
    let Some(file_name) = path.file_name() else {
        return direct;
    };
    for legacy_dir in ["com.hnstockview.app", "com.hnstockview.desktop"] {
        let candidate = config_root.join(legacy_dir).join(file_name);
        if candidate == path {
            continue;
        }
        let migrated = load_client_config(&candidate);
        if migrated.client_id.is_some() {
            let _ = write_client_config(path, &migrated);
            return migrated;
        }
    }
    direct
}

fn write_client_config(path: &Path, config: &ClientConfig) -> Result<()> {
    std::fs::write(path, serde_json::to_vec_pretty(config)?).context("保存 OAuth Client 配置失败")
}

fn load_client_config(path: &Path) -> ClientConfig {
    std::fs::read(path)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

fn load_stored_token() -> Result<Option<StoredToken>> {
    let Some(encoded) = platform_get_secret()? else {
        return Ok(None);
    };
    Ok(Some(decode_stored_token(&encoded)?))
}

fn save_stored_token(token: &StoredToken) -> Result<()> {
    platform_set_secret(&encode_stored_token(token)?)
}

fn delete_stored_token() -> Result<()> {
    platform_delete_secret()
}

fn encode_stored_token(token: &StoredToken) -> Result<String> {
    Ok(STANDARD.encode(serde_json::to_vec(token)?))
}

fn decode_stored_token(encoded: &str) -> Result<StoredToken> {
    let bytes = STANDARD
        .decode(encoded.trim())
        .context("钥匙串中的 OAuth Token 编码无效")?;
    serde_json::from_slice(&bytes).context("钥匙串中的 OAuth Token JSON 无效")
}

#[cfg(target_os = "macos")]
fn platform_get_secret() -> Result<Option<String>> {
    macos_get_secret(KEYCHAIN_SERVICE, KEYCHAIN_USER)
}

#[cfg(target_os = "macos")]
fn macos_get_secret(service: &str, account: &str) -> Result<Option<String>> {
    let output = std::process::Command::new("/usr/bin/security")
        .args(["find-generic-password", "-s", service, "-a", account, "-w"])
        .output()
        .context("无法调用 macOS security 工具读取钥匙串")?;
    if output.status.code() == Some(44) {
        return Ok(None);
    }
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("could not be found") {
            return Ok(None);
        }
        return Err(anyhow!("读取钥匙串失败：{}", stderr.trim()));
    }
    let secret = String::from_utf8(output.stdout)
        .context("钥匙串返回了非 UTF-8 数据")?
        .trim()
        .to_string();
    if secret.is_empty() {
        Ok(None)
    } else {
        Ok(Some(secret))
    }
}

#[cfg(target_os = "macos")]
fn platform_set_secret(secret: &str) -> Result<()> {
    macos_set_secret(KEYCHAIN_SERVICE, KEYCHAIN_USER, secret)
}

#[cfg(target_os = "macos")]
fn macos_set_secret(service: &str, account: &str, secret: &str) -> Result<()> {
    use std::io::Write as _;

    if has_unsafe_security_command_chars(service) || has_unsafe_security_command_chars(account) {
        return Err(anyhow!("钥匙串 service/account 包含不安全字符"));
    }
    if secret.len() > 1800 {
        return Err(anyhow!("OAuth Token 超出钥匙串兼容模式长度限制"));
    }
    let command = format!(
        "add-generic-password -s {service} -a {account} -X {} -U\n",
        hex_encode(secret.as_bytes())
    );
    let mut child = std::process::Command::new("/usr/bin/security")
        .arg("-i")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .context("无法调用 macOS security 工具写入钥匙串")?;
    child
        .stdin
        .as_mut()
        .context("无法连接 security 工具 stdin")?
        .write_all(command.as_bytes())
        .context("向 security 工具写入钥匙串命令失败")?;
    let output = child
        .wait_with_output()
        .context("等待 security 工具写入钥匙串失败")?;
    if !output.status.success() {
        return Err(anyhow!(
            "写入钥匙串失败：security 退出码 {}",
            output.status.code().unwrap_or(-1)
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn platform_delete_secret() -> Result<()> {
    macos_delete_secret(KEYCHAIN_SERVICE, KEYCHAIN_USER)
}

#[cfg(target_os = "macos")]
fn macos_delete_secret(service: &str, account: &str) -> Result<()> {
    let output = std::process::Command::new("/usr/bin/security")
        .args(["delete-generic-password", "-s", service, "-a", account])
        .output()
        .context("无法调用 macOS security 工具删除钥匙串")?;
    if output.status.success() || output.status.code() == Some(44) {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if stderr.contains("could not be found") {
        Ok(())
    } else {
        Err(anyhow!("删除钥匙串失败：{}", stderr.trim()))
    }
}

#[cfg(target_os = "macos")]
fn has_unsafe_security_command_chars(value: &str) -> bool {
    value.chars().any(|ch| {
        ch.is_whitespace()
            || ch.is_control()
            || matches!(
                ch,
                '\'' | '"' | '\\' | '$' | '`' | ';' | '|' | '&' | '<' | '>'
            )
    })
}

#[cfg(target_os = "macos")]
fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

#[cfg(not(target_os = "macos"))]
fn platform_get_secret() -> Result<Option<String>> {
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[cfg(not(target_os = "macos"))]
fn platform_set_secret(secret: &str) -> Result<()> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)?.set_password(secret)?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn platform_delete_secret() -> Result<()> {
    match keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

async fn wait_for_callback(listener: TcpListener) -> Result<(String, String)> {
    loop {
        let (mut socket, _) = listener.accept().await.context("监听 OAuth 回调失败")?;
        let mut buffer = vec![0_u8; 8192];
        let len = socket
            .read(&mut buffer)
            .await
            .context("读取 OAuth 回调失败")?;
        let request = String::from_utf8_lossy(&buffer[..len]).to_string();
        let path = request
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .unwrap_or("");
        if !path.starts_with("/callback") {
            let response =
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            socket.write_all(response.as_bytes()).await.ok();
            continue;
        }
        let html = "<!doctype html><meta charset='utf-8'><title>授权完成</title><body style='font-family:sans-serif;padding:40px'><h2>授权完成</h2><p>可以返回 HnStockView。</p></body>";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            html.len(),
            html
        );
        socket
            .write_all(response.as_bytes())
            .await
            .context("写入 OAuth 回调响应失败")?;
        let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");
        let mut code = None;
        let mut state = None;
        for pair in query.split('&') {
            if let Some((key, value)) = pair.split_once('=') {
                let decoded = urlencoding::decode(value).unwrap_or_default().to_string();
                match key {
                    "code" => code = Some(decoded),
                    "state" => state = Some(decoded),
                    _ => {}
                }
            }
        }
        let code = code.ok_or_else(|| anyhow!("OAuth 回调缺少 code"))?;
        let state = state.ok_or_else(|| anyhow!("OAuth 回调缺少 state"))?;
        return Ok((code, state));
    }
}

fn random_hex(chars: usize) -> String {
    let mut output = String::new();
    while output.len() < chars {
        output.push_str(&Uuid::new_v4().simple().to_string());
    }
    output.truncate(chars);
    output
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|x| x.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_legacy_client_config_into_stable_directory() {
        let root =
            std::env::temp_dir().join(format!("hnstockview-auth-test-{}", Uuid::new_v4().simple()));
        let legacy_dir = root.join("com.hnstockview.app");
        let stable_dir = root.join("HnStockView");
        std::fs::create_dir_all(&legacy_dir).expect("create legacy dir");
        std::fs::create_dir_all(&stable_dir).expect("create stable dir");
        let legacy_path = legacy_dir.join("futu_oauth_client.json");
        let stable_path = stable_dir.join("futu_oauth_client.json");
        std::fs::write(&legacy_path, r#"{"client_id":"client-123"}"#).expect("write legacy");

        let migrated = load_client_config_with_migration(&stable_path);

        assert_eq!(migrated.client_id.as_deref(), Some("client-123"));
        assert!(stable_path.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn stored_token_deserializes_without_client_id() {
        let token: StoredToken = serde_json::from_str(
            r#"{"access_token":"access","refresh_token":"refresh","expires_at":1}"#,
        )
        .expect("legacy token");
        assert_eq!(token.client_id, None);
        assert_eq!(token.refresh_token.as_deref(), Some("refresh"));
    }

    #[test]
    fn stored_token_encoding_roundtrips() {
        let token = StoredToken {
            client_id: Some("client".to_string()),
            access_token: "access".to_string(),
            refresh_token: Some("refresh".to_string()),
            expires_at: Some(123),
            scope: Some("quote".to_string()),
        };
        let decoded =
            decode_stored_token(&encode_stored_token(&token).expect("encode")).expect("decode");
        assert_eq!(decoded.access_token, "access");
        assert_eq!(decoded.refresh_token.as_deref(), Some("refresh"));
        assert_eq!(decoded.expires_at, Some(123));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "writes and deletes a temporary macOS keychain item"]
    fn macos_security_cli_roundtrips_without_keychain_acl() {
        let service = format!("HnStockViewCliTest{}", Uuid::new_v4().simple());
        let account = "devin-test";
        let _ = macos_delete_secret(&service, account);
        macos_set_secret(&service, account, "encoded-test-secret").expect("write test secret");
        let loaded = macos_get_secret(&service, account).expect("read test secret");
        let _ = macos_delete_secret(&service, account);
        assert_eq!(loaded.as_deref(), Some("encoded-test-secret"));
    }
}
