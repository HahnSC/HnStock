use serde_json::Value;

use crate::models::{
    json_f64, json_string, Candle, CapitalAnalysis, IntradayAnalysis, MonthlyAnalysis,
};

pub fn analyze_monthly(candles: &[Candle]) -> MonthlyAnalysis {
    let bars = candles.len();
    let mut evidence = Vec::new();
    let mut risks = Vec::new();
    if bars < 3 {
        return MonthlyAnalysis {
            trend: "数据不足".to_string(),
            score: 0.0,
            confidence: "低".to_string(),
            bars,
            up_months: 0,
            down_months: 0,
            consecutive_up: 0,
            consecutive_down: 0,
            total_return_pct: 0.0,
            avg_monthly_return_pct: 0.0,
            annualized_volatility_pct: 0.0,
            max_drawdown_pct: 0.0,
            position_in_range_pct: 0.0,
            close: candles.last().map(|x| round_price(x.close)),
            ma3: None,
            ma6: None,
            ma12: None,
            support: None,
            resistance: None,
            evidence: vec!["月线样本不足，暂不能形成有效结构判断".to_string()],
            risks: vec!["ETF 上市时间较短或历史数据权限不足".to_string()],
        };
    }

    let returns = monthly_returns(candles);
    let up_months = returns.iter().filter(|x| **x > 0.2).count();
    let down_months = returns.iter().filter(|x| **x < -0.2).count();
    let mut consecutive_up = 0;
    let mut consecutive_down = 0;
    for value in returns.iter().rev() {
        if *value > 0.2 && consecutive_down == 0 {
            consecutive_up += 1;
        } else if *value < -0.2 && consecutive_up == 0 {
            consecutive_down += 1;
        } else {
            break;
        }
    }

    let first_close = candles.first().map(|x| x.close).unwrap_or(0.0);
    let close = candles.last().map(|x| x.close).unwrap_or(0.0);
    let total_return_pct = if first_close > 0.0 {
        (close / first_close - 1.0) * 100.0
    } else {
        0.0
    };
    let avg_monthly_return_pct = if returns.is_empty() {
        0.0
    } else {
        returns.iter().sum::<f64>() / returns.len() as f64
    };
    let annualized_volatility_pct = stddev(&returns) * 12_f64.sqrt();
    let max_drawdown_pct = max_drawdown(&candles.iter().map(|x| x.close).collect::<Vec<_>>());
    let ma3 = moving_average(candles, 3);
    let ma6 = moving_average(candles, 6);
    let ma12 = moving_average(candles, 12);
    let lookback = bars.min(24);
    let recent = &candles[bars - lookback..];
    let support = recent.iter().map(|x| x.low).fold(f64::INFINITY, f64::min);
    let resistance = recent
        .iter()
        .map(|x| x.high)
        .fold(f64::NEG_INFINITY, f64::max);
    let position_in_range_pct = if resistance > support {
        ((close - support) / (resistance - support) * 100.0).clamp(0.0, 100.0)
    } else {
        50.0
    };

    let ma6_prev = if bars >= 7 {
        Some(
            candles[bars - 7..bars - 1]
                .iter()
                .map(|x| x.close)
                .sum::<f64>()
                / 6.0,
        )
    } else {
        None
    };
    let ma6_rising = match (ma6, ma6_prev) {
        (Some(now), Some(prev)) => now > prev,
        _ => false,
    };
    let ma6_falling = match (ma6, ma6_prev) {
        (Some(now), Some(prev)) => now < prev,
        _ => false,
    };

    let mut score: f64 = 0.0;
    if let (Some(ma3), Some(ma6)) = (ma3, ma6) {
        if ma3 > ma6 {
            score += 18.0;
            evidence.push("3 月均线高于 6 月均线，中短期月线结构偏强".to_string());
        } else {
            score -= 18.0;
            evidence.push("3 月均线低于 6 月均线，中短期月线结构偏弱".to_string());
        }
    }
    if let Some(ma6) = ma6 {
        if close > ma6 {
            score += 16.0;
            evidence.push("收盘价位于 6 月均线上方".to_string());
        } else {
            score -= 16.0;
            risks.push("收盘价位于 6 月均线下方".to_string());
        }
    }
    if ma6_rising {
        score += 14.0;
        evidence.push("6 月均线仍在抬升".to_string());
    } else if ma6_falling {
        score -= 14.0;
        risks.push("6 月均线开始下行".to_string());
    }
    if position_in_range_pct > 70.0 {
        score += 8.0;
        evidence.push(format!("价格处于近 {} 个月区间上部", lookback));
        risks.push("价格接近月线区间高位，追高性价比下降".to_string());
    } else if position_in_range_pct < 30.0 {
        score -= 8.0;
        evidence.push("价格处于月线区间低位".to_string());
    }
    if consecutive_up >= 2 {
        score += (consecutive_up.min(4) * 4) as f64;
        evidence.push(format!("最近连续 {} 个月上涨", consecutive_up));
    } else if consecutive_down >= 2 {
        score -= (consecutive_down.min(4) * 4) as f64;
        risks.push(format!("最近连续 {} 个月下跌", consecutive_down));
    }
    if avg_monthly_return_pct > 0.5 {
        score += 8.0;
    } else if avg_monthly_return_pct < -0.5 {
        score -= 8.0;
    }

    let trend = if score >= 30.0 {
        "上升趋势".to_string()
    } else if score <= -30.0 {
        "下降趋势".to_string()
    } else {
        "震荡 / 转换".to_string()
    };
    let confidence = if bars >= 24 && score.abs() >= 35.0 {
        "高"
    } else if bars >= 12 {
        "中"
    } else {
        "低"
    }
    .to_string();

    evidence.push(format!(
        "样本 {} 个月：上涨 {} 个月、下跌 {} 个月，平均月涨跌幅 {:.2}%",
        bars, up_months, down_months, avg_monthly_return_pct
    ));
    if max_drawdown_pct < -20.0 {
        risks.push(format!(
            "历史月线最大回撤 {:.2}%，波动风险较高",
            max_drawdown_pct
        ));
    }

    MonthlyAnalysis {
        trend,
        score: round2(score),
        confidence,
        bars,
        up_months,
        down_months,
        consecutive_up,
        consecutive_down,
        total_return_pct: round2(total_return_pct),
        avg_monthly_return_pct: round2(avg_monthly_return_pct),
        annualized_volatility_pct: round2(annualized_volatility_pct),
        max_drawdown_pct: round2(max_drawdown_pct),
        position_in_range_pct: round2(position_in_range_pct),
        close: Some(round_price(close)),
        ma3: ma3.map(round_price),
        ma6: ma6.map(round_price),
        ma12: ma12.map(round_price),
        support: support.is_finite().then(|| round_price(support)),
        resistance: resistance.is_finite().then(|| round_price(resistance)),
        evidence,
        risks,
    }
}

