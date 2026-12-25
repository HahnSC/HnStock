mod agy_cli;
mod analysis;
mod auth;
mod futu;
mod local_api;
mod market;
mod models;
mod quant;
mod realtime;
mod sectorflow;
mod store;

use analysis::{
    analyze_capital, analyze_intraday_with_daily, analyze_monthly, analyze_period_candles,
    combine_overall,
};
use auth::{now_ms, AuthManager};
use futu::{normalize_symbol, parse_candles, FutuClient};
use local_api::ActiveUiContext;
use models::{json_f64, json_i64};
use models::{
    AnalysisPayload, AuthStatus, Candle, MarketIndicesResponse, OrderBookLevel, OrderBookSnapshot,
    RtTick, SectorFlowDetail, SectorFlowResponse, SectorFlowSeriesLine, SectorFlowSeriesPoint,
    SectorFlowSeriesResponse, TradeMark,
};
use quant::analyze_quant_for_symbol;
use realtime::RealtimeManager;
use sectorflow::{china_date_key, run_sector_flow_sampler, SectorFlowClient};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;
use store::Store;
use tauri::{Manager, State};
use tokio::sync::RwLock;

struct AppState {
    auth: Arc<AuthManager>,
    futu: FutuClient,
    store: Arc<Store>,
    realtime: Arc<RealtimeManager>,
    sectorflow: SectorFlowClient,
    active_context: Arc<RwLock<ActiveUiContext>>,
}

#[tauri::command]
async fn get_auth_status(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    Ok(state.auth.status().await)
}

#[tauri::command]
async fn begin_oauth(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    state.auth.begin_oauth().await.map_err(error_string)
}

#[tauri::command]
async fn set_manual_token(token: String, state: State<'_, AppState>) -> Result<AuthStatus, String> {
    state
        .auth
        .set_manual_token(token)
        .await
        .map_err(error_string)
}

#[tauri::command]
async fn clear_auth(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    state.auth.clear().await.map_err(error_string)
}

#[tauri::command]
async fn check_agy_cli(custom_path: Option<String>) -> Result<agy_cli::AgyCliStatus, String> {
    tokio::task::spawn_blocking(move || agy_cli::check_cli(custom_path.as_deref()))
        .await
        .map_err(|e| format!("检查 agy CLI 失败: {e}"))
}

#[tauri::command]
async fn list_agy_models(
    custom_path: Option<String>,
) -> Result<Vec<agy_cli::AgyModelOption>, String> {
    tokio::task::spawn_blocking(move || agy_cli::list_models(custom_path.as_deref()))
        .await
        .map_err(|e| format!("读取 agy 模型列表失败: {e}"))?
}

#[tauri::command]
async fn run_agy_analysis(
    prompt: String,
    custom_path: Option<String>,
    model: Option<String>,
) -> Result<agy_cli::AgyAnalysisResult, String> {
    if prompt.trim().is_empty() {
        return Err("分析提示词为空".to_string());
    }
    tokio::task::spawn_blocking(move || {
        agy_cli::run_analysis(&prompt, custom_path.as_deref(), model.as_deref())
    })
    .await
    .map_err(|e| format!("调用 agy CLI 失败: {e}"))
}

#[tauri::command]
fn normalize_security_symbol(input: String) -> String {
    normalize_symbol(&input)
}

#[tauri::command]
async fn set_active_symbol(
    symbol: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let normalized = symbol
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| normalize_symbol(&s));
    let mut guard = state.active_context.write().await;
    guard.symbol = normalized.clone();
    guard.updated_at = now_ms();
    Ok(normalized)
}

