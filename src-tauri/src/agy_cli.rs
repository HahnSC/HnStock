use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const AGY_TIMEOUT_SECS: u64 = 240;
const AGY_MODELS_TIMEOUT_SECS: u64 = 25;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyCliStatus {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgyModelOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgyAnalysisResult {
    pub ok: bool,
    pub cli_path: String,
    pub model: Option<String>,
    pub duration_ms: u64,
    pub output: String,
    pub error: Option<String>,
}

fn augmented_path() -> String {
    let current = std::env::var("PATH").unwrap_or_default();
    let mut extras: Vec<String> = Vec::new();
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            extras.push(home.join(".local/bin").to_string_lossy().into_owned());
            extras.push(
                home.join(".gemini/antigravity/bin")
                    .to_string_lossy()
                    .into_owned(),
            );
            extras.push(home.join("bin").to_string_lossy().into_owned());
        }
        extras.push("/opt/homebrew/bin".to_string());
        extras.push("/usr/local/bin".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(profile) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            extras.push(profile.join(".local\\bin").to_string_lossy().into_owned());
            extras.push(
                profile
                    .join(".gemini\\antigravity\\bin")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    let sep = if cfg!(target_os = "windows") {
        ";"
    } else {
        ":"
    };
    let mut parts: Vec<String> = Vec::new();
    if !current.is_empty() {
        parts.push(current);
    }
    for dir in extras {
        if !parts.iter().any(|p| p == &dir) && Path::new(&dir).is_dir() {
            parts.push(dir);
        }
    }
    parts.join(sep)
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = path.metadata() {
            return meta.permissions().mode() & 0o111 != 0;
        }
    }
    true
}

fn resolve_agy_path(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = PathBuf::from(raw);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
        return None;
    }

    let bin_name = if cfg!(target_os = "windows") {
        "agy.exe"
    } else {
        "agy"
    };

    let path_env = augmented_path();
    for dir in std::env::split_paths(&path_env) {
        let candidate = dir.join(bin_name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn configure_command(path: &Path) -> Command {
    let mut cmd = Command::new(path);
    cmd.env("PATH", augmented_path());
    cmd.env("NO_COLOR", "1");
    cmd
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

pub fn parse_agy_models_output(raw: &str) -> Vec<AgyModelOption> {
    let cleaned = strip_ansi(raw);
    let mut models = Vec::new();
    for line in cleaned.lines() {
        let segment = line.rsplit('\r').next().unwrap_or(line).trim();
        if segment.is_empty()
            || segment.starts_with("Fetching")
            || segment.starts_with("Available")
            || segment.contains("Fetching available models")
        {
            continue;
        }
        let mut parts = segment.splitn(2, char::is_whitespace);
        let id = parts.next().unwrap_or("").trim();
        let rest = parts.next().unwrap_or("").trim();
        if id.is_empty()
            || !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        {
            continue;
        }
        if !id.contains('-') && rest.is_empty() {
            continue;
        }
        let label = if rest.is_empty() {
            id.to_string()
        } else {
            rest.to_string()
        };
        if !models.iter().any(|m: &AgyModelOption| m.id == id) {
            models.push(AgyModelOption {
                id: id.to_string(),
                label,
            });
        }
    }
    models
}

pub fn check_cli(custom_path: Option<&str>) -> AgyCliStatus {
    let trimmed_custom = custom_path.map(str::trim).filter(|s| !s.is_empty());
    let Some(path) = resolve_agy_path(trimmed_custom) else {
        let msg = if let Some(custom) = trimmed_custom {
            format!("未找到指定的 agy 可执行文件: {custom}")
        } else {
            "未检测到本地 agy CLI，请先安装 Antigravity CLI 或填写自定义路径".to_string()
        };
        return AgyCliStatus {
            available: false,
            path: None,
            version: None,
            error: Some(msg),
        };
    };

    let version = configure_command(&path)
        .arg("--version")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .ok()
        .and_then(|out| {
            let text = strip_ansi(&String::from_utf8_lossy(&out.stdout))
                .trim()
                .to_string();
            text.lines()
                .next()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });

    AgyCliStatus {
        available: true,
        path: Some(path.to_string_lossy().into_owned()),
        version,
        error: None,
    }
}

fn run_with_timeout(
    mut cmd: Command,
    stdin_payload: Option<&str>,
    timeout_secs: u64,
) -> Result<(Option<i32>, bool, String, String), String> {
    cmd.stdin(if stdin_payload.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|err| format!("启动 agy 失败: {err}"))?;

    if let (Some(payload), Some(mut stdin)) = (stdin_payload, child.stdin.take()) {
        let bytes = payload.as_bytes().to_vec();
        std::thread::spawn(move || {
            let _ = stdin.write_all(&bytes);
            let _ = stdin.flush();
        });
    }

    let stdout_handle = child.stdout.take().map(|mut out| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = out.read_to_string(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|mut err| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = err.read_to_string(&mut buf);
            buf
        })
    });

    let start = Instant::now();
    let timeout = Duration::from_secs(timeout_secs);
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if start.elapsed() >= timeout {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(_) => break None,
        }
    };

    let stdout_str = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr_str = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok((
        status.and_then(|s| s.code()),
        timed_out,
        stdout_str,
        stderr_str,
    ))
}

pub fn list_models(custom_path: Option<&str>) -> Result<Vec<AgyModelOption>, String> {
    let Some(path) = resolve_agy_path(custom_path) else {
        return Err("未检测到本地 agy CLI".to_string());
    };
    let mut cmd = configure_command(&path);
    cmd.arg("models");
    let (code, timed_out, stdout_str, stderr_str) =
        run_with_timeout(cmd, None, AGY_MODELS_TIMEOUT_SECS)?;
    if timed_out {
        return Err("读取 agy 模型列表超时".to_string());
    }
    let models = parse_agy_models_output(&stdout_str);
    if !models.is_empty() {
        return Ok(models);
    }
    let err = strip_ansi(&stderr_str).trim().to_string();
    if !err.is_empty() {
        Err(err)
    } else if code != Some(0) {
        Err(format!(
            "agy models 退出异常 ({code:?})，请先在终端执行 agy login"
        ))
    } else {
        Err("未获取到可用模型，请确认本地 agy 已登录".to_string())
    }
}

pub fn run_analysis(
    prompt: &str,
    custom_path: Option<&str>,
    model: Option<&str>,
) -> AgyAnalysisResult {
    let start = Instant::now();
    let trimmed_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let Some(path) = resolve_agy_path(custom_path) else {
        return AgyAnalysisResult {
            ok: false,
            cli_path: custom_path.unwrap_or("agy").to_string(),
            model: trimmed_model,
            duration_ms: start.elapsed().as_millis() as u64,
            output: String::new(),
            error: Some("未检测到本地 agy CLI，请先安装或在设置中指定路径".to_string()),
        };
    };

    let cli_path_str = path.to_string_lossy().into_owned();
    let mut cmd = configure_command(&path);
    cmd.arg("--disable-slash-commands")
        .arg("--print-timeout")
        .arg("220s");
    if let Some(ref m) = trimmed_model {
        cmd.arg("--model").arg(m);
    }
    cmd.arg(format!("--print={prompt}"));

    let (code, timed_out, stdout_str, stderr_str) =
        match run_with_timeout(cmd, None, AGY_TIMEOUT_SECS) {
            Ok(res) => res,
            Err(err) => {
                return AgyAnalysisResult {
                    ok: false,
                    cli_path: cli_path_str,
                    model: trimmed_model,
                    duration_ms: start.elapsed().as_millis() as u64,
                    output: String::new(),
                    error: Some(err),
                };
            }
        };

    let duration_ms = start.elapsed().as_millis() as u64;
    let trimmed_out = strip_ansi(&stdout_str).trim().to_string();
    let trimmed_err = strip_ansi(&stderr_str).trim().to_string();

    if timed_out {
        return AgyAnalysisResult {
            ok: false,
            cli_path: cli_path_str,
            model: trimmed_model,
            duration_ms,
            output: trimmed_out,
            error: Some(format!("agy 执行超时（>{AGY_TIMEOUT_SECS} 秒）")),
        };
    }

    if code == Some(0) && !trimmed_out.is_empty() {
        AgyAnalysisResult {
            ok: true,
            cli_path: cli_path_str,
            model: trimmed_model,
            duration_ms,
            output: trimmed_out,
            error: None,
        }
    } else {
        let err_msg = if !trimmed_err.is_empty() {
            trimmed_err
        } else if code != Some(0) {
            format!("agy 异常退出 ({code:?})，请确认本地 agy 已登录")
        } else {
            "agy 返回内容为空".to_string()
        };
        AgyAnalysisResult {
            ok: false,
            cli_path: cli_path_str,
            model: trimmed_model,
            duration_ms,
            output: trimmed_out,
            error: Some(err_msg),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_agy_models_output;

    #[test]
    fn parses_agy_models_with_spinner_and_ansi() {
        let raw = "\r⠋ Fetching available models...\r\x1b[2Kgemini-4-neon-medium          Gemini Neon (Medium)\nclaude-sonnet-5-5-high        Claude Sonnet 5.5 (High)\n";
        let models = parse_agy_models_output(raw);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "gemini-4-neon-medium");
        assert_eq!(models[0].label, "Gemini Neon (Medium)");
        assert_eq!(models[1].id, "claude-sonnet-5-5-high");
        assert_eq!(models[1].label, "Claude Sonnet 5.5 (High)");
    }
}
