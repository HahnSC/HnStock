use crate::analysis::{analyze_intraday_with_daily, analyze_monthly, analyze_period_candles};
use crate::auth::now_ms;
use crate::futu::normalize_symbol;
use crate::quant::analyze_quant_for_symbol;
use crate::sectorflow::{china_date_key, SectorFlowClient};
use crate::store::Store;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub const LOCAL_API_ADDR: &str = "127.0.0.1:60356";

pub async fn run_local_api(store: Arc<Store>, sectorflow: SectorFlowClient) {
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
                tokio::spawn(async move {
                    let _ = handle_connection(stream, store, sectorflow).await;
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

    let (status, body) = match path {
        "/health" => (
            200,
            json!({
                "ok": true,
                "addr": LOCAL_API_ADDR,
                "time_ms": now_ms(),
                "endpoints": [
                    "/health",
                    "/api/symbols",
                    "/api/candles?symbol=588170&ktype=1&limit=120&since=0",
                    "/api/analysis?symbol=588170&ktype=1",
                    "/api/snapshot?symbol=588170",
                    "/api/indices",
                    "/api/sectors?dimension=industry",
                    "/api/sector-series?dimension=industry"
                ]
            }),
        ),
        "/api/symbols" => match store.list_cached_symbols() {
            Ok(rows) => {
                let mut grouped: BTreeMap<String, Vec<Value>> = BTreeMap::new();
                for (symbol, ktype, count, latest_time_key) in rows {
                    grouped.entry(symbol).or_default().push(json!({
                        "ktype": ktype,
                        "count": count,
                        "latest_time_key": latest_time_key
                    }));
                }
                (200, json!({ "time_ms": now_ms(), "symbols": grouped }))
            }
            Err(err) => (500, json!({ "error": err.to_string() })),
        },
        "/api/candles" => {
            let symbol = query
                .get("symbol")
                .map(|s| normalize_symbol(s))
                .unwrap_or_default();
            if symbol.is_empty() {
                (400, json!({ "error": "missing symbol query param" }))
            } else {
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
        }
        "/api/analysis" => {
            let symbol = query
                .get("symbol")
                .map(|s| normalize_symbol(s))
                .unwrap_or_default();
            if symbol.is_empty() {
                (400, json!({ "error": "missing symbol query param" }))
            } else {
                let ktype = query
                    .get("ktype")
                    .and_then(|s| s.parse::<i32>().ok())
                    .unwrap_or(1);
                build_analysis_json(&store, &symbol, ktype)
            }
        }
        "/api/snapshot" => {
            let symbol = query
                .get("symbol")
                .map(|s| normalize_symbol(s))
                .unwrap_or_default();
            if symbol.is_empty() {
                (400, json!({ "error": "missing symbol query param" }))
            } else {
                build_snapshot_json(&store, &symbol)
            }
        }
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
        404 => "Not Found",
        405 => "Method Not Allowed",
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
