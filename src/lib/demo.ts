import { isForexActiveAt, tradingDateKey } from './market';
import { timeframeConfigs } from './timeframes';
import type { AnalysisPayload, Candle, IntradayPeriod, SectorDimension, SectorFlowDetail, SectorFlowItem, SectorFlowResponse, SectorFlowSeriesResponse, SectorFlowStock, Timeframe } from './types';

export function createDemoAnalysis(): AnalysisPayload {
  const rawMinuteCandles = makeSessionMinuteCandles(263, 5, 1.38, 0.0012);
  const targetClose = rawMinuteCandles.at(-1)?.close ?? 1.923;
  const monthlyCandles = rescaleCandles(makeCandles(36, 30 * 24 * 3600 * 1000, 1.0, 0.009), targetClose, 3);
  const dailyCandles = rescaleCandles(makeCandles(280, 24 * 3600 * 1000, 0.92, 0.0022), targetClose, 3);
  const minuteCandles = rawMinuteCandles;
  return {
    symbol: 'SH.588170',
    input_symbol: '588170',
    display_name: '科创半导体华夏 ETF（演示数据）',
    generated_at: Date.now(),
    monthly_candles: monthlyCandles,
    daily_candles: dailyCandles,
    minute_candles: minuteCandles,
    monthly: {
      trend: '上升趋势',
      score: 42,
      confidence: '中',
      bars: monthlyCandles.length,
      up_months: 22,
      down_months: 14,
      consecutive_up: 3,
      consecutive_down: 0,
      total_return_pct: 38.5,
      avg_monthly_return_pct: 1.1,
      annualized_volatility_pct: 28.4,
      max_drawdown_pct: -18.6,
      position_in_range_pct: 78,
      close: monthlyCandles.at(-1)?.close ?? null,
      ma3: null,
      ma6: null,
      ma12: null,
      support: 1.08,
      resistance: 1.46,
      evidence: ['演示：月线高点和低点持续抬升', '演示：最近三个月连续上涨'],
      risks: ['演示：接近两年区间高位']
    },
    intraday: {
      state: '偏多趋势',
      score: 46,
      confidence: '中',
      close: minuteCandles.at(-1)?.close ?? null,
      vwap: (minuteCandles.at(-1)?.close ?? 1) * 0.995,
      vwap_distance_pct: 0.5,
      ma_fast: null,
      ma_slow: null,
      volume_ratio: 2.1,
      rsi14: 68,
      atr_pct: 0.72,
      breakout: true,
      breakdown: false,
      structure: '上升结构',
      evidence: ['演示：价格位于 VWAP 上方', '演示：突破近 20 根 K 线高点'],
      risks: ['演示：短线已有一定涨幅']
    },
    capital: {
      available: true,
      state: '资金确认偏多',
      score: 35,
      latest_total_net_inflow: 8650000,
      latest_main_net_inflow: 5920000,
      super_large_net_inflow: 3140000,
      large_net_inflow: 2780000,
      medium_net_inflow: 1210000,
      small_net_inflow: -3560000,
      super_large_inflow: 14800000,
      super_large_outflow: 11660000,
      large_inflow: 21400000,
      large_outflow: 18620000,
      medium_inflow: 19200000,
      medium_outflow: 17990000,
      small_inflow: 17100000,
      small_outflow: 20660000,
      main_net_change_15m: 1830000,
      active_buy_amount: 72500000,
      active_sell_amount: 51800000,
      active_net_amount: 20700000,
      active_buy_ratio: 58.3,
      evidence: ['演示：超大单和大单净流入', '演示：主动买入占比 58.3%'],
      risks: [],
      errors: []
    },
    quant: {
      available: true,
      as_of: dailyCandles.at(-1)?.date ?? null,
      completed_bars: dailyCandles.length,
      regime: '多头趋势',
      composite_score: 38.6,
      direction_score: 46.2,
      confidence: '中',
      valid_factor_count: 14,
      factors: [
        {
          key: 'mom20',
          label: '20日动量',
          value: 6.8,
          unit: '%',
          z_score: 1.32,
          weight: 1,
          impact: 8.7,
          direction: 'positive',
          interpretation: '演示：中期动量为正'
        },
        {
          key: 'ma_alignment',
          label: '均线多头排列',
          value: 1,
          unit: 'score',
          z_score: 2,
          weight: 0.9,
          impact: 11.8,
          direction: 'positive',
          interpretation: '演示：均线完全多头排列'
        },
        {
          key: 'std20',
          label: '20日波动率',
          value: 31.5,
          unit: '%',
          z_score: 0.9,
          weight: -0.65,
          impact: -3.8,
          direction: 'negative',
          interpretation: '演示：波动处于自身高位'
        },
        {
          key: 'obv_trend',
          label: 'OBV量能趋势',
          value: 1.1,
          unit: 'z',
          z_score: 1.1,
          weight: 0.75,
          impact: 5.4,
          direction: 'positive',
          interpretation: '演示：量能均线趋势偏强'
        },
        {
          key: 'mom60',
          label: '60日动量',
          value: 12.4,
          unit: '%',
          z_score: 0.8,
          weight: 0.45,
          impact: 2.4,
          direction: 'positive',
          interpretation: '演示：中期动量为正'
        },
        {
          key: 'macd_hist',
          label: 'MACD柱 / 价格',
          value: 0.18,
          unit: '%',
          z_score: 1.4,
          weight: 0.8,
          impact: 7.3,
          direction: 'positive',
          interpretation: '演示：MACD动能向上'
        },
        {
          key: 'near_high250',
          label: '距52周高点',
          value: -1.2,
          unit: '%',
          z_score: 1.1,
          weight: 0.65,
          impact: 4.7,
          direction: 'positive',
          interpretation: '演示：接近52周高点'
        },
        {
          key: 'directional_volume',
          label: '方向性量能',
          value: 1.8,
          unit: 'x',
          z_score: 1.6,
          weight: 0.3,
          impact: 3.1,
          direction: 'positive',
          interpretation: '演示：上涨日放量，多头量能确认'
        },
        {
          key: 'vol_contraction',
          label: '缩量程度',
          value: -0.2,
          unit: 'ratio',
          z_score: -0.8,
          weight: 0.35,
          impact: -1.8,
          direction: 'negative',
          interpretation: '演示：短均量高于长均量'
        },
        {
          key: 'rsi_revert',
          label: 'RSI反转空间',
          value: -0.26,
          unit: 'ratio',
          z_score: -0.7,
          weight: 0.3,
          impact: -1.4,
          direction: 'negative',
          interpretation: '演示：RSI偏热，反转空间为负'
        },
        {
          key: 'downside_vol',
          label: '下行波动率',
          value: 24.8,
          unit: '%',
          z_score: 0.7,
          weight: -0.7,
          impact: -3.2,
          direction: 'negative',
          interpretation: '演示：下行波动偏高'
        },
        {
          key: 'atr14',
          label: 'ATR波动',
          value: 1.9,
          unit: '%',
          z_score: 0.5,
          weight: -0.4,
          impact: -1.3,
          direction: 'negative',
          interpretation: '演示：波动风险相对可控'
        },
        {
          key: 'pullback60',
          label: '60日收盘高点回撤',
          value: 4.2,
          unit: '%',
          z_score: 0.4,
          weight: 0.35,
          impact: 0.9,
          direction: 'neutral',
          interpretation: '演示：处于温和回撤/修复区'
        },
        {
          key: 'vol_price_corr',
          label: '量价相关性',
          value: 0.32,
          unit: 'corr',
          z_score: 0.6,
          weight: 0.25,
          impact: 1.0,
          direction: 'neutral',
          interpretation: '演示：量能变化与价格同向确认'
        }
      ],
      events: [
        {
          key: 'macd_golden',
          label: 'MACD金叉',
          category: 'momentum',
          direction: 'bullish',
          strength: 70,
          description: '演示：DIF 上穿 DEA'
        },
        {
          key: 'vol_double',
          label: '成交量放大2倍',
          category: 'volume',
          direction: 'neutral',
          strength: 64,
          description: '演示：最新完整日成交量明显放大'
        },
        {
          key: 'morning_star',
          label: '早晨之星',
          category: 'pattern',
          direction: 'bullish',
          strength: 72,
          description: '演示：长阴线后停顿，再由阳线收复首根实体中点'
        }
      ],
      strategies: [
        {
          key: 'donchian_breakout',
          label: 'Donchian突破',
          state: '趋势环境偏多',
          direction: 'bullish',
          strength: 58,
          summary: '演示：收盘价突破前20日高点入场，跌破前10日低点离场',
          evidence: ['演示：20日 Donchian 上轨 1.420，10日离场下轨 1.310'],
          risks: ['演示：震荡市中容易反复假突破'],
          backtest: {
            start: dailyCandles[0]?.date ?? 0,
            end: dailyCandles.at(-1)?.date ?? 0,
            bars: dailyCandles.length,
            trades: 6,
            win_rate_pct: 66.7,
            total_return_pct: 24.8,
            buy_hold_return_pct: 31.2,
            max_drawdown_pct: -9.4,
            profit_factor: 1.86,
            avg_holding_days: 18.5,
            exposure_pct: 54.2,
            assumptions: ['演示：信号在下一交易日开盘执行', '演示：未包含真实交易成本差异']
          }
        },
        {
          key: 'boll_rsi_reversion',
          label: '布林+RSI均值回归',
          state: '处于布林上半区',
          direction: 'bullish',
          strength: 54,
          summary: '演示：跌破布林下轨且 RSI14 低于25时观察反弹',
          evidence: ['演示：RSI14 63.2，布林中轨 1.510 / 下轨 1.420'],
          risks: ['演示：下跌行情中均值回归策略回撤可能较大'],
          backtest: {
            start: dailyCandles[0]?.date ?? 0,
            end: dailyCandles.at(-1)?.date ?? 0,
            bars: dailyCandles.length,
            trades: 3,
            win_rate_pct: 66.7,
            total_return_pct: 8.4,
            buy_hold_return_pct: 31.2,
            max_drawdown_pct: -4.8,
            profit_factor: 1.42,
            avg_holding_days: 9.3,
            exposure_pct: 11.6,
            assumptions: ['演示：信号在下一交易日开盘执行']
          }
        },
        {
          key: 'supertrend',
          label: 'SuperTrend跟踪',
          state: '多头跟踪中',
          direction: 'bullish',
          strength: 68,
          summary: '演示：SuperTrend(10,3) 翻转作为趋势进出场线',
          evidence: ['演示：趋势线 1.590，价格相对趋势线距离 +6.8%'],
          risks: ['演示：横盘阶段趋势线会频繁翻转'],
          backtest: {
            start: dailyCandles[0]?.date ?? 0,
            end: dailyCandles.at(-1)?.date ?? 0,
            bars: dailyCandles.length,
            trades: 5,
            win_rate_pct: 60,
            total_return_pct: 19.2,
            buy_hold_return_pct: 31.2,
            max_drawdown_pct: -7.6,
            profit_factor: 1.63,
            avg_holding_days: 22.4,
            exposure_pct: 61.8,
            assumptions: ['演示：信号在下一交易日开盘执行']
          }
        },
        {
          key: 'dual_thrust',
          label: 'Dual Thrust突破',
          state: '买入线上方运行',
          direction: 'bullish',
          strength: 60,
          summary: '演示：过去4日 Range，收盘上破 开盘+0.4×Range 入场，下破 开盘-0.6×Range 离场',
          evidence: ['演示：Range 0.082，买入线 1.585，卖出线 1.532'],
          risks: ['演示：窄幅震荡时信号容易受单日噪声影响'],
          backtest: {
            start: dailyCandles[0]?.date ?? 0,
            end: dailyCandles.at(-1)?.date ?? 0,
            bars: dailyCandles.length,
            trades: 7,
            win_rate_pct: 57.1,
            total_return_pct: 16.9,
            buy_hold_return_pct: 31.2,
            max_drawdown_pct: -8.8,
            profit_factor: 1.51,
            avg_holding_days: 11.8,
            exposure_pct: 46.4,
            assumptions: ['演示：信号在下一交易日开盘执行']
          }
        },
        {
          key: 'pullback_volume',
          label: '缩量回踩观察',
          state: '未触发',
          direction: 'neutral',
          strength: 30,
          summary: '演示：中期趋势未破坏时寻找缩量回踩，持有20日离场',
          evidence: ['演示：60日收盘高点回撤 4.2%，5日/20日均量 1.18x'],
          risks: ['演示：ETF 回撤阈值为适配参数，未做样本外优化'],
          backtest: {
            start: dailyCandles[0]?.date ?? 0,
            end: dailyCandles.at(-1)?.date ?? 0,
            bars: dailyCandles.length,
            trades: 2,
            win_rate_pct: 50,
            total_return_pct: 5.6,
            buy_hold_return_pct: 31.2,
            max_drawdown_pct: -3.7,
            profit_factor: 1.18,
            avg_holding_days: 20,
            exposure_pct: 8.1,
            assumptions: ['演示：信号在下一交易日开盘执行']
          }
        }
      ],
      evidence: ['演示：日线状态为多头趋势', '演示：均线多头排列贡献较高'],
      risks: ['演示：20日波动率处于自身高位'],
      limitations: ['演示数据，仅用于验证量化面板布局']
    },
    overall_state: '多周期共振偏多',
    overall_score: 41.5,
    summary: ['演示数据，仅用于验证界面和交互']
  };
}

