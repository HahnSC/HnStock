use crate::auth::now_ms;
use crate::models::{
    json_f64, json_string, MarketIndexItem, MarketIndicesResponse, SectorFlowDetail,
    SectorFlowItem, SectorFlowResponse, SectorFlowStock,
};
use crate::store::Store;
use anyhow::{anyhow, Context, Result};
use chrono::{Datelike, TimeZone, Timelike, Utc};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio::time::{interval, Duration};

const SINA_MONEYFLOW_BASE: &str =
    "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow";
const SINA_HQ_BASE: &str = "https://hq.sinajs.cn/list=";
const SINA_HQ_REFERER: &str = "https://finance.sina.com.cn/";
const INDICES_TTL_MS: i64 = 15_000;
const RANKING_TTL_MS: i64 = 20_000;
const DETAIL_TTL_MS: i64 = 15_000;
const SECTOR_LIMIT: usize = 500;
const DETAIL_LIMIT: usize = 5;
const DETAIL_CANDIDATE_LIMIT: usize = 30;

const MARKET_INDEX_SPECS: &[(&str, &str, &str, bool)] = &[
    ("s_sh000001", "上证指数", "cn", true),
    ("s_sh000688", "科创50", "cn", true),
    ("s_sz399006", "创业板指", "cn", true),
    ("b_NKY", "日经225", "jk", false),
    ("b_TOPIX", "东证指数", "jk", false),
    ("b_KOSPI", "KOSPI", "jk", false),
    ("b_KOSDAQ", "KOSDAQ", "jk", false),
];

#[derive(Default)]
struct SectorFlowCache {
    rankings: HashMap<String, (i64, SectorFlowResponse)>,
    details: HashMap<String, (i64, SectorFlowDetail)>,
    indices: Option<(i64, MarketIndicesResponse)>,
}

#[derive(Clone)]
pub struct SectorFlowClient {
    http: Client,
    cache: Arc<Mutex<SectorFlowCache>>,
}

