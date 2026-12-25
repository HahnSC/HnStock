use crate::analysis::{analyze_intraday_with_daily, analyze_monthly, analyze_period_candles};
use crate::auth::now_ms;
use crate::futu::normalize_symbol;
use crate::quant::analyze_quant_for_symbol;
use crate::sectorflow::{china_date_key, SectorFlowClient};
use crate::store::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Instant;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::RwLock;

pub const LOCAL_API_ADDR: &str = "127.0.0.1:60356";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActiveUiContext {
    pub symbol: Option<String>,
    pub timeframe: Option<String>,
    pub ktype: Option<i32>,
    pub anchor_mode: Option<String>,
    pub updated_at: i64,
}

pub async fn run_local_api(
    store: Arc<Store>,
    sectorflow: SectorFlowClient,
    active_context: Arc<RwLock<ActiveUiContext>>,
) {
    let listener = match TcpListener::bind(LOCAL_API_ADDR).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("本地数据接口绑定 {LOCAL_API_ADDR} 失败: {error}");
            return;
        }
    };
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let store = Arc::clone(&store);
                let sectorflow = sectorflow.clone();
                let active_context = Arc::clone(&active_context);
                tokio::spawn(async move {
                    let _ = handle_connection(stream, store, sectorflow, active_context).await;
                });
            }
            Err(error) => {
                eprintln!("本地数据接口 accept 失败: {error}");
            }
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    store: Arc<Store>,
    sectorflow: SectorFlowClient,
    active_context: Arc<RwLock<ActiveUiContext>>,
) -> std::io::Result<()> {
    let mut buf = vec![0u8; 8192];
    let n = stream.read(&mut buf).await?;
    if n == 0 {
        return Ok(());
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");

    if method != "GET" {
        return write_json(
            &mut stream,
            405,
            &json!({ "error": "only GET is supported" }),
        )
        .await;
    }

    let (path, query_str) = target.split_once('?').unwrap_or((target, ""));
    let query = parse_query(query_str);

    let current_ctx = active_context.read().await.clone();
    let current_active = current_ctx.symbol.clone();

    let (status, body) = match path {
        "/health" => (
            200,
            json!({
                "ok": true,
                "addr": LOCAL_API_ADDR,
                "time_ms": now_ms(),
                "active_symbol": current_active,
                "active_context": current_ctx,
                "scope": "active_symbol_only",
                "endpoints": [
                    "/health",
                    "/api/symbols",
                    "/api/report",
                    "/api/candles?ktype=1&limit=120&since=0",
                    "/api/analysis?ktype=1",
                    "/api/snapshot",
                    "/api/indices",
                    "/api/sectors?dimension=industry",
                    "/api/sector-series?dimension=industry"
                ]
            }),
        ),
        "/api/report" => match resolve_active_symbol(&current_active, query.get("symbol")) {
            Err(resp) => resp,
            Ok(symbol) => build_report_json(&store, &symbol, &current_ctx),
        },
        "/api/symbols" => match current_active.as_deref() {
            None => (
                200,
                json!({
                    "time_ms": now_ms(),
                    "active_symbol": Value::Null,
                    "symbols": {}
                }),
            ),
            Some(active) => match store.list_cached_symbols() {
                Ok(rows) => {
                    let mut grouped: BTreeMap<String, Vec<Value>> = BTreeMap::new();
                    for (symbol, ktype, count, latest_time_key) in rows {
                        if symbol != active {
                            continue;
                        }
                        grouped.entry(symbol).or_default().push(json!({
                            "ktype": ktype,
                            "count": count,
                            "latest_time_key": latest_time_key
                        }));
                    }
                    (
                        200,
                        json!({
                            "time_ms": now_ms(),
                            "active_symbol": active,
                            "symbols": grouped
                        }),
                    )
                }
                Err(err) => (500, json!({ "error": err.to_string() })),
            },
        },
        "/api/candles" => match resolve_active_symbol(&current_active, query.get("symbol")) {
            Err(resp) => resp,
            Ok(symbol) => {
                let ktype = query
                    .get("ktype")
                    .and_then(|s| s.parse::<i32>().ok())
                    .unwrap_or(1);
                let limit = query
                    .get("limit")
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(370)
                    .clamp(1, 2400);
                let since = query
                    .get("since")
                    .and_then(|s| s.parse::<i64>().ok())
                    .unwrap_or(0);
                match store.load_candles(&symbol, ktype, limit) {
                    Ok(mut candles) => {
                        if since > 0 {
                            candles.retain(|c| c.time_key > since);
                        }
                        (
                            200,
                            json!({
                                "symbol": symbol,
                                "ktype": ktype,
                                "since": if since > 0 { Some(since) } else { None },
                                "count": candles.len(),
                                "latest_time_key": candles.last().map(|c| c.time_key),
                                "candles": candles
                            }),
                        )
                    }
                    Err(err) => (500, json!({ "error": err.to_string() })),
                }
            }
        },
        "/api/analysis" => match resolve_active_symbol(&current_active, query.get("symbol")) {
            Err(resp) => resp,
            Ok(symbol) => {
                let ktype = query
                    .get("ktype")
                    .and_then(|s| s.parse::<i32>().ok())
                    .unwrap_or(1);
                build_analysis_json(&store, &symbol, ktype)
            }
        },
        "/api/snapshot" => match resolve_active_symbol(&current_active, query.get("symbol")) {
            Err(resp) => resp,
            Ok(symbol) => build_snapshot_json(&store, &symbol),
        },
        "/api/indices" => match sectorflow.indices(false).await {
            Ok(data) => (200, serde_json::to_value(data).unwrap_or(Value::Null)),
            Err(err) => (502, json!({ "error": err.to_string() })),
        },
        "/api/sectors" => {
            let dim = query
                .get("dimension")
                .map(String::as_str)
                .unwrap_or("industry");
            match sectorflow.rankings(dim, false).await {
                Ok(data) => (200, serde_json::to_value(data).unwrap_or(Value::Null)),
                Err(err) => (502, json!({ "error": err.to_string() })),
            }
        }
        "/api/sector-series" => {
            let dim = match query
                .get("dimension")
                .map(String::as_str)
                .unwrap_or("industry")
            {
                "" | "industry" => "industry",
                "concept" => "concept",
                other => {
                    return write_json(
                        &mut stream,
                        400,
                        &json!({ "error": format!("unsupported dimension: {other}") }),
                    )
                    .await;
                }
            };
            build_sector_series_json(&store, dim)
        }
        _ => (404, json!({ "error": "not found", "path": path })),
    };

    write_json(&mut stream, status, &body).await
}

fn resolve_active_symbol(
    current_active: &Option<String>,
    requested: Option<&String>,
) -> Result<String, (u16, Value)> {
    let Some(active) = current_active.as_deref() else {
        return Err((
            409,
            json!({
                "error": "no active symbol currently displayed in UI",
                "active_symbol": Value::Null
            }),
        ));
    };
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let normalized = normalize_symbol(trimmed);
            if normalized != active {
                return Err((
                    403,
                    json!({
                        "error": "symbol is restricted to the active symbol currently displayed in UI",
                        "requested": normalized,
                        "active_symbol": active
                    }),
                ));
            }
        }
    }
    Ok(active.to_string())
}

