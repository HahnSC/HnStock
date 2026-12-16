use anyhow::{anyhow, Context, Result};
use reqwest::Client;
use serde_json::Value;
use std::sync::Arc;

use crate::auth::AuthManager;
use crate::market::rest_autype;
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
                ("autype", rest_autype(symbol).to_string()),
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
                ("autype", rest_autype(symbol).to_string()),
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
                ("autype", rest_autype(symbol).to_string()),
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

    let compact = trimmed
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect::<String>();
    if is_forex_pair_code(&compact) {
        return format!("FX.{}", compact);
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

fn is_forex_pair_code(value: &str) -> bool {
    if value.len() != 6 || !value.chars().all(|ch| ch.is_ascii_alphabetic()) {
        return false;
    }
    const CURRENCIES: &[&str] = &[
        "XAU", "XAG", "XPT", "XPD", "USD", "EUR", "JPY", "GBP", "CHF", "CAD", "AUD", "NZD", "CNH",
        "CNY", "HKD", "SGD", "SEK", "NOK", "DKK", "MXN", "ZAR", "TRY", "INR", "KRW", "TWD", "THB",
        "IDR", "MYR", "PHP", "VND", "PLN", "HUF", "CZK", "ILS", "RUB", "BRL",
    ];
    let (base, quote) = value.split_at(3);
    CURRENCIES.contains(&base) && CURRENCIES.contains(&quote) && base != quote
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
    fn normalizes_forex_and_precious_metal_symbols() {
        assert_eq!(normalize_symbol("XAUUSD"), "FX.XAUUSD");
        assert_eq!(normalize_symbol("xau/usd"), "FX.XAUUSD");
        assert_eq!(normalize_symbol("EURUSD"), "FX.EURUSD");
        assert_eq!(normalize_symbol("USDXAU"), "FX.USDXAU");
        assert_eq!(normalize_symbol("xauusd.fx"), "FX.XAUUSD");
        assert_eq!(normalize_symbol("FX.USDCNH"), "FX.USDCNH");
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

    #[tokio::test]
    #[ignore = "live Futu API test; requires a locally authorized OAuth token"]
    async fn live_multi_timeframe_ktypes_return_data() {
        use std::sync::Arc;

        let http = reqwest::Client::new();
        let auth = Arc::new(
            crate::auth::AuthManager::new(http.clone(), &std::env::temp_dir())
                .expect("auth manager"),
        );
        let client = super::FutuClient::new(http, auth);
        for (ktype, label) in [
            (101, "1s"),
            (10, "3m"),
            (26, "10m"),
            (14, "120m"),
            (29, "180m"),
            (15, "240m"),
            (11, "1Q"),
            (5, "1Y"),
        ] {
            tokio::time::sleep(std::time::Duration::from_millis(900)).await;
            let value = client
                .cur_kline("SH.588170", ktype, 3)
                .await
                .unwrap_or_else(|error| panic!("{label} cur-kline failed: {error}"));
            let candles = super::parse_candles(&value);
            assert!(
                !candles.is_empty(),
                "{label} ktype={ktype} should return recent candles"
            );
            assert!(
                candles
                    .windows(2)
                    .all(|pair| pair[0].time_key < pair[1].time_key),
                "{label} candles should be unique and sorted"
            );
        }
    }

    #[tokio::test]
    #[ignore = "live Futu API test; requires a locally authorized OAuth token"]
    async fn live_fx_xauusd_rest_endpoints_return_unadjusted_klines() {
        use std::sync::Arc;

        let http = reqwest::Client::new();
        let auth = Arc::new(
            crate::auth::AuthManager::new(http.clone(), &std::env::temp_dir())
                .expect("auth manager"),
        );
        let client = super::FutuClient::new(http, auth);
        let minute = client
            .cur_kline("FX.XAUUSD", 6, 5)
            .await
            .expect("FX.XAUUSD 5m cur-kline");
        let minute_candles = super::parse_candles(&minute);
        assert!(
            !minute_candles.is_empty(),
            "5m kline_list should not be empty"
        );
        assert!(minute_candles.iter().all(|candle| {
            candle.date == crate::market::trading_date_key("FX.XAUUSD", candle.time_key)
        }));

        let daily = client
            .history_kline("FX.XAUUSD", 2, 370)
            .await
            .expect("FX.XAUUSD daily history-kline");
        let daily_candles = super::parse_candles(&daily);
        assert!(
            !daily_candles.is_empty(),
            "daily kline_list should not be empty"
        );
        assert!(daily_candles.iter().all(|candle| {
            candle.date == crate::market::trading_date_key("FX.XAUUSD", candle.time_key)
        }));
        let quant = crate::quant::analyze_quant_for_symbol("FX.XAUUSD", &daily_candles);
        assert!(
            quant.available,
            "FX daily quant should have enough completed bars"
        );
        assert!(!quant.factors.iter().any(|factor| factor.key == "obv_trend"));
    }
}