impl SectorFlowClient {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            cache: Arc::new(Mutex::new(SectorFlowCache::default())),
        }
    }

    pub async fn rankings(&self, dimension: &str, force: bool) -> Result<SectorFlowResponse> {
        let (dimension, fenlei) = normalize_dimension(dimension)?;
        if !force {
            let cached = {
                self.cache.lock().await.rankings.get(dimension).and_then(
                    |(fetched_at, response)| {
                        (now_ms() - *fetched_at <= RANKING_TTL_MS).then(|| response.clone())
                    },
                )
            };
            if let Some(response) = cached {
                return Ok(response);
            }
        }

        let url = format!(
            "{SINA_MONEYFLOW_BASE}.ssl_bkzj_bk?page=1&num={SECTOR_LIMIT}&sort=netamount&asc=0&fenlei={fenlei}"
        );
        let rows = self.get_array(&url).await?;
        let mut sectors = rows
            .iter()
            .filter_map(|row| parse_sector_item(row, dimension))
            .collect::<Vec<_>>();
        sectors.sort_by(|left, right| {
            right
                .net_inflow
                .partial_cmp(&left.net_inflow)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| left.code.cmp(&right.code))
        });
        if sectors.is_empty() {
            return Err(anyhow!("新浪板块资金流返回空数据"));
        }

        let response = SectorFlowResponse {
            dimension: dimension.to_string(),
            generated_at: now_ms(),
            count: sectors.len(),
            sectors,
            source: "新浪财经 MoneyFlow".to_string(),
            notes: vec![
                "净额为新浪按逐笔主动方向划分后的盘中累计资金净额，覆盖从当日开盘到接口最近更新。".to_string(),
                "行业与概念是两套分类；概念板块成分可能重叠，板块净额合计不能直接视为全市场资金流。".to_string(),
                "接口未返回精确数据时间戳或交易日期，页面显示本地抓取时间；非交易时段可能保留上一业务日数据，盘中也可能有数分钟延迟。".to_string(),
            ],
        };
        self.cache.lock().await.rankings.insert(
            dimension.to_string(),
            (response.generated_at, response.clone()),
        );
        Ok(response)
    }

    pub async fn detail(&self, code: &str, force: bool) -> Result<SectorFlowDetail> {
        let code = normalize_sector_code(code)?;
        if !force {
            let cached = {
                self.cache
                    .lock()
                    .await
                    .details
                    .get(&code)
                    .and_then(|(fetched_at, detail)| {
                        (now_ms() - *fetched_at <= DETAIL_TTL_MS).then(|| detail.clone())
                    })
            };
            if let Some(detail) = cached {
                return Ok(detail);
            }
        }

        let encoded = urlencoding::encode(&code);
        let inflow_url = format!(
            "{SINA_MONEYFLOW_BASE}.ssl_bkzj_ssggzj?page=1&num={DETAIL_CANDIDATE_LIMIT}&sort=netamount&asc=0&bankuai={encoded}"
        );
        let outflow_url = format!(
            "{SINA_MONEYFLOW_BASE}.ssl_bkzj_ssggzj?page=1&num={DETAIL_CANDIDATE_LIMIT}&sort=netamount&asc=1&bankuai={encoded}"
        );
        let (inflow_result, outflow_result) =
            tokio::join!(self.get_array(&inflow_url), self.get_array(&outflow_url));

        let mut notes = vec![
            "Top5 按成分股资金净额排序；正侧为净流入靠前，负侧为净流出靠前。".to_string(),
            "买卖方向和特大单是订单主动性与订单规模划分的行为代理，不代表真实账户身份。"
                .to_string(),
        ];
        let mut errors = Vec::new();
        let top_inflow = match inflow_result {
            Ok(rows) => parse_signed_stock_rows(&rows, true),
            Err(error) => {
                errors.push(format!("净流入榜：{error:#}"));
                Vec::new()
            }
        };
        let top_outflow = match outflow_result {
            Ok(rows) => parse_signed_stock_rows(&rows, false),
            Err(error) => {
                errors.push(format!("净流出榜：{error:#}"));
                Vec::new()
            }
        };
        if top_inflow.is_empty() && top_outflow.is_empty() {
            if errors.is_empty() {
                return Err(anyhow!("板块 {code} 未返回成分股资金流"));
            }
            return Err(anyhow!(errors.join("；")));
        }
        notes.extend(errors);

        let detail = SectorFlowDetail {
            code: code.clone(),
            generated_at: now_ms(),
            top_inflow,
            top_outflow,
            source: "新浪财经 MoneyFlow".to_string(),
            notes,
        };
        self.cache
            .lock()
            .await
            .details
            .insert(code, (detail.generated_at, detail.clone()));
        Ok(detail)
    }

    pub async fn indices(&self, force: bool) -> Result<MarketIndicesResponse> {
        if !force {
            let cached = {
                self.cache
                    .lock()
                    .await
                    .indices
                    .as_ref()
                    .and_then(|(fetched_at, response)| {
                        (now_ms() - *fetched_at <= INDICES_TTL_MS).then(|| response.clone())
                    })
            };
            if let Some(response) = cached {
                return Ok(response);
            }
        }

        let list = MARKET_INDEX_SPECS
            .iter()
            .map(|(code, _, _, _)| *code)
            .collect::<Vec<_>>()
            .join(",");
        let url = format!("{SINA_HQ_BASE}{list}");
        let response = self
            .http
            .get(&url)
            .header("Referer", SINA_HQ_REFERER)
            .send()
            .await
            .with_context(|| format!("请求新浪指数行情失败：{url}"))?;
        let status = response.status();
        if !status.is_success() {
            return Err(anyhow!("新浪指数行情接口 HTTP {status}"));
        }
        let bytes = response.bytes().await.context("读取新浪指数行情响应失败")?;
        let text = String::from_utf8_lossy(&bytes);
        let indices = parse_market_indices(&text);
        if indices.is_empty() {
            return Err(anyhow!("新浪指数行情返回空数据"));
        }

        let result = MarketIndicesResponse {
            generated_at: now_ms(),
            indices,
            source: "新浪财经行情".to_string(),
        };
        self.cache.lock().await.indices = Some((result.generated_at, result.clone()));
        Ok(result)
    }

    async fn get_array(&self, url: &str) -> Result<Vec<Value>> {
        let response = self
            .http
            .get(url)
            .send()
            .await
            .with_context(|| format!("请求新浪资金流接口失败：{url}"))?;
        let status = response.status();
        if !status.is_success() {
            return Err(anyhow!("新浪资金流接口 HTTP {status}"));
        }
        let text = response.text().await.context("读取新浪资金流响应失败")?;
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Array(rows)) => Ok(rows),
            Ok(_) => Err(anyhow!("新浪资金流响应不是数组")),
            Err(error) => Err(anyhow!(
                "解析新浪资金流 JSON 失败：{error}；响应片段：{}",
                text.chars().take(160).collect::<String>()
            )),
        }
    }
}

