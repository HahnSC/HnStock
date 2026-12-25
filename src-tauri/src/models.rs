use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn json_f64(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(|v| match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse::<f64>().ok(),
        _ => None,
    })
}

pub fn json_i64(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(|v| match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_u64().map(|x| x as i64)),
        Value::String(s) => s.parse::<i64>().ok(),
        _ => None,
    })
}

pub fn json_string(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(|v| match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Candle {
    pub time_key: i64,
    pub date: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub turnover: f64,
    pub last_close: Option<f64>,
    pub change_rate: Option<f64>,
    pub name: Option<String>,
}

impl Candle {
    pub fn from_rest(value: &Value, volume_precision: i32) -> Option<Self> {
        let scale = 10_f64.powi(volume_precision);
        let volume = json_f64(value, "volume").unwrap_or(0.0) / scale.max(1.0);
        Some(Self {
            time_key: json_i64(value, "time_key").unwrap_or(0),
            date: json_i64(value, "date").unwrap_or(0),
            open: json_f64(value, "open").or_else(|| json_f64(value, "open_price"))?,
            high: json_f64(value, "high").or_else(|| json_f64(value, "high_price"))?,
            low: json_f64(value, "low").or_else(|| json_f64(value, "low_price"))?,
            close: json_f64(value, "close").or_else(|| json_f64(value, "close_price"))?,
            volume,
            turnover: json_f64(value, "turnover").unwrap_or(0.0),
            last_close: json_f64(value, "last_close")
                .or_else(|| json_f64(value, "last_close_price")),
            change_rate: json_f64(value, "change_rate"),
            name: json_string(value, "sc_name")
                .or_else(|| json_string(value, "tc_name"))
                .or_else(|| json_string(value, "name")),
        })
    }

    pub fn from_push(value: &Value) -> Option<Self> {
        Some(Self {
            time_key: json_i64(value, "time_ms")
                .unwrap_or_else(|| json_i64(value, "time_key").unwrap_or(0)),
            date: 0,
            open: json_f64(value, "open_price").or_else(|| json_f64(value, "open"))?,
            high: json_f64(value, "high_price").or_else(|| json_f64(value, "high"))?,
            low: json_f64(value, "low_price").or_else(|| json_f64(value, "low"))?,
            close: json_f64(value, "close_price").or_else(|| json_f64(value, "close"))?,
            volume: json_f64(value, "volume").unwrap_or(0.0),
            turnover: json_f64(value, "turnover").unwrap_or(0.0),
            last_close: None,
            change_rate: None,
            name: None,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthStatus {
    pub authenticated: bool,
    pub has_refresh_token: bool,
    pub scope: Option<String>,
    pub expires_at: Option<i64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonthlyAnalysis {
    pub trend: String,
    pub score: f64,
    pub confidence: String,
    pub bars: usize,
    pub up_months: usize,
    pub down_months: usize,
    pub consecutive_up: usize,
    pub consecutive_down: usize,
    pub total_return_pct: f64,
    pub avg_monthly_return_pct: f64,
    pub annualized_volatility_pct: f64,
    pub max_drawdown_pct: f64,
    pub position_in_range_pct: f64,
    pub close: Option<f64>,
    pub ma3: Option<f64>,
    pub ma6: Option<f64>,
    pub ma12: Option<f64>,
    pub support: Option<f64>,
    pub resistance: Option<f64>,
    pub evidence: Vec<String>,
    pub risks: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IntradayAnalysis {
    pub state: String,
    pub score: f64,
    pub confidence: String,
    pub close: Option<f64>,
    pub vwap: Option<f64>,
    pub vwap_distance_pct: Option<f64>,
    pub ma_fast: Option<f64>,
    pub ma_slow: Option<f64>,
    pub volume_ratio: Option<f64>,
    pub rsi14: Option<f64>,
    pub atr_pct: Option<f64>,
    pub breakout: bool,
    pub breakdown: bool,
    pub structure: String,
    pub evidence: Vec<String>,
    pub risks: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CapitalAnalysis {
    pub available: bool,
    pub state: String,
    pub score: f64,
    pub latest_total_net_inflow: Option<f64>,
    pub latest_main_net_inflow: Option<f64>,
    pub super_large_net_inflow: Option<f64>,
    pub large_net_inflow: Option<f64>,
    pub medium_net_inflow: Option<f64>,
    pub small_net_inflow: Option<f64>,
    pub super_large_inflow: Option<f64>,
    pub super_large_outflow: Option<f64>,
    pub large_inflow: Option<f64>,
    pub large_outflow: Option<f64>,
    pub medium_inflow: Option<f64>,
    pub medium_outflow: Option<f64>,
    pub small_inflow: Option<f64>,
    pub small_outflow: Option<f64>,
    pub main_net_change_15m: Option<f64>,
    pub active_buy_amount: Option<f64>,
    pub active_sell_amount: Option<f64>,
    pub active_net_amount: Option<f64>,
    pub active_buy_ratio: Option<f64>,
    pub evidence: Vec<String>,
    pub risks: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuantFactor {
    pub key: String,
    pub label: String,
    pub value: Option<f64>,
    pub unit: String,
    pub z_score: Option<f64>,
    pub weight: f64,
    pub impact: f64,
    pub direction: String,
    pub interpretation: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuantSignal {
    pub key: String,
    pub label: String,
    pub category: String,
    pub direction: String,
    pub strength: f64,
    pub description: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BacktestSummary {
    pub start: i64,
    pub end: i64,
    pub bars: usize,
    pub trades: usize,
    pub win_rate_pct: Option<f64>,
    pub total_return_pct: f64,
    pub buy_hold_return_pct: f64,
    pub max_drawdown_pct: f64,
    pub profit_factor: Option<f64>,
    pub avg_holding_days: Option<f64>,
    pub exposure_pct: f64,
    pub assumptions: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StrategyAssessment {
    pub key: String,
    pub label: String,
    pub state: String,
    pub direction: String,
    pub strength: f64,
    pub summary: String,
    pub evidence: Vec<String>,
    pub risks: Vec<String>,
    pub backtest: Option<BacktestSummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuantAnalysis {
    pub available: bool,
    pub as_of: Option<i64>,
    pub completed_bars: usize,
    pub regime: String,
    pub composite_score: f64,
    pub direction_score: f64,
    pub confidence: String,
    pub valid_factor_count: usize,
    pub factors: Vec<QuantFactor>,
    pub events: Vec<QuantSignal>,
    pub strategies: Vec<StrategyAssessment>,
    pub evidence: Vec<String>,
    pub risks: Vec<String>,
    pub limitations: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AnalysisPayload {
    pub symbol: String,
    pub input_symbol: String,
    pub display_name: Option<String>,
    pub generated_at: i64,
    pub monthly_candles: Vec<Candle>,
    pub daily_candles: Vec<Candle>,
    pub minute_candles: Vec<Candle>,
    pub monthly: MonthlyAnalysis,
    pub intraday: IntradayAnalysis,
    pub capital: CapitalAnalysis,
    pub quant: QuantAnalysis,
    pub overall_state: String,
    pub overall_score: f64,
    pub summary: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowItem {
    pub code: String,
    pub name: String,
    pub dimension: String,
    pub avg_change_pct: Option<f64>,
    pub inflow_amount: Option<f64>,
    pub outflow_amount: Option<f64>,
    pub net_inflow: f64,
    pub net_inflow_ratio_pct: Option<f64>,
    pub leader_symbol: Option<String>,
    pub leader_name: Option<String>,
    pub leader_change_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowResponse {
    pub dimension: String,
    pub generated_at: i64,
    pub count: usize,
    pub sectors: Vec<SectorFlowItem>,
    pub source: String,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowStock {
    pub symbol: String,
    pub name: String,
    pub price: Option<f64>,
    pub change_pct: Option<f64>,
    pub amount: Option<f64>,
    pub inflow_amount: Option<f64>,
    pub outflow_amount: Option<f64>,
    pub net_inflow: f64,
    pub net_inflow_ratio_pct: Option<f64>,
    pub extra_large_net_inflow: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowDetail {
    pub code: String,
    pub generated_at: i64,
    pub top_inflow: Vec<SectorFlowStock>,
    pub top_outflow: Vec<SectorFlowStock>,
    pub source: String,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OrderBookLevel {
    pub price: f64,
    pub volume: f64,
    pub order_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RtTick {
    pub price: f64,
    pub time_ms: i64,
    pub volume: f64,
    pub sequence: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct OrderBookSnapshot {
    pub time_ms: i64,
    pub bids: Vec<OrderBookLevel>,
    pub asks: Vec<OrderBookLevel>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowSeriesPoint {
    pub time_ms: i64,
    pub net_inflow: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowSeriesLine {
    pub code: String,
    pub name: String,
    pub points: Vec<SectorFlowSeriesPoint>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SectorFlowSeriesResponse {
    pub dimension: String,
    pub date: i32,
    pub generated_at: i64,
    pub first_time_ms: i64,
    pub last_time_ms: i64,
    pub sample_count: usize,
    pub sector_count: usize,
    pub sectors: Vec<SectorFlowSeriesLine>,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MarketIndexItem {
    pub code: String,
    pub name: String,
    pub group: String,
    pub price: f64,
    pub change: f64,
    pub change_pct: f64,
    pub updated_at_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MarketIndicesResponse {
    pub generated_at: i64,
    pub indices: Vec<MarketIndexItem>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct OrderflowSnapshot {
    pub buy_amount: f64,
    pub sell_amount: f64,
    pub neutral_amount: f64,
    pub buy_volume: f64,
    pub sell_volume: f64,
    pub tick_count: u64,
    pub last_price: Option<f64>,
    pub active_buy_ratio: Option<f64>,
    pub net_amount: f64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RealtimeEvent {
    pub kind: String,
    pub symbol: String,
    pub message: String,
    pub received_at: i64,
    pub orderflow: Option<OrderflowSnapshot>,
    pub intraday: Option<IntradayAnalysis>,
    pub payload: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TradeMark {
    pub id: i64,
    pub symbol: String,
    pub side: String,
    pub time_key: i64,
    pub date: i64,
    pub price: f64,
    pub note: Option<String>,
    pub created_at: i64,
}
