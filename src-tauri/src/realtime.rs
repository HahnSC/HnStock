use anyhow::{anyhow, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpStream;
use tokio::sync::{watch, Mutex};
use tokio::time::{interval, interval_at, sleep, timeout, Duration, Instant};
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

use crate::analysis::analyze_intraday;
use crate::auth::now_ms;
use crate::futu::{FutuClient, QUOTE_WS_URL};
use crate::models::{
    json_f64, json_i64, json_string, Candle, IntradayAnalysis, OrderflowSnapshot, RealtimeEvent,
};
use crate::store::Store;

type WsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct RealtimeHandle {
    stop: watch::Sender<bool>,
    symbol: String,
}

#[derive(Default)]
pub struct RealtimeManager {
    current: Mutex<Option<RealtimeHandle>>,
}

impl RealtimeManager {
    pub async fn start(
        self: &Arc<Self>,
        app: AppHandle,
        client: FutuClient,
        store: Arc<Store>,
        symbol: String,
    ) -> Result<()> {
        let mut guard = self.current.lock().await;
        if let Some(handle) = guard.take() {
            let _ = handle.stop.send(true);
        }
        let (stop, stop_rx) = watch::channel(false);
        let _ = guard.insert(RealtimeHandle {
            stop,
            symbol: symbol.clone(),
        });
        let manager = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            run_realtime(app, manager, client, store, symbol, stop_rx).await;
        });
        Ok(())
    }

    pub async fn stop(&self) -> Result<()> {
        let mut guard = self.current.lock().await;
        if let Some(handle) = guard.take() {
            let _ = handle.stop.send(true);
        }
        Ok(())
    }

    pub async fn running_symbol(&self) -> Option<String> {
        self.current.lock().await.as_ref().map(|x| x.symbol.clone())
    }
}

async fn run_realtime(
    app: AppHandle,
    manager: Arc<RealtimeManager>,
    client: FutuClient,
    store: Arc<Store>,
    symbol: String,
    mut stop_rx: watch::Receiver<bool>,
) {
    let mut backoff_seconds = 2_u64;
    loop {
        if *stop_rx.borrow() {
            break;
        }
        emit_event(
            &app,
            "status",
            &symbol,
            "正在连接行情 WebSocket",
            None,
            None,
        );
        let result = run_connection(&app, &client, &store, &symbol, &mut stop_rx).await;
        if *stop_rx.borrow() {
            break;
        }
        match result {
            Ok(message) => {
                emit_event(
                    &app,
                    "status",
                    &symbol,
                    &format!("连接结束：{}", message),
                    None,
                    None,
                );
                backoff_seconds = 2;
            }
            Err(error) => {
                emit_event(
                    &app,
                    "error",
                    &symbol,
                    &format!("实时连接失败：{}", error),
                    None,
                    None,
                );
            }
        }
        tokio::select! {
            _ = stop_rx.changed() => break,
            _ = sleep(Duration::from_secs(backoff_seconds)) => {}
        }
        backoff_seconds = (backoff_seconds * 2).min(20);
    }
    let mut guard = manager.current.lock().await;
    if guard.as_ref().map(|x| x.symbol.as_str()) == Some(symbol.as_str()) {
        guard.take();
    }
    emit_event(&app, "status", &symbol, "实时连接已停止", None, None);
}

