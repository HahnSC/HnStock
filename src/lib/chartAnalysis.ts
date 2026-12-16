import type { Candle, ChartMarker, ChartOverlayLine, ChartOverlayPoint, Timeframe } from './types';

export interface ChartOverlayBundle {
  lines: ChartOverlayLine[];
  markers: ChartMarker[];
}

type EnabledOverlays = Record<string, boolean>;

interface Pivot {
  index: number;
  price: number;
  type: 'high' | 'low';
}

export function candleDateKey(candle: Candle): number {
  if (candle.date > 0) return candle.date;
  const date = new Date(candle.time_key + 8 * 3600 * 1000);
  return Number(
    `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`
  );
}

export function completedPriceActionCandles(candles: Candle[], now: number): Candle[] {
  const latest = candles.at(-1);
  if (!latest) return candles;
  return latest.time_key > now ? candles.slice(0, -1) : candles;
}

export function buildMinuteOverlays(candles: Candle[], enabled: EnabledOverlays, priceActionCandles: Candle[] = candles): ChartOverlayBundle {
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];
  if (enabled['5m:vwap']) pushLine(lines, sessionVwapOverlay(candles));
  if (enabled['5m:ma']) {
    pushLine(lines, movingAverageOverlay(candles, 9, '5m-ma9', 'MA9', '#38bdf8'));
    pushLine(lines, movingAverageOverlay(candles, 21, '5m-ma21', 'MA21', '#f59e0b'));
  }
  if (enabled['5m:range']) lines.push(...recentRangeOverlays(candles, '5m'));
  if (enabled['5m:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, '5m', 112, 2));
  if (enabled['5m:channel']) pushPattern(lines, markers, regressionChannelOverlay(candles, '5m', 88));
  const compactLabels = enabled['5m:compact-labels'] === true;
  if (enabled['5m:fibonacci']) pushPattern(lines, markers, fibonacciOverlay(candles, '5m', 120, compactLabels));
  if (enabled['5m:pa']) pushPattern(lines, markers, priceActionOverlay(priceActionCandles, '5m', 112, 2, compactLabels));
  return { lines, markers };
}

export function buildDailyOverlays(
  candles: Candle[],
  enabled: EnabledOverlays,
  priceActionCandles: Candle[] = candles
): ChartOverlayBundle {
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];
  if (enabled['d:ma']) {
    pushLine(lines, movingAverageOverlay(candles, 20, 'd-ma20', 'MA20', '#38bdf8'));
    pushLine(lines, movingAverageOverlay(candles, 60, 'd-ma60', 'MA60', '#f59e0b'));
  }
  if (enabled['d:bollinger']) lines.push(...bollingerOverlays(candles));
  if (enabled['d:donchian']) lines.push(...donchianOverlays(candles));
  if (enabled['d:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, 'd', 140, 3));
  if (enabled['d:channel']) pushPattern(lines, markers, regressionChannelOverlay(candles, 'd', 120));
  if (enabled['d:fibonacci']) pushPattern(lines, markers, fibonacciOverlay(candles, 'd', 160));
  if (enabled['d:pa']) pushPattern(lines, markers, priceActionOverlay(priceActionCandles, 'd', 150, 3));
  return { lines, markers };
}

export function buildMonthlyOverlays(
  candles: Candle[],
  enabled: EnabledOverlays,
  support: number | null,
  resistance: number | null,
  priceActionCandles: Candle[] = candles
): ChartOverlayBundle {
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];
  if (enabled['m:ma']) {
    pushLine(lines, movingAverageOverlay(candles, 3, 'm-ma3', 'MA3', '#38bdf8'));
    pushLine(lines, movingAverageOverlay(candles, 6, 'm-ma6', 'MA6', '#f59e0b'));
    pushLine(lines, movingAverageOverlay(candles, 12, 'm-ma12', 'MA12', '#a78bfa'));
  }
  if (enabled['m:support']) {
    pushLine(lines, horizontalOverlay(candles, support, 'm-support', '月线支撑', '#4ade80', 'dashed'));
    pushLine(lines, horizontalOverlay(candles, resistance, 'm-resistance', '月线压力', '#f87171', 'dashed'));
  }
  if (enabled['m:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, 'm', 32, 1));
  if (enabled['m:channel']) pushPattern(lines, markers, regressionChannelOverlay(candles, 'm', 30));
  if (enabled['m:fibonacci']) pushPattern(lines, markers, fibonacciOverlay(candles, 'm', 48));
  if (enabled['m:pa']) pushPattern(lines, markers, priceActionOverlay(priceActionCandles, 'm', 36, 1));
  return { lines, markers };
}

export function buildTimeframeOverlays(
  candles: Candle[],
  enabled: EnabledOverlays,
  priceActionCandles: Candle[],
  timeframe: Timeframe
): ChartOverlayBundle {
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];
  const compactLabels = enabled['5m:compact-labels'] === true;
  const subdaily = timeframe !== '1D' && timeframe !== '1W' && timeframe !== '1M' && timeframe !== '1Q' && timeframe !== '1Y';

  if (subdaily) {
    if (enabled['5m:vwap']) pushLine(lines, sessionVwapOverlay(candles));
    if (enabled['5m:ma']) {
      pushLine(lines, movingAverageOverlay(candles, 9, 'tf-ma9', 'MA9', '#38bdf8'));
      pushLine(lines, movingAverageOverlay(candles, 21, 'tf-ma21', 'MA21', '#f59e0b'));
    }
    if (enabled['5m:range']) lines.push(...recentRangeOverlays(candles, 'tf'));
    if (enabled['5m:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, `tf-${timeframe}`, 112, 2));
    if (enabled['5m:channel']) pushPattern(lines, markers, regressionChannelOverlay(candles, `tf-${timeframe}`, 88));
    if (enabled['5m:fibonacci']) pushPattern(lines, markers, fibonacciOverlay(candles, `tf-${timeframe}`, 120, compactLabels));
    if (enabled['5m:pa']) pushPattern(lines, markers, priceActionOverlay(priceActionCandles, `tf-${timeframe}`, 112, 2, compactLabels));
    return { lines, markers };
  }

  if (timeframe === '1D') {
    if (enabled['5m:ma']) {
      pushLine(lines, movingAverageOverlay(candles, 9, 'tf-ma9', 'MA9', '#38bdf8'));
      pushLine(lines, movingAverageOverlay(candles, 21, 'tf-ma21', 'MA21', '#f59e0b'));
    }
    if (enabled['5m:range']) lines.push(...recentRangeOverlays(candles, 'tf'));
    if (enabled['5m:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, 'tf-1D', 140, 3));
    if (enabled['5m:channel']) pushPattern(lines, markers, regressionChannelOverlay(candles, 'tf-1D', 120));
    if (enabled['5m:fibonacci']) pushPattern(lines, markers, fibonacciOverlay(candles, 'tf-1D', 160, compactLabels));
    if (enabled['5m:pa']) pushPattern(lines, markers, priceActionOverlay(priceActionCandles, 'tf-1D', 150, 3, compactLabels));
    return { lines, markers };
  }

  if (enabled['5m:ma']) {
    pushLine(lines, movingAverageOverlay(candles, 9, 'tf-ma9', 'MA9', '#38bdf8'));
    pushLine(lines, movingAverageOverlay(candles, 21, 'tf-ma21', 'MA21', '#f59e0b'));
  }
  if (enabled['5m:range']) lines.push(...recentRangeOverlays(candles, 'tf'));
  if (enabled['5m:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, `tf-${timeframe}`, 32, 1));
  if (enabled['5m:channel']) pushPattern(lines, markers, regressionChannelOverlay(candles, `tf-${timeframe}`, 30));
  if (enabled['5m:fibonacci']) pushPattern(lines, markers, fibonacciOverlay(candles, `tf-${timeframe}`, 48, compactLabels));
  if (enabled['5m:pa']) pushPattern(lines, markers, priceActionOverlay(priceActionCandles, `tf-${timeframe}`, 36, 1, compactLabels));
  return { lines, markers };
}

function pushLine(lines: ChartOverlayLine[], line: ChartOverlayLine | null) {
  if (line) lines.push(line);
}

function pushPattern(
  lines: ChartOverlayLine[],
  markers: ChartMarker[],
  pattern: ChartOverlayBundle | null
) {
  if (!pattern) return;
  lines.push(...pattern.lines);
  markers.push(...pattern.markers);
}

function point(candle: Candle, value: number): ChartOverlayPoint {
  return { time_key: candle.time_key, date: candle.date, value };
}

function makeLine(
  key: string,
  label: string,
  color: string,
  points: ChartOverlayPoint[],
  lineStyle: 'solid' | 'dashed' | 'dotted' = 'solid',
  lineWidth = 1
): ChartOverlayLine | null {
  const valid: ChartOverlayPoint[] = [];
  for (const item of points) {
    if (!Number.isFinite(item.value) || item.time_key <= 0) continue;
    const previous = valid[valid.length - 1];
    if (previous && previous.time_key === item.time_key && previous.date === item.date) continue;
    valid.push(item);
  }
  if (valid.length < 2) return null;
  return {
    key,
    label,
    color,
    points: valid,
    line_width: lineWidth,
    line_style: lineStyle
  };
}

function movingAverageOverlay(
  candles: Candle[],
  period: number,
  key: string,
  label: string,
  color: string
): ChartOverlayLine | null {
  if (candles.length < period) return null;
  const points: ChartOverlayPoint[] = [];
  let sum = 0;
  for (let index = 0; index < candles.length; index += 1) {
    sum += candles[index]!.close;
    if (index >= period) sum -= candles[index - period]!.close;
    if (index + 1 >= period) points.push(point(candles[index]!, sum / period));
  }
  return makeLine(key, label, color, points, 'solid', 2);
}

function sessionVwapOverlay(candles: Candle[]): ChartOverlayLine | null {
  const points: ChartOverlayPoint[] = [];
  let sessionDate = 0;
  let pv = 0;
  let volumeSum = 0;
  for (const candle of candles) {
    const date = candleDateKey(candle);
    if (date !== sessionDate) {
      sessionDate = date;
      pv = 0;
      volumeSum = 0;
    }
    const volume = Math.max(candle.volume, 0);
    if (volume <= 0) continue;
    const typical = (candle.high + candle.low + candle.close) / 3;
    pv += typical * volume;
    volumeSum += volume;
    points.push(point(candle, pv / volumeSum));
  }
  return makeLine('5m-vwap', '分时VWAP', '#f472b6', points, 'solid', 2);
}

function horizontalOverlay(
  candles: Candle[],
  value: number | null,
  key: string,
  label: string,
  color: string,
  lineStyle: 'solid' | 'dashed' | 'dotted'
): ChartOverlayLine | null {
  if (value === null || candles.length < 2) return null;
  return makeLine(
    key,
    label,
    color,
    [point(candles[0]!, value), point(candles[candles.length - 1]!, value)],
    lineStyle,
    1
  );
}

function recentRangeOverlays(candles: Candle[], prefix: string): ChartOverlayLine[] {
  if (candles.length < 22) return [];
  const window = candles.slice(-21, -1);
  const high = Math.max(...window.map((item) => item.high));
  const low = Math.min(...window.map((item) => item.low));
  const start = window[0]!;
  const end = candles[candles.length - 1]!;
  return [
    makeLine(`${prefix}-range-high`, '20根高点', '#f87171', [point(start, high), point(end, high)], 'dotted', 1),
    makeLine(`${prefix}-range-low`, '20根低点', '#4ade80', [point(start, low), point(end, low)], 'dotted', 1)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
}

function bollingerOverlays(candles: Candle[]): ChartOverlayLine[] {
  const period = 20;
  if (candles.length < period) return [];
  const mid: ChartOverlayPoint[] = [];
  const upper: ChartOverlayPoint[] = [];
  const lower: ChartOverlayPoint[] = [];
  for (let index = period - 1; index < candles.length; index += 1) {
    const slice = candles.slice(index + 1 - period, index + 1).map((item) => item.close);
    const mean = slice.reduce((sum, value) => sum + value, 0) / period;
    const variance = slice.reduce((sum, value) => sum + (value - mean) ** 2, 0) / period;
    const deviation = Math.sqrt(variance) * 2;
    mid.push(point(candles[index]!, mean));
    upper.push(point(candles[index]!, mean + deviation));
    lower.push(point(candles[index]!, mean - deviation));
  }
  return [
    makeLine('d-boll-upper', '布林上轨', '#c084fc', upper, 'dashed', 1),
    makeLine('d-boll-mid', '布林中轨', '#94a3b8', mid, 'solid', 1),
    makeLine('d-boll-lower', '布林下轨', '#c084fc', lower, 'dashed', 1)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
}

function donchianOverlays(candles: Candle[]): ChartOverlayLine[] {
  const period = 20;
  if (candles.length < period) return [];
  const upper: ChartOverlayPoint[] = [];
  const lower: ChartOverlayPoint[] = [];
  for (let index = period - 1; index < candles.length; index += 1) {
    const slice = candles.slice(index + 1 - period, index + 1);
    upper.push(point(candles[index]!, Math.max(...slice.map((item) => item.high))));
    lower.push(point(candles[index]!, Math.min(...slice.map((item) => item.low))));
  }
  return [
    makeLine('d-donchian-upper', 'Donchian上轨', '#fb7185', upper, 'dashed', 1),
    makeLine('d-donchian-lower', 'Donchian下轨', '#34d399', lower, 'dashed', 1)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
}

function regressionChannelOverlay(candles: Candle[], prefix: string, lookback: number): ChartOverlayBundle | null {
  const window = candles.slice(-lookback);
  if (window.length < 14) return null;
  const n = window.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let index = 0; index < n; index += 1) {
    const y = window[index]!.close;
    sumX += index;
    sumY += y;
    sumXY += index * y;
    sumXX += index * index;
  }
  const denominator = n * sumXX - sumX * sumX;
  if (!denominator) return null;
  const slope = (n * sumXY - sumX * sumY) / denominator;
  const intercept = (sumY - slope * sumX) / n;
  const residuals = window.map((item, index) => item.close - (intercept + slope * index));
  const variance = residuals.reduce((sum, value) => sum + value * value, 0) / n;
  const width = Math.sqrt(variance) * 2;
  if (!Number.isFinite(width) || width <= 0) return null;
  const first = window[0]!;
  const last = window[window.length - 1]!;
  const startX = 0;
  const endX = n - 1;
  const midStart = intercept + slope * startX;
  const midEnd = intercept + slope * endX;
  const lines = [
    makeLine(`${prefix}-channel-upper`, '通道上轨', '#a78bfa', [point(first, midStart + width), point(last, midEnd + width)], 'dashed', 1),
    makeLine(`${prefix}-channel-mid`, '通道中轨', '#818cf8', [point(first, midStart), point(last, midEnd)], 'solid', 1),
    makeLine(`${prefix}-channel-lower`, '通道下轨', '#a78bfa', [point(first, midStart - width), point(last, midEnd - width)], 'dashed', 1)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
  if (!lines.length) return null;
  const slopePct = midStart !== 0 ? (slope / midStart) * 100 : 0;
  const kind = slopePct > 0.03 ? '上升通道' : slopePct < -0.03 ? '下降通道' : '震荡通道';
  const markerCandle = window[Math.max(0, Math.floor((n - 1) * 0.76))]!;
  return {
    lines,
    markers: [{
      time_key: markerCandle.time_key,
      date: markerCandle.date,
      position: 'aboveBar',
      shape: 'square',
      color: '#a78bfa',
      text: kind,
      size: 0.8
    }]
  };
}

function triangleOverlay(candles: Candle[], prefix: string, lookback: number, pivotWidth: number): ChartOverlayBundle | null {
  const start = Math.max(0, candles.length - lookback);
  const window = candles.slice(start);
  if (window.length < 18) return null;
  const pivots = findPivots(window, pivotWidth);
  const highs = pivots.filter((item) => item.type === 'high').slice(-3);
  const lows = pivots.filter((item) => item.type === 'low').slice(-3);
  if (highs.length < 2 || lows.length < 2) return null;

  const lastHigh = highs[highs.length - 1]!;
  const lastLow = lows[lows.length - 1]!;
  const minPivotSpan = Math.max(5, Math.floor(window.length * 0.09));
  if (lastHigh.index - highs[0]!.index < minPivotSpan || lastLow.index - lows[0]!.index < minPivotSpan) return null;

  const upperFit = fitPivotTrendline(highs, 'high');
  const lowerFit = fitPivotTrendline(lows, 'low');
  if (!upperFit || !lowerFit) return null;

  const lineStart = Math.max(0, Math.min(highs[0]!.index, lows[0]!.index));
  const lineEnd = window.length - 1;
  const span = lineEnd - lineStart;
  if (span < Math.max(10, Math.floor(window.length * 0.18))) return null;

  const upperAt = (x: number) => upperFit.intercept + upperFit.slope * x;
  const lowerAt = (x: number) => lowerFit.intercept + lowerFit.slope * x;
  const startWidth = upperAt(lineStart) - lowerAt(lineStart);
  const endWidth = upperAt(lineEnd) - lowerAt(lineEnd);
  if (startWidth <= 0 || endWidth <= 0 || upperFit.slope >= lowerFit.slope) return null;

  const ranges = window.map((item) => item.high - item.low).filter((item) => Number.isFinite(item) && item > 0);
  const medianRange = median(ranges) ?? startWidth / 4;
  if (startWidth < medianRange * 1.2) return null;
  const contractionRatio = startWidth / endWidth;
  if (contractionRatio < 1.28) return null;

  const containmentTolerance = Math.max(medianRange * 0.12, startWidth * 0.03);
  let violations = 0;
  let containmentCount = 0;
  for (let index = lineStart; index < lineEnd; index += 1) {
    const candle = window[index]!;
    containmentCount += 1;
    if (candle.high > upperAt(index) + containmentTolerance || candle.low < lowerAt(index) - containmentTolerance) {
      violations += 1;
    }
  }
  if (!containmentCount || violations / containmentCount > 0.28) return null;

  const touchTolerance = Math.max(medianRange * 0.2, startWidth * 0.06);
  const upperTouches = highs.filter((item) => Math.abs(item.price - upperAt(item.index)) <= touchTolerance).length;
  const lowerTouches = lows.filter((item) => Math.abs(item.price - lowerAt(item.index)) <= touchTolerance).length;
  if (upperTouches < 2 || lowerTouches < 2) return null;

  const upperMove = (upperFit.slope * span) / startWidth;
  const lowerMove = (lowerFit.slope * span) / startWidth;
  const flatThreshold = 0.22;
  const upperFlat = Math.abs(upperMove) <= flatThreshold;
  const lowerFlat = Math.abs(lowerMove) <= flatThreshold;
  const structureLabel = upperFlat && lowerMove > flatThreshold
    ? '上升三角'
    : upperMove < -flatThreshold && lowerFlat
      ? '下降三角'
      : upperMove < 0 && lowerMove > 0
        ? '对称三角'
        : upperMove > flatThreshold && lowerMove > flatThreshold
          ? '上升楔形'
          : upperMove < -flatThreshold && lowerMove < -flatThreshold
            ? '下降楔形'
            : '收敛三角';

  const first = window[lineStart]!;
  const latest = window[lineEnd]!;
  const lines = [
    makeLine(`${prefix}-triangle-upper`, '三角上轨', '#fbbf24', [point(first, upperAt(lineStart)), point(latest, upperAt(lineEnd))], 'solid', 2),
    makeLine(`${prefix}-triangle-lower`, '三角下轨', '#fbbf24', [point(first, lowerAt(lineStart)), point(latest, lowerAt(lineEnd))], 'solid', 2)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
  if (lines.length < 2) return null;

  const breakoutTolerance = Math.max(medianRange * 0.06, latest.close * 0.0002);
  const upperNow = upperAt(lineEnd);
  const lowerNow = lowerAt(lineEnd);
  const breakoutBase = structureLabel.includes('楔形') ? '楔形' : '三角';
  const brokeUp = latest.close > upperNow + breakoutTolerance;
  const brokeDown = latest.close < lowerNow - breakoutTolerance;
  const markerIndex = brokeUp || brokeDown
    ? lineEnd
    : Math.max(lineStart, Math.min(lineEnd, Math.floor(lineStart + span * 0.78)));
  const markerCandle = window[markerIndex]!;
  return {
    lines,
    markers: [{
      time_key: markerCandle.time_key,
      date: markerCandle.date,
      position: brokeUp ? 'belowBar' : 'aboveBar',
      shape: brokeUp || brokeDown ? (brokeUp ? 'arrowUp' : 'arrowDown') : 'square',
      color: brokeUp ? '#f43f5e' : brokeDown ? '#10b981' : '#fbbf24',
      text: brokeUp ? `${breakoutBase}突破` : brokeDown ? `${breakoutBase}跌破` : structureLabel,
      size: brokeUp || brokeDown ? 0.74 : 0.8
    }]
  };
}

function fitPivotTrendline(pivots: Pivot[], type: 'high' | 'low'): { slope: number; intercept: number } | null {
  if (pivots.length < 2) return null;
  const count = pivots.length;
  const meanX = pivots.reduce((sum, item) => sum + item.index, 0) / count;
  const meanY = pivots.reduce((sum, item) => sum + item.price, 0) / count;
  let numerator = 0;
  let denominator = 0;
  for (const item of pivots) {
    numerator += (item.index - meanX) * (item.price - meanY);
    denominator += (item.index - meanX) ** 2;
  }
  if (!denominator) return null;
  const slope = numerator / denominator;
  if (!Number.isFinite(slope)) return null;
  const intercepts = pivots.map((item) => item.price - slope * item.index);
  return {
    slope,
    intercept: type === 'high' ? Math.max(...intercepts) : Math.min(...intercepts)
  };
}

function findPivots(candles: Candle[], width: number): Pivot[] {
  const result: Pivot[] = [];
  for (let index = width; index < candles.length - width; index += 1) {
    const candle = candles[index]!;
    let highPivot = true;
    let lowPivot = true;
    for (let offset = 1; offset <= width; offset += 1) {
      if (candles[index - offset]!.high > candle.high || candles[index + offset]!.high > candle.high) highPivot = false;
      if (candles[index - offset]!.low < candle.low || candles[index + offset]!.low < candle.low) lowPivot = false;
    }
    if (highPivot) result.push({ index, price: candle.high, type: 'high' });
    if (lowPivot) result.push({ index, price: candle.low, type: 'low' });
  }
  return result;
}

function fibonacciOverlay(candles: Candle[], prefix: string, lookback: number, compactLabels = false): ChartOverlayBundle | null {
  const window = candles.slice(-lookback);
  if (window.length < 16) return null;

  // 自动定位最近一段最显著摆动：最低点到最高点为向上摆动，反之为向下摆动。
  let highIndex = 0;
  let lowIndex = 0;
  for (let index = 0; index < window.length; index += 1) {
    if (window[index]!.high > window[highIndex]!.high) highIndex = index;
    if (window[index]!.low < window[lowIndex]!.low) lowIndex = index;
  }
  const high = window[highIndex]!.high;
  const low = window[lowIndex]!.low;
  const range = high - low;
  if (!(range > 0) || highIndex === lowIndex) return null;

  const startIndex = Math.min(highIndex, lowIndex);
  const endIndex = Math.max(highIndex, lowIndex);
  const startCandle = window[startIndex]!;
  const endCandle = window[endIndex]!;
  const upwardSwing = lowIndex < highIndex;
  const levels = [
    { ratio: 0, color: '#e2e8f0' },
    { ratio: 0.236, color: '#f87171' },
    { ratio: 0.382, color: '#fb923c' },
    { ratio: 0.5, color: '#facc15' },
    { ratio: 0.618, color: '#4ade80' },
    { ratio: 0.786, color: '#38bdf8' },
    { ratio: 1, color: '#a78bfa' }
  ];
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];

  levels.forEach((level, index) => {
    // 0% 位于摆动终点，100% 位于摆动起点；与常见回撤工具的读法一致。
    const value = upwardSwing ? high - range * level.ratio : low + range * level.ratio;
    const line = makeLine(
      `${prefix}-fib-${index}`,
      `Fib ${(level.ratio * 100).toFixed(level.ratio === 0 || level.ratio === 1 ? 0 : 1)}`,
      level.color,
      [point(startCandle, value), point(endCandle, value)],
      level.ratio === 0 || level.ratio === 1 ? 'dashed' : 'dotted',
      level.ratio === 0 || level.ratio === 1 ? 1 : 1
    );
    if (line) lines.push(line);

    if (!compactLabels || (level.ratio !== 0.236 && level.ratio !== 0.786)) {
      markers.push({
        time_key: endCandle.time_key,
        date: endCandle.date,
        position: 'atPriceMiddle',
        shape: 'circle',
        color: level.color,
        text: `${(level.ratio * 100).toFixed(level.ratio === 0 || level.ratio === 1 ? 0 : 1)}%`,
        price: value,
        size: 0.3
      });
    }
  });

  markers.push(
    {
      time_key: startCandle.time_key,
      date: startCandle.date,
      position: upwardSwing ? 'belowBar' : 'aboveBar',
      shape: 'square',
      color: '#67e8f9',
      text: '起点',
      size: 0.55
    },
    {
      time_key: endCandle.time_key,
      date: endCandle.date,
      position: upwardSwing ? 'aboveBar' : 'belowBar',
      shape: 'square',
      color: '#67e8f9',
      text: '终点',
      size: 0.55
    }
  );

  const summaryCandle = window[Math.max(startIndex, Math.floor((window.length - 1) * 0.82))]!;
  if (!compactLabels) {
    markers.push({
      time_key: summaryCandle.time_key,
      date: summaryCandle.date,
      position: 'belowBar',
      shape: 'square',
      color: '#67e8f9',
      text: upwardSwing ? 'Fib回撤' : 'Fib反弹',
      size: 0.7
    });
  }
  return { lines, markers };
}


interface PriceActionEvent {
  kind: string;
  index: number;
  label: string;
  color: string;
  position: ChartMarker['position'];
  shape: ChartMarker['shape'];
  priority: number;
  size: number;
}

function priceActionOverlay(
  candles: Candle[],
  prefix: string,
  lookback: number,
  pivotWidth: number,
  compactLabels = false
): ChartOverlayBundle | null {
  const window = candles.slice(-lookback);
  if (window.length < 28) return null;
  const lines: ChartOverlayLine[] = [];
  const events: PriceActionEvent[] = [];
  const latest = window[window.length - 1]!;
  const recentRanges = window.slice(-60).map((item) => Math.max(item.high - item.low, 0)).filter((item) => item > 0);
  const medianRange = median(recentRanges) || Math.max(latest.close * 0.002, 1e-9);
  const regime = classifyPriceActionRegime(window, medianRange);
  if (!compactLabels) {
    events.push({
      kind: 'regime',
      index: window.length - 1,
      label: regime.label,
      color: regime.color,
      position: regime.direction === 'down' ? 'aboveBar' : 'belowBar',
      shape: 'square',
      priority: 2,
      size: 0.55
    });
  }

  let measuredMove: {
    index: number;
    target: number;
    direction: 'up' | 'down';
  } | null = null;
  let latestGap: {
    index: number;
    direction: 'up' | 'down';
    upper: number;
    lower: number;
  } | null = null;

  const scanStart = Math.max(6, window.length - 38);
  for (let index = scanStart; index < window.length; index += 1) {
    const candle = window[index]!;
    const previous = window[index - 1]!;
    const range = Math.max(candle.high - candle.low, 1e-9);
    const body = Math.abs(candle.close - candle.open);
    const bodyRatio = body / range;
    const closePosition = (candle.close - candle.low) / range;
    const bullish = candle.close > candle.open;
    const bearish = candle.close < candle.open;

    if (bodyRatio >= 0.62 && range >= medianRange * 1.1) {
      if (bullish && closePosition >= 0.68) {
        events.push({
          kind: 'bull-trend-bar',
          index,
          label: range >= medianRange * 2.1 ? '多头意外K' : '多趋势K',
          color: '#f87171',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: range >= medianRange * 2.1 ? 5 : 3,
          size: 0.65
        });
      } else if (bearish && closePosition <= 0.32) {
        events.push({
          kind: 'bear-trend-bar',
          index,
          label: range >= medianRange * 2.1 ? '空头意外K' : '空趋势K',
          color: '#4ade80',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: range >= medianRange * 2.1 ? 5 : 3,
          size: 0.65
        });
      }
    } else if (!compactLabels && regime.label === '震荡区间' && bodyRatio <= 0.3 && range >= medianRange * 0.7) {
      events.push({
        kind: 'range-bar',
        index,
        label: 'TR',
        color: '#94a3b8',
        position: 'inBar',
        shape: 'circle',
        priority: 1,
        size: 0.38
      });
    }

    const previousBody = Math.abs(previous.close - previous.open);
    if (bullish && previous.close < previous.open && body > Math.max(previousBody * 1.15, medianRange * 0.22) && candle.close >= previous.open) {
      events.push({
        kind: 'bull-engulfing',
        index,
        label: '看涨吞没',
        color: '#fb7185',
        position: 'belowBar',
        shape: 'arrowUp',
        priority: 4,
        size: 0.58
      });
    }
    if (bearish && previous.close > previous.open && body > Math.max(previousBody * 1.15, medianRange * 0.22) && candle.close <= previous.open) {
      events.push({
        kind: 'bear-engulfing',
        index,
        label: '看跌吞没',
        color: '#34d399',
        position: 'aboveBar',
        shape: 'arrowDown',
        priority: 4,
        size: 0.58
      });
    }

    if (index >= 8) {
      const priorMove = window[index - 2]!.close - window[index - 7]!.close;
      if (priorMove < -medianRange * 1.2 && bullish && previous.close < previous.open && candle.close > previous.high) {
        events.push({
          kind: 'bull-two-bar-reversal',
          index,
          label: '双K反转',
          color: '#f97316',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: 4,
          size: 0.58
        });
      }
      if (priorMove > medianRange * 1.2 && bearish && previous.close > previous.open && candle.close < previous.low) {
        events.push({
          kind: 'bear-two-bar-reversal',
          index,
          label: '双K反转',
          color: '#22c55e',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: 4,
          size: 0.58
        });
      }
    }

    const gapTolerance = Math.max(latest.close * 0.0002, medianRange * 0.03);
    if (candle.low - previous.high > gapTolerance) {
      latestGap = {
        index,
        direction: 'up',
        lower: previous.high,
        upper: candle.low
      };
      events.push({
        kind: 'up-gap',
        index,
        label: '向上缺口',
        color: '#22d3ee',
        position: 'belowBar',
        shape: 'square',
        priority: 4,
        size: 0.52
      });
    }
    if (previous.low - candle.high > gapTolerance) {
      latestGap = {
        index,
        direction: 'down',
        lower: candle.high,
        upper: previous.low
      };
      events.push({
        kind: 'down-gap',
        index,
        label: '向下缺口',
        color: '#f97316',
        position: 'aboveBar',
        shape: 'square',
        priority: 4,
        size: 0.52
      });
    }

    if (index >= 21) {
      const prior = window.slice(index - 20, index);
      const priorHigh = Math.max(...prior.map((item) => item.high));
      const priorLow = Math.min(...prior.map((item) => item.low));
      const averageVolume = prior.reduce((sum, item) => sum + item.volume, 0) / prior.length;
      const volumeConfirmed = !averageVolume || candle.volume >= averageVolume * 1.2;
      if (candle.close > priorHigh && bodyRatio >= 0.45 && volumeConfirmed) {
        events.push({
          kind: 'bull-breakout',
          index,
          label: '强突破',
          color: '#f43f5e',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: 5,
          size: 0.68
        });
        const legLow = Math.min(...window.slice(Math.max(0, index - 10), index + 1).map((item) => item.low));
        const height = candle.close - legLow;
        if (height > medianRange * 1.5 && height < medianRange * 12) {
          measuredMove = { index, target: candle.close + height, direction: 'up' };
        }
      }
      if (candle.close < priorLow && bodyRatio >= 0.45 && volumeConfirmed) {
        events.push({
          kind: 'bear-breakout',
          index,
          label: '强跌破',
          color: '#10b981',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: 5,
          size: 0.68
        });
        const legHigh = Math.max(...window.slice(Math.max(0, index - 10), index + 1).map((item) => item.high));
        const height = legHigh - candle.close;
        if (height > medianRange * 1.5 && height < medianRange * 12) {
          measuredMove = { index, target: candle.close - height, direction: 'down' };
        }
      }
    }
  }

  events.push(...pullbackCountEvents(window, regime.direction));
  events.push(...wedgeEvents(window, pivotWidth));

  if (latestGap) {
    const gapCandle = window[Math.max(0, latestGap.index - 1)]!;
    const gapColor = latestGap.direction === 'up' ? '#22d3ee' : '#f97316';
    const upperLine = makeLine(
      `${prefix}-pa-gap-upper`,
      '缺口上沿',
      gapColor,
      [point(gapCandle, latestGap.upper), point(latest, latestGap.upper)],
      'dotted',
      1
    );
    const lowerLine = makeLine(
      `${prefix}-pa-gap-lower`,
      '缺口下沿',
      gapColor,
      [point(gapCandle, latestGap.lower), point(latest, latestGap.lower)],
      'dotted',
      1
    );
    if (upperLine) lines.push(upperLine);
    if (lowerLine) lines.push(lowerLine);
  }

  if (measuredMove) {
    const breakoutCandle = window[measuredMove.index]!;
    const measuredLine = makeLine(
      `${prefix}-pa-measured-move`,
      'Measured Move',
      '#c084fc',
      [point(breakoutCandle, measuredMove.target), point(latest, measuredMove.target)],
      'dashed',
      1
    );
    if (measuredLine) lines.push(measuredLine);
    events.push({
      kind: 'measured-move',
      index: measuredMove.index,
      label: 'MM目标',
      color: '#c084fc',
      position: measuredMove.direction === 'up' ? 'aboveBar' : 'belowBar',
      shape: 'square',
      priority: 3,
      size: 0.5
    });
  }

  const markers = selectPriceActionEvents(events, window.length, compactLabels ? 6 : 9).map((event) => {
    const candle = window[event.index]!;
    return {
      time_key: candle.time_key,
      date: candle.date,
      position: event.position,
      shape: event.shape,
      color: event.color,
      text: event.label,
      size: event.size
    };
  });
  if (!lines.length && !markers.length) return null;
  return { lines, markers };
}

function classifyPriceActionRegime(candles: Candle[], medianRange: number): { label: string; color: string; direction: 'up' | 'down' | 'flat' } {
  const window = candles.slice(-42);
  const first = window[0]!;
  const last = window[window.length - 1]!;
  const netMove = last.close - first.close;
  const path = window.slice(1).reduce((sum, candle, index) => sum + Math.abs(candle.close - window[index]!.close), 0);
  const efficiency = path > 0 ? Math.abs(netMove) / path : 0;
  const directionalStrength = medianRange > 0 ? Math.abs(netMove) / medianRange : 0;
  if (directionalStrength < 2.1 || efficiency < 0.28) {
    return { label: '震荡区间', color: '#94a3b8', direction: 'flat' };
  }
  const direction: 'up' | 'down' = netMove >= 0 ? 'up' : 'down';
  let maxPullback = 0;
  let extreme = first.close;
  for (const candle of window) {
    if (direction === 'up') {
      extreme = Math.max(extreme, candle.close);
      maxPullback = Math.max(maxPullback, extreme - candle.close);
    } else {
      extreme = Math.min(extreme, candle.close);
      maxPullback = Math.max(maxPullback, candle.close - extreme);
    }
  }
  const pullbackRatio = Math.abs(netMove) > 0 ? maxPullback / Math.abs(netMove) : 1;
  if (pullbackRatio <= 0.38 && efficiency >= 0.42) {
    return { label: direction === 'up' ? '窄多头通道' : '窄空头通道', color: direction === 'up' ? '#f87171' : '#4ade80', direction };
  }
  return { label: direction === 'up' ? '宽多头通道' : '宽空头通道', color: direction === 'up' ? '#fb923c' : '#34d399', direction };
}

function pullbackCountEvents(candles: Candle[], direction: 'up' | 'down' | 'flat'): PriceActionEvent[] {
  if (direction === 'flat') return [];
  const events: PriceActionEvent[] = [];
  let armed = false;
  let count = 0;
  let referenceExtreme: number | null = null;
  const start = Math.max(8, candles.length - 52);

  for (let index = start; index < candles.length; index += 1) {
    const candle = candles[index]!;
    const previous = candles[index - 1]!;

    if (direction === 'up') {
      if (referenceExtreme !== null && candle.high > referenceExtreme) {
        count = 0;
        referenceExtreme = null;
        armed = false;
      }
      if (candle.low < previous.low) {
        if (referenceExtreme === null) {
          referenceExtreme = Math.max(...candles.slice(Math.max(0, index - 12), index).map((item) => item.high));
          count = 0;
        }
        armed = true;
      }
      if (armed && candle.high > previous.high && candle.close >= candle.open) {
        count += 1;
        if (count <= 3) {
          events.push({
            kind: `high-${count}`,
            index,
            label: `H${count}`,
            color: count === 1 ? '#38bdf8' : '#f97316',
            position: 'belowBar',
            shape: 'circle',
            priority: count === 1 ? 2 : 4,
            size: 0.42
          });
        }
        armed = false;
        if (referenceExtreme !== null && candle.high >= referenceExtreme) {
          count = 0;
          referenceExtreme = null;
        }
      }
    } else {
      if (referenceExtreme !== null && candle.low < referenceExtreme) {
        count = 0;
        referenceExtreme = null;
        armed = false;
      }
      if (candle.high > previous.high) {
        if (referenceExtreme === null) {
          referenceExtreme = Math.min(...candles.slice(Math.max(0, index - 12), index).map((item) => item.low));
          count = 0;
        }
        armed = true;
      }
      if (armed && candle.low < previous.low && candle.close <= candle.open) {
        count += 1;
        if (count <= 3) {
          events.push({
            kind: `low-${count}`,
            index,
            label: `L${count}`,
            color: count === 1 ? '#38bdf8' : '#22c55e',
            position: 'aboveBar',
            shape: 'circle',
            priority: count === 1 ? 2 : 4,
            size: 0.42
          });
        }
        armed = false;
        if (referenceExtreme !== null && candle.low <= referenceExtreme) {
          count = 0;
          referenceExtreme = null;
        }
      }
    }
  }
  return events;
}

function wedgeEvents(candles: Candle[], pivotWidth: number): PriceActionEvent[] {
  const pivots = findPivots(candles, Math.max(1, pivotWidth));
  const events: PriceActionEvent[] = [];
  const highs = pivots.filter((item) => item.type === 'high').slice(-3);
  if (highs.length === 3) {
    const [first, second, third] = highs;
    const firstStep = second!.price - first!.price;
    const secondStep = third!.price - second!.price;
    if (firstStep > 0 && secondStep > 0 && secondStep <= firstStep * 1.08) {
      events.push({
        kind: 'rising-wedge',
        index: third!.index,
        label: '三推楔形',
        color: '#fbbf24',
        position: 'aboveBar',
        shape: 'square',
        priority: 5,
        size: 0.62
      });
    }
  }
  const lows = pivots.filter((item) => item.type === 'low').slice(-3);
  if (lows.length === 3) {
    const [first, second, third] = lows;
    const firstStep = first!.price - second!.price;
    const secondStep = second!.price - third!.price;
    if (firstStep > 0 && secondStep > 0 && secondStep <= firstStep * 1.08) {
      events.push({
        kind: 'falling-wedge',
        index: third!.index,
        label: '三推楔形',
        color: '#fbbf24',
        position: 'belowBar',
        shape: 'square',
        priority: 5,
        size: 0.62
      });
    }
  }
  return events;
}

function selectPriceActionEvents(events: PriceActionEvent[], windowLength: number, maxEvents = 9): PriceActionEvent[] {
  const latestByKind = new Map<string, PriceActionEvent>();
  for (const event of events) {
    if (event.index < Math.max(0, windowLength - 44)) continue;
    latestByKind.set(event.kind, event);
  }
  const candidates = [...latestByKind.values()].sort((a, b) => b.index - a.index || b.priority - a.priority);
  const selected: PriceActionEvent[] = [];
  for (const event of candidates) {
    if (selected.some((item) => Math.abs(item.index - event.index) <= 1 && item.priority >= event.priority)) continue;
    selected.push(event);
    if (selected.length >= maxEvents) break;
  }
  return selected.sort((a, b) => a.index - b.index);
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export interface VolumeComparisonDay {
  date: number;
  label: string;
  total_volume: number;
  same_period_volume: number;
  bars: number;
  is_latest: boolean;
}

export interface VolumeComparison {
  days: VolumeComparisonDay[];
  same_period_average: number | null;
  ratio: number | null;
}

export function buildVolumeComparison(candles: Candle[]): VolumeComparison {
  const groups = new Map<number, Candle[]>();
  for (const candle of candles) {
    const date = candleDateKey(candle);
    const list = groups.get(date) ?? [];
    list.push(candle);
    groups.set(date, list);
  }
  const ordered = [...groups.entries()]
    .map(([date, items]) => [date, [...items].sort((a, b) => a.time_key - b.time_key)] as [number, Candle[]])
    .sort((a, b) => a[0] - b[0]);
  if (!ordered.length) return { days: [], same_period_average: null, ratio: null };
  const [latestDate, latestItems] = ordered[ordered.length - 1]!;
  const elapsedBars = latestItems.length;
  const days = ordered.map(([date, items]) => {
    const samePeriodItems = items.slice(0, elapsedBars);
    return {
      date,
      label: formatDateLabel(date),
      total_volume: items.reduce((sum, item) => sum + item.volume, 0),
      same_period_volume: samePeriodItems.reduce((sum, item) => sum + item.volume, 0),
      bars: items.length,
      is_latest: date === latestDate
    };
  });
  const previous = days.filter((item) => !item.is_latest && item.same_period_volume > 0).slice(-5);
  const samePeriodAverage = previous.length
    ? previous.reduce((sum, item) => sum + item.same_period_volume, 0) / previous.length
    : null;
  const latestSamePeriod = days.find((item) => item.is_latest)?.same_period_volume ?? null;
  return {
    days: days.slice(-6),
    same_period_average: samePeriodAverage,
    ratio: samePeriodAverage && latestSamePeriod ? latestSamePeriod / samePeriodAverage : null
  };
}

function formatDateLabel(date: number): string {
  const text = String(date).padStart(8, '0');
  return `${text.slice(4, 6)}-${text.slice(6, 8)}`;
}
