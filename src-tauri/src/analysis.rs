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
    analyze_period_candles(candles, true)
}

pub fn analyze_period_candles(candles: &[Candle], use_session_vwap: bool) -> IntradayAnalysis {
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
    let ma_fast = moving_average(candles, 9);
    let ma_slow = moving_average(candles, 21);
    let volume_ratio = recent_volume_ratio(candles, 5, 20);
    let rsi14 = rsi(candles, 14);
    let atr_pct = atr_percent(candles, 14);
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
    let breakout = close > prior_high;
    let breakdown = close < prior_low;
    let structure = minute_structure(candles);
    let volume_available = session_candles.iter().any(|candle| candle.volume > 0.0);

    let mut score: f64 = 0.0;
    if let (Some(fast), Some(slow)) = (ma_fast, ma_slow) {
        if fast > slow {
            score += 18.0;
            evidence.push("9 周期均线高于 21 周期均线".to_string());
        } else {
            score -= 18.0;
            evidence.push("9 周期均线低于 21 周期均线".to_string());
        }
    }
    if let Some(distance) = vwap_distance_pct {
        if distance > 0.15 {
            score += 15.0;
            evidence.push(format!("价格位于 VWAP 上方 {:.2}%", distance));
        } else if distance < -0.15 {
            score -= 15.0;
            evidence.push(format!("价格位于 VWAP 下方 {:.2}%", distance.abs()));
        }
        if distance.abs() > 1.5 {
            risks.push("价格偏离 VWAP 较大，短线均值回归风险上升".to_string());
        }
    }
    if structure == "上升结构" {
        score += 20.0;
        evidence.push("高点和低点同步抬升".to_string());
    } else if structure == "下降结构" {
        score -= 20.0;
        evidence.push("高点和低点同步下移".to_string());
    }
    if !volume_available {
        evidence.push("成交量数据不可用或为 0，评分仅使用价格结构".to_string());
    }
    if breakout {
        score += 14.0;
        evidence.push("当前收盘价突破近 20 根 K 线高点".to_string());
    }
    if breakdown {
        score -= 14.0;
        risks.push("当前收盘价跌破近 20 根 K 线低点".to_string());
    }
    if let Some(ratio) = volume_ratio {
        if ratio >= 1.8 && score > 0.0 {
            score += 12.0;
            evidence.push(format!(
                "最近量能约为前段均量 {:.2} 倍，放量配合上攻",
                ratio
            ));
        } else if ratio >= 1.8 && score < 0.0 {
            score -= 8.0;
            risks.push(format!("下跌过程量能放大至 {:.2} 倍", ratio));
        } else if ratio < 0.65 {
            risks.push("量能明显收缩，突破或趋势延续的确认度不足".to_string());
        }
    }
    if let Some(rsi_value) = rsi14 {
        if rsi_value > 76.0 {
            risks.push(format!("RSI14 {:.1}，短线存在过热衰竭风险", rsi_value));
        } else if rsi_value < 28.0 {
            evidence.push(format!("RSI14 {:.1}，短线已进入超卖区域", rsi_value));
        }
    }
    if let Some(atr) = atr_pct {
        if atr > 2.0 {
            risks.push(format!("ATR 波动约 {:.2}%，当前周期波动较高", atr));
        }
    }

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
    let confidence = if bars >= 80 && score.abs() >= 35.0 {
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

fn rsi(candles: &[Candle], period: usize) -> Option<f64> {
    if candles.len() <= period {
        return None;
    }
    let mut gains = 0.0;
    let mut losses = 0.0;
    let start = candles.len() - period;
    for index in start..candles.len() {
        let change = candles[index].close - candles[index - 1].close;
        if change > 0.0 {
            gains += change;
        } else {
            losses -= change;
        }
    }
    if losses == 0.0 {
        return Some(100.0);
    }
    let rs = gains / losses;
    Some(100.0 - 100.0 / (1.0 + rs))
}

fn atr_percent(candles: &[Candle], period: usize) -> Option<f64> {
    if candles.len() <= period {
        return None;
    }
    let mut total = 0.0;
    let start = candles.len() - period;
    for index in start..candles.len() {
        let current = &candles[index];
        let previous_close = candles[index - 1].close;
        let tr = (current.high - current.low)
            .max((current.high - previous_close).abs())
            .max((current.low - previous_close).abs());
        total += tr;
    }
    let close = candles.last()?.close;
    (close > 0.0).then(|| total / period as f64 / close * 100.0)
}

fn minute_structure(candles: &[Candle]) -> String {
    let window = candles.len().min(40);
    if window < 12 {
        return "未知".to_string();
    }
    let recent = &candles[candles.len() - window..];
    let half = window / 2;
    let first = &recent[..half];
    let second = &recent[half..];
    let first_high = first
        .iter()
        .map(|x| x.high)
        .fold(f64::NEG_INFINITY, f64::max);
    let second_high = second
        .iter()
        .map(|x| x.high)
        .fold(f64::NEG_INFINITY, f64::max);
    let first_low = first.iter().map(|x| x.low).fold(f64::INFINITY, f64::min);
    let second_low = second.iter().map(|x| x.low).fold(f64::INFINITY, f64::min);
    if second_high > first_high && second_low > first_low {
        "上升结构".to_string()
    } else if second_high < first_high && second_low < first_low {
        "下降结构".to_string()
    } else {
        "震荡结构".to_string()
    }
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
    }
}