fn supports_session_vwap(ktype: i32) -> bool {
    matches!(
        ktype,
        1 | 10 | 6 | 26 | 7 | 8 | 101 | 105 | 110 | 115 | 130 | 145
    )
}

fn build_analysis_json(store: &Store, symbol: &str, ktype: i32) -> (u16, Value) {
    let target = match store.load_candles(symbol, ktype, 370) {
        Ok(c) => c,
        Err(err) => return (500, json!({ "error": err.to_string() })),
    };
    let daily = store.load_candles(symbol, 2, 370).unwrap_or_default();
    let monthly = store.load_candles(symbol, 4, 370).unwrap_or_default();
    let now = now_ms();
    let intraday_analysis = if ktype == 6 && !daily.is_empty() {
        analyze_intraday_with_daily(&target, &daily)
    } else {
        analyze_period_candles(&target, supports_session_vwap(ktype))
    };
    let quant = if !daily.is_empty() {
        Some(analyze_quant_for_symbol(symbol, &daily))
    } else {
        None
    };
    let monthly_analysis = if !monthly.is_empty() {
        Some(analyze_monthly(&monthly))
    } else {
        None
    };
    (
        200,
        json!({
            "symbol": symbol,
            "ktype": ktype,
            "time_ms": now,
            "bar_count": target.len(),
            "latest_candle": target.last(),
            "period_analysis": intraday_analysis,
            "quant": quant,
            "monthly": monthly_analysis
        }),
    )
}