async fn run_connection(
    app: &AppHandle,
    client: &FutuClient,
    store: &Arc<Store>,
    symbol: &str,
    stop_rx: &mut watch::Receiver<bool>,
) -> Result<String> {
    let token = client.access_token().await?;
    let (mut ws, _) = connect_async(QUOTE_WS_URL)
        .await
        .context("连接富途行情 WebSocket 失败")?;
    send_json(
        &mut ws,
        &json!({
            "id": "auth-001",
            "action": "auth",
            "data": {
                "auth_type": "oauth2",
                "authorization": format!("Bearer {}", token)
            }
        }),
    )
    .await?;
    wait_for_auth(&mut ws).await?;
    emit_event(app, "status", symbol, "WebSocket 鉴权成功", None, None);

    send_json(
        &mut ws,
        &json!({
            "id": "sub-001",
            "action": "subscribe",
            "quote": [symbol],
            "ticker": [symbol],
            "order_book": [symbol],
            "kline": [
                {"symbol": symbol, "period": "1m", "adjust": "forward_exclude_dividend"},
                {"symbol": symbol, "period": "5m", "adjust": "forward_exclude_dividend"},
                {"symbol": symbol, "period": "15m", "adjust": "forward_exclude_dividend"}
            ]
        }),
    )
    .await?;
    emit_event(
        app,
        "status",
        symbol,
        "已发送 QUOTE / TICKER / ORDER_BOOK / 1m/5m/15m KLINE 订阅",
        None,
        None,
    );

    let mut push_state = PushState {
        orderflow: LiveOrderflow::default(),
        seen_sequences: HashSet::new(),
        pending_ticks: Vec::new(),
        live_candles: store.load_candles(symbol, 6, 370).unwrap_or_default(),
        last_intraday_emit: Instant::now() - Duration::from_secs(5),
    };
    let mut flush_ticks = interval(Duration::from_millis(900));
    let mut refresh = interval_at(
        Instant::now() + Duration::from_secs(300),
        Duration::from_secs(300),
    );
    let mut protocol_ping = interval_at(
        Instant::now() + Duration::from_secs(20),
        Duration::from_secs(20),
    );
    let mut last_orderflow_emit = Instant::now() - Duration::from_secs(1);

    loop {
        tokio::select! {
            biased;
            changed = stop_rx.changed() => {
                if changed.is_ok() {
                    let _ = send_json(
                        &mut ws,
                        &json!({
                            "id": "unsub-001",
                            "action": "unsubscribe",
                            "quote": [symbol],
                            "ticker": [symbol],
                            "order_book": [symbol],
                            "kline": [
                                {"symbol": symbol, "period": "1m", "adjust": "forward_exclude_dividend"},
                                {"symbol": symbol, "period": "5m", "adjust": "forward_exclude_dividend"},
                                {"symbol": symbol, "period": "15m", "adjust": "forward_exclude_dividend"}
                            ]
                        }),
                    )
                    .await;
                    return Ok("用户停止".to_string());
                }
                return Ok("停止信号关闭".to_string());
            }
            _ = flush_ticks.tick() => {
                if !push_state.pending_ticks.is_empty() {
                    if let Err(error) = store.insert_ticks_json(symbol, &push_state.pending_ticks) {
                        emit_event(app, "error", symbol, &format!("逐笔写入 SQLite 失败：{}", error), None, None);
                    }
                    push_state.pending_ticks.clear();
                }
                if push_state.orderflow.tick_count > 0 && last_orderflow_emit.elapsed() >= Duration::from_millis(250) {
                    emit_event(app, "orderflow", symbol, "主动买卖统计更新", Some(push_state.orderflow.snapshot()), None);
                    last_orderflow_emit = Instant::now();
                }
            }
            _ = protocol_ping.tick() => {
                ws.send(Message::Ping(Vec::new().into())).await.context("发送 WebSocket Ping 失败")?;
            }
            _ = refresh.tick() => {
                match client.access_token().await {
                    Ok(new_token) => {
                        send_json(&mut ws, &json!({
                            "id": format!("refresh-{}", now_ms()),
                            "action": "refresh",
                            "data": {
                                "authorization": format!("Bearer {}", new_token)
                            }
                        })).await?;
                    }
                    Err(error) => emit_event(app, "error", symbol, &format!("刷新 WebSocket 凭证失败：{}", error), None, None),
                }
            }
            message = ws.next() => {
                let Some(message) = message else {
                    return Err(anyhow!("WebSocket 被服务端关闭"));
                };
                let message = message.context("读取 WebSocket 消息失败")?;
                match message {
                    Message::Text(text) => {
                        let value: Value = serde_json::from_str(text.as_ref()).unwrap_or_else(|_| json!({"type":"UNPARSED","raw":text.to_string()}));
                        handle_push_value(
                            app,
                            store,
                            symbol,
                            value,
                            &mut push_state,
                        );
                    }
                    Message::Binary(bytes) => {
                        if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                            handle_push_value(
                                app,
                                store,
                                symbol,
                                value,
                                &mut push_state,
                            );
                        }
                    }
                    Message::Close(frame) => return Err(anyhow!("WebSocket Close：{:?}", frame)),
                    _ => {}
                }
            }
        }
    }
}

struct PushState {
    orderflow: LiveOrderflow,
    seen_sequences: HashSet<i64>,
    pending_ticks: Vec<Value>,
    live_candles: Vec<Candle>,
    last_intraday_emit: Instant,
}