#[tauri::command]
async fn set_active_context(
    symbol: Option<String>,
    timeframe: Option<String>,
    ktype: Option<i32>,
    anchor_mode: Option<String>,
    state: State<'_, AppState>,
) -> Result<ActiveUiContext, String> {
    let normalized = symbol
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| normalize_symbol(&s));
    let mut guard = state.active_context.write().await;
    guard.symbol = normalized;
    if timeframe.is_some() {
        guard.timeframe = timeframe;
    }
    if ktype.is_some() {
        guard.ktype = ktype;
    }
    if anchor_mode.is_some() {
        guard.anchor_mode = anchor_mode;
    }
    guard.updated_at = now_ms();
    Ok(guard.clone())
}

#[tauri::command]
fn load_trade_marks(
    input_symbol: String,
    state: State<'_, AppState>,
) -> Result<Vec<TradeMark>, String> {
    let symbol = normalize_symbol(&input_symbol);
    state.store.load_trade_marks(&symbol).map_err(error_string)
}

#[tauri::command]
fn add_trade_mark(
    input_symbol: String,
    side: String,
    time_key: i64,
    date: i64,
    price: f64,
    note: Option<String>,
    state: State<'_, AppState>,
) -> Result<TradeMark, String> {
    let normalized_side = side.trim().to_ascii_lowercase();
    if normalized_side != "buy" && normalized_side != "sell" {
        return Err(format!("不支持的标记方向 {side}"));
    }
    if time_key <= 0 || !price.is_finite() || price <= 0.0 {
        return Err("标记时间或价格无效".to_string());
    }
    let symbol = normalize_symbol(&input_symbol);
    state
        .store
        .insert_trade_mark(
            &symbol,
            &normalized_side,
            time_key,
            date,
            price,
            note.as_deref(),
        )
        .map_err(error_string)
}

#[tauri::command]
fn delete_trade_mark(id: i64, state: State<'_, AppState>) -> Result<bool, String> {
    state.store.delete_trade_mark(id).map_err(error_string)
}

#[tauri::command]
fn clear_trade_marks(input_symbol: String, state: State<'_, AppState>) -> Result<usize, String> {
    let symbol = normalize_symbol(&input_symbol);
    state.store.clear_trade_marks(&symbol).map_err(error_string)
}

#[tauri::command]
async fn load_sector_flows(
    dimension: String,
    force: Option<bool>,
    state: State<'_, AppState>,
) -> Result<SectorFlowResponse, String> {
    state
        .sectorflow
        .rankings(&dimension, force.unwrap_or(false))
        .await
        .map_err(error_string)
}

#[tauri::command]
async fn load_market_indices(
    force: Option<bool>,
    state: State<'_, AppState>,
) -> Result<MarketIndicesResponse, String> {
    state
        .sectorflow
        .indices(force.unwrap_or(false))
        .await
        .map_err(error_string)
}

#[tauri::command]
async fn load_sector_flow_detail(
    code: String,
    force: Option<bool>,
    state: State<'_, AppState>,
) -> Result<SectorFlowDetail, String> {
    state
        .sectorflow
        .detail(&code, force.unwrap_or(false))
        .await
        .map_err(error_string)
}

