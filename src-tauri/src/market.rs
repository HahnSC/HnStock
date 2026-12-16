use chrono::{DateTime, Datelike, Duration, Timelike};
use chrono_tz::America::New_York;

pub fn market_prefix(symbol: &str) -> &str {
    symbol.split('.').next().unwrap_or("")
}

pub fn is_forex_symbol(symbol: &str) -> bool {
    market_prefix(symbol) == "FX"
}

pub fn is_precious_metal_forex_symbol(symbol: &str) -> bool {
    if !is_forex_symbol(symbol) {
        return false;
    }
    let code = symbol.split('.').nth(1).unwrap_or("");
    let base = code.get(0..3).unwrap_or("");
    let quote = code.get(3..6).unwrap_or("");
    ["XAU", "XAG", "XPT", "XPD"].contains(&base) || ["XAU", "XAG", "XPT", "XPD"].contains(&quote)
}

pub fn price_digits(symbol: &str) -> usize {
    if !is_forex_symbol(symbol) {
        return 3;
    }
    let code = symbol.split('.').nth(1).unwrap_or("");
    let base = code.get(0..3).unwrap_or("");
    let quote = code.get(3..6).unwrap_or("");
    if ["XAU", "XAG", "XPT", "XPD"].contains(&quote) {
        return 8;
    }
    if ["XAU", "XAG", "XPT", "XPD"].contains(&base) {
        return 3;
    }
    if code.contains("JPY") {
        return 3;
    }
    if code.contains("CNH") || code.contains("CNY") {
        return 6;
    }
    5
}

fn forex_session_open_hour(symbol: &str) -> u32 {
    if is_precious_metal_forex_symbol(symbol) {
        18
    } else {
        17
    }
}

pub fn supports_order_book(symbol: &str) -> bool {
    !matches!(market_prefix(symbol), "FX" | "GI")
}

pub fn supports_ticker(symbol: &str) -> bool {
    !matches!(market_prefix(symbol), "FX" | "GI")
}

pub fn kline_push_adjust(symbol: &str) -> &'static str {
    if matches!(market_prefix(symbol), "FX" | "CC" | "GI") {
        "none"
    } else {
        "forward_exclude_dividend"
    }
}

pub fn rest_autype(symbol: &str) -> &'static str {
    if matches!(market_prefix(symbol), "FX" | "CC" | "GI") {
        "0"
    } else {
        "1"
    }
}

pub fn trading_date_key(symbol: &str, time_ms: i64) -> i64 {
    if is_forex_symbol(symbol) {
        return forex_trading_date_key(symbol, time_ms);
    }
    let market = market_prefix(symbol);
    let offset_hours = match market {
        "SH" | "SZ" | "BJ" | "HK" | "SG" => 8,
        "JP" | "KR" => 9,
        _ => 0,
    };
    let Some(offset) = chrono::FixedOffset::east_opt(offset_hours * 3600) else {
        return 0;
    };
    let Some(utc) = DateTime::from_timestamp_millis(time_ms) else {
        return 0;
    };
    date_key(utc.with_timezone(&offset).date_naive())
}

fn forex_trading_date_key(symbol: &str, time_ms: i64) -> i64 {
    let Some(utc) = DateTime::from_timestamp_millis(time_ms) else {
        return 0;
    };
    let eastern = utc.with_timezone(&New_York);
    let mut date = eastern.date_naive();
    if eastern.hour() >= forex_session_open_hour(symbol) {
        date += Duration::days(1);
    }
    date_key(date)
}

fn date_key(date: chrono::NaiveDate) -> i64 {
    date.year() as i64 * 10_000 + date.month() as i64 * 100 + date.day() as i64
}