fn handle_push_value(
    app: &AppHandle,
    store: &Arc<Store>,
    symbol: &str,
    value: Value,
    state: &mut PushState,
) {
    let message_type = value.get("type").and_then(|x| x.as_str()).unwrap_or("");
    match message_type {
        "TICKER" => {
            if let Some(tickers) = value
                .pointer("/data/ticker_list")
                .and_then(|x| x.as_array())
            {
                for tick in tickers {
                    let sequence = json_i64(tick, "sequence").unwrap_or(0);
                    if sequence != 0 && !state.seen_sequences.insert(sequence) {
                        continue;
                    }
                    state.orderflow.add_tick(tick);
                    state.pending_ticks.push(tick.clone());
                }
                if state.seen_sequences.len() > 20_000 {
                    state.seen_sequences.clear();
                }
            }
        }
        "KLINE" => {
            if let Some(items) = value
                .pointer("/data/kl_list")
                .or_else(|| value.pointer("/data/kline_list"))
                .and_then(|x| x.as_array())
            {
                let mut candles = items
                    .iter()
                    .filter_map(Candle::from_push)
                    .collect::<Vec<_>>();
                assign_market_dates(&mut candles, symbol);
                let period = value
                    .pointer("/data/period")
                    .and_then(|x| x.as_str())
                    .unwrap_or("5m");
                let ktype = ktype_for_period(period);
                if !candles.is_empty() {
                    let _ = store.insert_candles(symbol, ktype, &candles);
                    if ktype == 6 {
                        merge_live_candles(&mut state.live_candles, candles, 370);
                        if state.live_candles.len() >= 20
                            && state.last_intraday_emit.elapsed() >= Duration::from_secs(5)
                        {
                            let intraday = analyze_intraday(&state.live_candles);
                            emit_intraday_event(app, symbol, intraday);
                            state.last_intraday_emit = Instant::now();
                        }
                    }
                }
                emit_event(
                    app,
                    "kline",
                    symbol,
                    &format!("{} K 线更新", period),
                    None,
                    Some(value),
                );
            }
        }
        "QUOTE" => emit_event(app, "quote", symbol, "基础报价更新", None, Some(value)),
        "ORDER_BOOK" => emit_event(app, "orderbook", symbol, "盘口更新", None, Some(value)),
        "MARKET_STATE" | "BROKER_QUEUE" => {}
        _ => {
            if value.get("session_id").is_some() {
                emit_event(app, "status", symbol, "WebSocket 会话刷新成功", None, None);
            } else if let Some(ret_code) = value.get("ret_code").and_then(|x| x.as_i64()) {
                if ret_code != 0 {
                    let message = value
                        .get("ret_msg")
                        .or_else(|| value.pointer("/error/message"))
                        .and_then(|x| x.as_str())
                        .unwrap_or("未知错误");
                    emit_event(
                        app,
                        "error",
                        symbol,
                        &format!("订阅 / 控制响应失败：{}", message),
                        None,
                        Some(value),
                    );
                } else if value.get("skipped").is_some() {
                    emit_event(
                        app,
                        "status",
                        symbol,
                        "订阅已确认，但存在 skipped 项",
                        None,
                        Some(value),
                    );
                }
            }
        }
    }
}

async fn send_json(ws: &mut WsStream, value: &Value) -> Result<()> {
    ws.send(Message::Text(value.to_string().into()))
        .await
        .context("发送 WebSocket 消息失败")
}

async fn wait_for_auth(ws: &mut WsStream) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let now = Instant::now();
        if now >= deadline {
            return Err(anyhow!("等待 WebSocket 鉴权响应超时"));
        }
        let remaining = deadline.saturating_duration_since(now);
        let next = timeout(remaining, ws.next()).await;
        let message = match next {
            Ok(Some(Ok(message))) => message,
            Ok(Some(Err(error))) => return Err(anyhow!("鉴权阶段读取失败：{}", error)),
            Ok(None) => return Err(anyhow!("鉴权阶段连接被关闭")),
            Err(_) => return Err(anyhow!("等待 WebSocket 鉴权响应超时")),
        };
        if let Message::Text(text) = message {
            let value: Value =
                serde_json::from_str(text.as_ref()).context("鉴权响应不是有效 JSON")?;
            if value.get("session_id").is_some() {
                return Ok(());
            }
            let ret_code = value
                .get("ret_code")
                .or_else(|| value.get("code"))
                .and_then(|x| x.as_i64())
                .unwrap_or(0);
            if ret_code != 0 || value.get("error").is_some() {
                return Err(anyhow!("WebSocket 鉴权失败：{}", value));
            }
        }
    }
}

#[derive(Default)]
struct LiveOrderflow {
    buy_amount: f64,
    sell_amount: f64,
    neutral_amount: f64,
    buy_volume: f64,
    sell_volume: f64,
    tick_count: u64,
    last_price: Option<f64>,
}

impl LiveOrderflow {
    fn add_tick(&mut self, tick: &Value) {
        let price = json_f64(tick, "price").unwrap_or(0.0);
        let volume = json_f64(tick, "volume").unwrap_or(0.0);
        let turnover = json_f64(tick, "turnover").unwrap_or(price * volume);
        let direction = json_string(tick, "direction")
            .or_else(|| json_string(tick, "ticker_direction"))
            .unwrap_or_else(|| "UNKNOWN".to_string());
        match direction.as_str() {
            "BUY" => {
                self.buy_amount += turnover;
                self.buy_volume += volume;
            }
            "SELL" => {
                self.sell_amount += turnover;
                self.sell_volume += volume;
            }
            _ => self.neutral_amount += turnover,
        }
        if price > 0.0 {
            self.last_price = Some(price);
        }
        self.tick_count += 1;
    }