pub fn analyze_intraday(candles: &[Candle]) -> IntradayAnalysis {
    analyze_period_candles_with_daily(candles, true, &[])
}

pub fn analyze_intraday_with_daily(
    candles: &[Candle],
    daily_candles: &[Candle],
) -> IntradayAnalysis {
    analyze_period_candles_with_daily(candles, true, daily_candles)
}

pub fn analyze_period_candles(candles: &[Candle], use_session_vwap: bool) -> IntradayAnalysis {
    analyze_period_candles_with_daily(candles, use_session_vwap, &[])
}

pub fn analyze_period_candles_with_daily(
    candles: &[Candle],
    use_session_vwap: bool,
    daily_candles: &[Candle],
) -> IntradayAnalysis {
    let bars = candles.len();
    let mut evidence = Vec::new();
    let mut risks = Vec::new();
    if bars < 12 {
        return IntradayAnalysis {
            state: "数据不足".to_string(),
            score: 0.0,
            confidence: "低".to_string(),
            close: candles.last().map(|x| round_price(x.close)),
            vwap: None,
            vwap_distance_pct: None,
            ma_fast: None,
            ma_slow: None,
            volume_ratio: None,
            rsi14: None,
            atr_pct: None,
            breakout: false,
            breakdown: false,
            structure: "未知".to_string(),
            evidence: vec!["K 线样本不足".to_string()],
            risks: vec!["实时或历史行情权限可能不足".to_string()],
        };
    }

    let close = candles.last().map(|x| x.close).unwrap_or(0.0);
    let latest_date = candles.last().map(|x| x.date).unwrap_or(0);
    let session_candles = if latest_date > 0 {
        candles
            .iter()
            .filter(|x| x.date == latest_date)
            .cloned()
            .collect::<Vec<_>>()
    } else {
        candles.to_vec()
    };
    let vwap = if use_session_vwap {
        volume_weighted_average_price(&session_candles)
    } else {
        None
    };
    let vwap_distance_pct = vwap.and_then(|v| (v != 0.0).then(|| (close / v - 1.0) * 100.0));
    let ma_fast = exponential_moving_average(candles, 20);
    let slow_period = 50;
    let ma_slow = if bars >= slow_period {
        exponential_moving_average(candles, slow_period)
    } else {
        None
    };
    let volume_ratio = recent_volume_ratio(candles, 5, 20);
    let rsi14 = rsi(candles, 14);
    let atr_abs = wilder_atr(candles, 14);
    let atr_pct = atr_abs.and_then(|atr| (close > 0.0).then(|| atr / close * 100.0));
    let atr_unit = atr_abs
        .unwrap_or_else(|| (close * 0.002).max(1e-6))
        .max(1e-6);

    let prior = &candles[..bars - 1];
    let lookback = prior.len().min(20);
    let prior_window = &prior[prior.len() - lookback..];
    let prior_high = prior_window
        .iter()
        .map(|x| x.high)
        .fold(f64::NEG_INFINITY, f64::max);
    let prior_low = prior_window
        .iter()
        .map(|x| x.low)
        .fold(f64::INFINITY, f64::min);

    let prior_daily = if latest_date > 0 {
        daily_candles
            .iter()
            .rev()
            .find(|d| d.date > 0 && d.date < latest_date)
    } else if daily_candles.len() >= 2 {
        daily_candles.get(daily_candles.len() - 2)
    } else {
        None
    };
    let break_tol = atr_unit * 0.08;
    let breakout = prior_daily
        .map(|d| close > d.high + break_tol)
        .unwrap_or(close > prior_high + break_tol);
    let breakdown = prior_daily
        .map(|d| close < d.low - break_tol)
        .unwrap_or(close < prior_low - break_tol);

    let (structure, structure_score) = swing_structure(candles, atr_unit, ma_fast);
    let volume_available = session_candles.iter().any(|candle| candle.volume > 0.0);

    let mut score: f64 = structure_score;
    evidence.push(format!("波段结构：{}", structure));

    if let (Some(fast), Some(slow)) = (ma_fast, ma_slow) {
        let ema_dist_atr = (close - fast) / atr_unit;
        if fast > slow && ema_dist_atr > -0.25 {
            score += 14.0;
            evidence.push(format!("EMA20 高于 EMA{}，短中期均线偏多", slow_period));
        } else if fast < slow && ema_dist_atr < 0.25 {
            score -= 14.0;
            evidence.push(format!("EMA20 低于 EMA{}，短中期均线偏空", slow_period));
        }
        if ema_dist_atr.abs() > 2.3 {
            risks.push(format!(
                "价格偏离 EMA20 达 {:.1} ATR，短线存在均值回归/回调风险",
                ema_dist_atr.abs()
            ));
        }
    }
    if let (Some(vwap_val), Some(distance)) = (vwap, vwap_distance_pct) {
        let vwap_atr = (close - vwap_val) / atr_unit;
        if vwap_atr > 0.35 {
            score += 12.0;
            evidence.push(format!("价格位于日内 VWAP 上方 {:.2}%", distance));
        } else if vwap_atr < -0.35 {
            score -= 12.0;
            evidence.push(format!("价格位于日内 VWAP 下方 {:.2}%", distance.abs()));
        }
        if vwap_atr.abs() > 2.2 {
            risks.push("价格偏离日内 VWAP 超过 2.2 ATR，追单性价比下降".to_string());
        }
    }
    if !volume_available {
        evidence.push("成交量数据不可用或为 0，评分仅使用价格结构".to_string());
    }
    if breakout {
        score += 14.0;
        if prior_daily.is_some() {
            evidence.push("当前收盘价已站上昨日最高价（PDH）".to_string());
        } else {
            evidence.push("当前收盘价有效突破近期结构高点".to_string());
        }
    }
    if breakdown {
        score -= 14.0;
        if prior_daily.is_some() {
            risks.push("当前收盘价跌破昨日最低价（PDL）".to_string());
        } else {
            risks.push("当前收盘价有效跌破近期结构低点".to_string());
        }
    }
    if let Some(ratio) = volume_ratio {
        if ratio >= 1.75 && score > 0.0 {
            score += 10.0;
            evidence.push(format!(
                "最近量能约为前段均量 {:.2} 倍，放量配合上攻",
                ratio
            ));
        } else if ratio >= 1.75 && score < 0.0 {
            score -= 8.0;
            risks.push(format!("下跌过程量能放大至 {:.2} 倍", ratio));
        } else if ratio < 0.65 && (breakout || breakdown) {
            risks.push("突破阶段量能明显收缩，确认度不足".to_string());
        }
    }
    if let Some(rsi_value) = rsi14 {
        if rsi_value > 76.0 {
            risks.push(format!("RSI14 {:.1}，短线存在过热衰竭风险", rsi_value));
        } else if rsi_value < 26.0 {
            evidence.push(format!("RSI14 {:.1}，短线已进入超卖区域", rsi_value));
        }
    }
    if let (Some(recent_atr), Some(base_atr)) =
        (wilder_atr(&candles[bars.saturating_sub(8)..], 5), atr_abs)
    {
        if base_atr > 0.0 && recent_atr > base_atr * 1.65 {
            if let Some(pct) = atr_pct {
                risks.push(format!(
                    "近期波动扩张（ATR 约 {:.2}%），止损需按波动率放宽",
                    pct
                ));
            }
        }
    }

    // Daily multi-timeframe alignment gate when daily candles are supplied
    let mut daily_conflict = false;
    if daily_candles.len() >= 25 {
        if let Some(daily_ema20) = exponential_moving_average(daily_candles, 20) {
            let daily_atr = wilder_atr(daily_candles, 14)
                .unwrap_or(close * 0.01)
                .max(1e-6);
            let (_, daily_struct_score) =
                swing_structure(daily_candles, daily_atr, Some(daily_ema20));
            let daily_bias = daily_struct_score + if close > daily_ema20 { 12.0 } else { -12.0 };
            if daily_bias >= 18.0 && score <= -15.0 {
                daily_conflict = true;
                score = score * 0.55 + daily_bias * 0.25;
                risks.insert(0, "日线仍处多头波段，分钟级回落属高周期内回调".to_string());
            } else if daily_bias <= -18.0 && score >= 15.0 {
                daily_conflict = true;
                score = score * 0.55 + daily_bias * 0.25;
                risks.insert(0, "日线处于空头压制，分钟级走强属逆大周期反弹".to_string());
            } else if daily_bias.signum() == score.signum()
                && daily_bias.abs() >= 18.0
                && score.abs() >= 15.0
            {
                score = (score * 1.12).clamp(-90.0, 90.0);
                evidence.insert(0, "分钟结构与日线大周期方向一致".to_string());
            }
        }
    }

    score = score.clamp(-90.0, 90.0);

    let state = if score >= 30.0 {
        "偏多趋势".to_string()
    } else if score <= -30.0 {
        "偏空趋势".to_string()
    } else if score.abs() < 12.0 {
        "震荡".to_string()
    } else if score > 0.0 {
        "震荡偏强".to_string()
    } else {
        "震荡偏弱".to_string()
    };
    let confidence = if daily_conflict {
        "低"
    } else if bars >= 70 && score.abs() >= 32.0 {
        "高"
    } else if bars >= 35 {
        "中"
    } else {
        "低"
    }
    .to_string();

    IntradayAnalysis {
        state,
        score: round2(score),
        confidence,
        close: Some(round_price(close)),
        vwap: vwap.map(round_price),
        vwap_distance_pct: vwap_distance_pct.map(round2),
        ma_fast: ma_fast.map(round_price),
        ma_slow: ma_slow.map(round_price),
        volume_ratio: volume_ratio.map(round2),
        rsi14: rsi14.map(round2),
        atr_pct: atr_pct.map(round2),
        breakout,
        breakdown,
        structure,
        evidence,
        risks,
    }
}

