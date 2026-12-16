use std::cmp::Ordering;

use chrono::{DateTime, FixedOffset, Timelike};

use crate::market::{daily_bar_complete, is_forex_symbol, price_digits};
use crate::models::{
    BacktestSummary, Candle, QuantAnalysis, QuantFactor, QuantSignal, StrategyAssessment,
};

const EPS: f64 = 1e-9;
const Z_LOOKBACK: usize = 120;
const MIN_FACTOR_Z_SAMPLES: usize = 30;

type Series = Vec<Option<f64>>;
type EventPush<'a> = dyn FnMut(&str, &str, &str, &str, f64, String) + 'a;

struct IndicatorData {
    closes: Vec<f64>,
    volumes: Vec<f64>,
    ma5: Series,
    ma20: Series,
    ma60: Series,
    ma120: Series,
    macd_dif: Vec<f64>,
    macd_dea: Vec<f64>,
    macd_hist_norm: Series,
    boll_mid: Series,
    boll_upper: Series,
    boll_lower: Series,
    rsi14: Series,
    atr14_pct: Series,
    supertrend: Vec<i8>,
    supertrend_line: Series,
    prev_high20: Series,
    prev_low10: Series,
    prev_high250: Series,
    volume_price_corr20: Series,
}

pub fn analyze_quant_for_symbol(symbol: &str, raw_candles: &[Candle]) -> QuantAnalysis {
    let forex = is_forex_symbol(symbol);
    let candles = if forex {
        let now_ms = chrono::Utc::now().timestamp_millis();
        raw_candles
            .iter()
            .filter(|x| {
                x.close.is_finite()
                    && x.close > 0.0
                    && x.high.is_finite()
                    && x.low.is_finite()
                    && x.high >= x.low
                    && daily_bar_complete(symbol, x.date, now_ms)
            })
            .cloned()
            .collect::<Vec<_>>()
    } else {
        completed_daily_candles(raw_candles)
    };
    let completion_note = if forex {
        "外汇 / 贵金属日线按美东 17:00 收盘确认；当前未收盘日 K 不进入日线量化".to_string()
    } else {
        "完整日判定目前按 A 股交易时段处理，跨市场标的需要按当地交易日扩展".to_string()
    };
    let price_note = if forex {
        "因子基于行情源返回价格；外汇 / 贵金属通常没有复权、分红与可靠成交量口径".to_string()
    } else {
        "因子基于行情源返回的前复权价格；ETF分红、拆分与净值总回报口径需另行核对".to_string()
    };
    let mut limitations = vec![
        "日线量化只使用已收盘 K 线；盘中最新变化由分钟层补充".to_string(),
        completion_note,
        price_note,
        "滚动 z-score 是该标的相对自身历史的统计，不代表跨股票排名".to_string(),
        "方向分只使用趋势/动量类因子；波动和反转类因子用于质量、机会与风险评估，不直接等同于多空方向".to_string(),
        if forex {
            "回撤类因子采用适合无成交量价格序列的非线性机会评分，不能把分值理解为线性收益预测".to_string()
        } else {
            "回撤类因子采用 ETF 适配的非线性机会评分，不能把分值理解为线性收益预测".to_string()
        },
        "简化回测仅用于检查规则行为，未做参数优化、Walk-forward 或真实撮合".to_string(),
        if forex {
            "事件触发参考 easy-stock 的完整K线确认思路，因子标准化与反前瞻执行参考 QTrade，但已按单标的日线价格序列重写简化".to_string()
        } else {
            "事件触发参考 easy-stock 的完整K线确认思路，因子标准化与反前瞻执行参考 QTrade，但已按单标的ETF重写简化".to_string()
        },
    ];
    if candles.len() < 120 {
        return unavailable_quant(
            &candles,
            vec![
                "完整日线样本不足 120 根，无法形成稳定的滚动统计".to_string(),
                "请确认历史日线权限，或等待本地积累更多数据".to_string(),
            ],
            limitations,
        );
    }
    if candles.len() < 300 {
        limitations.push("完整日线不足 300 根，52 周高点和长窗口统计的样本较短".to_string());
    }

    let price_precision = price_digits(symbol);
    let ind = build_indicators(&candles);
    let closes = &ind.closes;
    let volumes = &ind.volumes;

    let mom20 = pct_change_series(closes, 20).map_percent();
    let mom60 = pct_change_series(closes, 60).map_percent();
    let ma_alignment = ma_alignment_series(closes);
    let ma_alignment_centered = ma_alignment
        .iter()
        .map(|value| value.map(|x| ((x - 0.5) * 4.0).clamp(-3.0, 3.0)))
        .collect::<Series>();
    let obv_trend = obv_trend_series(closes, volumes, 21);
    let near_high250 = near_high_series(closes, &ind.prev_high250);
    let volume_ratio = volume_ratio_series(volumes, 20);
    let ret1 = pct_change_series(closes, 1);
    let directional_volume = volume_ratio
        .iter()
        .zip(ret1.iter())
        .map(|(ratio, daily_return)| match (*ratio, *daily_return) {
            (Some(ratio), Some(daily_return)) if daily_return.abs() > EPS => {
                Some(if daily_return > 0.0 { ratio } else { -ratio })
            }
            (Some(_), Some(_)) => Some(0.0),
            _ => None,
        })
        .collect::<Series>();
    let vol_contraction = volume_contraction_series(volumes);
    let rsi_revert = ind
        .rsi14
        .iter()
        .map(|value| value.map(|x| (50.0 - x) / 50.0))
        .collect::<Series>();
    let std20 = annualized_volatility_series(&ret1, 20);
    let downside_vol = downside_volatility_series(&ret1, 20);
    let pullback60 = close_drawdown_series(closes, 60);
    let pullback60_score = pullback_opportunity_series(&pullback60, closes, &ind.ma60);

    let volume_available = candles.iter().any(|candle| candle.volume > 0.0);
    let mut factors = vec![
        make_factor("mom20", "20日动量", "%", 1.00, &mom20, false),
        make_factor("mom60", "60日动量", "%", 0.45, &mom60, false),
        make_factor_scored(
            "ma_alignment",
            "均线多头排列",
            "score",
            0.90,
            &ma_alignment,
            &ma_alignment_centered,
            true,
        ),
        make_factor(
            "macd_hist",
            "MACD柱 / 价格",
            "%",
            0.80,
            &ind.macd_hist_norm,
            false,
        ),
        make_factor("obv_trend", "OBV量能趋势", "z", 0.75, &obv_trend, true),
        make_factor(
            "near_high250",
            "距52周高点",
            "%",
            0.65,
            &near_high250,
            false,
        ),
        make_factor_scored(
            "directional_volume",
            "方向性量能",
            "x",
            0.30,
            &directional_volume,
            &directional_volume,
            false,
        ),
        make_factor(
            "vol_contraction",
            "缩量程度",
            "ratio",
            0.35,
            &vol_contraction,
            false,
        ),
        make_factor(
            "rsi_revert",
            "RSI反转空间",
            "ratio",
            0.30,
            &rsi_revert,
            false,
        ),
        make_factor("std20", "20日波动率", "%", -0.65, &std20, false),
        make_factor(
            "downside_vol",
            "下行波动率",
            "%",
            -0.70,
            &downside_vol,
            false,
        ),
        make_factor("atr14", "ATR波动", "%", -0.40, &ind.atr14_pct, false),
        make_factor_scored(
            "pullback60",
            "60日收盘高点回撤",
            "%",
            0.35,
            &pullback60,
            &pullback60_score,
            true,
        ),
        make_factor(
            "vol_price_corr",
            "量价相关性",
            "corr",
            0.25,
            &ind.volume_price_corr20,
            false,
        ),
    ];
    if !volume_available {
        factors.retain(|factor| {
            !matches!(
                factor.key.as_str(),
                "obv_trend" | "directional_volume" | "vol_contraction" | "vol_price_corr"
            )
        });
        limitations.push("成交量数据不可用或为 0；量能类因子和成交量过滤已自动排除".to_string());
    }

    let total_abs_weight = factors
        .iter()
        .map(|factor| factor.weight.abs())
        .sum::<f64>();
    let scale = if total_abs_weight > EPS {
        100.0 / (2.0 * total_abs_weight)
    } else {
        0.0
    };
    let mut composite_score = 0.0;
    let mut valid_factor_count = 0;
    for factor in &mut factors {
        if let Some(z) = factor.z_score {
            let impact = z * factor.weight * scale;
            factor.impact = round2(impact);
            factor.direction = if impact > 1.0 {
                "positive".to_string()
            } else if impact < -1.0 {
                "negative".to_string()
            } else {
                "neutral".to_string()
            };
            composite_score += impact;
            valid_factor_count += 1;
        } else {
            factor.impact = 0.0;
            factor.direction = "neutral".to_string();
        }
    }
    composite_score = round2(composite_score.clamp(-100.0, 100.0));
    let direction_keys = [
        "mom20",
        "mom60",
        "ma_alignment",
        "macd_hist",
        "obv_trend",
        "near_high250",
        "directional_volume",
    ];
    let direction_weight_sum = factors
        .iter()
        .filter(|factor| direction_keys.contains(&factor.key.as_str()))
        .map(|factor| factor.weight.abs())
        .sum::<f64>();
    let direction_raw = factors
        .iter()
        .filter(|factor| direction_keys.contains(&factor.key.as_str()))
        .map(|factor| factor.z_score.unwrap_or(0.0) * factor.weight.abs())
        .sum::<f64>();
    let direction_score = if direction_weight_sum > EPS {
        round2((direction_raw / (2.0 * direction_weight_sum) * 100.0).clamp(-100.0, 100.0))
    } else {
        0.0
    };

    let latest_close = *closes.last().unwrap_or(&0.0);
    let regime = detect_regime(
        latest_close,
        latest(&ind.ma20),
        latest(&ind.ma60),
        latest(&ind.ma120),
    );
    let events = detect_events(&candles, &ind);
    let strategies = assess_strategies(&candles, &ind, volume_available, price_precision);

    let confidence = if candles.len() >= 300 && valid_factor_count >= 11 {
        "高"
    } else if candles.len() >= 180 && valid_factor_count >= 8 {
        "中"
    } else {
        "低"
    }
    .to_string();

    let mut evidence = vec![format!(
        "日线状态为{}，最新完整收盘价 {}",
        regime,
        instrument_price_text(latest_close, price_precision)
    )];
    let mut impact_factors = factors
        .iter()
        .filter(|x| x.z_score.is_some())
        .collect::<Vec<_>>();
    impact_factors.sort_by(|a, b| {
        b.impact
            .abs()
            .partial_cmp(&a.impact.abs())
            .unwrap_or(Ordering::Equal)
    });
    for factor in impact_factors.iter().take(4) {
        evidence.push(format!(
            "{}：标准化={:+.2}，对综合分贡献 {:+.1} 分",
            factor.label,
            factor.z_score.unwrap_or(0.0),
            factor.impact
        ));
    }
    if !events.is_empty() {
        evidence.push(format!(
            "最新完整日触发 {} 个技术事件：{}",
            events.len(),
            events
                .iter()
                .take(4)
                .map(|x| x.label.as_str())
                .collect::<Vec<_>>()
                .join("、")
        ));
    }

    let mut risks = Vec::new();
    if confidence == "低" {
        risks.push("有效因子或完整日线样本不足，综合分稳定性较低".to_string());
    }
    if let Some(std) = factors
        .iter()
        .find(|x| x.key == "std20")
        .and_then(|x| x.z_score)
    {
        if std > 1.5 {
            risks.push(format!("20日波动率处于自身历史高位（z={:+.2}）", std));
        }
    }
    if let Some(rsi) = latest(&ind.rsi14) {
        if rsi >= 75.0 {
            risks.push(format!("日线 RSI14 {:.1}，短线过热风险上升", rsi));
        } else if rsi <= 25.0 {
            evidence.push(format!("日线 RSI14 {:.1}，已进入超卖区域", rsi));
        }
    }
    if let Some(near_high) = latest(&near_high250) {
        if near_high > -3.0 {
            risks.push(format!(
                "收盘价距离52周高点仅 {:.2}%，追高需要更强资金确认",
                near_high.abs()
            ));
        }
    }
    if factors.iter().any(|x| x.z_score.is_none()) {
        limitations.push("部分长窗口因子因样本不足未参与评分，缺失项按 0 贡献处理".to_string());
    }

    QuantAnalysis {
        available: true,
        as_of: candles.last().map(|x| x.date),
        completed_bars: candles.len(),
        regime,
        composite_score,
        direction_score,
        confidence,
        valid_factor_count,
        factors,
        events,
        strategies,
        evidence,
        risks,
        limitations,
    }
}