pub async fn run_sector_flow_sampler(client: SectorFlowClient, store: Arc<Store>) {
    let mut timer = interval(Duration::from_secs(15));
    let mut sampled_minutes: HashMap<&'static str, i64> = HashMap::new();
    let mut last_prune_date = 0;
    loop {
        timer.tick().await;
        let now = now_ms();
        if !is_a_share_open_ms(now) {
            continue;
        }
        let date = china_date_key(now);
        if date != last_prune_date {
            match store.prune_sector_flow_samples(now - 7 * 24 * 3600 * 1000) {
                Ok(_) => last_prune_date = date,
                Err(error) => eprintln!("板块资金流历史清理失败: {error:#}"),
            }
        }
        let sample_minute = now.div_euclid(60_000) * 60_000;
        for dimension in ["industry", "concept"] {
            if sampled_minutes.get(dimension).copied() == Some(sample_minute) {
                continue;
            }
            match client.rankings(dimension, true).await {
                Ok(response) => {
                    match store.insert_sector_flow_snapshot(
                        dimension,
                        sample_minute,
                        &response.sectors,
                    ) {
                        Ok(_) => {
                            sampled_minutes.insert(dimension, sample_minute);
                        }
                        Err(error) => eprintln!("板块资金流写入失败 {dimension}: {error:#}"),
                    }
                }
                Err(error) => eprintln!("板块资金流采样失败 {dimension}: {error:#}"),
            }
        }
    }
}

pub fn is_a_share_open_ms(time_ms: i64) -> bool {
    let shifted = Utc
        .timestamp_millis_opt(time_ms + 8 * 3600 * 1000)
        .single()
        .unwrap_or_else(|| {
            Utc.timestamp_millis_opt(0)
                .single()
                .expect("epoch timestamp")
        });
    let weekday = shifted.weekday().num_days_from_monday();
    if weekday >= 5 {
        return false;
    }
    let minute_of_day = shifted.hour() as i32 * 60 + shifted.minute() as i32;
    (570..=690).contains(&minute_of_day) || (780..=900).contains(&minute_of_day)
}

pub fn china_date_key(time_ms: i64) -> i32 {
    let shifted = Utc
        .timestamp_millis_opt(time_ms + 8 * 3600 * 1000)
        .single()
        .unwrap_or_else(|| {
            Utc.timestamp_millis_opt(0)
                .single()
                .expect("epoch timestamp")
        });
    shifted.year() * 10_000 + shifted.month() as i32 * 100 + shifted.day() as i32
}

fn parse_market_indices(body: &str) -> Vec<MarketIndexItem> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for line in body.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("var hq_str_") else {
            continue;
        };
        let Some((code, value_part)) = rest.split_once('=') else {
            continue;
        };
        let inner = value_part
            .trim()
            .trim_end_matches(';')
            .trim()
            .trim_matches('"');
        if inner.is_empty() {
            continue;
        }
        let fields = inner.split(',').map(|s| s.trim().to_string()).collect();
        map.insert(code.trim().to_string(), fields);
    }

    MARKET_INDEX_SPECS
        .iter()
        .filter_map(|(code, name, group, is_cn_simple)| {
            let fields = map.get(*code)?;
            if fields.len() < 4 {
                return None;
            }
            let price = fields[1].parse::<f64>().ok()?;
            let change = fields[2].parse::<f64>().ok()?;
            let change_pct = fields[3].parse::<f64>().ok()?;
            let updated_at_text = if *is_cn_simple {
                None
            } else {
                fields
                    .get(7)
                    .filter(|s| !s.is_empty())
                    .cloned()
                    .or_else(|| fields.get(5).filter(|s| !s.is_empty()).cloned())
            };
            Some(MarketIndexItem {
                code: (*code).to_string(),
                name: (*name).to_string(),
                group: (*group).to_string(),
                price,
                change,
                change_pct,
                updated_at_text,
            })
        })
        .collect()
}