pub fn analyze_capital(
    flow_value: Option<&Value>,
    distribution_value: Option<&Value>,
    ticker_value: Option<&Value>,
    errors: Vec<String>,
) -> CapitalAnalysis {
    let mut evidence = Vec::new();
    let mut risks = Vec::new();
    let mut available = false;
    let mut latest_total_net_inflow = None;
    let mut super_large_net_inflow = None;
    let mut large_net_inflow = None;
    let mut medium_net_inflow = None;
    let mut small_net_inflow = None;
    let mut super_large_inflow = None;
    let mut super_large_outflow = None;
    let mut large_inflow = None;
    let mut large_outflow = None;
    let mut medium_inflow = None;
    let mut medium_outflow = None;
    let mut small_inflow = None;
    let mut small_outflow = None;
    let mut main_net_change_15m = None;

    if let Some(value) = flow_value {
        if let Some(flows) = value.pointer("/data/flow_list").and_then(|x| x.as_array()) {
            let points = flows
                .iter()
                .map(|item| CapitalPoint {
                    total: json_f64(item, "in_flow").unwrap_or(0.0),
                    super_large: json_f64(item, "super_in_flow").unwrap_or(0.0),
                    large: json_f64(item, "big_in_flow").unwrap_or(0.0),
                    medium: json_f64(item, "mid_in_flow").unwrap_or(0.0),
                    small: json_f64(item, "sml_in_flow").unwrap_or(0.0),
                })
                .collect::<Vec<_>>();
            if !points.is_empty() {
                available = true;
                latest_total_net_inflow = Some(points.iter().map(|x| x.total).sum::<f64>());
                super_large_net_inflow = Some(points.iter().map(|x| x.super_large).sum::<f64>());
                large_net_inflow = Some(points.iter().map(|x| x.large).sum::<f64>());
                medium_net_inflow = Some(points.iter().map(|x| x.medium).sum::<f64>());
                small_net_inflow = Some(points.iter().map(|x| x.small).sum::<f64>());
                main_net_change_15m = interval_main_flow_change(&points);
            }
        }
    }

    if let Some(value) = distribution_value {
        if let Some(data) = value.get("data") {
            available = true;
            super_large_inflow = json_f64(data, "capital_in_super");
            super_large_outflow = json_f64(data, "capital_out_super");
            large_inflow = json_f64(data, "capital_in_big");
            large_outflow = json_f64(data, "capital_out_big");
            medium_inflow = json_f64(data, "capital_in_mid");
            medium_outflow = json_f64(data, "capital_out_mid");
            small_inflow = json_f64(data, "capital_in_small");
            small_outflow = json_f64(data, "capital_out_small");
            let dist_super = net_field(data, "capital_in_super", "capital_out_super");
            let dist_large = net_field(data, "capital_in_big", "capital_out_big");
            let dist_medium = net_field(data, "capital_in_mid", "capital_out_mid");
            let dist_small = net_field(data, "capital_in_small", "capital_out_small");
            if let (Some(super_large), Some(large), Some(medium), Some(small)) =
                (dist_super, dist_large, dist_medium, dist_small)
            {
                latest_total_net_inflow = Some(super_large + large + medium + small);
            }
            super_large_net_inflow = dist_super.or(super_large_net_inflow);
            large_net_inflow = dist_large.or(large_net_inflow);
            medium_net_inflow = dist_medium.or(medium_net_inflow);
            small_net_inflow = dist_small.or(small_net_inflow);
        }
    }

    let latest_main_net_inflow = match (super_large_net_inflow, large_net_inflow) {
        (Some(a), Some(b)) => Some(a + b),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    if flow_value.is_some() {
        evidence.push("日内分钟资金流按分钟净额累计，并优先采用资金分布快照校准".to_string());
    }

    let mut active_buy_amount = None;
    let mut active_sell_amount = None;
    let mut active_net_amount = None;
    let mut active_buy_ratio = None;
    if let Some(value) = ticker_value {
        if let Some(tickers) = value
            .pointer("/data/ticker_list")
            .and_then(|x| x.as_array())
        {
            let mut buy = 0.0;
            let mut sell = 0.0;
            for ticker in tickers {
                let turnover = json_f64(ticker, "turnover").unwrap_or_else(|| {
                    json_f64(ticker, "price").unwrap_or(0.0)
                        * json_f64(ticker, "volume").unwrap_or(0.0)
                });
                let direction = json_string(ticker, "ticker_direction")
                    .or_else(|| json_string(ticker, "direction"))
                    .unwrap_or_default();
                match direction.as_str() {
                    "BUY" => buy += turnover,
                    "SELL" => sell += turnover,
                    _ => {}
                }
            }
            if buy + sell > 0.0 {
                available = true;
                active_buy_amount = Some(round2(buy));
                active_sell_amount = Some(round2(sell));
                active_net_amount = Some(round2(buy - sell));
                active_buy_ratio = Some(round2(buy / (buy + sell) * 100.0));
            }
        }
    }

    let mut score: f64 = 0.0;
    if let Some(main) = latest_main_net_inflow {
        if main > 0.0 {
            score += 24.0;
            evidence.push("超大单与大单合计为净流入".to_string());
        } else if main < 0.0 {
            score -= 24.0;
            risks.push("超大单与大单合计为净流出".to_string());
        }
    }
    if let Some(delta) = main_net_change_15m {
        if delta > 0.0 {
            score += 14.0;
            evidence.push("最近约 15 分钟主力净流入为正".to_string());
        } else if delta < 0.0 {
            score -= 14.0;
            risks.push("最近约 15 分钟主力净流入为负".to_string());
        }
    }
    if let (Some(main), Some(small)) = (latest_main_net_inflow, small_net_inflow) {
        if main < 0.0 && small > 0.0 {
            score -= 12.0;
            risks.push("大单流出而小单流入，存在大资金向小资金派发风险".to_string());
        } else if main > 0.0 && small < 0.0 {
            score += 10.0;
            evidence.push("大单流入而小单流出，筹码有集中迹象".to_string());
        }
    }
    if let Some(ratio) = active_buy_ratio {
        if ratio >= 58.0 {
            score += 18.0;
            evidence.push(format!("最近逐笔主动买入占比 {:.1}%", ratio));
        } else if ratio <= 42.0 {
            score -= 18.0;
            risks.push(format!("最近逐笔主动买入占比仅 {:.1}%", ratio));
        }
    }

    if !available {
        evidence.push("资金流或逐笔数据暂不可用".to_string());
    }
    if !errors.is_empty() {
        risks.push("部分资金数据接口不可用，结论完整性下降".to_string());
    }

    let state = if !available {
        "数据不足"
    } else if score >= 25.0 {
        "资金确认偏多"
    } else if score <= -25.0 {
        "资金确认偏空"
    } else {
        "资金中性 / 分歧"
    }
    .to_string();

    CapitalAnalysis {
        available,
        state,
        score: round2(score),
        latest_total_net_inflow: latest_total_net_inflow.map(round2),
        latest_main_net_inflow: latest_main_net_inflow.map(round2),
        super_large_net_inflow: super_large_net_inflow.map(round2),
        large_net_inflow: large_net_inflow.map(round2),
        medium_net_inflow: medium_net_inflow.map(round2),
        small_net_inflow: small_net_inflow.map(round2),
        super_large_inflow: super_large_inflow.map(round2),
        super_large_outflow: super_large_outflow.map(round2),
        large_inflow: large_inflow.map(round2),
        large_outflow: large_outflow.map(round2),
        medium_inflow: medium_inflow.map(round2),
        medium_outflow: medium_outflow.map(round2),
        small_inflow: small_inflow.map(round2),
        small_outflow: small_outflow.map(round2),
        main_net_change_15m: main_net_change_15m.map(round2),
        active_buy_amount,
        active_sell_amount,
        active_net_amount,
        active_buy_ratio,
        evidence,
        risks,
        errors,
    }
}

pub fn combine_overall(
    monthly_score: f64,
    quant_score: f64,
    intraday_score: f64,
    capital_score: f64,
    include_capital: bool,
) -> (String, f64, Vec<String>) {
    let (monthly_weight, quant_weight, intraday_weight, capital_weight) = if include_capital {
        (0.2, 0.3, 0.3, 0.2)
    } else {
        (0.25, 0.375, 0.375, 0.0)
    };
    let score = round2(
        monthly_score * monthly_weight
            + quant_score * quant_weight
            + intraday_score * intraday_weight
            + capital_score * capital_weight,
    );
    let state = if score >= 30.0 {
        "多周期共振偏多"
    } else if score >= 12.0 {
        "谨慎偏多"
    } else if score <= -30.0 {
        "多周期共振偏空"
    } else if score <= -12.0 {
        "谨慎偏空"
    } else {
        "震荡 / 分歧"
    }
    .to_string();
    let mut summary = vec![
        format!("月线结构贡献 {:.1} 分", monthly_score * monthly_weight),
        format!("日线量化贡献 {:.1} 分", quant_score * quant_weight),
        format!(
            "5分钟基准趋势贡献 {:.1} 分",
            intraday_score * intraday_weight
        ),
    ];
    if include_capital {
        summary.push(format!(
            "资金确认贡献 {:.1} 分",
            capital_score * capital_weight
        ));
    } else {
        summary.push("资金数据不适用，权重已分配给价格行为".to_string());
    }
    (state, score, summary)
}

fn interval_main_flow_change(points: &[CapitalPoint]) -> Option<f64> {
    if points.is_empty() {
        return None;
    }
    let start = points.len().saturating_sub(15);
    Some(
        points[start..]
            .iter()
            .map(|x| x.super_large + x.large)
            .sum::<f64>(),
    )
}

#[derive(Clone, Copy)]
struct CapitalPoint {
    total: f64,
    super_large: f64,
    large: f64,
    medium: f64,
    small: f64,
}

fn net_field(data: &Value, in_key: &str, out_key: &str) -> Option<f64> {
    Some(json_f64(data, in_key)? - json_f64(data, out_key)?)
}

fn monthly_returns(candles: &[Candle]) -> Vec<f64> {
    candles
        .iter()
        .map(|candle| {
            if let Some(rate) = candle
                .change_rate
                .filter(|x| x.is_finite() && x.abs() > 0.0001)
            {
                rate
            } else if let Some(last_close) = candle.last_close.filter(|x| *x > 0.0) {
                (candle.close / last_close - 1.0) * 100.0
            } else if candle.open > 0.0 {
                (candle.close / candle.open - 1.0) * 100.0
            } else {
                0.0
            }
        })
        .collect()
}

fn moving_average(candles: &[Candle], period: usize) -> Option<f64> {
    if candles.len() < period || period == 0 {
        return None;
    }
    Some(
        candles[candles.len() - period..]
            .iter()
            .map(|x| x.close)
            .sum::<f64>()
            / period as f64,
    )
}

fn stddev(values: &[f64]) -> f64 {
    if values.len() < 2 {
        return 0.0;
    }
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    let variance =
        values.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (values.len() - 1) as f64;
    variance.sqrt()
}

fn max_drawdown(closes: &[f64]) -> f64 {
    let mut peak = f64::NEG_INFINITY;
    let mut worst: f64 = 0.0;
    for close in closes {
        peak = peak.max(*close);
        if peak > 0.0 {
            worst = worst.min((close / peak - 1.0) * 100.0);
        }
    }
    worst
}

fn volume_weighted_average_price(candles: &[Candle]) -> Option<f64> {
    let mut numerator = 0.0;
    let mut denominator = 0.0;
    for candle in candles {
        let typical = (candle.high + candle.low + candle.close) / 3.0;
        numerator += typical * candle.volume;
        denominator += candle.volume;
    }
    (denominator > 0.0).then(|| numerator / denominator)
}

fn recent_volume_ratio(candles: &[Candle], recent: usize, baseline: usize) -> Option<f64> {
    if candles.len() < recent + baseline {
        return None;
    }
    let end = candles.len();
    let recent_avg = candles[end - recent..]
        .iter()
        .map(|x| x.volume)
        .sum::<f64>()
        / recent as f64;
    let baseline_avg = candles[end - recent - baseline..end - recent]
        .iter()
        .map(|x| x.volume)
        .sum::<f64>()
        / baseline as f64;
    (baseline_avg > 0.0).then(|| recent_avg / baseline_avg)
}

fn exponential_moving_average(candles: &[Candle], period: usize) -> Option<f64> {
    if candles.len() < period.min(12) || period == 0 || candles.is_empty() {
        return None;
    }
    let alpha = 2.0 / (period as f64 + 1.0);
    let seed_len = period.min(candles.len());
    let mut ema = candles[..seed_len].iter().map(|x| x.close).sum::<f64>() / seed_len as f64;
    for candle in &candles[seed_len..] {
        ema = ema * (1.0 - alpha) + candle.close * alpha;
    }
    Some(ema)
}

fn rsi(candles: &[Candle], period: usize) -> Option<f64> {
    if candles.len() <= period || period == 0 {
        return None;
    }
    let mut avg_gain = 0.0;
    let mut avg_loss = 0.0;
    for index in 1..=period {
        let change = candles[index].close - candles[index - 1].close;
        if change > 0.0 {
            avg_gain += change;
        } else {
            avg_loss -= change;
        }
    }
    avg_gain /= period as f64;
    avg_loss /= period as f64;
    for index in (period + 1)..candles.len() {
        let change = candles[index].close - candles[index - 1].close;
        let gain = change.max(0.0);
        let loss = (-change).max(0.0);
        avg_gain = (avg_gain * (period as f64 - 1.0) + gain) / period as f64;
        avg_loss = (avg_loss * (period as f64 - 1.0) + loss) / period as f64;
    }
    if avg_loss == 0.0 {
        return Some(100.0);
    }
    let rs = avg_gain / avg_loss;
    Some(100.0 - 100.0 / (1.0 + rs))
}

fn wilder_atr(candles: &[Candle], period: usize) -> Option<f64> {
    if candles.len() < 2 || period == 0 {
        return None;
    }
    let mut trs = Vec::with_capacity(candles.len());
    trs.push((candles[0].high - candles[0].low).max(0.0));
    for index in 1..candles.len() {
        let current = &candles[index];
        let prev_close = candles[index - 1].close;
        let tr = (current.high - current.low)
            .max((current.high - prev_close).abs())
            .max((current.low - prev_close).abs());
        trs.push(tr);
    }
    let seed_len = period.min(trs.len());
    let mut atr = trs[..seed_len].iter().sum::<f64>() / seed_len as f64;
    for tr in &trs[seed_len..] {
        atr = (atr * (period as f64 - 1.0) + tr) / period as f64;
    }
    Some(atr)
}

#[derive(Clone, Copy)]
struct SwingPivot {
    price: f64,
    is_high: bool,
}

fn swing_structure(candles: &[Candle], atr: f64, ema20: Option<f64>) -> (String, f64) {
    let len = candles.len();
    if len < 12 {
        return ("未知".to_string(), 0.0);
    }
    let window = &candles[len.saturating_sub(140)..];
    let threshold = (atr * 1.85).max(1e-6);
    let mut swings: Vec<SwingPivot> = Vec::new();
    let mut dir: Option<bool> = None; // Some(true) = up, Some(false) = down
    let mut hi_idx = 0usize;
    let mut hi_price = window[0].high;
    let mut lo_idx = 0usize;
    let mut lo_price = window[0].low;

    for (idx, c) in window.iter().enumerate().skip(1) {
        match dir {
            None => {
                if c.high > hi_price {
                    hi_price = c.high;
                    hi_idx = idx;
                }
                if c.low < lo_price {
                    lo_price = c.low;
                    lo_idx = idx;
                }
                if hi_price - lo_price >= threshold && hi_idx != lo_idx {
                    if hi_idx > lo_idx {
                        swings.push(SwingPivot {
                            price: lo_price,
                            is_high: false,
                        });
                        dir = Some(true);
                    } else {
                        swings.push(SwingPivot {
                            price: hi_price,
                            is_high: true,
                        });
                        dir = Some(false);
                    }
                }
            }
            Some(true) => {
                if c.high >= hi_price {
                    hi_price = c.high;
                    hi_idx = idx;
                } else if hi_price - c.low >= threshold && idx.saturating_sub(hi_idx) >= 2 {
                    swings.push(SwingPivot {
                        price: hi_price,
                        is_high: true,
                    });
                    dir = Some(false);
                    lo_idx = idx;
                    lo_price = c.low;
                }
            }
            Some(false) => {
                if c.low <= lo_price {
                    lo_price = c.low;
                    lo_idx = idx;
                } else if c.high - lo_price >= threshold && idx.saturating_sub(lo_idx) >= 2 {
                    swings.push(SwingPivot {
                        price: lo_price,
                        is_high: false,
                    });
                    dir = Some(true);
                    hi_idx = idx;
                    hi_price = c.high;
                }
            }
        }
    }

    if let Some(last) = swings.last().copied() {
        if !last.is_high && hi_price - last.price >= atr * 1.6 {
            swings.push(SwingPivot {
                price: hi_price,
                is_high: true,
            });
        } else if last.is_high && last.price - lo_price >= atr * 1.6 {
            swings.push(SwingPivot {
                price: lo_price,
                is_high: false,
            });
        }
    }

    let highs: Vec<f64> = swings
        .iter()
        .filter(|s| s.is_high)
        .map(|s| s.price)
        .collect();
    let lows: Vec<f64> = swings
        .iter()
        .filter(|s| !s.is_high)
        .map(|s| s.price)
        .collect();
    let latest_close = window.last().map(|c| c.close).unwrap_or(0.0);
    let tol = atr * 0.15;

    if highs.len() >= 2 && lows.len() >= 2 {
        let hh = highs[highs.len() - 1] > highs[highs.len() - 2] + tol;
        let lh = highs[highs.len() - 1] < highs[highs.len() - 2] - tol;
        let hl = lows[lows.len() - 1] > lows[lows.len() - 2] + tol;
        let ll = lows[lows.len() - 1] < lows[lows.len() - 2] - tol;
        let broke_hl = latest_close < lows[lows.len() - 1] - tol;
        let broke_lh = latest_close > highs[highs.len() - 1] + tol;

        if (hh && hl && !broke_hl) || (hl && broke_lh) {
            let last_h = highs[highs.len() - 1];
            let last_l = lows[lows.len() - 1];
            let span = last_h - last_l;
            let retrace = if span > tol && !broke_lh {
                (last_h - latest_close) / span
            } else {
                0.0
            };
            let below_ema = ema20.is_some_and(|e| latest_close < e);
            if retrace >= 0.5 && below_ema {
                return ("多头深回撤/转弱".to_string(), 0.0);
            }
            if retrace >= 0.382 && below_ema {
                return ("多头波段回撤".to_string(), 6.0);
            }
            return ("上升结构".to_string(), 22.0);
        }
        if (lh && ll && !broke_lh) || (lh && broke_hl) {
            let last_h = highs[highs.len() - 1];
            let last_l = lows[lows.len() - 1];
            let span = last_h - last_l;
            let rebound = if span > tol && !broke_hl {
                (latest_close - last_l) / span
            } else {
                0.0
            };
            let above_ema = ema20.is_some_and(|e| latest_close > e);
            if rebound >= 0.5 && above_ema {
                return ("空头深反弹/转强".to_string(), 0.0);
            }
            if rebound >= 0.382 && above_ema {
                return ("空头波段反弹".to_string(), -6.0);
            }
            return ("下降结构".to_string(), -22.0);
        }
        if hh && hl && broke_hl {
            return ("多头结构转弱".to_string(), -12.0);
        }
        if lh && ll && broke_lh {
            return ("空头结构反转".to_string(), 12.0);
        }
        if lh && hl {
            return ("收敛结构".to_string(), 0.0);
        }
    }

    // Fallback directional efficiency for smooth persistent trends without 2*ATR pullbacks
    let eff_slice = &window[window.len().saturating_sub(40)..];
    let net = eff_slice.last().map(|c| c.close).unwrap_or(0.0) - eff_slice[0].close;
    let path: f64 = eff_slice
        .windows(2)
        .map(|pair| (pair[1].close - pair[0].close).abs())
        .sum();
    let efficiency = if path > 0.0 { net.abs() / path } else { 0.0 };
    if net.abs() >= atr * 2.2 && efficiency >= 0.30 {
        if net > 0.0 {
            return ("上升结构".to_string(), 20.0);
        } else {
            return ("下降结构".to_string(), -20.0);
        }
    }

    ("震荡结构".to_string(), 0.0)
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn round_price(value: f64) -> f64 {
    (value * 1_000_000_000.0).round() / 1_000_000_000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candle(close: f64, index: i64) -> Candle {
        Candle {
            time_key: index,
            date: 0,
            open: close - 0.1,
            high: close + 0.2,
            low: close - 0.3,
            close,
            volume: 1000.0 + index as f64,
            turnover: 100000.0,
            last_close: Some(close - 0.1),
            change_rate: Some(1.0),
            name: None,
        }
    }

    #[test]
    fn monthly_analysis_handles_uptrend() {
        let candles = (1..=18)
            .map(|i| candle(1.0 + i as f64 * 0.02, i))
            .collect::<Vec<_>>();
        let result = analyze_monthly(&candles);
        assert_eq!(result.bars, 18);
        assert!(result.score > 0.0);
        assert!(result.ma6.is_some());
    }

    #[test]
    fn intraday_analysis_handles_enough_data() {
        let candles = (1..=60)
            .map(|i| candle(1.0 + i as f64 * 0.001, i))
            .collect::<Vec<_>>();
        let result = analyze_intraday(&candles);
        assert!(result.vwap.is_some());
        assert!(result.score >= 0.0);
    }

    #[test]
    fn intraday_analysis_notes_when_volume_is_unavailable() {
        let candles = (1..=60)
            .map(|i| {
                let mut item = candle(3600.0 + i as f64 * 0.4, i);
                item.volume = 0.0;
                item
            })
            .collect::<Vec<_>>();
        let result = analyze_intraday(&candles);
        assert!(result.vwap.is_none());
        assert!(result.volume_ratio.is_none());
        assert!(result
            .evidence
            .iter()
            .any(|item| item.contains("成交量数据不可用")));
    }

    #[test]
    fn period_analysis_can_exclude_intraday_vwap() {
        let candles = (1..=60)
            .map(|i| {
                let mut item = candle(1.0 + i as f64 * 0.001, i);
                item.date = 20260101 + i;
                item
            })
            .collect::<Vec<_>>();
        let result = analyze_period_candles(&candles, false);
        assert!(result.vwap.is_none());
        assert!(result.vwap_distance_pct.is_none());
        assert!(result.ma_fast.is_some());
        assert!(result.rsi14.is_some());
    }

    #[test]
    fn intraday_analysis_flags_counter_daily_downtrend_bounce() {
        let daily_candles = (1..=45)
            .map(|i| {
                let mut item = candle(2.0 - i as f64 * 0.02, i);
                item.date = 20260100 + i;
                item.high = item.close + 0.015;
                item.low = item.close - 0.015;
                item
            })
            .collect::<Vec<_>>();
        let minute_candles = (1..=60)
            .map(|i| {
                let mut item = candle(1.05 + i as f64 * 0.002, i);
                item.date = 20260201;
                item.high = item.close + 0.004;
                item.low = item.close - 0.004;
                item
            })
            .collect::<Vec<_>>();
        let standalone = analyze_intraday(&minute_candles);
        let with_daily = analyze_intraday_with_daily(&minute_candles, &daily_candles);
        assert!(with_daily.score < standalone.score);
        assert_eq!(with_daily.confidence, "低");
        assert!(with_daily
            .risks
            .iter()
            .any(|item| item.contains("日线处于空头压制")));
    }

    #[test]
    fn capital_analysis_sums_minute_flow_and_prefers_distribution_snapshot() {
        let flow_points = (0..20)
            .map(|index| {
                serde_json::json!({
                    "capital_flow_item_time": 1_700_000_000_000i64 + index * 60_000,
                    "in_flow": 140.0,
                    "super_in_flow": 100.0,
                    "big_in_flow": 50.0,
                    "mid_in_flow": 10.0,
                    "sml_in_flow": -20.0
                })
            })
            .collect::<Vec<_>>();
        let flow = serde_json::json!({"data": {"flow_list": flow_points}});
        let distribution = serde_json::json!({
            "data": {
                "capital_in_super": 2500.0,
                "capital_out_super": 500.0,
                "capital_in_big": 1500.0,
                "capital_out_big": 500.0,
                "capital_in_mid": 700.0,
                "capital_out_mid": 500.0,
                "capital_in_small": 100.0,
                "capital_out_small": 500.0
            }
        });
        let result = analyze_capital(Some(&flow), Some(&distribution), None, Vec::new());
        assert_eq!(result.latest_total_net_inflow, Some(2800.0));
        assert_eq!(result.latest_main_net_inflow, Some(3000.0));
        assert_eq!(result.main_net_change_15m, Some(2250.0));
        assert_eq!(result.super_large_inflow, Some(2500.0));
        assert_eq!(result.super_large_outflow, Some(500.0));
        assert_eq!(result.large_inflow, Some(1500.0));
        assert_eq!(result.large_outflow, Some(500.0));
        assert_eq!(result.medium_inflow, Some(700.0));
        assert_eq!(result.medium_outflow, Some(500.0));
        assert_eq!(result.small_inflow, Some(100.0));
        assert_eq!(result.small_outflow, Some(500.0));
    }
}