fn unavailable_quant(
    candles: &[Candle],
    risks: Vec<String>,
    limitations: Vec<String>,
) -> QuantAnalysis {
    QuantAnalysis {
        available: false,
        as_of: candles.last().map(|x| x.date),
        completed_bars: candles.len(),
        regime: "数据不足".to_string(),
        composite_score: 0.0,
        direction_score: 0.0,
        confidence: "低".to_string(),
        valid_factor_count: 0,
        factors: Vec::new(),
        events: Vec::new(),
        strategies: Vec::new(),
        evidence: vec!["量化分析需要至少 120 根完整日线".to_string()],
        risks,
        limitations,
    }
}

fn completed_daily_candles(raw_candles: &[Candle]) -> Vec<Candle> {
    let offset =
        FixedOffset::east_opt(8 * 3600).unwrap_or_else(|| FixedOffset::east_opt(0).unwrap());
    let market_now = chrono::Utc::now().with_timezone(&offset);
    completed_daily_candles_at(raw_candles, market_now)
}

fn completed_daily_candles_at(
    raw_candles: &[Candle],
    market_now: DateTime<FixedOffset>,
) -> Vec<Candle> {
    let market_today = market_now
        .format("%Y%m%d")
        .to_string()
        .parse::<i64>()
        .unwrap_or(i64::MAX);
    let minutes = market_now.hour() * 60 + market_now.minute();
    let today_is_complete = minutes >= 15 * 60 + 20;
    let all_zero_date = raw_candles.iter().all(|x| x.date == 0);
    raw_candles
        .iter()
        .filter(|x| {
            x.close.is_finite()
                && x.close > 0.0
                && x.high.is_finite()
                && x.low.is_finite()
                && x.high >= x.low
                && (all_zero_date
                    || x.date < market_today
                    || (today_is_complete && x.date == market_today))
        })
        .cloned()
        .collect()
}

fn build_indicators(candles: &[Candle]) -> IndicatorData {
    let closes = candles.iter().map(|x| x.close).collect::<Vec<_>>();
    let volumes = candles
        .iter()
        .map(|x| x.volume.max(0.0))
        .collect::<Vec<_>>();
    let (macd_dif, macd_dea, macd_hist_norm) = macd_series(&closes);
    let (boll_mid, boll_upper, boll_lower) = bollinger_series(&closes, 20, 2.0);
    let (supertrend, supertrend_line) = supertrend_series(candles, 10, 3.0);
    IndicatorData {
        ma5: rolling_mean(&closes, 5),
        ma20: rolling_mean(&closes, 20),
        ma60: rolling_mean(&closes, 60),
        ma120: rolling_mean(&closes, 120),
        macd_dif,
        macd_dea,
        macd_hist_norm,
        boll_mid,
        boll_upper,
        boll_lower,
        rsi14: rsi_series(&closes, 14),
        atr14_pct: atr_percent_series(candles, 14),
        supertrend,
        supertrend_line,
        prev_high20: rolling_extreme_excluding_current(candles, 20, true),
        prev_low10: rolling_extreme_excluding_current(candles, 10, false),
        prev_high250: rolling_extreme_excluding_current(candles, 250, true),
        volume_price_corr20: rolling_volume_price_corr(&closes, &volumes, 20),
        closes,
        volumes,
    }
}

trait MapPercent {
    fn map_percent(self) -> Series;
}

impl MapPercent for Series {
    fn map_percent(self) -> Series {
        self.into_iter().map(|x| x.map(|v| v * 100.0)).collect()
    }
}

fn latest(series: &Series) -> Option<f64> {
    series.last().and_then(|x| *x).filter(|x| x.is_finite())
}

fn pct_change_series(values: &[f64], period: usize) -> Series {
    let mut out = vec![None; values.len()];
    if period == 0 || values.len() <= period {
        return out;
    }
    for index in period..values.len() {
        let base = values[index - period];
        if base > 0.0 && base.is_finite() && values[index].is_finite() {
            out[index] = Some(values[index] / base - 1.0);
        }
    }
    out
}

fn rolling_mean(values: &[f64], period: usize) -> Series {
    let mut out = vec![None; values.len()];
    if period == 0 || values.len() < period {
        return out;
    }
    let mut sum = 0.0;
    for index in 0..values.len() {
        sum += values[index];
        if index >= period {
            sum -= values[index - period];
        }
        if index + 1 >= period {
            out[index] = Some(sum / period as f64);
        }
    }
    out
}

fn rolling_mean_previous(values: &[f64], period: usize) -> Series {
    let mut out = vec![None; values.len()];
    if period == 0 || values.len() <= period {
        return out;
    }
    for index in period..values.len() {
        let window = &values[index - period..index];
        out[index] = Some(window.iter().sum::<f64>() / period as f64);
    }
    out
}

fn rolling_std(values: &[f64], period: usize) -> Series {
    let mut out = vec![None; values.len()];
    if period < 2 || values.len() < period {
        return out;
    }
    for index in (period - 1)..values.len() {
        let window = &values[index + 1 - period..=index];
        let mean = window.iter().sum::<f64>() / period as f64;
        let variance = window.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / period as f64;
        out[index] = Some(variance.sqrt());
    }
    out
}

fn rolling_extreme_excluding_current(candles: &[Candle], period: usize, high: bool) -> Series {
    let mut out = vec![None; candles.len()];
    if period == 0 || candles.len() <= period {
        return out;
    }
    for index in period..candles.len() {
        let window = &candles[index - period..index];
        let value = if high {
            window
                .iter()
                .map(|x| x.high)
                .fold(f64::NEG_INFINITY, f64::max)
        } else {
            window.iter().map(|x| x.low).fold(f64::INFINITY, f64::min)
        };
        if value.is_finite() {
            out[index] = Some(value);
        }
    }
    out
}