fn build_snapshot_json(store: &Store, symbol: &str) -> (u16, Value) {
    let ktypes = [
        (1, "1m"),
        (6, "5m"),
        (7, "15m"),
        (8, "30m"),
        (9, "60m"),
        (15, "240m"),
        (2, "1D"),
        (4, "1M"),
    ];
    let mut frames = serde_json::Map::new();
    for (ktype, label) in ktypes {
        if let Ok(candles) = store.load_candles(symbol, ktype, 370) {
            if !candles.is_empty() {
                let pa = analyze_period_candles(&candles, supports_session_vwap(ktype));
                frames.insert(
                    label.to_string(),
                    json!({
                        "ktype": ktype,
                        "count": candles.len(),
                        "latest": candles.last(),
                        "analysis": pa
                    }),
                );
            }
        }
    }
    let daily = store.load_candles(symbol, 2, 370).unwrap_or_default();
    let quant = if !daily.is_empty() {
        Some(analyze_quant_for_symbol(symbol, &daily))
    } else {
        None
    };
    (
        200,
        json!({
            "symbol": symbol,
            "time_ms": now_ms(),
            "frames": frames,
            "quant_summary": quant.map(|q| json!({
                "regime": q.regime,
                "direction_score": q.direction_score,
                "composite_score": q.composite_score,
                "confidence": q.confidence,
                "completed_bars": q.completed_bars
            }))
        }),
    )
}