export function createDemoFxAnalysis(): AnalysisPayload {
  const payload = createDemoAnalysis();
  const minuteCandles = createDemoFxIntradayCandles('5m');
  const referenceClose = minuteCandles.at(-1)?.close ?? 4000;
  const monthlyCandles = withoutVolume(rescaleCandles(makeCandles(36, 30 * 24 * 3600 * 1000, 2920, 0.009), referenceClose * 0.985, 2), 2);
  const dailyCandles = withoutVolume(rescaleCandles(makeCandles(280, 24 * 3600 * 1000, 2860, 0.0022), referenceClose * 0.998, 2), 2);
  payload.symbol = 'FX.XAUUSD';
  payload.input_symbol = 'XAUUSD';
  payload.display_name = '黄金 / 美元（演示数据）';
  payload.monthly_candles = monthlyCandles;
  payload.daily_candles = dailyCandles;
  payload.minute_candles = minuteCandles;
  payload.monthly.close = monthlyCandles.at(-1)?.close ?? null;
  payload.intraday.close = minuteCandles.at(-1)?.close ?? null;
  payload.intraday.vwap = null;
  payload.intraday.vwap_distance_pct = null;
  payload.intraday.volume_ratio = null;
  payload.intraday.evidence = ['演示：外汇贵金属无可靠成交量，分钟分析以价格结构为主', '演示：突破近 20 根 K 线高点'];
  payload.capital = {
    ...payload.capital,
    available: false,
    state: '不适用',
    score: 0,
    latest_total_net_inflow: null,
    latest_main_net_inflow: null,
    super_large_net_inflow: null,
    large_net_inflow: null,
    medium_net_inflow: null,
    small_net_inflow: null,
    super_large_inflow: null,
    super_large_outflow: null,
    large_inflow: null,
    large_outflow: null,
    medium_inflow: null,
    medium_outflow: null,
    small_inflow: null,
    small_outflow: null,
    main_net_change_15m: null,
    active_buy_amount: null,
    active_sell_amount: null,
    active_net_amount: null,
    active_buy_ratio: null,
    evidence: ['演示：外汇贵金属无资金流数据'],
    risks: [],
    errors: []
  };
  payload.quant.as_of = dailyCandles.at(-1)?.date ?? null;
  payload.quant.completed_bars = dailyCandles.length;
  payload.quant.factors = payload.quant.factors.filter((factor) => !['obv_trend', 'directional_volume', 'vol_contraction', 'vol_price_corr'].includes(factor.key));
  payload.quant.valid_factor_count = payload.quant.factors.filter((factor) => factor.z_score !== null).length;
  payload.quant.events = payload.quant.events.filter((event) => event.category !== 'volume');
  payload.quant.strategies = payload.quant.strategies.map((strategy) => strategy.key === 'pullback_volume'
    ? {
        ...strategy,
        label: '价格回踩观察',
        summary: '演示：成交量不可用，缩量过滤不参与，仅观察趋势中的价格回踩',
        evidence: ['演示：60日收盘高点回撤 4.2%，成交量不可用']
      }
    : strategy);
  payload.quant.limitations = [
    '演示数据，仅用于验证外汇贵金属布局',
    '成交量数据不可用或为 0；量能类因子和成交量过滤已自动排除'
  ];
  payload.overall_score = 43.1;
  payload.summary = [
    '月线结构贡献 10.5 分',
    '日线量化贡献 17.3 分',
    '5分钟基准趋势贡献 17.3 分',
    '资金数据不适用，权重已分配给价格行为'
  ];
  return payload;
}