fn rolling_extreme_values_excluding_current(values: &[f64], period: usize, high: bool) -> Series {
    let mut out = vec![None; values.len()];
    if period == 0 || values.len() <= period {
        return out;
    }
    for index in period..values.len() {
        let window = &values[index - period..index];
        let value = if high {
            window.iter().copied().fold(f64::NEG_INFINITY, f64::max)
        } else {
            window.iter().copied().fold(f64::INFINITY, f64::min)
        };
        if value.is_finite() {
            out[index] = Some(value);
        }
    }
    out
}

fn rolling_extreme_values_including_current(values: &[f64], period: usize, high: bool) -> Series {
    let mut out = vec![None; values.len()];
    if period == 0 || values.len() < period {
        return out;
    }
    for index in (period - 1)..values.len() {
        let start = index + 1 - period;
        let window = &values[start..=index];
        let value = if high {
            window.iter().copied().fold(f64::NEG_INFINITY, f64::max)
        } else {
            window.iter().copied().fold(f64::INFINITY, f64::min)
        };
        if value.is_finite() {
            out[index] = Some(value);
        }
    }
    out
}

fn ema(values: &[f64], period: usize) -> Vec<f64> {
    ema_alpha(values, 2.0 / (period as f64 + 1.0))
}

fn ema_alpha(values: &[f64], alpha: f64) -> Vec<f64> {
    if values.is_empty() {
        return Vec::new();
    }
    let mut out = vec![values[0]];
    for value in values.iter().skip(1) {
        let previous = *out.last().unwrap_or(value);
        out.push(alpha * value + (1.0 - alpha) * previous);
    }
    out
}

fn macd_series(closes: &[f64]) -> (Vec<f64>, Vec<f64>, Series) {
    let fast = ema(closes, 12);
    let slow = ema(closes, 26);
    let dif = fast
        .iter()
        .zip(slow.iter())
        .map(|(fast, slow)| fast - slow)
        .collect::<Vec<_>>();
    let dea = ema(&dif, 9);
    let hist = dif
        .iter()
        .zip(dea.iter())
        .zip(closes.iter())
        .map(|((dif, dea), close)| {
            if *close > 0.0 {
                Some((dif - dea) / close * 100.0)
            } else {
                None
            }
        })
        .collect::<Series>();
    (dif, dea, hist)
}

fn bollinger_series(closes: &[f64], period: usize, width: f64) -> (Series, Series, Series) {
    let mid = rolling_mean(closes, period);
    let std = rolling_std(closes, period);
    let mut upper = vec![None; closes.len()];
    let mut lower = vec![None; closes.len()];
    for index in 0..closes.len() {
        if let (Some(mid), Some(dev)) = (mid[index], std[index]) {
            upper[index] = Some(mid + width * dev);
            lower[index] = Some(mid - width * dev);
        }
    }
    (mid, upper, lower)
}

fn rsi_series(closes: &[f64], period: usize) -> Series {
    let mut out = vec![None; closes.len()];
    if period == 0 || closes.len() <= period {
        return out;
    }
    let mut gains = vec![0.0; closes.len()];
    let mut losses = vec![0.0; closes.len()];
    for index in 1..closes.len() {
        let change = closes[index] - closes[index - 1];
        gains[index] = change.max(0.0);
        losses[index] = (-change).max(0.0);
    }
    let avg_gain = ema_alpha(&gains, 1.0 / period as f64);
    let avg_loss = ema_alpha(&losses, 1.0 / period as f64);
    for index in period..closes.len() {
        if avg_loss[index] <= EPS {
            out[index] = Some(100.0);
        } else {
            let rs = avg_gain[index] / avg_loss[index];
            out[index] = Some(100.0 - 100.0 / (1.0 + rs));
        }
    }
    out
}

fn atr_percent_series(candles: &[Candle], period: usize) -> Series {
    let mut out = vec![None; candles.len()];
    if period == 0 || candles.len() <= period {
        return out;
    }
    let mut tr = vec![0.0; candles.len()];
    tr[0] = candles[0].high - candles[0].low;
    for index in 1..candles.len() {
        let current = &candles[index];
        let previous_close = candles[index - 1].close;
        tr[index] = (current.high - current.low)
            .max((current.high - previous_close).abs())
            .max((current.low - previous_close).abs());
    }
    let atr = ema_alpha(&tr, 1.0 / period as f64);
    for index in period..candles.len() {
        if candles[index].close > 0.0 {
            out[index] = Some(atr[index] / candles[index].close * 100.0);
        }
    }
    out
}

fn supertrend_series(candles: &[Candle], period: usize, multiplier: f64) -> (Vec<i8>, Series) {
    let len = candles.len();
    let mut trend = vec![1_i8; len];
    let mut line = vec![None; len];
    if len == 0 || period == 0 {
        return (trend, line);
    }
    let highs = candles.iter().map(|x| x.high).collect::<Vec<_>>();
    let lows = candles.iter().map(|x| x.low).collect::<Vec<_>>();
    let closes = candles.iter().map(|x| x.close).collect::<Vec<_>>();
    let mut tr = vec![highs[0] - lows[0]];
    for index in 1..len {
        tr.push(
            (highs[index] - lows[index])
                .max((highs[index] - closes[index - 1]).abs())
                .max((lows[index] - closes[index - 1]).abs()),
        );
    }
    let atr = ema_alpha(&tr, 1.0 / period as f64);
    let mut final_upper = vec![0.0; len];
    let mut final_lower = vec![0.0; len];
    for index in 0..len {
        let middle = (highs[index] + lows[index]) / 2.0;
        let upper = middle + multiplier * atr[index];
        let lower = middle - multiplier * atr[index];
        if index == 0 {
            final_upper[index] = upper;
            final_lower[index] = lower;
            trend[index] = 1;
            line[index] = Some(final_lower[index]);
            continue;
        }
        final_upper[index] =
            if upper < final_upper[index - 1] || closes[index - 1] > final_upper[index - 1] {
                upper
            } else {
                final_upper[index - 1]
            };
        final_lower[index] =
            if lower > final_lower[index - 1] || closes[index - 1] < final_lower[index - 1] {
                lower
            } else {
                final_lower[index - 1]
            };
        if closes[index] > final_upper[index - 1] {
            trend[index] = 1;
        } else if closes[index] < final_lower[index - 1] {
            trend[index] = -1;
        } else {
            trend[index] = trend[index - 1];
        }
        line[index] = Some(if trend[index] == 1 {
            final_lower[index]
        } else {
            final_upper[index]
        });
    }
    (trend, line)
}

fn ma_alignment_series(closes: &[f64]) -> Series {
    let ma5 = rolling_mean(closes, 5);
    let ma10 = rolling_mean(closes, 10);
    let ma20 = rolling_mean(closes, 20);
    let ma60 = rolling_mean(closes, 60);
    let mut out = vec![None; closes.len()];
    for index in 0..closes.len() {
        if let (Some(ma5), Some(ma10), Some(ma20), Some(ma60)) =
            (ma5[index], ma10[index], ma20[index], ma60[index])
        {
            let score = ((ma5 > ma10) as u8 as f64
                + (ma10 > ma20) as u8 as f64
                + (ma20 > ma60) as u8 as f64)
                / 3.0;
            out[index] = Some(score);
        }
    }
    out
}

fn obv_trend_series(closes: &[f64], volumes: &[f64], period: usize) -> Series {
    let mut out = vec![None; closes.len()];
    if closes.len() != volumes.len() || period < 2 || closes.len() < period {
        return out;
    }
    let mut obv = vec![0.0; closes.len()];
    for index in 1..closes.len() {
        let direction = if closes[index] > closes[index - 1] {
            1.0
        } else if closes[index] < closes[index - 1] {
            -1.0
        } else {
            0.0
        };
        obv[index] = obv[index - 1] + direction * volumes[index];
    }
    for index in (period - 1)..closes.len() {
        let window = &obv[index + 1 - period..=index];
        let mean = window.iter().sum::<f64>() / period as f64;
        let variance = window.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / period as f64;
        out[index] = Some((obv[index] - mean) / (variance.sqrt() + EPS));
    }
    out
}

fn near_high_series(closes: &[f64], previous_high: &Series) -> Series {
    closes
        .iter()
        .zip(previous_high.iter())
        .map(|(close, high)| {
            high.and_then(|high| {
                if high > 0.0 {
                    Some((close / high - 1.0) * 100.0)
                } else {
                    None
                }
            })
        })
        .collect()
}

fn volume_ratio_series(volumes: &[f64], baseline: usize) -> Series {
    let average = rolling_mean_previous(volumes, baseline);
    volumes
        .iter()
        .zip(average.iter())
        .map(|(volume, avg)| avg.and_then(|avg| if avg > 0.0 { Some(volume / avg) } else { None }))
        .collect()
}

fn volume_contraction_series(volumes: &[f64]) -> Series {
    let fast = rolling_mean(volumes, 5);
    let slow = rolling_mean(volumes, 20);
    let mut out = vec![None; volumes.len()];
    for index in 0..volumes.len() {
        if let (Some(fast), Some(slow)) = (fast[index], slow[index]) {
            if slow > 0.0 {
                out[index] = Some(1.0 - fast / slow);
            }
        }
    }
    out
}

fn annualized_volatility_series(returns: &Series, period: usize) -> Series {
    let mut out = vec![None; returns.len()];
    if period < 2 {
        return out;
    }
    for index in 0..returns.len() {
        let start = index.saturating_sub(period - 1);
        let window = returns[start..=index]
            .iter()
            .flatten()
            .copied()
            .collect::<Vec<_>>();
        if window.len() >= period {
            let mean = window.iter().sum::<f64>() / window.len() as f64;
            let variance =
                window.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / window.len() as f64;
            out[index] = Some(variance.sqrt() * 252_f64.sqrt() * 100.0);
        }
    }
    out
}