fn normalize_dimension(dimension: &str) -> Result<(&'static str, &'static str)> {
    match dimension.trim().to_ascii_lowercase().as_str() {
        "" | "industry" => Ok(("industry", "0")),
        "concept" => Ok(("concept", "1")),
        other => Err(anyhow!("不支持的板块维度 {other}")),
    }
}

fn normalize_sector_code(raw: &str) -> Result<String> {
    let code = raw.trim().to_ascii_lowercase();
    if code.len() < 3
        || code.len() > 32
        || !code
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        return Err(anyhow!("板块代码格式不正确：{raw}"));
    }
    Ok(code)
}

fn parse_sector_item(row: &Value, dimension: &str) -> Option<SectorFlowItem> {
    let code = json_string(row, "category")?.trim().to_string();
    let name = json_string(row, "name")?.trim().to_string();
    let net_inflow = json_f64(row, "netamount")?;
    Some(SectorFlowItem {
        code,
        name,
        dimension: dimension.to_string(),
        avg_change_pct: ratio_to_pct(json_f64(row, "avg_changeratio")),
        inflow_amount: json_f64(row, "inamount"),
        outflow_amount: json_f64(row, "outamount"),
        net_inflow,
        net_inflow_ratio_pct: ratio_to_pct(json_f64(row, "ratioamount")),
        leader_symbol: json_string(row, "ts_symbol").map(|x| normalize_sina_symbol(&x)),
        leader_name: json_string(row, "ts_name"),
        leader_change_pct: ratio_to_pct(json_f64(row, "ts_changeratio")),
    })
}

fn parse_signed_stock_rows(rows: &[Value], positive: bool) -> Vec<SectorFlowStock> {
    let mut items = rows
        .iter()
        .filter_map(parse_stock_item)
        .filter(|item| {
            if positive {
                item.net_inflow > 0.0
            } else {
                item.net_inflow < 0.0
            }
        })
        .collect::<Vec<_>>();
    items.sort_by(|left, right| {
        let ordering = if positive {
            right.net_inflow.partial_cmp(&left.net_inflow)
        } else {
            left.net_inflow.partial_cmp(&right.net_inflow)
        };
        ordering.unwrap_or(std::cmp::Ordering::Equal)
    });
    items.truncate(DETAIL_LIMIT);
    items
}

fn parse_stock_item(row: &Value) -> Option<SectorFlowStock> {
    let symbol = json_string(row, "symbol")?;
    let name = json_string(row, "name")?.trim().to_string();
    let net_inflow = json_f64(row, "netamount")?;
    Some(SectorFlowStock {
        symbol: normalize_sina_symbol(&symbol),
        name,
        price: json_f64(row, "trade"),
        change_pct: ratio_to_pct(json_f64(row, "changeratio")),
        amount: json_f64(row, "amount"),
        inflow_amount: json_f64(row, "inamount"),
        outflow_amount: json_f64(row, "outamount"),
        net_inflow,
        net_inflow_ratio_pct: ratio_to_pct(json_f64(row, "ratioamount")),
        extra_large_net_inflow: json_f64(row, "r0_net"),
    })
}

fn ratio_to_pct(value: Option<f64>) -> Option<f64> {
    value.map(|x| x * 100.0)
}