pub fn daily_bar_complete(symbol: &str, candle_date: i64, now_ms: i64) -> bool {
    if candle_date <= 0 {
        return true;
    }
    if is_forex_symbol(symbol) {
        let Some(utc) = DateTime::from_timestamp_millis(now_ms) else {
            return false;
        };
        let eastern = utc.with_timezone(&New_York);
        let current_trading_date = forex_trading_date_key(symbol, now_ms);
        if candle_date != current_trading_date {
            return candle_date < current_trading_date;
        }
        // FX daily bars close at 17:00 US/Eastern. Currency pairs roll into the next
        // trading date immediately at 17:00, so equality before that time always means
        // the current bar is incomplete. Spot metals have a 17:00-18:00 maintenance
        // break and only roll at 18:00, so their just-closed bar can be confirmed
        // during that maintenance hour.
        if !is_precious_metal_forex_symbol(symbol) {
            return false;
        }
        if eastern.hour() >= 18 {
            return false;
        }
        let minutes = eastern.hour() * 60 + eastern.minute();
        return minutes >= 17 * 60 + 5;
    }

    let offset = chrono::FixedOffset::east_opt(8 * 3600)
        .unwrap_or_else(|| chrono::FixedOffset::east_opt(0).unwrap());
    let Some(utc) = DateTime::from_timestamp_millis(now_ms) else {
        return false;
    };
    let market_now = utc.with_timezone(&offset);
    let market_today = date_key(market_now.date_naive());
    let minutes = market_now.hour() * 60 + market_now.minute();
    let today_is_complete = minutes >= 15 * 60 + 20;
    candle_date < market_today || (today_is_complete && candle_date == market_today)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use chrono_tz::America::New_York;

    fn eastern_ms(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> i64 {
        New_York
            .with_ymd_and_hms(year, month, day, hour, minute, 0)
            .single()
            .expect("eastern time")
            .timestamp_millis()
    }

    #[test]
    fn forex_trading_date_uses_instrument_session_open() {
        let before = eastern_ms(2026, 12, 15, 16, 55);
        let metal_after = eastern_ms(2026, 12, 15, 18, 5);
        let currency_after = eastern_ms(2026, 12, 15, 17, 5);
        assert_eq!(trading_date_key("FX.XAUUSD", before), 20261215);
        assert_eq!(trading_date_key("FX.XAUUSD", metal_after), 20261216);
        assert_eq!(trading_date_key("FX.EURUSD", before), 20261215);
        assert_eq!(trading_date_key("FX.EURUSD", currency_after), 20261216);
        assert_eq!(trading_date_key("FX.USDXAU", metal_after), 20261216);
    }

    #[test]
    fn forex_daily_bar_completion_uses_close_and_rollover() {
        let before_close = eastern_ms(2026, 12, 16, 16, 59);
        let metal_after_close = eastern_ms(2026, 12, 16, 17, 5);
        let currency_after_close = eastern_ms(2026, 12, 16, 17, 5);
        assert!(!daily_bar_complete("FX.XAUUSD", 20261216, before_close));
        assert!(daily_bar_complete("FX.XAUUSD", 20261216, metal_after_close));
        assert!(daily_bar_complete("FX.XAUUSD", 20261215, before_close));
        let metal_after_rollover = eastern_ms(2026, 12, 16, 18, 5);
        assert!(!daily_bar_complete(
            "FX.XAUUSD",
            20261217,
            metal_after_rollover
        ));
        assert!(daily_bar_complete(
            "FX.XAUUSD",
            20261216,
            metal_after_rollover
        ));
        assert!(!daily_bar_complete("FX.EURUSD", 20261216, before_close));
        assert!(daily_bar_complete(
            "FX.EURUSD",
            20261216,
            currency_after_close
        ));
        assert!(!daily_bar_complete(
            "FX.EURUSD",
            20261217,
            currency_after_close
        ));
    }

    #[test]
    fn forex_capabilities_are_limited() {
        assert!(!supports_order_book("FX.XAUUSD"));
        assert!(!supports_ticker("FX.XAUUSD"));
        assert_eq!(kline_push_adjust("FX.XAUUSD"), "none");
        assert_eq!(price_digits("FX.XAUUSD"), 3);
        assert_eq!(price_digits("FX.USDXAU"), 8);
        assert_eq!(price_digits("FX.EURUSD"), 5);
        assert_eq!(price_digits("FX.USDCNH"), 6);
        assert!(supports_order_book("SH.588170"));
        assert_eq!(kline_push_adjust("SH.588170"), "forward_exclude_dividend");
    }
}