fn downside_volatility_series(returns: &Series, period: usize) -> Series {
    let mut out = vec![None; returns.len()];
    if period < 2 {
        return out;
    }
    for index in 0..returns.len() {
        let start = index.saturating_sub(period - 1);
        let window = returns[start..=index]
            .iter()
            .map(|value| value.map(|x| x.min(0.0)))
            .collect::<Vec<_>>();
        if window.iter().all(|x| x.is_some()) {
            let values = window.into_iter().flatten().collect::<Vec<_>>();
            if values.len() >= period {
                let mean = values.iter().sum::<f64>() / values.len() as f64;
                let variance =
                    values.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / values.len() as f64;
                out[index] = Some(variance.sqrt() * 252_f64.sqrt() * 100.0);
            }
        }
    }
    out
}

fn close_drawdown_series(closes: &[f64], period: usize) -> Series {
    let high = rolling_extreme_values_including_current(closes, period, true);
    closes
        .iter()
        .zip(high.iter())
        .map(|(close, high)| {
            high.and_then(|high| {
                if high > 0.0 {
                    Some((high - close) / high * 100.0)
                } else {
                    None
                }
            })
        })
        .collect()
}

fn pullback_opportunity_series(drawdowns: &Series, closes: &[f64], ma60: &Series) -> Series {
    let mut out = vec![None; drawdowns.len()];
    for index in 0..drawdowns.len() {
        let Some(drop) = drawdowns[index] else {
            continue;
        };
        let above_ma60 = ma60[index].is_some_and(|ma60| closes[index] > ma60);
        let score = if above_ma60 {
            if (8.0..=25.0).contains(&drop) {
                1.5
            } else if (3.0..8.0).contains(&drop) {
                0.6
            } else if (25.0..=35.0).contains(&drop) {
                0.2
            } else if drop > 35.0 {
                -1.0
            } else {
                0.0
            }
        } else if drop >= 8.0 {
            -0.8
        } else {
            0.0
        };
        out[index] = Some(score);
    }
    out
}