export function createDemoFxIntradayCandles(period: IntradayPeriod): Candle[] {
  const raw = period === '1m'
    ? makeFxMinuteCandles(370, 1, 3618, 0.00008)
    : period === '15m'
      ? makeFxMinuteCandles(160, 15, 3618, 0.0012)
      : makeFxMinuteCandles(263, 5, 3618, 0.00042);
  return rescaleCandles(raw, 4080, 2);
}

export function createDemoIntradayCandles(period: IntradayPeriod): Candle[] {
  const basePrice = 1.28;
  const targetClose = makeSessionMinuteCandles(263, 5, 1.38, 0.0012).at(-1)?.close ?? 1.923;
  const raw = period === '1m'
    ? makeSessionMinuteCandles(370, 1, basePrice, 0.00022)
    : period === '15m'
      ? makeSessionMinuteCandles(160, 15, basePrice, 0.0032)
      : makeSessionMinuteCandles(263, 5, 1.38, 0.0012);
  return rescaleCandles(raw, targetClose, 3);
}

export function createDemoTimeframeCandles(period: Timeframe): Candle[] {
  if (period === '1m' || period === '5m' || period === '15m') return createDemoIntradayCandles(period);
  const targetClose = makeSessionMinuteCandles(263, 5, 1.38, 0.0012).at(-1)?.close ?? 1.923;
  const config = timeframeConfigs[period];
  const count = period === '1D' ? 280 : period === '1M' ? 120 : Math.min(320, Math.max(120, config.visibleBars * 3));
  const drift = config.calendar ? 0.0018 : Math.min(0.003, Math.max(0.00004, config.durationMs / 60_000 * 0.00016));
  // Add a realistic recent pullback on 60m/240m/30m so HTF Fib retracement & confluence can be inspected in demo mode
  const raw = makeCandles(count, config.durationMs, 1.28, drift);
  if (period === '60m' || period === '240m' || period === '30m') {
    const peakOffset = period === '60m' ? 9 : period === '240m' ? 5 : 14;
    const peakIdx = Math.max(20, raw.length - 1 - peakOffset);
    const baseLow = raw[Math.max(0, peakIdx - 28)]!.low;
    const peakHigh = raw[peakIdx]!.high * 1.028;
    const span = peakHigh - baseLow;
    const retraceRatio = period === '60m' ? 0.50 : period === '240m' ? 0.382 : 0.618;
    const desiredEnd = peakHigh - span * retraceRatio;
    for (let i = peakIdx; i < raw.length; i += 1) {
      const t = (i - peakIdx) / Math.max(1, raw.length - 1 - peakIdx);
      const mid = peakHigh - (peakHigh - desiredEnd) * t;
      const open = i === peakIdx ? raw[i]!.open : raw[i - 1]!.close;
      raw[i] = {
        ...raw[i]!,
        open: round(open),
        close: round(mid),
        high: round(Math.max(open, mid) * (i === peakIdx ? 1.004 : 1.003)),
        low: round(Math.min(open, mid) * 0.997)
      };
    }
  }
  return rescaleCandles(raw, targetClose, 3);
}