fn normalize_sina_symbol(raw: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    for prefix in ["sh", "sz", "bj"] {
        if let Some(code) = lower.strip_prefix(prefix) {
            if !code.is_empty() {
                return format!("{}.{}", prefix.to_ascii_uppercase(), code);
            }
        }
    }
    trimmed.to_ascii_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_sector_flow_item() {
        let row = json!({
            "category": "new_qczz",
            "name": "汽车制造",
            "avg_changeratio": "0.0278422",
            "inamount": "18788769618.7300",
            "outamount": "15778365916.4000",
            "netamount": "3010403702.3300",
            "ratioamount": "0.0833831",
            "ts_symbol": "sz300258",
            "ts_name": "精锻科技",
            "ts_changeratio": "0.2"
        });
        let item = parse_sector_item(&row, "industry").expect("sector item");
        assert_eq!(item.code, "new_qczz");
        assert_eq!(item.net_inflow, 3_010_403_702.33);
        assert!((item.avg_change_pct.expect("change") - 2.78422).abs() < 1e-5);
        assert_eq!(item.leader_symbol.as_deref(), Some("SZ.300258"));
        assert!((item.leader_change_pct.expect("leader change") - 20.0).abs() < 1e-9);
    }

    #[test]
    fn parses_sector_stock_item() {
        let row = json!({
            "symbol": "sz002594",
            "name": "比亚迪",
            "trade": "77.22",
            "changeratio": "0.0526172",
            "amount": "5597190932.0",
            "inamount": "3117730760.66",
            "outamount": "2037257194.56",
            "netamount": "1080473566.1",
            "ratioamount": "0.193039",
            "r0_net": "1229332735.13"
        });
        let item = parse_stock_item(&row).expect("stock item");
        assert_eq!(item.symbol, "SZ.002594");
        assert_eq!(item.net_inflow, 1_080_473_566.1);
        assert!((item.change_pct.expect("change") - 5.26172).abs() < 1e-5);
        assert_eq!(item.extra_large_net_inflow, Some(1_229_332_735.13));
    }

    #[test]
    fn signed_stock_rows_are_filtered_and_sorted() {
        let rows = vec![
            json!({"symbol":"sz000001","name":"A","netamount":"100"}),
            json!({"symbol":"sz000002","name":"B","netamount":"-300"}),
            json!({"symbol":"sz000003","name":"C","netamount":"200"}),
            json!({"symbol":"sz000004","name":"D","netamount":"-100"}),
        ];
        let inflow = parse_signed_stock_rows(&rows, true);
        let outflow = parse_signed_stock_rows(&rows, false);
        assert_eq!(
            inflow
                .iter()
                .map(|x| x.net_inflow as i64)
                .collect::<Vec<_>>(),
            vec![200, 100]
        );
        assert_eq!(
            outflow
                .iter()
                .map(|x| x.net_inflow as i64)
                .collect::<Vec<_>>(),
            vec![-300, -100]
        );
    }

    #[test]
    fn validates_sector_code() {
        assert_eq!(
            normalize_sector_code(" NEW_QCZZ ").expect("code"),
            "new_qczz"
        );
        assert!(normalize_sector_code("bad code").is_err());
        assert!(normalize_sector_code("x").is_err());
    }

    #[test]
    fn detects_a_share_open_minutes_in_china_time() {
        let open_930 = Utc
            .with_ymd_and_hms(2024, 4, 16, 1, 30, 0)
            .unwrap()
            .timestamp_millis();
        let lunch = Utc
            .with_ymd_and_hms(2024, 4, 16, 4, 0, 0)
            .unwrap()
            .timestamp_millis();
        let open_1400 = Utc
            .with_ymd_and_hms(2024, 4, 16, 6, 0, 0)
            .unwrap()
            .timestamp_millis();
        assert!(is_a_share_open_ms(open_930));
        assert!(!is_a_share_open_ms(lunch));
        assert!(is_a_share_open_ms(open_1400));
        assert_eq!(china_date_key(open_930), 20240416);
    }

    #[tokio::test]
    #[ignore = "live public market-data endpoint"]
    async fn live_sina_sectorflow_endpoints_return_data() {
        let http = Client::builder()
            .user_agent("HnStockView/0.1.0")
            .build()
            .expect("http client");
        let client = SectorFlowClient::new(http);
        let ranking = client
            .rankings("industry", true)
            .await
            .expect("industry ranking");
        assert!(!ranking.sectors.is_empty());
        let detail = client
            .detail(&ranking.sectors[0].code, true)
            .await
            .expect("sector detail");
        assert!(!detail.top_inflow.is_empty() || !detail.top_outflow.is_empty());
    }
}
