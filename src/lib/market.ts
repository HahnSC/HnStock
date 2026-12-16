export function marketPrefix(symbol: string): string {
  return symbol.split('.')[0] ?? '';
}

export function isForexSymbol(symbol: string): boolean {
  return marketPrefix(symbol) === 'FX';
}

export function isPreciousMetalForexSymbol(symbol: string): boolean {
  if (!isForexSymbol(symbol)) return false;
  const code = symbol.split('.')[1] ?? '';
  const base = code.slice(0, 3);
  const quote = code.slice(3, 6);
  return ['XAU', 'XAG', 'XPT', 'XPD'].includes(base) || ['XAU', 'XAG', 'XPT', 'XPD'].includes(quote);
}

export function supportsOrderBook(symbol: string): boolean {
  return !['FX', 'GI'].includes(marketPrefix(symbol));
}

export function supportsTicker(symbol: string): boolean {
  return !['FX', 'GI'].includes(marketPrefix(symbol));
}

export function supportsCapitalFlow(symbol: string): boolean {
  return !isForexSymbol(symbol);
}

export function hasUsableVolume(symbol: string): boolean {
  return !isForexSymbol(symbol);
}

export function priceDigitsForSymbol(symbol: string): number {
  if (!isForexSymbol(symbol)) return 3;
  const code = symbol.split('.')[1] ?? '';
  if (/^XAG/.test(code)) return 3;
  if (/^(XAU|XPT|XPD)/.test(code)) return 2;
  if (/(XAU|XAG|XPT|XPD)$/.test(code)) return 8;
  if (code.includes('JPY')) return 3;
  if (code.includes('CNH') || code.includes('CNY')) return 6;
  return 5;
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

const zonedFormatters = new Map<string, Intl.DateTimeFormat>();

function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = zonedFormatters.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  zonedFormatters.set(timeZone, formatter);
  return formatter;
}

function zonedParts(timeMs: number, timeZone: string): ZonedParts {
  const parts = zonedFormatter(timeZone).formatToParts(new Date(timeMs));
  const values = new Map(parts.filter((item) => item.type !== 'literal').map((item) => [item.type, item.value]));
  return {
    year: Number(values.get('year')),
    month: Number(values.get('month')),
    day: Number(values.get('day')),
    hour: Number(values.get('hour')),
    minute: Number(values.get('minute'))
  };
}

function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  let guess = desired;
  for (let index = 0; index < 4; index += 1) {
    const actual = zonedParts(guess, timeZone);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const correction = desired - actualAsUtc;
    if (correction === 0) return guess;
    guess += correction;
  }
  return guess;
}

function easternParts(timeMs: number): ZonedParts {
  return zonedParts(timeMs, 'America/New_York');
}

function dateKey(year: number, month: number, day: number): number {
  return year * 10_000 + month * 100 + day;
}

function shiftedDate(year: number, month: number, day: number, offsetDays: number): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate()
  };
}