export function createDemoFxTimeframeCandles(period: Timeframe): Candle[] {
  if (period === '1m' || period === '5m' || period === '15m') return createDemoFxIntradayCandles(period);
  const config = timeframeConfigs[period];
  if (config.calendar) {
    const count = period === '1D' ? 280 : period === '1M' ? 120 : Math.min(260, Math.max(90, config.visibleBars * 2));
    return withoutVolume(rescaleCandles(makeCandles(count, config.durationMs, 2920, 0.0018), 4080, 2), 2);
  }
  const count = Math.min(360, Math.max(120, config.visibleBars * 3));
  const drift = Math.min(0.0016, Math.max(0.000015, config.durationMs / 60_000 * 0.00008));
  return rescaleCandles(makeFxStepCandles(count, config.durationMs, 3618, drift), 4080, 2);
}

export function createDemoSectorFlows(dimension: SectorDimension): SectorFlowResponse {
  const industry: SectorFlowItem[] = [
    demoSector('new_qczz', '汽车制造', dimension, 2.78, 3010403702, 8.34, 'SZ.002594', '比亚迪', 5.26),
    demoSector('new_dlhy', '电力行业', dimension, 1.92, 2260000000, 5.71, 'SH.600905', '三峡能源', 3.8),
    demoSector('new_dzxx', '电子信息', dimension, 1.46, 1580000000, 3.26, 'SZ.002475', '立讯精密', 4.4),
    demoSector('new_bkzs', '半导体', dimension, 2.31, 1260000000, 4.82, 'SH.688981', '中芯国际', 6.1),
    demoSector('new_jrhy', '金融行业', dimension, 0.42, 520000000, 1.15, 'SH.601318', '中国平安', 1.2),
    demoSector('new_ylqx', '医疗器械', dimension, -0.36, -460000000, -1.9, 'SZ.300760', '迈瑞医疗', -0.8),
    demoSector('new_fcjc', '航空机场', dimension, -0.84, -830000000, -3.1, 'SH.600009', '上海机场', -1.4),
    demoSector('new_cmhy', '传媒行业', dimension, -1.22, -1120000000, -4.6, 'SZ.002555', '三七互娱', -2.2)
  ];
  const concept: SectorFlowItem[] = [
    demoSector('gn_rzrq', '融资融券', dimension, 0.12, 8990520976, 4.99, 'SH.600376', '首开股份', 10.0),
    demoSector('gn_fd', '风电', dimension, 2.12, 2360000000, 6.4, 'SZ.002531', '天顺风能', 8.1),
    demoSector('gn_rgzn', '人工智能', dimension, 1.66, 1890000000, 3.2, 'SZ.002230', '科大讯飞', 5.4),
    demoSector('gn_xnyqc', '新能源汽车', dimension, 1.94, 1720000000, 4.5, 'SZ.002594', '比亚迪', 5.2),
    demoSector('gn_zqsy', '中字头', dimension, 0.65, 720000000, 1.8, 'SH.601857', '中国石油', 2.1),
    demoSector('gn_hkht', '航空航天', dimension, -0.4, -380000000, -1.2, 'SH.600760', '中航沈飞', -1.1),
    demoSector('gn_yldc', '固态电池', dimension, -0.78, -690000000, -2.5, 'SZ.300750', '宁德时代', -1.2),
    demoSector('gn_jqr', '机器人', dimension, -1.05, -1010000000, -3.4, 'SZ.002747', '埃斯顿', -2.8)
  ];
  const sectors = (dimension === 'concept' ? concept : industry).map((item) => ({ ...item, dimension }));
  return {
    dimension,
    generated_at: Date.now(),
    count: sectors.length,
    sectors,
    source: 'demo:sector-flow',
    notes: ['演示数据：真实环境使用新浪资金流接口。', '概念板块成分可能重叠，净额合计不代表全市场。']
  };
}