#[tauri::command]
async fn load_sector_flow_series(
    dimension: String,
    state: State<'_, AppState>,
) -> Result<SectorFlowSeriesResponse, String> {
    let dimension = match dimension.as_str() {
        "" | "industry" => "industry",
        "concept" => "concept",
        other => return Err(format!("不支持的板块维度 {other}")),
    };
    let since_ms = now_ms() - 48 * 3600 * 1000;
    let rows = state
        .store
        .load_sector_flow_samples(dimension, since_ms)
        .map_err(error_string)?;
    if rows.is_empty() {
        return Err("尚无板块资金分钟采集数据；应用需要在 A 股盘中持续运行后开始积累".to_string());
    }
    let latest_time = rows
        .iter()
        .map(|item| item.sample_minute)
        .max()
        .unwrap_or(0);
    let date = china_date_key(latest_time);
    let rows = rows
        .into_iter()
        .filter(|item| china_date_key(item.sample_minute) == date)
        .collect::<Vec<_>>();
    if rows.is_empty() {
        return Err("最近采集数据没有可归属的交易日期".to_string());
    }

    let mut grouped: BTreeMap<String, SectorFlowSeriesLine> = BTreeMap::new();
    let mut minutes: BTreeSet<i64> = BTreeSet::new();
    for row in rows {
        minutes.insert(row.sample_minute);
        let entry = grouped
            .entry(row.code.clone())
            .or_insert_with(|| SectorFlowSeriesLine {
                code: row.code.clone(),
                name: row.name.clone(),
                points: Vec::new(),
            });
        entry.name = row.name;
        entry.points.push(SectorFlowSeriesPoint {
            time_ms: row.sample_minute,
            net_inflow: row.net_inflow,
        });
    }
    let mut sectors = grouped.into_values().collect::<Vec<_>>();
    sectors.sort_by(|left, right| {
        let left_latest = left
            .points
            .last()
            .map(|item| item.net_inflow)
            .unwrap_or(0.0);
        let right_latest = right
            .points
            .last()
            .map(|item| item.net_inflow)
            .unwrap_or(0.0);
        right_latest
            .partial_cmp(&left_latest)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| left.code.cmp(&right.code))
    });
    let first_time_ms = minutes.iter().next().copied().unwrap_or(latest_time);
    Ok(SectorFlowSeriesResponse {
        dimension: dimension.to_string(),
        date,
        generated_at: now_ms(),
        first_time_ms,
        last_time_ms: latest_time,
        sample_count: minutes.len(),
        sector_count: sectors.len(),
        sectors,
        notes: vec![
            "分钟序列由本机后台在 A 股盘中按分钟采集并持久化；不会回补应用未运行时段。".to_string(),
            "图中仅展示各板块资金净额，不展示领涨股、净占比或成分股数据。".to_string(),
            "周末不采样；法定节假日目前无法自动识别，若接口保留假期旧值，曲线可能走平。"
                .to_string(),
        ],
    })
}

#[tauri::command]
async fn load_order_book(
    input_symbol: String,
    state: State<'_, AppState>,
) -> Result<OrderBookSnapshot, String> {
    let symbol = normalize_symbol(&input_symbol);
    if !market::supports_order_book(&symbol) {
        return Err("该市场不提供多档盘口数据；外汇 / 贵金属仅使用价格 K 线分析".to_string());
    }
    let value = state
        .futu
        .order_book(&symbol, 10)
        .await
        .map_err(error_string)?;
    parse_order_book_snapshot(&value)
        .ok_or_else(|| "富途盘口快照返回空数据或格式不兼容".to_string())
}

#[tauri::command]
async fn load_rt_ticks(
    input_symbol: String,
    state: State<'_, AppState>,
) -> Result<Vec<RtTick>, String> {
    let symbol = normalize_symbol(&input_symbol);
    let value = state
        .futu
        .rt_ticker(&symbol, 10)
        .await
        .map_err(error_string)?;
    let items = value
        .get("data")
        .and_then(|data| data.get("ticker_list"))
        .and_then(|list| list.as_array())
        .cloned()
        .unwrap_or_default();
    let mut ticks = items
        .iter()
        .filter_map(|item| {
            let price = json_f64(item, "price")?;
            let time_ms = json_i64(item, "time")?;
            if price <= 0.0 || time_ms <= 0 {
                return None;
            }
            Some(RtTick {
                price,
                time_ms,
                volume: json_f64(item, "volume").unwrap_or(0.0),
                sequence: json_i64(item, "sequence").unwrap_or(0),
            })
        })
        .collect::<Vec<_>>();
    ticks.sort_by_key(|tick| tick.time_ms);
    Ok(ticks)
}