    fn snapshot(&self) -> OrderflowSnapshot {
        let active_total = self.buy_amount + self.sell_amount;
        OrderflowSnapshot {
            buy_amount: round2(self.buy_amount),
            sell_amount: round2(self.sell_amount),
            neutral_amount: round2(self.neutral_amount),
            buy_volume: round2(self.buy_volume),
            sell_volume: round2(self.sell_volume),
            tick_count: self.tick_count,
            last_price: self.last_price,
            active_buy_ratio: (active_total > 0.0)
                .then(|| round2(self.buy_amount / active_total * 100.0)),
            net_amount: round2(self.buy_amount - self.sell_amount),
            updated_at: now_ms(),
        }
    }
}

fn ktype_for_period(period: &str) -> i32 {
    match period {
        "1m" => 1,
        "15m" => 7,
        _ => 6,
    }
}

fn merge_live_candles(target: &mut Vec<Candle>, incoming: Vec<Candle>, max_len: usize) {
    for candle in incoming {
        if candle.time_key <= 0 || candle.close <= 0.0 {
            continue;
        }
        match target.binary_search_by_key(&candle.time_key, |x| x.time_key) {
            Ok(index) => target[index] = candle,
            Err(index) => target.insert(index, candle),
        }
    }
    if target.len() > max_len {
        let overflow = target.len() - max_len;
        target.drain(0..overflow);
    }
}

fn emit_intraday_event(app: &AppHandle, symbol: &str, intraday: IntradayAnalysis) {
    let event = RealtimeEvent {
        kind: "intraday".to_string(),
        symbol: symbol.to_string(),
        message: "分钟趋势分析已更新".to_string(),
        received_at: now_ms(),
        orderflow: None,
        intraday: Some(intraday),
        payload: None,
    };
    let _ = app.emit("realtime-event", event);
}

fn emit_event(
    app: &AppHandle,
    kind: &str,
    symbol: &str,
    message: &str,
    orderflow: Option<OrderflowSnapshot>,
    payload: Option<Value>,
) {
    let event = RealtimeEvent {
        kind: kind.to_string(),
        symbol: symbol.to_string(),
        message: message.to_string(),
        received_at: now_ms(),
        orderflow,
        intraday: None,
        payload,
    };
    let _ = app.emit("realtime-event", event);
}

fn assign_market_dates(candles: &mut [Candle], symbol: &str) {
    let market = symbol.split('.').next().unwrap_or("");
    let offset_hours = match market {
        "SH" | "SZ" | "BJ" | "HK" | "SG" => 8,
        "JP" | "KR" => 9,
        _ => 0,
    };
    let Some(offset) = chrono::FixedOffset::east_opt(offset_hours * 3600) else {
        return;
    };
    for candle in candles {
        if candle.time_key <= 0 {
            continue;
        }
        if let Some(utc) = chrono::DateTime::from_timestamp_millis(candle.time_key) {
            let local = utc.with_timezone(&offset);
            if let Ok(date) = local.format("%Y%m%d").to_string().parse::<i64>() {
                candle.date = date;
            }
        }
    }
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candle(time_key: i64, close: f64) -> Candle {
        Candle {
            time_key,
            date: 0,
            open: close,
            high: close,
            low: close,
            close,
            volume: 1.0,
            turnover: close,
            last_close: None,
            change_rate: None,
            name: None,
        }
    }

    #[test]
    fn live_candles_update_insert_and_trim_in_time_order() {
        let mut target = vec![candle(1, 1.0), candle(3, 3.0)];
        merge_live_candles(
            &mut target,
            vec![candle(3, 3.3), candle(2, 2.0), candle(4, 4.0)],
            3,
        );
        assert_eq!(
            target.iter().map(|x| x.time_key).collect::<Vec<_>>(),
            vec![2, 3, 4]
        );
        assert_eq!(target[1].close, 3.3);
    }

    #[test]
    fn pushed_candles_receive_market_dates() {
        use chrono::TimeZone;
        let time_key = chrono::Utc
            .with_ymd_and_hms(2024, 1, 2, 16, 30, 0)
            .single()
            .expect("time")
            .timestamp_millis();
        let mut candles = vec![candle(time_key, 1.0)];
        assign_market_dates(&mut candles, "SH.588170");
        assert_eq!(candles[0].date, 20240103);
    }
}