export function createDemoSectorFlowSeries(dimension: SectorDimension): SectorFlowSeriesResponse {
  const seed = dimension === 'concept'
    ? [
        ['gn_rzrq', '融资融券', 8990520976],
        ['gn_fd', '风电', 2360000000],
        ['gn_rgzn', '人工智能', 1890000000],
        ['gn_xnyqc', '新能源汽车', 1720000000],
        ['gn_zqsy', '中字头', 720000000],
        ['gn_hkht', '航空航天', -380000000],
        ['gn_yldc', '固态电池', -690000000],
        ['gn_jqr', '机器人', -1010000000]
      ] as Array<[string, string, number]>
    : [
        ['new_qczz', '汽车制造', 3010403702],
        ['new_dlhy', '电力行业', 2260000000],
        ['new_dzxx', '电子信息', 1580000000],
        ['new_bkzs', '半导体', 1260000000],
        ['new_jrhy', '金融行业', 520000000],
        ['new_ylqx', '医疗器械', -460000000],
        ['new_fcjc', '航空机场', -830000000],
        ['new_cmhy', '传媒行业', -1120000000]
      ] as Array<[string, string, number]>;
  const endOrdinal = 178;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const timeForOrdinal = (ordinal: number) => {
    const minuteOfDay = ordinal <= 120 ? 570 + ordinal : 780 + Math.max(0, ordinal - 123);
    return midnight.getTime() + minuteOfDay * 60_000;
  };
  const sectors = seed.map(([code, name, target], sectorIndex) => {
    const points = Array.from({ length: endOrdinal + 1 }, (_, ordinal) => {
      const progress = ordinal / endOrdinal;
      const noiseScale = Math.abs(target) * 0.075 + 18_000_000;
      const wave = Math.sin(ordinal * 0.11 + sectorIndex * 1.7) * noiseScale
        + Math.cos(ordinal * 0.031 + sectorIndex * 0.9) * noiseScale * 0.55;
      const value = ordinal === endOrdinal
        ? target
        : target * Math.pow(progress, 0.82) + wave * Math.sin(progress * Math.PI);
      return { time_ms: timeForOrdinal(ordinal), net_inflow: Math.round(value) };
    });
    return { code, name, points };
  });
  return {
    dimension,
    date: Number(`${midnight.getFullYear()}${String(midnight.getMonth() + 1).padStart(2, '0')}${String(midnight.getDate()).padStart(2, '0')}`),
    generated_at: Date.now(),
    first_time_ms: timeForOrdinal(0),
    last_time_ms: timeForOrdinal(endOrdinal),
    sample_count: endOrdinal + 1,
    sector_count: sectors.length,
    sectors,
    notes: ['演示数据：真实环境由后台在 A 股盘中每分钟采集新浪板块资金净额。']
  };
}