fn parse_order_book_snapshot(value: &serde_json::Value) -> Option<OrderBookSnapshot> {
    let item = value.get("data")?.as_array()?.first()?;
    let book = item.get("books")?.as_array()?.first()?;
    let precision = json_i64(book, "order_volume_precision").unwrap_or(0) as i32;
    let scale = 10_f64.powi(precision).max(1.0);
    let parse_levels = |key: &str| -> Vec<OrderBookLevel> {
        book.get(key)
            .and_then(|x| x.as_array())
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| {
                        let price = json_f64(row, "price")?;
                        let volume = json_f64(row, "volume")? / scale;
                        if price <= 0.0 || volume < 0.0 {
                            return None;
                        }
                        let order_count = json_i64(row, "order_count").filter(|count| *count > 0);
                        Some(OrderBookLevel {
                            price,
                            volume,
                            order_count,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    let bids = parse_levels("bid_list");
    let asks = parse_levels("ask_list");
    if bids.is_empty() && asks.is_empty() {
        return None;
    }
    Some(OrderBookSnapshot {
        time_ms: json_i64(book, "exchange_data_time_ms")
            .or_else(|| json_i64(book, "server_send_to_client_time_ms"))
            .unwrap_or_else(now_ms),
        bids,
        asks,
    })
}

fn supported_ktype(ktype: i32) -> bool {
    matches!(
        ktype,
        1 | 2
            | 3
            | 4
            | 5
            | 6
            | 7
            | 8
            | 9
            | 10
            | 11
            | 14
            | 15
            | 26
            | 29
            | 101
            | 105
            | 110
            | 115
            | 130
            | 145
    )
}

fn intraday_ktype(ktype: i32) -> bool {
    matches!(
        ktype,
        1 | 6 | 7 | 8 | 9 | 10 | 14 | 15 | 26 | 29 | 101 | 105 | 110 | 115 | 130 | 145
    )
}

fn subminute_ktype(ktype: i32) -> bool {
    matches!(ktype, 101 | 105 | 110 | 115 | 130 | 145)
}

async fn load_klines_inner(
    input_symbol: &str,
    ktype: i32,
    num: Option<u32>,
    state: &State<'_, AppState>,
) -> Result<Vec<Candle>, String> {
    if !supported_ktype(ktype) {
        return Err(format!(
            "不支持的 K 线周期 ktype={ktype}；支持秒级、1m–4h、日/周/月/季/年"
        ));
    }
    let symbol = normalize_symbol(input_symbol);
    let num = num.unwrap_or(370).clamp(1, 370);
    let kline_value = match state.futu.cur_kline(&symbol, ktype, num).await {
        Ok(value) => value,
        Err(realtime_error) => {
            let history_result = if intraday_ktype(ktype) {
                state.futu.history_minute_kline(&symbol, ktype, num).await
            } else {
                state.futu.history_kline(&symbol, ktype, num).await
            };
            history_result.map_err(|history_error| {
                format!(
                    "K 线获取失败。cur-kline：{}；history-kline：{}",
                    error_string(realtime_error),
                    error_string(history_error)
                )
            })?
        }
    };
    let candles = parse_candles(&kline_value);
    if candles.is_empty() {
        let cached = state
            .store
            .load_candles(&symbol, ktype, num as usize)
            .unwrap_or_default();
        if !cached.is_empty() {
            return Ok(cached);
        }
    }
    let _ = state.store.insert_candles(&symbol, ktype, &candles);
    Ok(candles)
}

#[tauri::command]
async fn load_kline_candles(
    input_symbol: String,
    ktype: i32,
    num: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<Candle>, String> {
    load_klines_inner(&input_symbol, ktype, num, &state).await
}

#[tauri::command]
async fn load_cached_kline_candles(
    input_symbol: String,
    ktype: i32,
    num: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<Candle>, String> {
    if !supported_ktype(ktype) {
        return Err(format!("不支持的 K 线周期 ktype={ktype}"));
    }
    let symbol = normalize_symbol(&input_symbol);
    let num = num.unwrap_or(370).clamp(1, 370);
    state
        .store
        .load_candles(&symbol, ktype, num as usize)
        .map_err(error_string)
}

/// Load one page of older history strictly before `before_time_key` (epoch ms).
/// The Futu history endpoint caps every response at 370 bars, so deep history is paged
/// backwards one request at a time and merged into the SQLite cache. Second-level ktypes
/// have no server-side history beyond the current session and return empty.
#[tauri::command]
async fn load_candle_history_page(
    input_symbol: String,
    ktype: i32,
    before_time_key: i64,
    state: State<'_, AppState>,
) -> Result<Vec<Candle>, String> {
    if !supported_ktype(ktype) {
        return Err(format!("不支持的 K 线周期 ktype={ktype}"));
    }
    if subminute_ktype(ktype) || before_time_key <= 0 {
        return Ok(Vec::new());
    }
    let symbol = normalize_symbol(&input_symbol);

    // `end` is only a coarse paging cursor for the API: candles are filtered strictly
    // by time_key afterwards, so timezone slack around the date boundary is harmless.
    let end = chrono::DateTime::from_timestamp_millis(before_time_key + 86_400_000)
        .unwrap_or_default()
        .format("%Y-%m-%d")
        .to_string();

    if let Ok(value) = state
        .futu
        .history_kline_until(&symbol, ktype, 370, &end)
        .await
    {
        let page = parse_candles(&value);
        if !page.is_empty() {
            let _ = state.store.insert_candles(&symbol, ktype, &page);
        }
    }

    state
        .store
        .load_candles_before(&symbol, ktype, before_time_key, 370)
        .map_err(error_string)
}

#[tauri::command]
async fn load_intraday_candles(
    input_symbol: String,
    ktype: i32,
    num: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<Candle>, String> {
    load_klines_inner(&input_symbol, ktype, num, &state).await
}

#[tauri::command]
async fn analyze_timeframe_candles(
    candles: Vec<Candle>,
    timeframe: Option<String>,
) -> Result<models::IntradayAnalysis, String> {
    let use_session_vwap = !matches!(
        timeframe.as_deref(),
        Some("60m" | "120m" | "180m" | "240m" | "1D" | "1W" | "1M" | "1Q" | "1Y")
    );
    Ok(analyze_period_candles(&candles, use_session_vwap))
}

#[tauri::command]
async fn load_symbol_analysis(
    input_symbol: String,
    state: State<'_, AppState>,
) -> Result<AnalysisPayload, String> {
    let symbol = normalize_symbol(&input_symbol);
    let futu = state.futu.clone();
    let capital_supported = !market::is_forex_symbol(&symbol);
    let monthly_task = futu.history_kline(&symbol, 4, 180);
    let daily_task = futu.history_kline(&symbol, 2, 370);
    let minute_task = futu.cur_kline(&symbol, 6, 370);
    let flow_task = async {
        if capital_supported {
            Some(futu.capital_flow(&symbol).await)
        } else {
            None
        }
    };
    let distribution_task = async {
        if capital_supported {
            Some(futu.capital_distribution(&symbol).await)
        } else {
            None
        }
    };
    let ticker_task = async {
        if capital_supported {
            Some(futu.rt_ticker(&symbol, 750).await)
        } else {
            None
        }
    };
    let (
        monthly_result,
        daily_result,
        minute_result,
        flow_result,
        distribution_result,
        ticker_result,
    ) = tokio::join!(
        monthly_task,
        daily_task,
        minute_task,
        flow_task,
        distribution_task,
        ticker_task
    );

    let monthly_value = monthly_result.map_err(error_string)?;
    let mut minute_error = None;
    let minute_value = match minute_result {
        Ok(value) => Some(value),
        Err(realtime_error) => match futu.history_minute_kline(&symbol, 6, 370).await {
            Ok(value) => Some(value),
            Err(history_error) => {
                minute_error = Some(format!(
                    "5 分钟 K 线获取失败。cur-kline：{}；history-kline：{}",
                    error_string(realtime_error),
                    error_string(history_error)
                ));
                None
            }
        },
    };
    let monthly_candles = parse_candles(&monthly_value);
    let minute_candles = minute_value.as_ref().map(parse_candles).unwrap_or_default();
    let mut daily_error = None;
    let daily_candles = match daily_result {
        Ok(value) => parse_candles(&value),
        Err(error) => {
            daily_error = Some(error_string(error));
            Vec::new()
        }
    };
    if monthly_candles.is_empty() {
        return Err(format!(
            "{} 未返回月 K 数据；请检查代码格式或行情权限",
            symbol
        ));
    }
    let _ = state.store.insert_candles(&symbol, 4, &monthly_candles);
    let _ = state.store.insert_candles(&symbol, 2, &daily_candles);
    let _ = state.store.insert_candles(&symbol, 6, &minute_candles);
    {
        let mut guard = state.active_context.write().await;
        guard.symbol = Some(symbol.clone());
        guard.updated_at = now_ms();
    }

    let mut capital_errors = Vec::new();
    let flow_value = match flow_result {
        Some(Ok(value)) => {
            let _ = state.store.insert_capital_flow_json(&symbol, &value);
            Some(value)
        }
        Some(Err(error)) => {
            capital_errors.push(format!("分钟资金流：{}", error_string(error)));
            None
        }
        None => None,
    };
    let distribution_value = match distribution_result {
        Some(Ok(value)) => Some(value),
        Some(Err(error)) => {
            capital_errors.push(format!("资金分布：{}", error_string(error)));
            None
        }
        None => None,
    };
    let ticker_value = match ticker_result {
        Some(Ok(value)) => {
            if let Some(tickers) = value
                .pointer("/data/ticker_list")
                .and_then(|x| x.as_array())
            {
                let _ = state.store.insert_ticks_json(&symbol, tickers);
            }
            Some(value)
        }
        Some(Err(error)) => {
            capital_errors.push(format!("逐笔成交：{}", error_string(error)));
            None
        }
        None => None,
    };

    let monthly = analyze_monthly(&monthly_candles);
    let mut intraday = analyze_intraday_with_daily(&minute_candles, &daily_candles);
    if let Some(error) = minute_error {
        intraday.risks.insert(0, error);
    } else if minute_candles.is_empty() {
        intraday
            .risks
            .insert(0, "5 分钟 K 线接口返回空数据；分钟层暂不可用".to_string());
    }
    let include_capital = !market::is_forex_symbol(&symbol);
    if !include_capital {
        capital_errors.clear();
    }
    let capital = analyze_capital(
        flow_value.as_ref(),
        distribution_value.as_ref(),
        ticker_value.as_ref(),
        capital_errors,
    );
    let mut quant = analyze_quant_for_symbol(&symbol, &daily_candles);
    if let Some(error) = daily_error {
        quant
            .limitations
            .insert(0, format!("历史日线获取失败：{}", error));
    }
    let (overall_state, overall_score, summary) = combine_overall(
        monthly.score,
        quant.direction_score,
        intraday.score,
        capital.score,
        include_capital,
    );
    let display_name = minute_candles
        .iter()
        .rev()
        .find_map(|x: &Candle| x.name.clone())
        .or_else(|| daily_candles.iter().rev().find_map(|x| x.name.clone()))
        .or_else(|| monthly_candles.iter().rev().find_map(|x| x.name.clone()));

    Ok(AnalysisPayload {
        symbol,
        input_symbol,
        display_name,
        generated_at: now_ms(),
        monthly_candles,
        daily_candles,
        minute_candles,
        monthly,
        intraday,
        capital,
        quant,
        overall_state,
        overall_score,
        summary,
    })
}

#[tauri::command]
async fn start_realtime(
    input_symbol: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let symbol = normalize_symbol(&input_symbol);
    {
        let mut guard = state.active_context.write().await;
        guard.symbol = Some(symbol.clone());
        guard.updated_at = now_ms();
    }
    state
        .realtime
        .start(app, state.futu.clone(), Arc::clone(&state.store), symbol)
        .await
        .map_err(error_string)
}

#[tauri::command]
async fn stop_realtime(state: State<'_, AppState>) -> Result<(), String> {
    state.realtime.stop().await.map_err(error_string)
}

#[tauri::command]
async fn realtime_status(state: State<'_, AppState>) -> Result<Option<String>, String> {
    Ok(state.realtime.running_symbol().await)
}

fn error_string(error: anyhow::Error) -> String {
    format!("{:#}", error)
}

fn fallback_dir(name: &str) -> PathBuf {
    std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("Library")
        .join("Application Support")
        .join("HnStockView")
        .join(name)
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let bundle_config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| fallback_dir("config"));
            let config_dir = bundle_config_dir
                .parent()
                .map(|parent| parent.join("HnStockView"))
                .unwrap_or(bundle_config_dir);
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| fallback_dir("data"));
            let http = reqwest::Client::builder()
                .user_agent(concat!("HnStockView/", env!("CARGO_PKG_VERSION")))
                .timeout(std::time::Duration::from_secs(20))
                .build()?;
            let auth = Arc::new(AuthManager::new(http.clone(), &config_dir)?);
            let store = Arc::new(Store::open(&data_dir.join("hnstockview.db"))?);
            let sectorflow = SectorFlowClient::new(http.clone());
            let sampler_client = sectorflow.clone();
            let sampler_store = Arc::clone(&store);
            tauri::async_runtime::spawn(async move {
                run_sector_flow_sampler(sampler_client, sampler_store).await;
            });
            let active_context = Arc::new(RwLock::new(ActiveUiContext::default()));
            let api_store = Arc::clone(&store);
            let api_sectorflow = sectorflow.clone();
            let api_active_context = Arc::clone(&active_context);
            tauri::async_runtime::spawn(async move {
                local_api::run_local_api(api_store, api_sectorflow, api_active_context).await;
            });
            let futu = FutuClient::new(http, Arc::clone(&auth));
            app.manage(AppState {
                auth,
                futu,
                store,
                realtime: Arc::new(RealtimeManager::default()),
                sectorflow,
                active_context,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_auth_status,
            begin_oauth,
            set_manual_token,
            clear_auth,
            normalize_security_symbol,
            set_active_symbol,
            set_active_context,
            check_agy_cli,
            list_agy_models,
            run_agy_analysis,
            load_trade_marks,
            add_trade_mark,
            delete_trade_mark,
            clear_trade_marks,
            load_sector_flows,
            load_market_indices,
            load_sector_flow_detail,
            load_sector_flow_series,
            load_order_book,
            load_rt_ticks,
            load_intraday_candles,
            load_cached_kline_candles,
            load_candle_history_page,
            load_kline_candles,
            analyze_timeframe_candles,
            load_symbol_analysis,
            start_realtime,
            stop_realtime,
            realtime_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running HnStockView");
}

#[cfg(test)]
mod tests {
    use super::parse_order_book_snapshot;

    #[test]
    fn parses_rest_order_book_with_volume_precision() {
        let value = serde_json::json!({
            "data": [{
                "books": [{
                    "exchange_data_time_ms": 1710000000000i64,
                    "order_volume_precision": 2,
                    "bid_list": [{"price": 1.2, "volume": 12345, "order_count": 3}],
                    "ask_list": [{"price": 1.3, "volume": 20000, "order_count": 0}]
                }]
            }]
        });
        let snapshot = parse_order_book_snapshot(&value).expect("snapshot");
        assert_eq!(snapshot.time_ms, 1710000000000);
        assert!((snapshot.bids[0].volume - 123.45).abs() < 1e-9);
        assert_eq!(snapshot.bids[0].order_count, Some(3));
        assert_eq!(snapshot.asks[0].order_count, None);
    }
}