fn build_report_json(store: &Store, symbol: &str, ctx: &ActiveUiContext) -> (u16, Value) {
    let started = Instant::now();
    let now = now_ms();
    let today = i64::from(china_date_key(now));
    let specs: [(i32, &str); 9] = [
        (1, "1m"),
        (6, "5m"),
        (7, "15m"),
        (8, "30m"),
        (9, "60m"),
        (15, "240m"),
        (2, "1D"),
        (3, "1W"),
        (4, "1M"),
    ];

    let mut frames_json = serde_json::Map::new();
    let mut table_rows = Vec::<String>::new();
    let mut warnings = Vec::<String>::new();
    let mut missing_frames = Vec::<String>::new();
    let mut latest_price: Option<f64> = None;
    let mut latest_time_key: Option<i64> = None;
    let mut reference_vwap: Option<f64> = None;
    let mut weighted_score = 0.0_f64;
    let mut total_weight = 0.0_f64;
    let mut htf_bias = 0.0_f64;
    let mut ltf_bias = 0.0_f64;
    let mut daily_candles = Vec::new();
    let mut active_frame_analysis = None;

    let active_ktype = ctx.ktype.unwrap_or(6);
    let active_tf_label = ctx.timeframe.clone().unwrap_or_else(|| "5m".to_string());

    for (ktype, label) in specs {
        let candles = match store.load_candles(symbol, ktype, 370) {
            Ok(c) if !c.is_empty() => c,
            _ => {
                missing_frames.push(label.to_string());
                continue;
            }
        };
        let last = candles.last().unwrap();
        let today_bars = candles.iter().filter(|c| c.date == today).count();
        let stale = match ktype {
            1 | 6 | 7 | 8 | 9 | 15 => today > 0 && last.date > 0 && last.date < today,
            _ => false,
        };
        if ktype == 2 {
            daily_candles = candles.clone();
        }
        let analysis = analyze_period_candles(&candles, supports_session_vwap(ktype));
        if matches!(ktype, 6 | 1 | 8) && !stale && today_bars > 0 && reference_vwap.is_none() {
            reference_vwap = analysis.vwap;
        }
        if stale {
            warnings.push(format!(
                "{label} 缺少当日数据，停在 date={} close={:.4}",
                last.date, last.close
            ));
        } else if ktype == 7 && today_bars > 0 && today_bars < 3 {
            // Check 15m completeness against 5m count when both exist
            let five_today = store
                .load_candles(symbol, 6, 60)
                .map(|rows| rows.iter().filter(|c| c.date == today).count())
                .unwrap_or(0);
            if five_today >= today_bars * 3 + 3 {
                warnings.push(format!(
                    "15m 当日仅 {today_bars} 根（5m 为 {five_today} 根），其 VWAP 仅供参考"
                ));
            }
        }
        if latest_time_key.is_none() && matches!(ktype, 1 | 6 | 7 | 8 | 9 | 2) {
            latest_time_key = Some(last.time_key);
            latest_price = Some(last.close);
        }
        if ktype == active_ktype {
            active_frame_analysis = Some((label.to_string(), analysis.clone(), candles.clone()));
        }

        let w = match ktype {
            2 => 2.4,
            15 => 2.0,
            9 => 1.8,
            8 => 1.4,
            7 => 1.2,
            6 => 1.0,
            1 => 0.6,
            _ => 0.0,
        };
        if w > 0.0 && !stale {
            weighted_score += analysis.score * w;
            total_weight += w;
            if matches!(ktype, 2 | 15 | 9) {
                htf_bias += analysis.score * w;
            } else if matches!(ktype, 1 | 6 | 7) {
                ltf_bias += analysis.score * w;
            }
        }

        let vwap_display = analysis
            .vwap
            .map(|v| format!("{v:.4}"))
            .unwrap_or_else(|| "-".to_string());
        let ema20_display = analysis
            .ma_fast
            .map(|v| format!("{v:.4}"))
            .unwrap_or_else(|| "-".to_string());
        let ema50_display = analysis
            .ma_slow
            .map(|v| format!("{v:.4}"))
            .unwrap_or_else(|| "-".to_string());
        table_rows.push(format!(
            "| {label} | {} ({:.0}) | {} / {} / {} | {} | {} |",
            analysis.state,
            analysis.score,
            ema20_display,
            ema50_display,
            vwap_display,
            analysis.structure,
            if stale { "旧数据" } else { "正常" }
        ));

        frames_json.insert(
            label.to_string(),
            json!({
                "ktype": ktype,
                "count": candles.len(),
                "today_bars": today_bars,
                "stale": stale,
                "latest_time_key": last.time_key,
                "latest_date": last.date,
                "close": last.close,
                "analysis": analysis
            }),
        );
    }

    let composite_pa_score = if total_weight > 0.0 {
        (weighted_score / total_weight * 10.0).round() / 10.0
    } else {
        0.0
    };
    let direction_state = if composite_pa_score >= 22.0 {
        "偏多"
    } else if composite_pa_score <= -22.0 {
        "偏空"
    } else if composite_pa_score >= 8.0 {
        "震荡偏多"
    } else if composite_pa_score <= -8.0 {
        "震荡偏空"
    } else {
        "震荡"
    };
    let confidence =
        if warnings.is_empty() && total_weight >= 6.0 && composite_pa_score.abs() >= 25.0 {
            "high"
        } else if total_weight >= 3.0 {
            "medium"
        } else {
            "low"
        };

    let quant = if !daily_candles.is_empty() {
        Some(analyze_quant_for_symbol(symbol, &daily_candles))
    } else {
        None
    };

    // Extract key levels from daily candles (PDH/PDL, today open/last_close) + active frame 20-bar range
    let mut prev_high: Option<f64> = None;
    let mut prev_low: Option<f64> = None;
    let mut session_open: Option<f64> = None;
    let mut last_close: Option<f64> = None;
    if let Some(today_bar) = daily_candles.last() {
        if today_bar.date == today {
            session_open = Some(today_bar.open);
            last_close = today_bar.last_close;
            if daily_candles.len() >= 2 {
                let prev = &daily_candles[daily_candles.len() - 2];
                prev_high = Some(prev.high);
                prev_low = Some(prev.low);
                if last_close.is_none() {
                    last_close = Some(prev.close);
                }
            }
        } else {
            prev_high = Some(today_bar.high);
            prev_low = Some(today_bar.low);
            last_close = Some(today_bar.close);
        }
    }

    let (range_high_20, range_low_20, active_ema20, active_ema50) =
        if let Some((_, ref pa, ref candles)) = active_frame_analysis {
            let slice = if candles.len() > 21 {
                &candles[candles.len() - 21..candles.len() - 1]
            } else {
                candles.as_slice()
            };
            let hi = slice
                .iter()
                .map(|c| c.high)
                .fold(f64::NEG_INFINITY, f64::max);
            let lo = slice.iter().map(|c| c.low).fold(f64::INFINITY, f64::min);
            (
                hi.is_finite().then_some(hi),
                lo.is_finite().then_some(lo),
                pa.ma_fast,
                pa.ma_slow,
            )
        } else {
            (None, None, None, None)
        };

    let marks = store.load_trade_marks(symbol).unwrap_or_default();
    let trigger_bull = match (range_high_20, reference_vwap) {
        (Some(hi), Some(vw)) => format!("放量收盘站上 {hi:.4} 且守住 VWAP {vw:.4}"),
        (Some(hi), None) => format!("放量收盘站上 {hi:.4}"),
        _ => "等待更大周期结构突破确认".to_string(),
    };
    let trigger_bear = match (range_low_20, reference_vwap) {
        (Some(lo), Some(vw)) => format!("放量收盘跌破 {lo:.4} 且承压 VWAP {vw:.4}"),
        (Some(lo), None) => format!("放量收盘跌破 {lo:.4}"),
        _ => "等待更大周期结构跌破确认".to_string(),
    };
    let invalidation = if htf_bias < -10.0 {
        prev_high
            .or(range_high_20)
            .map(|p| format!("收盘重返 {p:.4} 上方"))
            .unwrap_or_else(|| "突破前高失效".to_string())
    } else if htf_bias > 10.0 {
        prev_low
            .or(range_low_20)
            .map(|p| format!("收盘跌破 {p:.4} 下方"))
            .unwrap_or_else(|| "跌破前低失效".to_string())
    } else {
        "震荡区间内等待边缘突破确认".to_string()
    };

    let price_text = latest_price
        .map(|p| format!("{p:.4}"))
        .unwrap_or_else(|| "-".to_string());
    let fmt_opt = |v: Option<f64>| {
        v.map(|x| format!("{x:.4}"))
            .unwrap_or_else(|| "-".to_string())
    };
    let quant_block = if let Some(ref q) = quant {
        format!(
            "- regime: {}\n- direction_score: {:.2}\n- composite_score: {:.2}\n- confidence: {} | completed_bars: {}",
            q.regime, q.direction_score, q.composite_score, q.confidence, q.completed_bars
        )
    } else {
        "- 无已完成日线量化数据".to_string()
    };
    let warnings_block = if warnings.is_empty() {
        "- 无".to_string()
    } else {
        warnings
            .iter()
            .map(|w| format!("- {w}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let marks_summary = if marks.is_empty() {
        "0".to_string()
    } else {
        format!(
            "{}（最近 {} @ {:.4}）",
            marks.len(),
            marks.last().unwrap().side.to_uppercase(),
            marks.last().unwrap().price
        )
    };
    let markdown = format!(
        "# {symbol} PA 交易报告\n\n- 时间: {}\n- 页面上下文: 周期 {active_tf_label} | 锚定 {}\n- 最新价: {price_text} | 数据截至: {}\n- 人工标记: {marks_summary}\n- 缺失周期: {}\n\n## 结论\n\n- 方向状态: {direction_state}\n- 综合 PA 分: {composite_pa_score:.1} | 置信度: {confidence}\n- HTF/LTF 对齐: HTF={htf_bias:.1} | LTF={ltf_bias:.1}\n\n## 多周期结构\n\n| 周期 | 状态 (分) | EMA20 / EMA50 / VWAP | 结构 | 数据状态 |\n| --- | --- | --- | --- | --- |\n{}\n\n## 关键价位\n\n- 昨高/昨低: {} / {}\n- 20根高低: {} / {}\n- 参考线: open={} | last_close={} | VWAP={}\n- 失效位: {invalidation}\n\n## 量化摘要\n\n{quant_block}\n\n## 触发条件与风险\n\n- 偏多确认: {trigger_bull}\n- 偏空确认: {trigger_bear}\n{warnings_block}\n",
        now,
        ctx.anchor_mode.as_deref().unwrap_or("auto"),
        latest_time_key.map(|t| t.to_string()).unwrap_or_else(|| "-".to_string()),
        if missing_frames.is_empty() { "无".to_string() } else { missing_frames.join(", ") },
        table_rows.join("\n"),
        fmt_opt(prev_high),
        fmt_opt(prev_low),
        fmt_opt(range_high_20),
        fmt_opt(range_low_20),
        fmt_opt(session_open),
        fmt_opt(last_close),
        fmt_opt(reference_vwap),
    );

    let latency_ms = started.elapsed().as_secs_f64() * 1000.0;
    (
        200,
        json!({
            "symbol": symbol,
            "time_ms": now,
            "latency_ms": (latency_ms * 100.0).round() / 100.0,
            "active_context": ctx,
            "latest_price": latest_price,
            "latest_time_key": latest_time_key,
            "direction_state": direction_state,
            "composite_pa_score": composite_pa_score,
            "confidence": confidence,
            "htf_bias": (htf_bias * 10.0).round() / 10.0,
            "ltf_bias": (ltf_bias * 10.0).round() / 10.0,
            "key_levels": {
                "prev_high": prev_high,
                "prev_low": prev_low,
                "session_open": session_open,
                "last_close": last_close,
                "reference_vwap": reference_vwap,
                "range_high_20": range_high_20,
                "range_low_20": range_low_20,
                "active_ema20": active_ema20,
                "active_ema50": active_ema50
            },
            "triggers": {
                "bull": trigger_bull,
                "bear": trigger_bear,
                "invalidation": invalidation
            },
            "warnings": warnings,
            "missing_frames": missing_frames,
            "trade_marks_count": marks.len(),
            "trade_marks": marks,
            "quant_summary": quant.map(|q| json!({
                "regime": q.regime,
                "direction_score": q.direction_score,
                "composite_score": q.composite_score,
                "confidence": q.confidence,
                "completed_bars": q.completed_bars
            })),
            "frames": frames_json,
            "markdown": markdown
        }),
    )
}

fn build_sector_series_json(store: &Store, dimension: &str) -> (u16, Value) {
    let since_ms = now_ms() - 48 * 3600 * 1000;
    let rows = match store.load_sector_flow_samples(dimension, since_ms) {
        Ok(rows) => rows,
        Err(err) => return (500, json!({ "error": err.to_string() })),
    };
    if rows.is_empty() {
        return (
            200,
            json!({
                "dimension": dimension,
                "sample_count": 0,
                "sector_count": 0,
                "sectors": []
            }),
        );
    }
    let latest_time = rows.iter().map(|r| r.sample_minute).max().unwrap_or(0);
    let date = china_date_key(latest_time);
    let mut grouped: BTreeMap<String, (String, Vec<Value>)> = BTreeMap::new();
    let mut minutes = std::collections::BTreeSet::new();
    for row in rows {
        if china_date_key(row.sample_minute) != date {
            continue;
        }
        minutes.insert(row.sample_minute);
        let entry = grouped
            .entry(row.code.clone())
            .or_insert_with(|| (row.name.clone(), Vec::new()));
        entry.0 = row.name;
        entry.1.push(json!({
            "time_ms": row.sample_minute,
            "net_inflow": row.net_inflow
        }));
    }
    let sectors = grouped
        .into_iter()
        .map(|(code, (name, points))| {
            json!({
                "code": code,
                "name": name,
                "points": points
            })
        })
        .collect::<Vec<_>>();
    (
        200,
        json!({
            "dimension": dimension,
            "date": date,
            "generated_at": now_ms(),
            "first_time_ms": minutes.iter().next().copied().unwrap_or(latest_time),
            "last_time_ms": latest_time,
            "sample_count": minutes.len(),
            "sector_count": sectors.len(),
            "sectors": sectors
        }),
    )
}

fn parse_query(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = urlencoding::decode(k)
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| k.to_string());
        let val = urlencoding::decode(v)
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| v.to_string());
        map.insert(key, val);
    }
    map
}