export function createDemoSectorDetail(code: string): SectorFlowDetail {
  const makeStock = (symbol: string, name: string, price: number, changePct: number, net: number, ratio: number, extraLarge: number): SectorFlowStock => ({
    symbol,
    name,
    price,
    change_pct: changePct,
    amount: Math.abs(net) * 5.2,
    inflow_amount: Math.max(net, 0) + Math.abs(net) * 1.8,
    outflow_amount: Math.max(-net, 0) + Math.abs(net) * 1.8,
    net_inflow: net,
    net_inflow_ratio_pct: ratio,
    extra_large_net_inflow: extraLarge
  });
  return {
    code,
    generated_at: Date.now(),
    top_inflow: [
      makeStock('SZ.002594', '比亚迪', 77.22, 5.26, 1080473566, 19.3, 1229332735),
      makeStock('SH.601633', '长城汽车', 12.78, 9.98, 460558471, 63.7, 281153434),
      makeStock('SZ.300258', '精锻科技', 10.2, 20.0, 286000000, 24.1, 188000000),
      makeStock('SH.600104', '上汽集团', 18.42, 3.4, 198000000, 12.8, 96000000),
      makeStock('SZ.000625', '长安汽车', 15.31, 2.7, 151000000, 9.6, 73000000)
    ],
    top_outflow: [
      makeStock('SZ.002602', '世纪华通', 11.36, -0.26, -117765466, -11.4, -63316247),
      makeStock('SH.603009', '北特科技', 71.1, -1.18, -108638133, -8.5, -82780614),
      makeStock('SZ.002708', '光洋股份', 12.8, -2.1, -82000000, -9.2, -41000000),
      makeStock('SH.600418', '江淮汽车', 21.4, -1.6, -66000000, -7.1, -35000000),
      makeStock('SZ.000980', '众泰汽车', 3.2, -3.0, -43000000, -12.6, -21000000)
    ],
    source: 'demo:sector-flow',
    notes: ['演示数据：真实环境按成分股资金净额取净流入 / 净流出 Top5。']
  };
}