function weekdayOfDate(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function forexSessionOpenHour(symbol: string): number {
  return isPreciousMetalForexSymbol(symbol) ? 18 : 17;
}

// Futu spot-metal FX minute data follows the common 17:00-18:00 US/Eastern daily
// maintenance break and reopens Sunday 18:00. Currency pairs have no weekday
// maintenance break and reopen Sunday 17:00. Both close Friday 17:00 ET.
export function isForexActiveAt(symbol: string, timeMs: number): boolean {
  const parts = easternParts(timeMs);
  const weekday = weekdayOfDate(parts.year, parts.month, parts.day);
  const minute = parts.hour * 60 + parts.minute;
  const reopenMinute = forexSessionOpenHour(symbol) * 60;
  if (weekday === 6) return false;
  if (weekday === 0 && minute < reopenMinute) return false;
  if (weekday === 5 && minute >= 17 * 60) return false;
  if (isPreciousMetalForexSymbol(symbol) && minute >= 17 * 60 && minute < 18 * 60) return false;
  return true;
}

export function isForexWeekendClosedAt(symbol: string, timeMs: number): boolean {
  const parts = easternParts(timeMs);
  const weekday = weekdayOfDate(parts.year, parts.month, parts.day);
  const minute = parts.hour * 60 + parts.minute;
  const reopenMinute = forexSessionOpenHour(symbol) * 60;
  return weekday === 6 || (weekday === 0 && minute < reopenMinute) || (weekday === 5 && minute >= 17 * 60);
}

export function nextForexSessionOpen(symbol: string, afterMs: number): number {
  const parts = easternParts(afterMs);
  const openHour = forexSessionOpenHour(symbol);
  for (let offset = 0; offset < 9; offset += 1) {
    const date = shiftedDate(parts.year, parts.month, parts.day, offset);
    const weekday = weekdayOfDate(date.year, date.month, date.day);
    // Friday evening and Saturday are inside the weekend close.
    if (weekday === 5 || weekday === 6) continue;
    const candidate = zonedTimeToUtc(date.year, date.month, date.day, openHour, 0, 'America/New_York');
    if (candidate > afterMs + 1_000) return candidate;
  }
  return afterMs + 24 * 3600 * 1000;
}

export function nextForexCandleEnd(symbol: string, afterMs: number, durationMs: number): number {
  const aligned = Math.ceil((afterMs + 1) / durationMs) * durationMs;
  if (isForexActiveAt(symbol, aligned - 1)) return aligned;
  return nextForexSessionOpen(symbol, afterMs) + durationMs;
}

export function forexTradingDateKey(symbol: string, timeMs: number): number {
  const parts = easternParts(timeMs);
  const rollover = parts.hour >= forexSessionOpenHour(symbol) ? 1 : 0;
  const date = shiftedDate(parts.year, parts.month, parts.day, rollover);
  return dateKey(date.year, date.month, date.day);
}

export function tradingDateKey(symbol: string, timeMs: number): number {
  if (isForexSymbol(symbol)) return forexTradingDateKey(symbol, timeMs);
  const shifted = new Date(timeMs + 8 * 3600 * 1000);
  return dateKey(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function dailyCandleComplete(symbol: string, candleDate: number, nowMs: number): boolean {
  if (candleDate <= 0) return true;
  const currentTradingDate = tradingDateKey(symbol, nowMs);
  if (candleDate !== currentTradingDate) return candleDate < currentTradingDate;
  if (isForexSymbol(symbol)) {
    if (!isPreciousMetalForexSymbol(symbol)) return false;
    const parts = easternParts(nowMs);
    if (parts.hour >= forexSessionOpenHour(symbol)) return false;
    const minute = parts.hour * 60 + parts.minute;
    return minute >= 17 * 60 + 5;
  }
  const shifted = new Date(nowMs + 8 * 3600 * 1000);
  const minute = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  return minute >= 15 * 60 + 20;
}

function utcDayIndex(value: number): number {
  const text = String(Math.trunc(value)).padStart(8, '0');
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(4, 6));
  const day = Number(text.slice(6, 8));
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function dateParts(value: number): { year: number; month: number; day: number } {
  const text = String(Math.trunc(value)).padStart(8, '0');
  return {
    year: Number(text.slice(0, 4)),
    month: Number(text.slice(4, 6)),
    day: Number(text.slice(6, 8))
  };
}

function weekIndex(value: number): number {
  const dayIndex = utcDayIndex(value);
  const date = new Date(dayIndex * 86_400_000);
  const mondayOffset = (date.getUTCDay() + 6) % 7;
  return dayIndex - mondayOffset;
}

export function calendarCandleComplete(symbol: string, period: '1W' | '1M' | '1Q' | '1Y', candleDate: number, nowMs: number): boolean {
  if (candleDate <= 0) return false;
  const currentDate = tradingDateKey(symbol, nowMs);
  if (period === '1W') return weekIndex(candleDate) < weekIndex(currentDate);
  const candle = dateParts(candleDate);
  const current = dateParts(currentDate);
  if (period === '1M') return candle.year * 12 + candle.month < current.year * 12 + current.month;
  if (period === '1Q') {
    return candle.year * 4 + Math.floor((candle.month - 1) / 3) < current.year * 4 + Math.floor((current.month - 1) / 3);
  }
  return candle.year < current.year;
}

export function periodCandleComplete(symbol: string, period: '1D' | '1W' | '1M' | '1Q' | '1Y', candleDate: number, nowMs: number): boolean {
  if (period === '1D') return dailyCandleComplete(symbol, candleDate, nowMs);
  return calendarCandleComplete(symbol, period, candleDate, nowMs);
}
