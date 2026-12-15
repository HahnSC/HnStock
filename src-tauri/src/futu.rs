use anyhow::{anyhow, Context, Result};
use reqwest::Client;
use serde_json::Value;
use std::sync::Arc;

use crate::auth::AuthManager;
use crate::models::Candle;

const API_BASE: &str = "https://webapi.futunn.com";
pub const QUOTE_WS_URL: &str = "wss://webapi-quote.futunn.com/ws";

#[derive(Clone)]
pub struct FutuClient {
    http: Client,
    auth: Arc<AuthManager>,
}

impl FutuClient {
    pub fn new(http: Client, auth: Arc<AuthManager>) -> Self {
        Self { http, auth }
    }

    pub async fn access_token(&self) -> Result<String> {
        self.auth.access_token().await
    }

    pub async fn get_json(&self, path: &str, query: &[(&str, String)]) -> Result<Value> {
        let token = self.auth.access_token().await?;
        let url = format!("{}{}", API_BASE, path);
        let response = self
            .http
            .get(&url)
            .bearer_auth(token)
            .query(query)
            .send()
            .await
            .with_context(|| format!("请求富途接口失败：{}", path))?;
        let status = response.status();
        let text = response.text().await.context("读取富途响应失败")?;
        if !status.is_success() {
            return Err(anyhow!(
                "富途接口 HTTP {}：{}",
                status,
                compact_error(&text)
            ));
        }
        let value: Value = serde_json::from_str(&text)
            .with_context(|| format!("富途响应不是有效 JSON：{}", compact_error(&text)))?;
        let ret_code = value
            .get("ret_code")
            .or_else(|| value.get("code"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        if ret_code != 0 {
            let message = value
                .get("ret_msg")
                .or_else(|| value.get("message"))
                .and_then(|x| x.as_str())
                .unwrap_or("未知错误");
            return Err(anyhow!("富途接口错误 {}：{}", ret_code, message));
        }
        Ok(value)
    }

    pub async fn post_json(&self, path: &str, body: &Value) -> Result<Value> {
        let token = self.auth.access_token().await?;
        let url = format!("{}{}", API_BASE, path);
        let response = self
            .http
            .post(&url)
            .bearer_auth(token)
            .json(body)
            .send()
            .await
            .with_context(|| format!("请求富途接口失败：{}", path))?;
        let status = response.status();
        let text = response.text().await.context("读取富途响应失败")?;
        if !status.is_success() {
            return Err(anyhow!(
                "富途接口 HTTP {}：{}",
                status,
                compact_error(&text)
            ));
        }
        let value: Value = serde_json::from_str(&text)
            .with_context(|| format!("富途响应不是有效 JSON：{}", compact_error(&text)))?;
        let ret_code = value
            .get("ret_code")
            .or_else(|| value.get("code"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        if ret_code != 0 {
            let message = value
                .get("ret_msg")
                .or_else(|| value.get("message"))
                .and_then(|x| x.as_str())
                .unwrap_or("未知错误");
            return Err(anyhow!("富途接口错误 {}：{}", ret_code, message));
        }
        Ok(value)
    }

    pub async fn order_book(&self, symbol: &str, num: u32) -> Result<Value> {
        self.post_json(
            "/api/v1.0/quote/order-book",
            &serde_json::json!({"code": symbol, "num": num.clamp(1, 60)}),
        )
        .await
    }

    pub async fn history_kline(&self, symbol: &str, ktype: i32, num: u32) -> Result<Value> {
        let end = chrono::Local::now().format("%Y-%m-%d").to_string();
        let path = format!(
            "/api/v1.0/quote/{}/history-kline",
            urlencoding::encode(symbol)
        );
        self.get_json(
            &path,
            &[
                ("end", end),
                ("ktype", ktype.to_string()),
                ("autype", "1".to_string()),
                ("num", num.to_string()),
            ],
        )
        .await
    }

    pub async fn history_minute_kline(&self, symbol: &str, ktype: i32, num: u32) -> Result<Value> {
        let end = (chrono::Local::now() + chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        let path = format!(
            "/api/v1.0/quote/{}/history-kline",
            urlencoding::encode(symbol)
        );
        self.get_json(
            &path,
            &[
                ("end", end),
                ("ktype", ktype.to_string()),
                ("autype", "1".to_string()),
                ("num", num.to_string()),
            ],
        )
        .await
    }

    pub async fn cur_kline(&self, symbol: &str, ktype: i32, num: u32) -> Result<Value> {
        let path = format!("/api/v1.0/quote/{}/cur-kline", urlencoding::encode(symbol));
        self.get_json(
            &path,
            &[
                ("num", num.to_string()),
                ("ktype", ktype.to_string()),
                ("autype", "1".to_string()),
            ],
        )
        .await
    }

    pub async fn capital_flow(&self, symbol: &str) -> Result<Value> {
        let path = format!(
            "/api/v1.0/quote/{}/capital-flow",
            urlencoding::encode(symbol)
        );
        self.get_json(&path, &[]).await
    }

    pub async fn capital_distribution(&self, symbol: &str) -> Result<Value> {
        let path = format!(
            "/api/v1.0/quote/{}/capital-distribution",
            urlencoding::encode(symbol)
        );
        self.get_json(&path, &[]).await
    }

    pub async fn rt_ticker(&self, symbol: &str, num: u32) -> Result<Value> {
        let path = format!("/api/v1.0/quote/{}/rt-ticker", urlencoding::encode(symbol));
        self.get_json(&path, &[("num", num.to_string())]).await
    }
}

pub fn normalize_symbol(input: &str) -> String {
    let trimmed = input.trim().to_uppercase();
    if trimmed.is_empty() {
        return trimmed;
    }
    if let Some((left, right)) = trimmed.split_once('.') {
        if is_market_prefix(left) && !right.is_empty() {
            return format!("{}.{}", left, right);
        }
        if is_market_prefix(right) && !left.is_empty() {
            return format!("{}.{}", right, left);
        }
        return trimmed;
    }

    let digits = first_digit_run(&trimmed, 6);
    if let Some(code) = digits {
        let has_sh_hint =
            trimmed.contains("SH") || trimmed.contains('沪') || trimmed.contains("SSE");
        let has_sz_hint =
            trimmed.contains("SZ") || trimmed.contains('深') || trimmed.contains("SZSE");
        if has_sh_hint && !has_sz_hint {
            return format!("SH.{}", code);
        }
        if has_sz_hint && !has_sh_hint {
            return format!("SZ.{}", code);
        }
        if code.starts_with('5') || code.starts_with('6') || code.starts_with('9') {
            return format!("SH.{}", code);
        }
        if code.starts_with('0')
            || code.starts_with('1')
            || code.starts_with('2')
            || code.starts_with('3')
        {
            return format!("SZ.{}", code);
        }
    }
    trimmed
}

fn is_market_prefix(value: &str) -> bool {
    matches!(
        value,
        "HK" | "US" | "SH" | "SZ" | "BJ" | "SG" | "JP" | "BMS" | "KR" | "FX" | "CC"
    )
}

fn first_digit_run(value: &str, len: usize) -> Option<String> {
    let mut current = String::new();
    for ch in value.chars() {
        if ch.is_ascii_digit() {
            current.push(ch);
            if current.len() == len {
                return Some(current);
            }
        } else {
            current.clear();
        }
    }
    None
}

pub fn parse_candles(value: &Value) -> Vec<Candle> {
    let Some(data) = value.get("data") else {
        return Vec::new();
    };
    let precision = data
        .get("volume_precision")
        .and_then(|x| x.as_i64())
        .unwrap_or(0) as i32;
    let mut candles: Vec<Candle> = data
        .get("kline_list")
        .and_then(|x| x.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| Candle::from_rest(item, precision))
                .collect()
        })
        .unwrap_or_default();
    candles.sort_by_key(|x| x.time_key);
    candles.dedup_by_key(|x| x.time_key);
    candles
}

fn compact_error(text: &str) -> String {
    let single_line = text.replace('\n', " ");
    let mut chars = single_line.chars().take(500).collect::<String>();
    if single_line.chars().count() > 500 {
        chars.push_str("...");
    }
    chars
}

#[cfg(test)]
mod tests {
    use super::normalize_symbol;

    #[test]
    fn normalizes_mainland_etf_symbol() {
        assert_eq!(normalize_symbol("588170"), "SH.588170");
        assert_eq!(normalize_symbol("sh.588170"), "SH.588170");
        assert_eq!(normalize_symbol("588170 SH"), "SH.588170");
        assert_eq!(normalize_symbol("588170.SH"), "SH.588170");
    }

    #[test]
    fn parses_current_kline_price_field_names() {
        let value = serde_json::json!({
            "data": {
                "volume_precision": 0,
                "kline_list": [{
                    "time_key": 1710000000000i64,
                    "date": 20240416,
                    "open_price": 1.1,
                    "high_price": 1.2,
                    "low_price": 1.0,
                    "close_price": 1.15,
                    "volume": 100,
                    "turnover": 115.0
                }]
            }
        });
        let candles = super::parse_candles(&value);
        assert_eq!(candles.len(), 1);
        assert_eq!(candles[0].open, 1.1);
        assert_eq!(candles[0].close, 1.15);
    }
}