// Synthesize one page of older demo history ahead of the current series head.
// Deterministic per time_key so repeated paging produces stable data, and each bar's
// close chains into the next bar's open so the seam stays continuous. Used to exercise
// the same left-edge paging path as the live backend in demo mode.
export function createDemoHistoryPage(existing: Candle[]): Candle[] {
  if (existing.length < 2) return [];
  const head = existing[0]!;
  const probe = existing.slice(0, Math.min(11, existing.length));
  const span = probe.at(-1)!.time_key - probe[0]!.time_key;
  const spacing = Math.max(1, Math.round(span / Math.max(1, probe.length - 1)));
  const count = 280;
  const digits = head.close < 10 ? 3 : 2;
  const out: Candle[] = [];
  let nextOpen = head.open;
  for (let index = 0; index < count; index += 1) {
    const timeKey = head.time_key - spacing * (index + 1);
    const seed = Math.sin(timeKey / spacing * 12.9898) * 43758.5453;
    const frac = seed - Math.floor(seed);
    const seed2 = Math.sin(timeKey / spacing * 78.233) * 12543.123;
    const frac2 = seed2 - Math.floor(seed2);
    const close = nextOpen;
    const drift = (frac - 0.5) * close * 0.005;
    const open = close + drift;
    const wick = Math.abs(drift) * 0.4 + close * 0.0008 + frac2 * close * 0.0012;
    const moment = new Date(timeKey);
    const date = moment.getFullYear() * 10000 + (moment.getMonth() + 1) * 100 + moment.getDate();
    out.push({
      time_key: timeKey,
      date,
      open: roundDigits(open, digits),
      high: roundDigits(Math.max(open, close) + wick, digits),
      low: roundDigits(Math.max(0.0001, Math.min(open, close) - wick), digits),
      close: roundDigits(close, digits),
      volume: head.volume > 0 ? Math.round(head.volume * (0.7 + frac2 * 0.6)) : 0,
      turnover: 0,
      last_close: null,
      change_rate: null,
      name: null
    });
    nextOpen = open;
  }
  return out.reverse();
}

function demoSector(
  code: string,
  name: string,
  dimension: string,
  changePct: number,
  netInflow: number,
  ratioPct: number,
  leaderSymbol: string,
  leaderName: string,
  leaderChangePct: number
): SectorFlowItem {
  const abs = Math.abs(netInflow);
  return {
    code,
    name,
    dimension,
    avg_change_pct: changePct,
    inflow_amount: Math.max(netInflow, 0) + abs * 4.8,
    outflow_amount: Math.max(-netInflow, 0) + abs * 4.8,
    net_inflow: netInflow,
    net_inflow_ratio_pct: ratioPct,
    leader_symbol: leaderSymbol,
    leader_name: leaderName,
    leader_change_pct: leaderChangePct
  };
}

function makeCandles(count: number, stepMs: number, startPrice: number, drift: number): Candle[] {
  const result: Candle[] = [];
  const now = Date.now();
  let close = startPrice;
  for (let index = 0; index < count; index += 1) {
    const wave = Math.sin(index * 0.53) * 0.008 + Math.cos(index * 0.17) * 0.006;
    const open = close;
    close = Math.max(0.1, close * (1 + drift + wave));
    const high = Math.max(open, close) * 1.006;
    const low = Math.min(open, close) * 0.994;
    const time = now - (count - index) * stepMs;
    const date = new Date(time);
    result.push({
      time_key: time,
      date: Number(`${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`),
      open: round(open),
      high: round(high),
      low: round(low),
      close: round(close),
      volume: 2000000 + index * 12000 + Math.abs(Math.sin(index)) * 1600000,
      turnover: 2500000 + index * 15000,
      last_close: round(open),
      change_rate: (close / open - 1) * 100,
      name: null
    });
  }
  return result;
}

function makeSessionMinuteCandles(count: number, stepMinutes: number, startPrice: number, drift: number): Candle[] {
  const barsPerDay = Math.max(1, Math.floor(240 / stepMinutes));
  const morningBars = Math.max(1, Math.floor(120 / stepMinutes));
  const latestBars = count % barsPerDay || barsPerDay;
  const fullDaysBefore = Math.floor((count - latestBars) / barsPerDay);
  const totalDays = fullDaysBefore + 1;
  const times: number[] = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let dayOffset = totalDays - 1; dayOffset >= 0; dayOffset -= 1) {
    const day = new Date(today.getTime() - dayOffset * 24 * 3600 * 1000);
    const isLatestDay = dayOffset === 0;
    const bars = isLatestDay ? latestBars : barsPerDay;
    for (let slot = 0; slot < bars; slot += 1) {
      const time = new Date(day);
      if (slot < morningBars) {
        time.setHours(9, 30 + (slot + 1) * stepMinutes, 0, 0);
      } else {
        time.setHours(13, (slot - morningBars + 1) * stepMinutes, 0, 0);
      }
      times.push(time.getTime());
    }
  }

  const result: Candle[] = [];
  let close = startPrice;
  times.forEach((time, index) => {
    const wave = Math.sin(index * 0.53) * 0.008 + Math.cos(index * 0.17) * 0.006;
    const open = close;
    close = Math.max(0.1, close * (1 + drift + wave));
    const high = Math.max(open, close) * 1.006;
    const low = Math.min(open, close) * 0.994;
    const date = new Date(time);
    const dayIndex = Math.floor(index / barsPerDay);
    const minuteOfSession = index % barsPerDay;
    const openingBars = Math.max(2, Math.floor(40 / stepMinutes));
    const closingBars = Math.max(2, barsPerDay - Math.floor(40 / stepMinutes));
    const intradayUrgency = minuteOfSession < openingBars ? 1.55 : minuteOfSession > closingBars ? 1.25 : 0.82;
    const dayVolumeBias = 1 + (fullDaysBefore - dayIndex) * 0.09;
    result.push({
      time_key: time,
      date: Number(`${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`),
      open: round(open),
      high: round(high),
      low: round(low),
      close: round(close),
      volume: Math.round((1100000 + Math.abs(Math.sin(index * 0.71)) * 1450000) * intradayUrgency * dayVolumeBias),
      turnover: 2500000 + index * 15000,
      last_close: round(open),
      change_rate: (close / open - 1) * 100,
      name: null
    });
  });
  return result;
}