fn rolling_volume_price_corr(closes: &[f64], volumes: &[f64], period: usize) -> Series {
    let mut out = vec![None; closes.len()];
    let price_change = pct_change_series(closes, 1);
    let volume_change = pct_change_series(volumes, 1);
    for (index, item) in out.iter_mut().enumerate() {
        let start = index.saturating_sub(period - 1);
        let pairs = (start..=index)
            .filter_map(|i| match (price_change[i], volume_change[i]) {
                (Some(price), Some(volume)) if price.is_finite() && volume.is_finite() => {
                    Some((price, volume))
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        if pairs.len() >= 10 {
            *item = pearson(&pairs);
        }
    }
    out
}

fn pearson(pairs: &[(f64, f64)]) -> Option<f64> {
    if pairs.len() < 3 {
        return None;
    }
    let n = pairs.len() as f64;
    let mean_x = pairs.iter().map(|x| x.0).sum::<f64>() / n;
    let mean_y = pairs.iter().map(|x| x.1).sum::<f64>() / n;
    let mut numerator = 0.0;
    let mut denom_x = 0.0;
    let mut denom_y = 0.0;
    for (x, y) in pairs {
        numerator += (x - mean_x) * (y - mean_y);
        denom_x += (x - mean_x).powi(2);
        denom_y += (y - mean_y).powi(2);
    }
    let denominator = (denom_x * denom_y).sqrt();
    if denominator <= EPS {
        None
    } else {
        Some((numerator / denominator).clamp(-1.0, 1.0))
    }
}

fn zscore_latest(series: &Series, lookback: usize) -> Option<f64> {
    let latest_value = latest(series)?;
    let start = series.len().saturating_sub(lookback);
    let values = series[start..]
        .iter()
        .flatten()
        .copied()
        .filter(|x| x.is_finite())
        .collect::<Vec<_>>();
    if values.len() < MIN_FACTOR_Z_SAMPLES {
        return None;
    }
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    let variance = values.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / values.len() as f64;
    let std = variance.sqrt();
    if std <= EPS {
        return None;
    }
    Some(((latest_value - mean) / std).clamp(-4.0, 4.0))
}

fn make_factor(
    key: &str,
    label: &str,
    unit: &str,
    weight: f64,
    series: &Series,
    prenormalized: bool,
) -> QuantFactor {
    make_factor_scored(key, label, unit, weight, series, series, prenormalized)
}

fn make_factor_scored(
    key: &str,
    label: &str,
    unit: &str,
    weight: f64,
    value_series: &Series,
    z_series: &Series,
    prenormalized: bool,
) -> QuantFactor {
    let value = latest(value_series);
    let z_score = if prenormalized {
        latest(z_series).map(|x| x.clamp(-3.0, 3.0))
    } else {
        zscore_latest(z_series, Z_LOOKBACK)
    };
    QuantFactor {
        key: key.to_string(),
        label: label.to_string(),
        value,
        unit: unit.to_string(),
        z_score,
        weight,
        impact: 0.0,
        direction: "neutral".to_string(),
        interpretation: factor_interpretation(key, label, unit, value, z_score),
    }
}

fn factor_interpretation(
    key: &str,
    label: &str,
    unit: &str,
    value: Option<f64>,
    z_score: Option<f64>,
) -> String {
    let Some(value) = value else {
        return format!("{}样本不足", label);
    };
    let value_text = match unit {
        "%" => format!("{:.2}%", value),
        "x" => format!("{:.2}x", value),
        "corr" => format!("{:.2}", value),
        "score" => format!("{:.2}/1", value),
        _ => format!("{:.3}", value),
    };
    let z_text = z_score
        .map(|x| format!("z={:+.2}", x))
        .unwrap_or_else(|| "z=--".to_string());
    let detail = match key {
        "mom20" | "mom60" => {
            if value > 0.0 {
                "中期动量为正"
            } else {
                "中期动量为负"
            }
        }
        "ma_alignment" => {
            if value >= 0.99 {
                "均线完全多头排列"
            } else if value <= 0.01 {
                "均线空头排列"
            } else {
                "均线结构混合"
            }
        }
        "macd_hist" => {
            if value > 0.0 {
                "MACD动能向上"
            } else {
                "MACD动能向下"
            }
        }
        "obv_trend" => {
            if value > 0.0 {
                "量能均线趋势偏强"
            } else {
                "量能均线趋势偏弱"
            }
        }
        "near_high250" => {
            if value > -3.0 {
                "接近52周高点"
            } else if value < -20.0 {
                "仍处深度回撤区"
            } else {
                "位于52周区间中部"
            }
        }
        "directional_volume" => {
            if value >= 1.2 {
                "上涨日放量，多头量能确认"
            } else if value <= -1.2 {
                "下跌日放量，空头量能确认"
            } else if value.abs() <= 0.7 {
                "成交明显收缩"
            } else {
                "量能方向确认不强"
            }
        }
        "vol_contraction" => {
            if value > 0.3 {
                "短均量显著低于长均量"
            } else if value < -0.3 {
                "短均量显著高于长均量"
            } else {
                "量能结构平稳"
            }
        }
        "rsi_revert" => {
            if value > 0.4 {
                "RSI超卖，反转空间较大"
            } else if value < -0.4 {
                "RSI过热，反转空间为负"
            } else {
                "RSI处于中性区"
            }
        }
        "std20" | "downside_vol" | "atr14" => {
            if z_score.unwrap_or(0.0) > 1.0 {
                "波动处于自身高位"
            } else {
                "波动风险相对可控"
            }
        }
        "pullback60" => {
            if value > 35.0 {
                "深度回撤，需重新确认趋势"
            } else if value >= 8.0 {
                "处于缩量回踩策略重点观察区"
            } else if value < 3.0 {
                "接近60日收盘高点"
            } else {
                "轻度回撤，尚未进入重点观察区"
            }
        }
        "vol_price_corr" => {
            if value > 0.25 {
                "量能变化与价格同向确认"
            } else if value < -0.25 {
                "量价变化背离"
            } else {
                "量价关系不明显"
            }
        }
        _ => "",
    };
    format!("{}（{}，{}）", detail, value_text, z_text)
}

fn detect_regime(close: f64, ma20: Option<f64>, ma60: Option<f64>, ma120: Option<f64>) -> String {
    if let (Some(ma20), Some(ma60), Some(ma120)) = (ma20, ma60, ma120) {
        if close > ma20 && ma20 > ma60 && ma60 > ma120 {
            return "多头趋势".to_string();
        }
        if close < ma20 && ma20 < ma60 && ma60 < ma120 {
            return "空头趋势".to_string();
        }
    }
    "震荡 / 转换".to_string()
}

fn detect_events(candles: &[Candle], ind: &IndicatorData) -> Vec<QuantSignal> {
    let mut events = Vec::new();
    let len = candles.len();
    if len < 2 {
        return events;
    }
    let index = len - 1;
    let close = ind.closes[index];
    let mut push = |key: &str,
                    label: &str,
                    category: &str,
                    direction: &str,
                    strength: f64,
                    description: String| {
        events.push(QuantSignal {
            key: key.to_string(),
            label: label.to_string(),
            category: category.to_string(),
            direction: direction.to_string(),
            strength: round2(strength),
            description,
        });
    };

    if cross_up(&ind.ma5, &ind.ma20, index) {
        push(
            "ma5_up_ma20",
            "MA5上穿MA20",
            "trend",
            "bullish",
            62.0,
            "短周期均线由弱转强".to_string(),
        );
    }
    if cross_down(&ind.ma5, &ind.ma20, index) {
        push(
            "ma5_down_ma20",
            "MA5下穿MA20",
            "trend",
            "bearish",
            62.0,
            "短周期均线由强转弱".to_string(),
        );
    }
    if cross_up(&ind.ma20, &ind.ma60, index) {
        push(
            "ma20_up_ma60",
            "MA20上穿MA60",
            "trend",
            "bullish",
            76.0,
            "中周期趋势转多".to_string(),
        );
    }
    if cross_down(&ind.ma20, &ind.ma60, index) {
        push(
            "ma20_down_ma60",
            "MA20下穿MA60",
            "trend",
            "bearish",
            76.0,
            "中周期趋势转空".to_string(),
        );
    }
    if macd_cross_up(ind, index) {
        push(
            "macd_golden",
            "MACD金叉",
            "momentum",
            "bullish",
            70.0,
            "DIF 上穿 DEA，动能由弱转强".to_string(),
        );
    }
    if macd_cross_down(ind, index) {
        push(
            "macd_dead",
            "MACD死叉",
            "momentum",
            "bearish",
            70.0,
            "DIF 下穿 DEA，动能由强转弱".to_string(),
        );
    }
    push_candlestick_events(candles, index, &mut push);
    if let (Some(upper), Some(prev_upper)) = (ind.boll_upper[index], ind.boll_upper[index - 1]) {
        if close > upper && ind.closes[index - 1] <= prev_upper {
            push(
                "boll_upper_break",
                "突破布林上轨",
                "volatility",
                "bullish",
                66.0,
                "波动放大并向上突破".to_string(),
            );
        }
    }
    if let (Some(lower), Some(prev_lower)) = (ind.boll_lower[index], ind.boll_lower[index - 1]) {
        if close < lower && ind.closes[index - 1] >= prev_lower {
            push(
                "boll_lower_break",
                "跌破布林下轨",
                "volatility",
                "bearish",
                66.0,
                "波动放大并向下突破".to_string(),
            );
        }
    }
    if len >= 6 {
        let previous_average = ind.volumes[len - 6..len - 1].iter().sum::<f64>() / 5.0;
        if previous_average > 0.0 {
            let ratio = ind.volumes[index] / previous_average;
            if ratio >= 2.0 {
                push(
                    "vol_double",
                    "成交量放大2倍",
                    "volume",
                    "neutral",
                    64.0,
                    format!("最新完整日成交量为此前5日均量 {:.2} 倍", ratio),
                );
            } else if ratio <= 0.5 {
                push(
                    "vol_shrink",
                    "成交量显著收缩",
                    "volume",
                    "neutral",
                    54.0,
                    format!("最新完整日成交量仅为此前5日均量 {:.2} 倍", ratio),
                );
            }
        }
    }
    if let Some(high250) = ind.prev_high250[index] {
        if close > high250 {
            push(
                "new_high_250",
                "52周新高",
                "trend",
                "bullish",
                82.0,
                "收盘价突破此前250日最高价".to_string(),
            );
        }
    }
    if ind.supertrend[index] == 1 && ind.supertrend[index - 1] == -1 {
        push(
            "supertrend_up",
            "SuperTrend翻多",
            "trend",
            "bullish",
            74.0,
            "收盘价上穿 SuperTrend 上轨".to_string(),
        );
    }
    if ind.supertrend[index] == -1 && ind.supertrend[index - 1] == 1 {
        push(
            "supertrend_down",
            "SuperTrend翻空",
            "trend",
            "bearish",
            74.0,
            "收盘价下穿 SuperTrend 下轨".to_string(),
        );
    }
    events.sort_by(|a, b| {
        b.strength
            .partial_cmp(&a.strength)
            .unwrap_or(Ordering::Equal)
    });
    events
}

fn push_candlestick_events(candles: &[Candle], index: usize, push: &mut EventPush<'_>) {
    if index == 0 || index >= candles.len() {
        return;
    }
    let current = &candles[index];
    let previous = &candles[index - 1];
    let range = current.high - current.low;
    if range <= EPS || current.close <= 0.0 {
        return;
    }
    let body = (current.close - current.open).abs();
    let upper_shadow = current.high - current.close.max(current.open);
    let lower_shadow = current.close.min(current.open) - current.low;
    let body_ratio = body / range;
    let range_pct = range / current.close;

    if body_ratio <= 0.10 && range_pct >= 0.003 {
        push(
            "doji",
            "十字星",
            "pattern",
            "neutral",
            42.0,
            format!(
                "实体仅为全日振幅的 {:.0}%，多空短期均衡",
                body_ratio * 100.0
            ),
        );
    }

    let previous_body = (previous.close - previous.open).abs();
    if previous.close < previous.open
        && current.close > current.open
        && current.close >= previous.open
        && current.open <= previous.close
        && body > previous_body * 1.05
    {
        push(
            "bullish_engulfing",
            "看涨吞没",
            "pattern",
            "bullish",
            66.0,
            "最新阳线实体吞没前一日阴线实体".to_string(),
        );
    }
    if previous.close > previous.open
        && current.close < current.open
        && current.open >= previous.close
        && current.close <= previous.open
        && body > previous_body * 1.05
    {
        push(
            "bearish_engulfing",
            "看跌吞没",
            "pattern",
            "bearish",
            66.0,
            "最新阴线实体吞没前一日阳线实体".to_string(),
        );
    }

    let five_day_change = if index >= 5 && candles[index - 5].close > 0.0 {
        Some(current.close / candles[index - 5].close - 1.0)
    } else {
        None
    };
    if lower_shadow >= range * 0.55
        && upper_shadow <= range * 0.25
        && five_day_change.is_some_and(|change| change < -0.02)
    {
        push(
            "hammer",
            "锤头线",
            "pattern",
            "bullish",
            58.0,
            "下跌后出现长下影，低位承接增强；仍需次日确认".to_string(),
        );
    }
    if upper_shadow >= range * 0.55
        && lower_shadow <= range * 0.25
        && five_day_change.is_some_and(|change| change > 0.02)
    {
        push(
            "shooting_star",
            "射击之星",
            "pattern",
            "bearish",
            58.0,
            "上涨后出现长上影，高位抛压增强；仍需次日确认".to_string(),
        );
    }

    if index >= 2 {
        let first = &candles[index - 2];
        let middle = &candles[index - 1];
        let first_body = (first.close - first.open).abs();
        let middle_body = (middle.close - middle.open).abs();
        if first.close < first.open
            && first_body > first.close * 0.008
            && middle_body < first_body * 0.45
            && current.close > current.open
            && current.close > (first.open + first.close) / 2.0
        {
            push(
                "morning_star",
                "早晨之星",
                "pattern",
                "bullish",
                72.0,
                "长阴线后缩量停顿，再由阳线收复首根实体中点".to_string(),
            );
        }
        if first.close > first.open
            && first_body > first.close * 0.008
            && middle_body < first_body * 0.45
            && current.close < current.open
            && current.close < (first.open + first.close) / 2.0
        {
            push(
                "evening_star",
                "黄昏之星",
                "pattern",
                "bearish",
                72.0,
                "长阳线后上涨停顿，再由阴线跌破首根实体中点".to_string(),
            );
        }
    }
}

fn cross_up(fast: &Series, slow: &Series, index: usize) -> bool {
    if index == 0 {
        return false;
    }
    matches!((fast[index], slow[index], fast[index - 1], slow[index - 1]), (Some(f_now), Some(s_now), Some(f_prev), Some(s_prev)) if f_now > s_now && f_prev <= s_prev)
}

fn cross_down(fast: &Series, slow: &Series, index: usize) -> bool {
    if index == 0 {
        return false;
    }
    matches!((fast[index], slow[index], fast[index - 1], slow[index - 1]), (Some(f_now), Some(s_now), Some(f_prev), Some(s_prev)) if f_now < s_now && f_prev >= s_prev)
}

fn macd_cross_up(ind: &IndicatorData, index: usize) -> bool {
    index > 0
        && ind.macd_dif[index] > ind.macd_dea[index]
        && ind.macd_dif[index - 1] <= ind.macd_dea[index - 1]
}

fn macd_cross_down(ind: &IndicatorData, index: usize) -> bool {
    index > 0
        && ind.macd_dif[index] < ind.macd_dea[index]
        && ind.macd_dif[index - 1] >= ind.macd_dea[index - 1]
}

fn assess_strategies(
    candles: &[Candle],
    ind: &IndicatorData,
    volume_available: bool,
    price_precision: usize,
) -> Vec<StrategyAssessment> {
    let len = candles.len();
    let index = len - 1;
    let close = ind.closes[index];
    let mut result = Vec::new();

    let (breakout_entries, breakout_exits) = donchian_signals(ind);
    let breakout_backtest = backtest_long_only(candles, &breakout_entries, &breakout_exits);
    let breakout_volume = volume_ratio_series(&ind.volumes, 20);
    let mut breakout_state = "未触发".to_string();
    let mut breakout_direction = "neutral".to_string();
    let mut breakout_strength: f64 = 35.0;
    if breakout_entries[index] {
        breakout_state = "向上突破触发".to_string();
        breakout_direction = "bullish".to_string();
        breakout_strength = 82.0;
    } else if breakout_exits[index] {
        breakout_state = "向下离场触发".to_string();
        breakout_direction = "bearish".to_string();
        breakout_strength = 78.0;
    } else if latest(&ind.ma20).is_some_and(|ma20| close > ma20) {
        breakout_state = "趋势环境偏多".to_string();
        breakout_direction = "bullish".to_string();
        breakout_strength = 58.0;
    }
    let mut breakout_evidence = vec![format!(
        "20日 Donchian 上轨 {}，10日离场下轨 {}",
        option_price(ind.prev_high20[index], price_precision),
        option_price(ind.prev_low10[index], price_precision)
    )];
    if let Some(volume) = latest(&breakout_volume) {
        breakout_evidence.push(format!("最新完整日量能比 {:.2}x", volume));
        if breakout_entries[index] && volume < 1.2 {
            breakout_strength -= 12.0;
        }
    } else if !volume_available {
        breakout_evidence.push("成交量不可用，突破量能确认未参与评分".to_string());
    }
    result.push(StrategyAssessment {
        key: "donchian_breakout".to_string(),
        label: "Donchian突破".to_string(),
        state: breakout_state,
        direction: breakout_direction,
        strength: round2(breakout_strength.clamp(0.0, 100.0)),
        summary: "收盘价突破前20日高点入场，跌破前10日低点离场".to_string(),
        evidence: breakout_evidence,
        risks: vec!["震荡市中容易反复假突破；回测结果不代表未来".to_string()],
        backtest: breakout_backtest,
    });

    let (reversion_entries, reversion_exits) = boll_rsi_signals(ind);
    let reversion_backtest = backtest_long_only(candles, &reversion_entries, &reversion_exits);
    let latest_rsi = latest(&ind.rsi14).unwrap_or(50.0);
    let mut reversion_state = "未触发".to_string();
    let mut reversion_direction = "neutral".to_string();
    let mut reversion_strength = 35.0;
    if reversion_entries[index] {
        reversion_state = "超卖反弹观察".to_string();
        reversion_direction = "bullish".to_string();
        reversion_strength = 76.0;
    } else if latest_rsi > 72.0 {
        reversion_state = "过热风险".to_string();
        reversion_direction = "bearish".to_string();
        reversion_strength = 68.0;
    } else if let (Some(mid), Some(lower)) = (ind.boll_mid[index], ind.boll_lower[index]) {
        if close > mid {
            reversion_state = "处于布林上半区".to_string();
            reversion_direction = "bullish".to_string();
            reversion_strength = 54.0;
        } else if close < lower * 1.03 {
            reversion_state = "接近布林下轨".to_string();
            reversion_direction = "neutral".to_string();
            reversion_strength = 48.0;
        }
    }
    result.push(StrategyAssessment {
        key: "boll_rsi_reversion".to_string(),
        label: "布林+RSI均值回归".to_string(),
        state: reversion_state,
        direction: reversion_direction,
        strength: round2(reversion_strength),
        summary: "跌破布林下轨且 RSI14 低于25时观察反弹，RSI修复到65后退出".to_string(),
        evidence: vec![format!(
            "RSI14 {:.1}，布林中轨 {} / 下轨 {}",
            latest_rsi,
            option_price(ind.boll_mid[index], price_precision),
            option_price(ind.boll_lower[index], price_precision)
        )],
        risks: vec!["超卖可以继续超卖；下跌行情中均值回归策略回撤可能较大".to_string()],
        backtest: reversion_backtest,
    });

    let (trend_entries, trend_exits) = supertrend_signals(ind);
    let trend_backtest = backtest_long_only(candles, &trend_entries, &trend_exits);
    let trend_direction = if ind.supertrend[index] == 1 {
        "bullish"
    } else {
        "bearish"
    };
    let trend_state = if trend_entries[index] {
        "刚翻多".to_string()
    } else if trend_exits[index] {
        "刚翻空".to_string()
    } else if ind.supertrend[index] == 1 {
        "多头跟踪中".to_string()
    } else {
        "空头防守中".to_string()
    };
    let distance_pct = ind.supertrend_line[index].and_then(|line| {
        if close > 0.0 {
            Some((close / line - 1.0) * 100.0)
        } else {
            None
        }
    });
    result.push(StrategyAssessment {
        key: "supertrend".to_string(),
        label: "SuperTrend跟踪".to_string(),
        state: trend_state,
        direction: trend_direction.to_string(),
        strength: if ind.supertrend[index] == 1 {
            68.0
        } else {
            62.0
        },
        summary: "SuperTrend(10,3) 翻转作为趋势进出场线，趋势线同时充当移动止损参考".to_string(),
        evidence: vec![format!(
            "趋势线 {}，价格相对趋势线距离 {}",
            option_price(ind.supertrend_line[index], price_precision),
            distance_pct
                .map(|x| format!("{:+.2}%", x))
                .unwrap_or_else(|| "--".to_string())
        )],
        risks: vec!["横盘阶段趋势线会频繁翻转，适合过滤而非单独决策".to_string()],
        backtest: trend_backtest,
    });

    let (thrust_entries, thrust_exits, thrust_buy, thrust_sell, thrust_range) =
        dual_thrust_signals(candles);
    let thrust_backtest = backtest_long_only(candles, &thrust_entries, &thrust_exits);
    let buy_line = thrust_buy[index];
    let sell_line = thrust_sell[index];
    let mut thrust_state = "区间未突破".to_string();
    let mut thrust_direction = "neutral".to_string();
    let mut thrust_strength = 38.0;
    if thrust_entries[index] {
        thrust_state = "向上突破触发".to_string();
        thrust_direction = "bullish".to_string();
        thrust_strength = 80.0;
    } else if thrust_exits[index] {
        thrust_state = "下破离场触发".to_string();
        thrust_direction = "bearish".to_string();
        thrust_strength = 76.0;
    } else if buy_line.is_some_and(|line| close > line) {
        thrust_state = "买入线上方运行".to_string();
        thrust_direction = "bullish".to_string();
        thrust_strength = 60.0;
    } else if sell_line.is_some_and(|line| close < line) {
        thrust_state = "卖出线下方运行".to_string();
        thrust_direction = "bearish".to_string();
        thrust_strength = 58.0;
    }
    result.push(StrategyAssessment {
        key: "dual_thrust".to_string(),
        label: "Dual Thrust突破".to_string(),
        state: thrust_state,
        direction: thrust_direction,
        strength: round2(thrust_strength),
        summary:
            "过去4日 HH/HC/LC/LL 计算 Range，收盘上破 开盘+0.4×Range 入场，下破 开盘-0.6×Range 离场"
                .to_string(),
        evidence: vec![format!(
            "Range {}，买入线 {}，卖出线 {}",
            thrust_range[index]
                .map(|value| instrument_price_text(value, price_precision))
                .unwrap_or_else(|| "--".to_string()),
            option_price(buy_line, price_precision),
            option_price(sell_line, price_precision)
        )],
        risks: vec![
            "经典 Dual Thrust 原本偏日内突破，日线收盘适配会牺牲一部分时效性".to_string(),
            "窄幅震荡时 Range 很小，信号容易受单日噪声影响".to_string(),
        ],
        backtest: thrust_backtest,
    });

    result.push(assess_pullback(candles, ind, volume_available));
    result
}

fn donchian_signals(ind: &IndicatorData) -> (Vec<bool>, Vec<bool>) {
    let len = ind.closes.len();
    let mut entries = vec![false; len];
    let mut exits = vec![false; len];
    for index in 0..len {
        if let Some(high) = ind.prev_high20[index] {
            entries[index] = ind.closes[index] > high;
        }
        if let Some(low) = ind.prev_low10[index] {
            exits[index] = ind.closes[index] < low;
        }
    }
    (entries, exits)
}

fn dual_thrust_signals(candles: &[Candle]) -> (Vec<bool>, Vec<bool>, Series, Series, Series) {
    let len = candles.len();
    let lookback = 4;
    let k1 = 0.4;
    let k2 = 0.6;
    let highs = candles.iter().map(|x| x.high).collect::<Vec<_>>();
    let lows = candles.iter().map(|x| x.low).collect::<Vec<_>>();
    let closes = candles.iter().map(|x| x.close).collect::<Vec<_>>();
    let hh = rolling_extreme_values_excluding_current(&highs, lookback, true);
    let hc = rolling_extreme_values_excluding_current(&closes, lookback, true);
    let lc = rolling_extreme_values_excluding_current(&closes, lookback, false);
    let ll = rolling_extreme_values_excluding_current(&lows, lookback, false);
    let mut buy_lines = vec![None; len];
    let mut sell_lines = vec![None; len];
    let mut ranges = vec![None; len];
    let mut entries = vec![false; len];
    let mut exits = vec![false; len];
    let mut holding = false;

    for index in 0..len {
        if let (Some(hh), Some(hc), Some(lc), Some(ll)) =
            (hh[index], hc[index], lc[index], ll[index])
        {
            let range = (hh - lc).max(hc - ll);
            if range > EPS {
                let buy_line = candles[index].open + k1 * range;
                let sell_line = candles[index].open - k2 * range;
                ranges[index] = Some(range);
                buy_lines[index] = Some(buy_line);
                sell_lines[index] = Some(sell_line);
                let close = candles[index].close;
                if !holding && close > buy_line {
                    entries[index] = true;
                    holding = true;
                } else if holding && close < sell_line {
                    exits[index] = true;
                    holding = false;
                }
            }
        }
    }
    (entries, exits, buy_lines, sell_lines, ranges)
}

fn boll_rsi_signals(ind: &IndicatorData) -> (Vec<bool>, Vec<bool>) {
    let len = ind.closes.len();
    let mut entries = vec![false; len];
    let mut exits = vec![false; len];
    for index in 0..len {
        if let (Some(lower), Some(rsi)) = (ind.boll_lower[index], ind.rsi14[index]) {
            entries[index] = ind.closes[index] < lower && rsi < 25.0;
        }
        if let Some(rsi) = ind.rsi14[index] {
            exits[index] = rsi > 65.0;
        }
    }
    (entries, exits)
}

fn supertrend_signals(ind: &IndicatorData) -> (Vec<bool>, Vec<bool>) {
    let len = ind.closes.len();
    let mut entries = vec![false; len];
    let mut exits = vec![false; len];
    for index in 1..len {
        entries[index] = ind.supertrend[index] == 1 && ind.supertrend[index - 1] == -1;
        exits[index] = ind.supertrend[index] == -1 && ind.supertrend[index - 1] == 1;
    }
    (entries, exits)
}

fn assess_pullback(
    candles: &[Candle],
    ind: &IndicatorData,
    volume_available: bool,
) -> StrategyAssessment {
    let len = candles.len();
    let index = len - 1;
    let close = ind.closes[index];
    let high60_series = rolling_extreme_values_including_current(&ind.closes, 60, true);
    let fast_volume = rolling_mean(&ind.volumes, 5);
    let slow_volume = rolling_mean(&ind.volumes, 20);
    let mut volume_ratios = vec![None; len];
    let mut drop_pcts = vec![None; len];
    let mut candidates = vec![false; len];

    for i in 0..len {
        let close_i = ind.closes[i];
        let volume_ratio = match (fast_volume[i], slow_volume[i]) {
            (Some(fast), Some(slow)) if slow > 0.0 => Some(fast / slow),
            _ => None,
        };
        let drop_pct = high60_series[i].and_then(|high| {
            if high > 0.0 {
                Some((high - close_i) / high * 100.0)
            } else {
                None
            }
        });
        volume_ratios[i] = volume_ratio;
        drop_pcts[i] = drop_pct;
        let above_ma60 = ind.ma60[i].is_some_and(|ma60| close_i > ma60);
        let shrinking = if volume_available {
            volume_ratio.is_some_and(|ratio| ratio < 0.7)
        } else {
            true
        };
        let deep_entry =
            above_ma60 && shrinking && drop_pct.is_some_and(|drop| (8.0..=25.0).contains(&drop));
        let near_mid =
            ind.boll_mid[i].is_some_and(|mid| mid > 0.0 && ((close_i / mid) - 1.0).abs() <= 0.01);
        let start = (i + 1).saturating_sub(5);
        let was_above_mid =
            (start..=i).any(|j| ind.boll_mid[j].is_some_and(|mid| ind.closes[j] > mid));
        let mid_entry = above_ma60 && shrinking && near_mid && was_above_mid;
        candidates[i] = deep_entry || mid_entry;
    }

    let mut entries = vec![false; len];
    let mut exits = vec![false; len];
    let mut positions = vec![false; len];
    let mut holding = false;
    let mut entry_index = 0usize;
    for i in 0..len {
        if !holding && candidates[i] {
            entries[i] = true;
            holding = true;
            entry_index = i;
        } else if holding && i >= entry_index + 20 {
            exits[i] = true;
            holding = false;
        }
        positions[i] = holding;
    }

    let volume_ratio = volume_ratios[index];
    let drop_pct = drop_pcts[index];
    let above_ma60 = ind.ma60[index].is_some_and(|ma60| close > ma60);
    let candidate = candidates[index];
    let state = if entries[index] {
        "回踩入场触发"
    } else if exits[index] {
        "持有期满离场"
    } else if positions[index] {
        "回踩持仓中"
    } else if candidate {
        "回踩候选"
    } else {
        "未触发"
    };
    let direction = if entries[index] || positions[index] || candidate {
        "bullish"
    } else if exits[index] {
        "bearish"
    } else {
        "neutral"
    };
    let strength = if entries[index] {
        76.0
    } else if positions[index] {
        62.0
    } else if candidate {
        70.0
    } else if exits[index] {
        55.0
    } else {
        30.0
    };
    let mut evidence = vec![format!(
        "60日收盘高点回撤 {}，5日/20日均量 {}",
        drop_pct
            .map(|x| format!("{:.2}%", x))
            .unwrap_or_else(|| "--".to_string()),
        volume_ratio
            .map(|x| format!("{:.2}x", x))
            .unwrap_or_else(|| "--".to_string())
    )];
    if !volume_available {
        evidence.push("成交量不可用，缩量过滤未参与；当前仅按趋势与价格回踩判断".to_string());
    }
    if candidate {
        evidence.push(if volume_available {
            "满足：MA60 上方 + 温和回撤或布林中轨回踩 + 缩量".to_string()
        } else {
            "满足：MA60 上方 + 温和回撤或布林中轨回踩".to_string()
        });
    }
    if positions[index] {
        evidence.push("简化规则持仓中，持仓满20个交易日后离场".to_string());
    }
    if !above_ma60 {
        evidence.push("收盘不在 MA60 上方，中期趋势过滤未通过".to_string());
    }
    StrategyAssessment {
        key: "pullback_volume".to_string(),
        label: if volume_available {
            "缩量回踩观察".to_string()
        } else {
            "价格回踩观察".to_string()
        },
        state: state.to_string(),
        direction: direction.to_string(),
        strength: round2(strength),
        summary: if volume_available {
            "中期趋势未破坏时，寻找成交量收缩的回踩；参考 QTrade 缩量回调并持有20日的思想，回撤阈值按 ETF 波动调整".to_string()
        } else {
            "中期趋势未破坏时观察价格回踩；该标的成交量不可用，缩量过滤不参与".to_string()
        },
        evidence,
        risks: vec![
            "回撤阈值从 QTrade 股票参数适配为 ETF 更温和的 8%~25%，未做样本外参数优化".to_string(),
            "缩量回踩也可能演化为缩量阴跌，需要等待分钟级止跌确认".to_string(),
        ],
        backtest: backtest_long_only(candles, &entries, &exits),
    }
}

fn backtest_long_only(
    candles: &[Candle],
    entries: &[bool],
    exits: &[bool],
) -> Option<BacktestSummary> {
    let len = candles.len();
    if len < 80 || entries.len() != len || exits.len() != len {
        return None;
    }
    let cost = 0.0005;
    let mut cash = 1.0;
    let mut units = 0.0;
    let mut in_position = false;
    let mut entry_cash = 1.0;
    let mut entry_index = 0usize;
    let mut trade_returns = Vec::<f64>::new();
    let mut holding_days = Vec::<usize>::new();
    let mut exposure_bars = 0usize;
    let mut equity = vec![1.0];

    for (index, current_candle) in candles.iter().enumerate().skip(1) {
        let signal_index = index - 1;
        let execution_price = if current_candle.open > 0.0 {
            current_candle.open
        } else {
            current_candle.close
        };
        if execution_price > 0.0 {
            if in_position && exits[signal_index] && index > entry_index {
                cash = units * execution_price * (1.0 - cost);
                units = 0.0;
                in_position = false;
                trade_returns.push(cash / entry_cash - 1.0);
                holding_days.push(index.saturating_sub(entry_index));
            } else if !in_position && entries[signal_index] {
                entry_cash = cash;
                units = cash / (execution_price * (1.0 + cost));
                cash = 0.0;
                in_position = true;
                entry_index = index;
            }
        }
        if in_position {
            exposure_bars += 1;
        }
        equity.push(cash + units * current_candle.close.max(0.0));
    }

    if in_position {
        let close = candles[len - 1].close;
        cash = units * close * (1.0 - cost);
        trade_returns.push(cash / entry_cash - 1.0);
        holding_days.push((len - 1).saturating_sub(entry_index));
        if let Some(last) = equity.last_mut() {
            *last = cash;
        }
    }

    let wins = trade_returns.iter().filter(|x| **x > 0.0).count();
    let win_rate = if trade_returns.is_empty() {
        None
    } else {
        Some(wins as f64 / trade_returns.len() as f64 * 100.0)
    };
    let gross_profit = trade_returns.iter().filter(|x| **x > 0.0).sum::<f64>();
    let gross_loss = -trade_returns.iter().filter(|x| **x < 0.0).sum::<f64>();
    let profit_factor = if gross_loss > EPS {
        Some(gross_profit / gross_loss)
    } else if gross_profit > EPS {
        Some(99.0)
    } else {
        None
    };
    let avg_holding = if holding_days.is_empty() {
        None
    } else {
        Some(holding_days.iter().sum::<usize>() as f64 / holding_days.len() as f64)
    };
    let buy_hold = if candles.first()?.close > 0.0 {
        candles.last()?.close / candles.first()?.close - 1.0
    } else {
        0.0
    };

    Some(BacktestSummary {
        start: candles.first()?.date,
        end: candles.last()?.date,
        bars: len,
        trades: trade_returns.len(),
        win_rate_pct: win_rate.map(round2),
        total_return_pct: round2((equity.last().copied().unwrap_or(1.0) - 1.0) * 100.0),
        buy_hold_return_pct: round2(buy_hold * 100.0),
        max_drawdown_pct: round2(max_drawdown(&equity) * 100.0),
        profit_factor: profit_factor.map(round2),
        avg_holding_days: avg_holding.map(round2),
        exposure_pct: round2(exposure_bars as f64 / (len - 1) as f64 * 100.0),
        assumptions: vec![
            "信号在下一交易日开盘执行".to_string(),
            "多头满仓/空仓切换，不做仓位管理".to_string(),
            "单边成本按 0.05% 估算，未包含冲击成本".to_string(),
            "未计入分红、折溢价、申赎限制和真实流动性约束".to_string(),
        ],
    })
}

fn max_drawdown(equity: &[f64]) -> f64 {
    let mut peak = f64::NEG_INFINITY;
    let mut worst: f64 = 0.0;
    for value in equity {
        peak = peak.max(*value);
        if peak > 0.0 {
            worst = worst.min(value / peak - 1.0);
        }
    }
    worst
}

fn instrument_price_text(value: f64, digits: usize) -> String {
    format!("{value:.digits$}")
}

fn option_price(value: Option<f64>, digits: usize) -> String {
    value
        .map(|x| instrument_price_text(x, digits))
        .unwrap_or_else(|| "--".to_string())
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn test_candles(count: usize) -> Vec<Candle> {
        let mut candles = Vec::new();
        let mut close = 1.0;
        for index in 0..count {
            let wave = ((index as f64) * 0.31).sin() * 0.0015;
            let drift = 0.0035;
            let open = close;
            close = (close * (1.0 + drift + wave)).max(0.1);
            candles.push(Candle {
                time_key: index as i64,
                date: 20200101 + index as i64,
                open,
                high: open.max(close) * 1.01,
                low: open.min(close) * 0.99,
                close,
                volume: 1_000_000.0 + (index % 17) as f64 * 30_000.0,
                turnover: close * 1_000_000.0,
                last_close: Some(open),
                change_rate: Some((close / open - 1.0) * 100.0),
                name: None,
            });
        }
        candles
    }

    fn dated_candle(date: i64, close: f64) -> Candle {
        Candle {
            time_key: date,
            date,
            open: close,
            high: close * 1.01,
            low: close * 0.99,
            close,
            volume: 1_000_000.0,
            turnover: close * 1_000_000.0,
            last_close: None,
            change_rate: None,
            name: None,
        }
    }

    #[test]
    fn intraday_daily_bar_is_excluded_before_close() {
        let tz = FixedOffset::east_opt(8 * 3600).expect("timezone");
        let morning = tz
            .with_ymd_and_hms(2024, 1, 2, 10, 0, 0)
            .single()
            .expect("morning");
        let after_close = tz
            .with_ymd_and_hms(2024, 1, 2, 15, 30, 0)
            .single()
            .expect("after close");
        let candles = vec![dated_candle(20240101, 1.0), dated_candle(20240102, 1.1)];
        let morning_completed = completed_daily_candles_at(&candles, morning);
        let afternoon_completed = completed_daily_candles_at(&candles, after_close);
        assert_eq!(morning_completed.len(), 1);
        assert_eq!(morning_completed[0].date, 20240101);
        assert_eq!(afternoon_completed.len(), 2);
    }

    #[test]
    fn quant_analysis_returns_factors_and_strategies() {
        let candles = test_candles(330);
        let analysis = analyze_quant_for_symbol("", &candles);
        assert!(analysis.available);
        assert!(analysis.completed_bars >= 300);
        assert!(!analysis.factors.is_empty());
        assert_eq!(analysis.strategies.len(), 5);
        assert!(analysis
            .strategies
            .iter()
            .any(|strategy| strategy.key == "dual_thrust"));
        assert!(analysis.valid_factor_count >= 6);
        assert!(
            analysis.direction_score > 0.0,
            "trending fixture should be directionally positive: {}",
            analysis.direction_score
        );
    }

    #[test]
    fn quant_analysis_excludes_volume_factors_when_volume_is_unavailable() {
        let mut candles = test_candles(330);
        for candle in &mut candles {
            candle.volume = 0.0;
            candle.turnover = 0.0;
        }
        let analysis = analyze_quant_for_symbol("FX.XAUUSD", &candles);
        assert!(analysis.available);
        assert!(!analysis.factors.iter().any(|factor| matches!(
            factor.key.as_str(),
            "obv_trend" | "directional_volume" | "vol_contraction" | "vol_price_corr"
        )));
        assert!(analysis
            .limitations
            .iter()
            .any(|item| item.contains("量能类因子")));
        assert!(analysis
            .strategies
            .iter()
            .any(|strategy| strategy.key == "pullback_volume"
                && strategy.summary.contains("成交量不可用")));
    }

    #[test]
    fn quant_analysis_marks_short_history_unavailable() {
        let candles = test_candles(80);
        let analysis = analyze_quant_for_symbol("", &candles);
        assert!(!analysis.available);
        assert_eq!(analysis.direction_score, 0.0);
    }

    #[test]
    fn quant_analysis_detects_breakout_events() {
        let mut candles = test_candles(330);
        for candle in candles.iter_mut().take(329) {
            candle.open = 1.0;
            candle.close = 1.0;
            candle.high = 1.01;
            candle.low = 0.99;
            candle.volume = 1_000_000.0;
        }
        let last = candles.last_mut().expect("last candle");
        last.open = 1.0;
        last.close = 1.2;
        last.high = 1.21;
        last.low = 0.99;
        last.volume = 3_000_000.0;
        let analysis = analyze_quant_for_symbol("", &candles);
        let keys = analysis
            .events
            .iter()
            .map(|x| x.key.as_str())
            .collect::<Vec<_>>();
        assert!(keys.contains(&"new_high_250"), "events: {:?}", keys);
        assert!(keys.contains(&"boll_upper_break"), "events: {:?}", keys);
    }

    #[test]
    fn quant_analysis_detects_morning_star_pattern() {
        let mut candles = test_candles(330);
        let values = [
            (1.20, 1.21, 1.14, 1.15),
            (1.15, 1.16, 1.145, 1.152),
            (1.153, 1.20, 1.15, 1.19),
        ];
        for (offset, (open, high, low, close)) in values.into_iter().enumerate() {
            let candle = &mut candles[327 + offset];
            candle.open = open;
            candle.high = high;
            candle.low = low;
            candle.close = close;
        }
        let analysis = analyze_quant_for_symbol("", &candles);
        let keys = analysis
            .events
            .iter()
            .map(|x| x.key.as_str())
            .collect::<Vec<_>>();
        assert!(keys.contains(&"morning_star"), "events: {:?}", keys);
    }

    #[test]
    fn quant_analysis_direction_is_negative_in_downtrend() {
        let mut candles = test_candles(330);
        candles.reverse();
        for (index, candle) in candles.iter_mut().enumerate() {
            candle.time_key = index as i64;
            candle.date = 20200101 + index as i64;
        }
        let analysis = analyze_quant_for_symbol("", &candles);
        assert!(
            analysis.direction_score < 0.0,
            "downtrend fixture should be negative: {}",
            analysis.direction_score
        );
    }

    #[test]
    fn dual_thrust_generates_single_entry_and_exit() {
        let mut candles = test_candles(10);
        for candle in candles.iter_mut().take(4) {
            candle.open = 1.0;
            candle.close = 1.0;
            candle.high = 1.1;
            candle.low = 0.9;
        }
        candles[4].open = 1.0;
        candles[4].close = 1.05;
        candles[4].high = 1.06;
        candles[4].low = 0.99;
        candles[5].open = 1.0;
        candles[5].close = 1.045;
        candles[5].high = 1.05;
        candles[5].low = 1.0;
        candles[6].open = 1.0;
        candles[6].close = 0.89;
        candles[6].high = 1.0;
        candles[6].low = 0.88;
        let (entries, exits, buy_lines, sell_lines, _) = dual_thrust_signals(&candles);
        assert!((buy_lines[4].unwrap_or(0.0) - 1.04).abs() < 1e-9);
        assert!((sell_lines[4].unwrap_or(0.0) - 0.94).abs() < 1e-9);
        assert!(entries[4]);
        assert!(!entries[5]);
        assert!(exits[6]);
    }

    #[test]
    fn backtester_executes_simple_rule() {
        let mut candles = test_candles(120);
        for (index, candle) in candles.iter_mut().enumerate() {
            let base = 1.0 + index as f64 * 0.01;
            candle.open = base;
            candle.close = base;
            candle.high = base * 1.01;
            candle.low = base * 0.99;
        }
        let mut entries = vec![false; candles.len()];
        let exits = vec![false; candles.len()];
        entries[10] = true;
        let result = backtest_long_only(&candles, &entries, &exits).expect("backtest");
        assert_eq!(result.trades, 1);
        assert!(result.total_return_pct > 0.0);
        assert!(result.exposure_pct > 50.0);
    }

    #[test]
    fn zscore_needs_enough_samples() {
        let series = vec![Some(1.0); 20];
        assert!(zscore_latest(&series, 120).is_none());
    }
}