async fn write_json(stream: &mut TcpStream, status: u16, value: &Value) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        502 => "Bad Gateway",
        _ => "Internal Server Error",
    };
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(&body).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::resolve_active_symbol;

    #[test]
    fn rejects_when_no_active_symbol() {
        let err = resolve_active_symbol(&None, None).expect_err("expected 409");
        assert_eq!(err.0, 409);
    }

    #[test]
    fn defaults_to_active_symbol_when_query_missing() {
        let active = Some("SH.588170".to_string());
        let resolved = resolve_active_symbol(&active, None).expect("expected active symbol");
        assert_eq!(resolved, "SH.588170");
    }

    #[test]
    fn accepts_matching_normalized_symbol() {
        let active = Some("SH.588170".to_string());
        let requested = "588170".to_string();
        let resolved = resolve_active_symbol(&active, Some(&requested)).expect("expected match");
        assert_eq!(resolved, "SH.588170");
    }

    #[test]
    fn rejects_non_active_symbol() {
        let active = Some("SH.588170".to_string());
        let requested = "600519".to_string();
        let err = resolve_active_symbol(&active, Some(&requested)).expect_err("expected 403");
        assert_eq!(err.0, 403);
        assert_eq!(err.1["active_symbol"], "SH.588170");
        assert_eq!(err.1["requested"], "SH.600519");
    }
}
