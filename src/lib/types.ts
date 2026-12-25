export type Timeframe =
  | '1s'
  | '5s'
  | '10s'
  | '15s'
  | '30s'
  | '45s'
  | '1m'
  | '3m'
  | '5m'
  | '10m'
  | '15m'
  | '30m'
  | '60m'
  | '120m'
  | '180m'
  | '240m'
  | '1D'
  | '1W'
  | '1M'
  | '1Q'
  | '1Y';

export type IntradayPeriod = Timeframe;

export type PaAnchorMode = 'auto' | '30m' | '60m' | '240m' | '1D' | 'local';

export interface OrderBookLevel {
  price: number;
  volume: number;
  order_count: number | null;
}

export interface RtTick {
  price: number;
  time_ms: number;
  volume: number;
  sequence: number;
}

export interface OrderBookSnapshot {
  time_ms: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface Candle {
  time_key: number;
  date: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
  last_close: number | null;
  change_rate: number | null;
  name: string | null;
}


export interface ChartOverlayPoint {
  time_key: number;
  date?: number;
  value: number;
}

export interface ChartOverlayLine {
  key: string;
  label: string;
  color: string;
  points: ChartOverlayPoint[];
  line_width?: number;
  line_style?: 'solid' | 'dashed' | 'dotted';
}

export interface ChartMarker {
  time_key: number;
  date?: number;
  position: 'aboveBar' | 'belowBar' | 'inBar' | 'atPriceTop' | 'atPriceBottom' | 'atPriceMiddle';
  shape: 'circle' | 'square' | 'arrowUp' | 'arrowDown';
  color: string;
  text?: string;
  price?: number;
  size?: number;
}

export type TradeMarkSide = 'buy' | 'sell';

export interface TradeMark {
  id: number;
  symbol: string;
  side: TradeMarkSide;
  time_key: number;
  date: number;
  price: number;
  note: string | null;
  created_at: number;
}

export interface AuthStatus {
  authenticated: boolean;
  has_refresh_token: boolean;
  scope: string | null;
  expires_at: number | null;
  message: string;
}

export interface MonthlyAnalysis {
  trend: string;
  score: number;
  confidence: string;
  bars: number;
  up_months: number;
  down_months: number;
  consecutive_up: number;
  consecutive_down: number;
  total_return_pct: number;
  avg_monthly_return_pct: number;
  annualized_volatility_pct: number;
  max_drawdown_pct: number;
  position_in_range_pct: number;
  close: number | null;
  ma3: number | null;
  ma6: number | null;
  ma12: number | null;
  support: number | null;
  resistance: number | null;
  evidence: string[];
  risks: string[];
}

export interface IntradayAnalysis {
  state: string;
  score: number;
  confidence: string;
  close: number | null;
  vwap: number | null;
  vwap_distance_pct: number | null;
  ma_fast: number | null;
  ma_slow: number | null;
  volume_ratio: number | null;
  rsi14: number | null;
  atr_pct: number | null;
  breakout: boolean;
  breakdown: boolean;
  structure: string;
  evidence: string[];
  risks: string[];
  htf_context?: string | null;
  htf_score?: number | null;
  key_location?: string | null;
  ltf_trigger?: string | null;
  active_fib_summary?: string | null;
  key_level_status?: string | null;
  anchor_label?: string | null;
  alignment?: 'aligned' | 'counter' | 'neutral';
}

export interface CapitalAnalysis {
  available: boolean;
  state: string;
  score: number;
  latest_total_net_inflow: number | null;
  latest_main_net_inflow: number | null;
  super_large_net_inflow: number | null;
  large_net_inflow: number | null;
  medium_net_inflow: number | null;
  small_net_inflow: number | null;
  super_large_inflow: number | null;
  super_large_outflow: number | null;
  large_inflow: number | null;
  large_outflow: number | null;
  medium_inflow: number | null;
  medium_outflow: number | null;
  small_inflow: number | null;
  small_outflow: number | null;
  main_net_change_15m: number | null;
  active_buy_amount: number | null;
  active_sell_amount: number | null;
  active_net_amount: number | null;
  active_buy_ratio: number | null;
  evidence: string[];
  risks: string[];
  errors: string[];
}

export interface QuantFactor {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  z_score: number | null;
  weight: number;
  impact: number;
  direction: string;
  interpretation: string;
}

export interface QuantSignal {
  key: string;
  label: string;
  category: string;
  direction: string;
  strength: number;
  description: string;
}

export interface BacktestSummary {
  start: number;
  end: number;
  bars: number;
  trades: number;
  win_rate_pct: number | null;
  total_return_pct: number;
  buy_hold_return_pct: number;
  max_drawdown_pct: number;
  profit_factor: number | null;
  avg_holding_days: number | null;
  exposure_pct: number;
  assumptions: string[];
}

export interface StrategyAssessment {
  key: string;
  label: string;
  state: string;
  direction: string;
  strength: number;
  summary: string;
  evidence: string[];
  risks: string[];
  backtest: BacktestSummary | null;
}

export interface QuantAnalysis {
  available: boolean;
  as_of: number | null;
  completed_bars: number;
  regime: string;
  composite_score: number;
  direction_score: number;
  confidence: string;
  valid_factor_count: number;
  factors: QuantFactor[];
  events: QuantSignal[];
  strategies: StrategyAssessment[];
  evidence: string[];
  risks: string[];
  limitations: string[];
}

export interface AnalysisPayload {
  symbol: string;
  input_symbol: string;
  display_name: string | null;
  generated_at: number;
  monthly_candles: Candle[];
  daily_candles: Candle[];
  minute_candles: Candle[];
  monthly: MonthlyAnalysis;
  intraday: IntradayAnalysis;
  capital: CapitalAnalysis;
  quant: QuantAnalysis;
  overall_state: string;
  overall_score: number;
  summary: string[];
}

export type SectorDimension = 'industry' | 'concept';

export interface MarketIndexItem {
  code: string;
  name: string;
  group: string;
  price: number;
  change: number;
  change_pct: number;
  updated_at_text: string | null;
}

export interface MarketIndicesResponse {
  generated_at: number;
  indices: MarketIndexItem[];
  source: string;
}

export interface SectorFlowItem {
  code: string;
  name: string;
  dimension: string;
  avg_change_pct: number | null;
  inflow_amount: number | null;
  outflow_amount: number | null;
  net_inflow: number;
  net_inflow_ratio_pct: number | null;
  leader_symbol: string | null;
  leader_name: string | null;
  leader_change_pct: number | null;
}

export interface SectorFlowResponse {
  dimension: string;
  generated_at: number;
  count: number;
  sectors: SectorFlowItem[];
  source: string;
  notes: string[];
}

export interface SectorFlowStock {
  symbol: string;
  name: string;
  price: number | null;
  change_pct: number | null;
  amount: number | null;
  inflow_amount: number | null;
  outflow_amount: number | null;
  net_inflow: number;
  net_inflow_ratio_pct: number | null;
  extra_large_net_inflow: number | null;
}

export interface SectorFlowDetail {
  code: string;
  generated_at: number;
  top_inflow: SectorFlowStock[];
  top_outflow: SectorFlowStock[];
  source: string;
  notes: string[];
}

export interface SectorFlowSeriesPoint {
  time_ms: number;
  net_inflow: number;
}

export interface SectorFlowSeriesLine {
  code: string;
  name: string;
  points: SectorFlowSeriesPoint[];
}

export interface SectorFlowSeriesResponse {
  dimension: string;
  date: number;
  generated_at: number;
  first_time_ms: number;
  last_time_ms: number;
  sample_count: number;
  sector_count: number;
  sectors: SectorFlowSeriesLine[];
  notes: string[];
}

export interface OrderflowSnapshot {
  buy_amount: number;
  sell_amount: number;
  neutral_amount: number;
  buy_volume: number;
  sell_volume: number;
  tick_count: number;
  last_price: number | null;
  active_buy_ratio: number | null;
  net_amount: number;
  updated_at: number;
}

export interface RealtimeEvent {
  kind: string;
  symbol: string;
  message: string;
  received_at: number;
  orderflow: OrderflowSnapshot | null;
  intraday: IntradayAnalysis | null;
  payload: unknown;
}