function rescaleCandles(candles: Candle[], targetClose: number, digits: number): Candle[] {
  const latestClose = candles.at(-1)?.close;
  if (!latestClose || !(latestClose > 0) || !(targetClose > 0)) return candles;
  const ratio = targetClose / latestClose;
  return candles.map((candle) => ({
    ...candle,
    open: roundDigits(candle.open * ratio, digits),
    high: roundDigits(candle.high * ratio, digits),
    low: roundDigits(candle.low * ratio, digits),
    close: roundDigits(candle.close * ratio, digits),
    last_close: candle.last_close === null ? null : roundDigits(candle.last_close * ratio, digits)
  }));
}

function withoutVolume(candles: Candle[], digits: number): Candle[] {
  return candles.map((candle) => ({
    ...candle,
    open: roundDigits(candle.open, digits),
    high: roundDigits(candle.high, digits),
    low: roundDigits(candle.low, digits),
    close: roundDigits(candle.close, digits),
    volume: 0,
    turnover: 0,
    last_close: candle.last_close === null ? null : roundDigits(candle.last_close, digits)
  }));
}

function makeFxMinuteCandles(count: number, stepMinutes: number, startPrice: number, drift: number): Candle[] {
  return makeFxStepCandles(count, stepMinutes * 60_000, startPrice, drift);
}

function makeFxStepCandles(count: number, stepMs: number, startPrice: number, drift: number): Candle[] {
  const times: number[] = [];
  let cursor = Math.ceil(Date.now() / stepMs) * stepMs;
  let guard = 0;
  while (times.length < count && guard < 30_000) {
    if (isForexActiveAt('FX.XAUUSD', cursor - 1)) times.push(cursor);
    cursor -= stepMs;
    guard += 1;
  }
  times.reverse();

  const result: Candle[] = [];
  let close = startPrice;
  times.forEach((time, index) => {
    const wave = Math.sin(index * 0.53) * 0.0032 + Math.cos(index * 0.17) * 0.0024;
    const open = close;
    close = Math.max(100, close * (1 + drift + wave));
    const high = Math.max(open, close) * 1.0009;
    const low = Math.min(open, close) * 0.9991;
    result.push({
      time_key: time,
      date: tradingDateKey('FX.XAUUSD', time),
      open: roundDigits(open, 2),
      high: roundDigits(high, 2),
      low: roundDigits(low, 2),
      close: roundDigits(close, 2),
      volume: 0,
      turnover: 0,
      last_close: roundDigits(open, 2),
      change_rate: (close / open - 1) * 100,
      name: null
    });
  });
  return result;
}

function roundDigits(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

export function createDemoMarketIndices(): import('./types').MarketIndicesResponse {
  return {
    generated_at: Date.now(),
    source: '演示数据',
    indices: [
      { code: 's_sh000001', name: '上证指数', group: 'cn', price: 3574.93, change: -3.7, change_pct: -0.1, updated_at_text: null },
      { code: 's_sh000688', name: '科创50', group: 'cn', price: 1247.58, change: 1.37, change_pct: 0.11, updated_at_text: null },
      { code: 's_sz399006', name: '创业板指', group: 'cn', price: 2229.49, change: 2.17, change_pct: 0.1, updated_at_text: null },
      { code: 'b_NKY', name: '日经225', group: 'jk', price: 60569.37, change: 372.96, change_pct: 0.62, updated_at_text: '12:56:40' },
      { code: 'b_TOPIX', name: '东证指数', group: 'jk', price: 3915.45, change: 15.86, change_pct: 0.41, updated_at_text: '12:36:38' },
      { code: 'b_KOSPI', name: 'KOSPI', group: 'jk', price: 5245.87, change: 22.43, change_pct: 0.43, updated_at_text: '12:56:40' },
      { code: 'b_KOSDAQ', name: 'KOSDAQ', group: 'jk', price: 735.49, change: -5.04, change_pct: -0.68, updated_at_text: '12:56:40' }
    ]
  };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
