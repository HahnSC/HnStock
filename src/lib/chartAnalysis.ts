import { isForexSymbol, tradingDateKey } from './market';
import { isDailyPlusTimeframe, isSubminuteTimeframe, timeframeConfigs } from './timeframes';
import type {
  Candle,
  ChartMarker,
  ChartOverlayLine,
  ChartOverlayPoint,
  IntradayAnalysis,
  PaAnchorMode,
  Timeframe
} from './types';

export interface ChartOverlayBundle {
  lines: ChartOverlayLine[];
  markers: ChartMarker[];
}

export interface HigherTimeframeChannelInput {
  timeframe: '60m' | '240m' | '1D';
  durationMs: number;
  candles: Candle[];
}

export interface AnchorTimeframeInput {
  timeframe: Timeframe;
  label: string;
  durationMs: number;
  candles: Candle[];
}

export interface MultiTimeframePaOptions {
  anchorMode?: PaAnchorMode;
  anchorSeries?: AnchorTimeframeInput[];
  higherTimeframeChannels?: HigherTimeframeChannelInput[];
  dailyCandles?: Candle[];
  symbol?: string;
  priceDigits?: number;
  volumeSupported?: boolean;
}

export interface MultiTimeframePaEvaluation {
  overlays: ChartOverlayBundle;
  analysis: IntradayAnalysis;
}

type EnabledOverlays = Record<string, boolean>;

interface Pivot {
  index: number;
  price: number;
  type: 'high' | 'low';
}

interface KeyLevelZone {
  key: string;
  label: string;
  price: number;
  kind: 'support' | 'resistance' | 'magnet';
  weight: number;
  sourceTimeframe: string;
  zoneWidth?: number | undefined;
  confluentWith?: string | undefined;
}

interface FibLevelComputed {
  ratio: number;
  price: number;
  color: string;
  confluentWith: string | null;
}

interface FibSetupCandidate {
  timeframe: Timeframe;
  label: string;
  candles: Candle[];
  startIndex: number;
  endIndex: number;
  startCandle: Candle;
  endCandle: Candle;
  upwardSwing: boolean;
  high: number;
  low: number;
  range: number;
  retracement: number;
  atr: number;
  score: number;
  isHigherTimeframe: boolean;
  levels: FibLevelComputed[];
}

interface ChannelSummary {
  timeframeLabel: string;
  kind: '上升通道' | '下降通道' | '震荡通道';
  direction: 'up' | 'down' | 'flat';
  upperNow: number;
  midNow: number;
  lowerNow: number;
  averageWidth: number;
}

interface SwingAssessment {
  structure: string;
  direction: 'up' | 'down' | 'flat';
  regimeLabel: string;
  regimeColor: string;
  tightChannel: boolean;
  swings: Pivot[];
  ema20: number | null;
  ema50: number | null;
  ema20SlopeAtr: number;
  atr: number;
  atrPct: number | null;
  score: number;
}

export function candleDateKey(candle: Candle, symbol = ''): number {
  if (symbol && isForexSymbol(symbol)) {
    return tradingDateKey(symbol, candle.time_key);
  }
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

export function supportsIntradaySessionVwap(timeframe: Timeframe, volumeSupported = true): boolean {
  if (!volumeSupported) return false;
  return timeframeConfigs[timeframe].durationMs <= 30 * 60_000;
}

export function anchorTimeframesForSelection(timeframe: Timeframe, anchorMode: PaAnchorMode = 'auto'): Timeframe[] {
  if (anchorMode === 'local') return [];
  const currentDuration = timeframeConfigs[timeframe].durationMs;
  if (anchorMode !== 'auto') {
    const targetDuration = timeframeConfigs[anchorMode].durationMs;
    if (targetDuration > currentDuration) {
      const extras: Timeframe[] = anchorMode === '30m'
        ? ['60m', '1D']
        : anchorMode === '60m'
          ? ['240m', '1D']
          : anchorMode === '240m'
            ? ['1D']
            : ['1M'];
      return uniqueTimeframes([anchorMode, ...extras.filter((tf) => timeframeConfigs[tf].durationMs > currentDuration)]);
    }
  }

  if (isSubminuteTimeframe(timeframe)) {
    return ['30m', '60m', '1D'];
  }
  if (timeframe === '1m' || timeframe === '3m' || timeframe === '5m') {
    return ['60m', '240m', '30m', '1D'];
  }
  if (timeframe === '10m' || timeframe === '15m') {
    return ['60m', '240m', '1D'];
  }
  if (timeframe === '30m') {
    return ['240m', '60m', '1D'];
  }
  if (timeframe === '60m' || timeframe === '120m' || timeframe === '180m') {
    return ['240m', '1D', '1M'];
  }
  if (timeframe === '240m') {
    return ['1D', '1M'];
  }
  if (timeframe === '1D' || timeframe === '1W') {
    return ['1M'];
  }
  return [];
}

function uniqueTimeframes(items: Timeframe[]): Timeframe[] {
  return [...new Set(items)];
}

export function buildMinuteOverlays(
  candles: Candle[],
  enabled: EnabledOverlays,
  priceActionCandles: Candle[] = candles
): ChartOverlayBundle {
  return evaluateMultiTimeframePriceAction(candles, enabled, priceActionCandles, '5m', {
    anchorMode: 'local'
  }).overlays;
}

export function buildDailyOverlays(
  candles: Candle[],
  enabled: EnabledOverlays,
  priceActionCandles: Candle[] = candles
): ChartOverlayBundle {
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];
  const tickSize = inferTickSize(candles);
  const atr = computeLatestAtr(priceActionCandles, 14, tickSize);
  if (enabled['d:ma']) {
    pushLine(lines, movingAverageOverlay(candles, 20, 'd-ma20', 'MA20', '#38bdf8'));
    pushLine(lines, movingAverageOverlay(candles, 60, 'd-ma60', 'MA60', '#f59e0b'));
  }
  if (enabled['d:bollinger']) lines.push(...bollingerOverlays(candles));
  if (enabled['d:donchian']) lines.push(...donchianOverlays(candles));
  if (enabled['d:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, 'd', 140, 3, tickSize));
  const channelResult = enabled['d:channel']
    ? channelOverlayWithSummary(priceActionCandles, 'd', 120, { tickSize })
    : null;
  if (channelResult) pushPattern(lines, markers, channelResult.bundle);

  const keyLevels: KeyLevelZone[] = [];
  if (channelResult) addChannelKeyLevels(keyLevels, channelResult.summary);
  const fibSetup = selectBestFibonacciSetup(
    candles,
    priceActionCandles,
    '1D',
    'local',
    [],
    tickSize
  );
  if (fibSetup) {
    addFibKeyLevels(keyLevels, fibSetup);
    if (enabled['d:fibonacci']) {
      pushPattern(lines, markers, renderFibonacciBundle(candles, 'd', fibSetup, false, tickSize));
    }
  }
  const srBundle = buildStructuralLevels(candles, priceActionCandles, '1D', [], [], '', tickSize, atr);
  keyLevels.push(...srBundle.zones);
  if (enabled['d:pa']) {
    pushPattern(
      lines,
      markers,
      priceActionOverlay(priceActionCandles, 'd', 150, 3, {
        compactLabels: false,
        tickSize,
        keyLevels,
        htfBias: 0,
        subminute: false
      }).bundle
    );
  }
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
  const tickSize = inferTickSize(candles);
  if (enabled['m:ma']) {
    pushLine(lines, movingAverageOverlay(candles, 3, 'm-ma3', 'MA3', '#38bdf8'));
    pushLine(lines, movingAverageOverlay(candles, 6, 'm-ma6', 'MA6', '#f59e0b'));
    pushLine(lines, movingAverageOverlay(candles, 12, 'm-ma12', 'MA12', '#a78bfa'));
  }
  const keyLevels: KeyLevelZone[] = [];
  if (support !== null && support > 0) {
    keyLevels.push({ key: 'm-sup', label: '月线支撑', price: support, kind: 'support', weight: 3, sourceTimeframe: '1M' });
  }
  if (resistance !== null && resistance > 0) {
    keyLevels.push({ key: 'm-res', label: '月线压力', price: resistance, kind: 'resistance', weight: 3, sourceTimeframe: '1M' });
  }
  if (enabled['m:support']) {
    pushLine(lines, horizontalOverlay(candles, support, 'm-support', '月线支撑', '#4ade80', 'dashed'));
    pushLine(lines, horizontalOverlay(candles, resistance, 'm-resistance', '月线压力', '#f87171', 'dashed'));
  }
  if (enabled['m:triangle']) pushPattern(lines, markers, triangleOverlay(priceActionCandles, 'm', 32, 1, tickSize));
  const channelResult = enabled['m:channel']
    ? channelOverlayWithSummary(priceActionCandles, 'm', 30, { tickSize, minWindow: 12 })
    : null;
  if (channelResult) {
    addChannelKeyLevels(keyLevels, channelResult.summary);
    pushPattern(lines, markers, channelResult.bundle);
  }
  const fibSetup = selectBestFibonacciSetup(
    candles,
    priceActionCandles,
    '1M',
    'local',
    [],
    tickSize
  );
  if (fibSetup) {
    addFibKeyLevels(keyLevels, fibSetup);
    if (enabled['m:fibonacci']) {
      pushPattern(lines, markers, renderFibonacciBundle(candles, 'm', fibSetup, false, tickSize));
    }
  }
  if (enabled['m:pa']) {
    pushPattern(
      lines,
      markers,
      priceActionOverlay(priceActionCandles, 'm', 36, 1, {
        compactLabels: false,
        tickSize,
        keyLevels,
        htfBias: 0,
        subminute: false,
        minWindow: 12
      }).bundle
    );
  }
  return { lines, markers };
}

export function buildTimeframeOverlays(
  candles: Candle[],
  enabled: EnabledOverlays,
  priceActionCandles: Candle[],
  timeframe: Timeframe,
  higherOrOptions: HigherTimeframeChannelInput[] | MultiTimeframePaOptions = []
): ChartOverlayBundle {
  const options: MultiTimeframePaOptions = Array.isArray(higherOrOptions)
    ? { higherTimeframeChannels: higherOrOptions, anchorMode: higherOrOptions.length ? 'auto' : 'local' }
    : higherOrOptions;
  return evaluateMultiTimeframePriceAction(candles, enabled, priceActionCandles, timeframe, options).overlays;
}

export function evaluateMultiTimeframePriceAction(
  candles: Candle[],
  enabled: EnabledOverlays,
  priceActionCandles: Candle[],
  timeframe: Timeframe,
  options: MultiTimeframePaOptions = {}
): MultiTimeframePaEvaluation {
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];
  const symbol = options.symbol ?? '';
  const priceDigits = options.priceDigits ?? inferPriceDigits(candles);
  const tickSize = Math.pow(10, -Math.max(0, Math.min(8, priceDigits)));
  const volumeSupported = options.volumeSupported ?? candles.some((item) => item.volume > 0);
  const compactLabels = enabled['5m:compact-labels'] === true;
  const subminute = isSubminuteTimeframe(timeframe);
  const subdaily = !isDailyPlusTimeframe(timeframe);
  const anchorMode: PaAnchorMode = options.anchorMode ?? 'auto';
  const anchorSeries = (options.anchorSeries ?? []).filter((item) => item.candles.length >= 12);
  const dailyCandles = options.dailyCandles ?? anchorSeries.find((item) => item.timeframe === '1D')?.candles ?? [];
  const paCandles = priceActionCandles.length ? priceActionCandles : candles;

  if (!candles.length) {
    return {
      overlays: { lines, markers },
      analysis: emptyAnalysis(candles)
    };
  }

  const detailAtr = computeLatestAtr(paCandles, 14, tickSize);
  const keyLevels: KeyLevelZone[] = [];

  // 1. Session VWAP (only for <= 30m with usable volume) & EMA20 / EMA50
  const vwapSupported = supportsIntradaySessionVwap(timeframe, volumeSupported);
  const sessionVwap = vwapSupported ? computeSessionVwap(candles, symbol) : null;
  if (vwapSupported && sessionVwap !== null && sessionVwap.latest > 0) {
    keyLevels.push({
      key: 'session-vwap',
      label: '日内VWAP',
      price: sessionVwap.latest,
      kind: 'magnet',
      weight: 2,
      sourceTimeframe: timeframeConfigs[timeframe].shortLabel
    });
    if (enabled['5m:vwap']) {
      pushLine(lines, makeLine('5m-vwap', '分时VWAP', '#f472b6', sessionVwap.points, 'solid', 2));
    }
  }

  const ema20Series = computeEmaSeries(candles, 20);
  const ema50Period = candles.length >= 50 ? 50 : 21;
  const ema50Series = computeEmaSeries(candles, ema50Period);
  const latestEma20 = ema20Series.at(-1) ?? null;
  const latestEma50 = candles.length >= 21 ? (ema50Series.at(-1) ?? null) : null;
  const emaSlopeSpan = Math.min(8, Math.max(0, ema20Series.length - 1));
  const localEmaSlopeAtr = latestEma20 !== null && emaSlopeSpan > 0 && detailAtr > 0
    ? (latestEma20 - ema20Series[ema20Series.length - 1 - emaSlopeSpan]!) / (detailAtr * emaSlopeSpan)
    : 0;
  if (latestEma20 !== null && latestEma20 > 0 && Math.abs(localEmaSlopeAtr) > 0.035) {
    keyLevels.push({
      key: 'local-ema20',
      label: 'EMA20',
      price: latestEma20,
      kind: localEmaSlopeAtr > 0 ? 'support' : 'resistance',
      weight: 1.6,
      sourceTimeframe: timeframeConfigs[timeframe].shortLabel,
      zoneWidth: detailAtr * 0.35
    });
  }
  if (enabled['5m:ma']) {
    pushLine(lines, emaOverlayFromValues(candles, ema20Series, 12, 'tf-ema20', 'EMA20', '#38bdf8', 'solid', 2));
    if (candles.length >= 21) {
      pushLine(
        lines,
        emaOverlayFromValues(
          candles,
          ema50Series,
          21,
          'tf-ema50',
          ema50Period === 50 ? 'EMA50' : 'EMA21',
          '#f59e0b',
          'dashed',
          1
        )
      );
    }
  }

  // 2. Assess Higher-Timeframe Bias & Structural Channels
  const htfAssessments = anchorSeries
    .filter((item) => item.durationMs > timeframeConfigs[timeframe].durationMs)
    .map((item) => ({
      input: item,
      assessment: assessTimeframeSwings(item.candles, tickSize)
    }));

  const activeChannels: ChannelSummary[] = [];
  const allowLocalGeometry = anchorMode === 'local' || !subminute;

  const htfChannelInputs: HigherTimeframeChannelInput[] = options.higherTimeframeChannels
    ?? buildDefaultHtfChannelInputs(timeframe, anchorMode, anchorSeries);

  if (allowLocalGeometry) {
    const localLookback = timeframe === '1D' ? 120 : isDailyPlusTimeframe(timeframe) ? 36 : 88;
    const localPivotWidth = timeframe === '1D' ? 3 : isDailyPlusTimeframe(timeframe) ? 1 : 2;
    const localTriangleLookback = timeframe === '1D' ? 140 : isDailyPlusTimeframe(timeframe) ? 36 : 112;

    if (enabled['5m:triangle']) {
      const tri = triangleOverlay(paCandles, `tf-${timeframe}`, localTriangleLookback, localPivotWidth, tickSize);
      if (tri) pushPattern(lines, markers, tri);
    }

    const localChannel = channelOverlayWithSummary(paCandles, `tf-${timeframe}`, localLookback, {
      pivotWidth: localPivotWidth,
      tickSize,
      minWindow: isDailyPlusTimeframe(timeframe) ? 14 : 18
    });
    if (localChannel) {
      activeChannels.push(localChannel.summary);
      addChannelKeyLevels(keyLevels, localChannel.summary);
      if (enabled['5m:channel']) {
        pushPattern(lines, markers, localChannel.bundle);
      }
    }
  }

  for (const higher of htfChannelInputs) {
    if (higher.candles.length < 18) continue;
    const labelPrefix = higher.timeframe === '60m' ? '1H' : higher.timeframe === '240m' ? '4H' : '1D';
    const color = higher.timeframe === '60m' ? '#38bdf8' : higher.timeframe === '240m' ? '#f59e0b' : '#34d399';
    const htfLookback = higher.timeframe === '60m' ? 88 : higher.timeframe === '240m' ? 64 : 96;
    const markerFraction = higher.timeframe === '60m' ? 0.68 : higher.timeframe === '240m' ? 0.84 : 0.56;
    const projected = channelOverlayWithSummary(
      higher.candles,
      `htf-${higher.timeframe}`,
      htfLookback,
      {
        labelPrefix,
        color,
        pivotWidth: higher.timeframe === '1D' ? 3 : 2,
        projectTo: candles.at(-1),
        detailCandles: candles,
        projectionStepMs: higher.durationMs,
        markerFraction,
        tickSize
      }
    );
    if (projected) {
      activeChannels.push(projected.summary);
      addChannelKeyLevels(keyLevels, projected.summary);
      if (enabled['5m:channel']) {
        pushPattern(lines, markers, projected.bundle);
      }
    }
  }

  // 3. Multi-Timeframe Fibonacci Selection & Confluence
  const fibSetup = selectBestFibonacciSetup(
    candles,
    paCandles,
    timeframe,
    anchorMode,
    anchorSeries,
    tickSize
  );
  if (fibSetup) {
    addFibKeyLevels(keyLevels, fibSetup);
    if (enabled['5m:fibonacci']) {
      pushPattern(lines, markers, renderFibonacciBundle(candles, `tf-${timeframe}`, fibSetup, compactLabels, tickSize));
    }
  }

  // 4. Structural Support & Resistance (PDH/PDL + Anchor Major Swings)
  const srLevels = buildStructuralLevels(
    candles,
    paCandles,
    timeframe,
    anchorMode === 'local' ? [] : anchorSeries,
    anchorMode === 'local' ? [] : dailyCandles,
    symbol,
    tickSize,
    detailAtr
  );
  keyLevels.push(...srLevels.zones);
  if (enabled['5m:range']) {
    lines.push(...srLevels.lines);
  }

  // 5. Compute Higher-Timeframe Directional Bias before Local Trigger Evaluation
  const htfSummary = summarizeHigherTimeframeContext(
    htfAssessments,
    activeChannels.filter((item) => item.timeframeLabel !== ''),
    fibSetup
  );

  // 6. Local Swing Assessment & Location-Filtered Price Action Events
  const localSwing = assessTimeframeSwings(paCandles, tickSize);
  const localPivotWidth = timeframe === '1D' ? 3 : isDailyPlusTimeframe(timeframe) ? 1 : 2;
  const localPaLookback = timeframe === '1D' ? 150 : isDailyPlusTimeframe(timeframe) ? 36 : 112;
  const paResult = priceActionOverlay(paCandles, `tf-${timeframe}`, localPaLookback, localPivotWidth, {
    compactLabels,
    tickSize,
    keyLevels,
    htfBias: htfSummary.score,
    subminute,
    minWindow: isDailyPlusTimeframe(timeframe) ? 12 : 24
  });
  if (enabled['5m:pa'] && paResult.bundle) {
    pushPattern(lines, markers, paResult.bundle);
  }

  // 7. Synthesize 3-Layer Multi-Timeframe PA Assessment
  const analysis = buildMultiTimeframeAnalysis({
    candles,
    paCandles,
    timeframe,
    subdaily,
    volumeSupported,
    priceDigits,
    tickSize,
    detailAtr,
    localSwing,
    latestEma20,
    latestEma50,
    sessionVwap: sessionVwap?.latest ?? null,
    htfSummary,
    fibSetup,
    srLevels,
    keyLevels,
    paSignals: paResult.signals,
    anchorMode
  });

  return {
    overlays: { lines, markers },
    analysis
  };
}

function buildDefaultHtfChannelInputs(
  timeframe: Timeframe,
  anchorMode: PaAnchorMode,
  anchorSeries: AnchorTimeframeInput[]
): HigherTimeframeChannelInput[] {
  if (anchorMode === 'local' || isDailyPlusTimeframe(timeframe)) return [];
  const currentDuration = timeframeConfigs[timeframe].durationMs;
  const targets: Array<'60m' | '240m' | '1D'> = currentDuration < 60 * 60_000
    ? ['60m', '240m']
    : currentDuration < 240 * 60_000
      ? ['240m', '1D']
      : ['1D'];
  return targets
    .map((target) => {
      const found = anchorSeries.find((item) => item.timeframe === target);
      if (!found || found.candles.length < 18) return null;
      return {
        timeframe: target,
        durationMs: found.durationMs,
        candles: found.candles
      } satisfies HigherTimeframeChannelInput;
    })
    .filter((item): item is HigherTimeframeChannelInput => Boolean(item));
}

function emptyAnalysis(candles: Candle[]): IntradayAnalysis {
  return {
    state: '数据不足',
    score: 0,
    confidence: '低',
    close: candles.at(-1)?.close ?? null,
    vwap: null,
    vwap_distance_pct: null,
    ma_fast: null,
    ma_slow: null,
    volume_ratio: null,
    rsi14: null,
    atr_pct: null,
    breakout: false,
    breakdown: false,
    structure: '未知',
    evidence: ['K 线样本不足，等待更多已收盘数据'],
    risks: ['样本过少时不输出方向性 PA 判断'],
    htf_context: null,
    htf_score: null,
    key_location: null,
    ltf_trigger: null,
    active_fib_summary: null,
    key_level_status: null,
    anchor_label: null,
    alignment: 'neutral'
  };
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
    if (previous && previous.time_key === item.time_key && previous.date === item.date) {
      valid[valid.length - 1] = item;
      continue;
    }
    if (previous && item.time_key < previous.time_key) continue;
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

function inferPriceDigits(candles: Candle[]): number {
  const close = candles.at(-1)?.close ?? 0;
  if (close <= 0) return 3;
  if (close >= 500) return 2;
  if (close >= 20) return 2;
  if (close >= 3) return 3;
  if (close >= 0.1) return 3;
  return 5;
}

function inferTickSize(candles: Candle[]): number {
  return Math.pow(10, -inferPriceDigits(candles));
}

function computeAtrSeries(candles: Candle[], period = 14): number[] {
  if (!candles.length) return [];
  const trs: number[] = [];
  for (let index = 0; index < candles.length; index += 1) {
    const current = candles[index]!;
    const highLow = Math.max(0, current.high - current.low);
    if (index === 0) {
      trs.push(highLow);
      continue;
    }
    const prevClose = candles[index - 1]!.close;
    trs.push(Math.max(highLow, Math.abs(current.high - prevClose), Math.abs(current.low - prevClose)));
  }
  const out: number[] = [];
  let rolling = 0;
  const seedLen = Math.min(period, trs.length);
  for (let index = 0; index < trs.length; index += 1) {
    if (index < seedLen) {
      rolling += trs[index]!;
      out.push(rolling / (index + 1));
    } else {
      const prev = out[index - 1]!;
      out.push((prev * (period - 1) + trs[index]!) / period);
    }
  }
  return out;
}

function computeLatestAtr(candles: Candle[], period = 14, tickSize = 0.001): number {
  const series = computeAtrSeries(candles, period);
  const last = series.at(-1) ?? 0;
  if (last > 0 && Number.isFinite(last)) return Math.max(last, tickSize * 2);
  const ranges = candles.slice(-30).map((item) => item.high - item.low).filter((v) => v > 0);
  return Math.max(median(ranges) ?? tickSize * 4, tickSize * 2);
}

function computeEmaSeries(candles: Candle[], period: number): number[] {
  if (!candles.length || period <= 0) return [];
  const alpha = 2 / (period + 1);
  const out: number[] = [];
  const seedCount = Math.min(period, candles.length);
  let sum = 0;
  for (let index = 0; index < candles.length; index += 1) {
    const close = candles[index]!.close;
    if (index < seedCount) {
      sum += close;
      out.push(sum / (index + 1));
    } else {
      out.push(out[index - 1]! * (1 - alpha) + close * alpha);
    }
  }
  return out;
}

function emaOverlayFromValues(
  candles: Candle[],
  values: number[],
  minBars: number,
  key: string,
  label: string,
  color: string,
  lineStyle: 'solid' | 'dashed' | 'dotted',
  lineWidth: number
): ChartOverlayLine | null {
  if (candles.length < minBars || values.length !== candles.length) return null;
  const start = Math.max(0, minBars - 1);
  const points: ChartOverlayPoint[] = [];
  for (let index = start; index < candles.length; index += 1) {
    points.push(point(candles[index]!, values[index]!));
  }
  return makeLine(key, label, color, points, lineStyle, lineWidth);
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

function computeSessionVwap(
  candles: Candle[],
  symbol = ''
): { points: ChartOverlayPoint[]; latest: number } | null {
  const points: ChartOverlayPoint[] = [];
  let sessionDate = 0;
  let pv = 0;
  let volumeSum = 0;
  let latest = 0;
  for (const candle of candles) {
    const date = candleDateKey(candle, symbol);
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
    latest = pv / volumeSum;
    points.push(point(candle, latest));
  }
  if (!points.length || !(latest > 0)) return null;
  return { points, latest };
}

function horizontalOverlay(
  candles: Candle[],
  value: number | null,
  key: string,
  label: string,
  color: string,
  lineStyle: 'solid' | 'dashed' | 'dotted',
  startIndex = 0
): ChartOverlayLine | null {
  if (value === null || !(value > 0) || candles.length < 2) return null;
  const clampedStart = Math.min(candles.length - 2, Math.max(0, startIndex));
  return makeLine(
    key,
    label,
    color,
    [point(candles[clampedStart]!, value), point(candles[candles.length - 1]!, value)],
    lineStyle,
    1
  );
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

// --- ATR-ZigZag Swing Engine ---

function extractZigZagSwings(
  candles: Candle[],
  atrMultiplier = 1.9,
  minBars = 2,
  tickSize = 0.001
): Pivot[] {
  if (candles.length < 6) return [];
  const atrSeries = computeAtrSeries(candles, 14);
  const confirmed: Pivot[] = [];

  let direction: 'up' | 'down' | null = null;
  let highIdx = 0;
  let highPrice = candles[0]!.high;
  let lowIdx = 0;
  let lowPrice = candles[0]!.low;

  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index]!;
    const atr = Math.max(atrSeries[index] ?? 0, tickSize * 2);
    const threshold = Math.max(atr * atrMultiplier, tickSize * 5);

    if (direction === null) {
      if (candle.high > highPrice) {
        highPrice = candle.high;
        highIdx = index;
      }
      if (candle.low < lowPrice) {
        lowPrice = candle.low;
        lowIdx = index;
      }
      if (highPrice - lowPrice >= threshold && Math.abs(highIdx - lowIdx) >= 1) {
        if (highIdx > lowIdx) {
          confirmed.push({ index: lowIdx, price: lowPrice, type: 'low' });
          direction = 'up';
        } else {
          confirmed.push({ index: highIdx, price: highPrice, type: 'high' });
          direction = 'down';
        }
      }
      continue;
    }

    if (direction === 'up') {
      if (candle.high >= highPrice) {
        highPrice = candle.high;
        highIdx = index;
      } else if (highPrice - candle.low >= threshold && index - highIdx >= minBars) {
        confirmed.push({ index: highIdx, price: highPrice, type: 'high' });
        direction = 'down';
        lowIdx = index;
        lowPrice = candle.low;
      }
    } else {
      if (candle.low <= lowPrice) {
        lowPrice = candle.low;
        lowIdx = index;
      } else if (candle.high - lowPrice >= threshold && index - lowIdx >= minBars) {
        confirmed.push({ index: lowIdx, price: lowPrice, type: 'low' });
        direction = 'up';
        highIdx = index;
        highPrice = candle.high;
      }
    }
  }

  // Append developing impulse extreme if significant move occurred after the last confirmed pivot
  const lastAtr = Math.max(atrSeries.at(-1) ?? 0, tickSize * 2);
  if (confirmed.length > 0) {
    const last = confirmed[confirmed.length - 1]!;
    if (last.type === 'low' && highIdx > last.index && highPrice - last.price >= Math.max(lastAtr * 1.8, tickSize * 6)) {
      confirmed.push({ index: highIdx, price: highPrice, type: 'high' });
    } else if (last.type === 'high' && lowIdx > last.index && last.price - lowIdx * 0 > 0 && last.price - lowPrice >= Math.max(lastAtr * 1.8, tickSize * 6)) {
      confirmed.push({ index: lowIdx, price: lowPrice, type: 'low' });
    }
  } else if (highPrice - lowPrice >= Math.max(lastAtr * 2.0, tickSize * 8) && highIdx !== lowIdx) {
    if (lowIdx < highIdx) {
      confirmed.push({ index: lowIdx, price: lowPrice, type: 'low' }, { index: highIdx, price: highPrice, type: 'high' });
    } else {
      confirmed.push({ index: highIdx, price: highPrice, type: 'high' }, { index: lowIdx, price: lowPrice, type: 'low' });
    }
  }

  return confirmed;
}

function assessTimeframeSwings(candles: Candle[], tickSize: number): SwingAssessment {
  const latest = candles.at(-1);
  if (!latest || candles.length < 10) {
    return {
      structure: '样本不足',
      direction: 'flat',
      regimeLabel: '震荡区间',
      regimeColor: '#94a3b8',
      tightChannel: false,
      swings: [],
      ema20: latest?.close ?? null,
      ema50: null,
      ema20SlopeAtr: 0,
      atr: tickSize * 4,
      atrPct: null,
      score: 0
    };
  }

  const atr = computeLatestAtr(candles, 14, tickSize);
  const atrPct = latest.close > 0 ? (atr / latest.close) * 100 : null;
  const ema20Series = computeEmaSeries(candles, 20);
  const ema50Series = candles.length >= 50 ? computeEmaSeries(candles, 50) : [];
  const ema20 = ema20Series.at(-1) ?? latest.close;
  const ema50 = ema50Series.length ? (ema50Series.at(-1) ?? null) : null;
  const slopeLookback = Math.min(8, ema20Series.length - 1);
  const ema20SlopeAtr = slopeLookback > 0 && atr > 0
    ? (ema20 - ema20Series[ema20Series.length - 1 - slopeLookback]!) / (atr * slopeLookback)
    : 0;

  const recentWindow = candles.slice(-160);
  const swings = extractZigZagSwings(recentWindow, 1.85, 2, tickSize);
  const highs = swings.filter((item) => item.type === 'high');
  const lows = swings.filter((item) => item.type === 'low');
  const regime = classifyPriceActionRegime(candles, atr);

  let structure = '震荡区间';
  let swingDir: 'up' | 'down' | 'flat' = 'flat';
  let score = 0;

  if (highs.length >= 2 && lows.length >= 2) {
    const hPrev = highs[highs.length - 2]!;
    const hLast = highs[highs.length - 1]!;
    const lPrev = lows[lows.length - 2]!;
    const lLast = lows[lows.length - 1]!;
    const stepTol = Math.max(atr * 0.15, tickSize * 2);

    const hh = hLast.price > hPrev.price + stepTol;
    const lh = hLast.price < hPrev.price - stepTol;
    const hl = lLast.price > lPrev.price + stepTol;
    const ll = lLast.price < lPrev.price - stepTol;

    const brokeBelowLastLow = latest.close < lLast.price - stepTol;
    const brokeAboveLastHigh = latest.close > hLast.price + stepTol;

    if ((hh && hl && !brokeBelowLastLow) || (hl && brokeAboveLastHigh)) {
      const upLegSpan = hLast.price - lLast.price;
      const retraceFromHigh = upLegSpan > stepTol && !brokeAboveLastHigh
        ? (hLast.price - latest.close) / upLegSpan
        : 0;
      if (retraceFromHigh >= 0.5 && latest.close < ema20) {
        structure = '多头深回撤/转弱';
        swingDir = 'flat';
      } else if (retraceFromHigh >= 0.382 && latest.close < ema20) {
        structure = '多头波段回撤';
        swingDir = 'flat';
        score += 8;
      } else {
        structure = regime.tight ? '多头窄通道' : '上升波段 (HH/HL)';
        swingDir = 'up';
        score += regime.tight ? 34 : 26;
      }
    } else if ((lh && ll && !brokeAboveLastHigh) || (lh && brokeBelowLastLow)) {
      const downLegSpan = hLast.price - lLast.price;
      const reboundFromLow = downLegSpan > stepTol && !brokeBelowLastLow
        ? (latest.close - lLast.price) / downLegSpan
        : 0;
      if (reboundFromLow >= 0.5 && latest.close > ema20) {
        structure = '空头深反弹/转强';
        swingDir = 'flat';
      } else if (reboundFromLow >= 0.382 && latest.close > ema20) {
        structure = '空头波段反弹';
        swingDir = 'flat';
        score -= 8;
      } else {
        structure = regime.tight ? '空头窄通道' : '下降波段 (LH/LL)';
        swingDir = 'down';
        score -= regime.tight ? 34 : 26;
      }
    } else if (hh && hl && brokeBelowLastLow) {
      structure = '多头结构破位';
      swingDir = 'down';
      score -= 16;
    } else if (lh && ll && brokeAboveLastHigh) {
      structure = '空头结构反转';
      swingDir = 'up';
      score += 16;
    } else if (lh && hl) {
      structure = '收敛整理 (LH/HL)';
      swingDir = 'flat';
    } else {
      structure = regime.direction === 'up'
        ? '宽幅偏多震荡'
        : regime.direction === 'down'
          ? '宽幅偏空震荡'
          : '区间震荡';
      swingDir = regime.direction;
      score += regime.direction === 'up' ? 12 : regime.direction === 'down' ? -12 : 0;
    }
  } else if (swings.length >= 2) {
    const lastSwing = swings[swings.length - 1]!;
    const prevSwing = swings[swings.length - 2]!;
    const extraPrev = swings.length >= 3 ? swings[swings.length - 3]! : null;
    // Check whether price is in a healthy < 72% retracement of a dominant >= 2.5*ATR impulse leg
    if (prevSwing.type === 'low' && lastSwing.type === 'high' && lastSwing.price - prevSwing.price >= atr * 2.5) {
      const retrace = (lastSwing.price - latest.close) / (lastSwing.price - prevSwing.price);
      if (retrace >= -0.15 && retrace <= 0.72) {
        structure = retrace >= 0.15 ? '多头波段回撤' : '上升波段';
        swingDir = 'up';
        score += 22;
      }
    } else if (extraPrev && extraPrev.type === 'low' && prevSwing.type === 'high' && lastSwing.type === 'low' && prevSwing.price - extraPrev.price >= atr * 2.5) {
      const retrace = (prevSwing.price - Math.min(lastSwing.price, latest.close)) / (prevSwing.price - extraPrev.price);
      if (retrace >= 0.12 && retrace <= 0.74) {
        structure = '多头波段回撤';
        swingDir = 'up';
        score += 22;
      }
    } else if (prevSwing.type === 'high' && lastSwing.type === 'low' && prevSwing.price - lastSwing.price >= atr * 2.5) {
      const retrace = (latest.close - lastSwing.price) / (prevSwing.price - lastSwing.price);
      if (retrace >= -0.15 && retrace <= 0.72) {
        structure = retrace >= 0.15 ? '空头波段反弹' : '下降波段';
        swingDir = 'down';
        score -= 22;
      }
    } else if (extraPrev && extraPrev.type === 'high' && prevSwing.type === 'low' && lastSwing.type === 'high' && extraPrev.price - prevSwing.price >= atr * 2.5) {
      const retrace = (Math.max(lastSwing.price, latest.close) - prevSwing.price) / (extraPrev.price - prevSwing.price);
      if (retrace >= 0.12 && retrace <= 0.74) {
        structure = '空头波段反弹';
        swingDir = 'down';
        score -= 22;
      }
    }
    if (swingDir === 'flat' && regime.direction !== 'flat') {
      structure = regime.label;
      swingDir = regime.direction;
      score += regime.direction === 'up' ? (regime.tight ? 30 : 20) : (regime.tight ? -30 : -20);
    }
  } else if (regime.direction !== 'flat') {
    structure = regime.label;
    swingDir = regime.direction;
    score += regime.direction === 'up' ? (regime.tight ? 30 : 20) : (regime.tight ? -30 : -20);
  }

  const emaDistAtr = atr > 0 ? (latest.close - ema20) / atr : 0;
  if (emaDistAtr > 0.25 && ema20SlopeAtr > 0.04) {
    score += 14;
  } else if (emaDistAtr < -0.25 && ema20SlopeAtr < -0.04) {
    score -= 14;
  }
  if (ema50 !== null) {
    if (ema20 > ema50 + tickSize) score += 8;
    else if (ema20 < ema50 - tickSize) score -= 8;
  }

  return {
    structure,
    direction: swingDir,
    regimeLabel: regime.label,
    regimeColor: regime.color,
    tightChannel: regime.tight,
    swings,
    ema20,
    ema50,
    ema20SlopeAtr,
    atr,
    atrPct,
    score: Math.max(-60, Math.min(60, score))
  };
}

// --- Multi-Timeframe Fibonacci Engine ---

const FIB_RATIOS: Array<{ ratio: number; color: string }> = [
  { ratio: 0, color: '#e2e8f0' },
  { ratio: 0.236, color: '#f87171' },
  { ratio: 0.382, color: '#fb923c' },
  { ratio: 0.5, color: '#facc15' },
  { ratio: 0.618, color: '#4ade80' },
  { ratio: 0.786, color: '#38bdf8' },
  { ratio: 1, color: '#a78bfa' }
];

function selectBestFibonacciSetup(
  detailCandles: Candle[],
  localPaCandles: Candle[],
  timeframe: Timeframe,
  anchorMode: PaAnchorMode,
  anchorSeries: AnchorTimeframeInput[],
  tickSize: number
): FibSetupCandidate | null {
  const latestPrice = detailCandles.at(-1)?.close ?? localPaCandles.at(-1)?.close ?? 0;
  if (!(latestPrice > 0)) return null;

  const currentDuration = timeframeConfigs[timeframe].durationMs;
  const candidates: FibSetupCandidate[] = [];

  // Visible price span of the detail chart: fib setups whose range dwarfs this scale
  // produce levels the trader cannot use at the current zoom, so score them down.
  let detailHigh = -Infinity;
  let detailLow = Infinity;
  const spanProbe = detailCandles.slice(-160);
  for (const item of spanProbe) {
    if (item.high > detailHigh) detailHigh = item.high;
    if (item.low < detailLow) detailLow = item.low;
  }
  const detailSpan = detailHigh > detailLow ? detailHigh - detailLow : 0;

  if (anchorMode !== 'local') {
    const desiredOrder = anchorTimeframesForSelection(timeframe, anchorMode);
    for (let rank = 0; rank < desiredOrder.length; rank += 1) {
      const targetTf = desiredOrder[rank]!;
      const series = anchorSeries.find((item) => item.timeframe === targetTf);
      if (!series || series.durationMs <= currentDuration || series.candles.length < 14) continue;
      const found = extractCandidateFibLegs(series.candles, series.timeframe, series.label, latestPrice, tickSize, true, rank, detailSpan);
      candidates.push(...found);
    }
  }

  const allowLocalFallback = anchorMode === 'local'
    || isDailyPlusTimeframe(timeframe)
    || timeframe === '240m'
    || (!isSubminuteTimeframe(timeframe) && candidates.length === 0 && anchorSeries.length === 0);

  if (allowLocalFallback && localPaCandles.length >= 16) {
    const localLabel = anchorMode === 'local' || isDailyPlusTimeframe(timeframe)
      ? ''
      : timeframeConfigs[timeframe].shortLabel.toUpperCase();
    const localFound = extractCandidateFibLegs(
      localPaCandles,
      timeframe,
      localLabel,
      latestPrice,
      tickSize,
      false,
      anchorMode === 'local' ? 0 : 3,
      detailSpan
    );
    candidates.push(...localFound);
  }

  if (!candidates.length) return null;
  candidates.sort((left, right) => right.score - left.score);
  const primary = candidates[0]!;

  // Check multi-timeframe Fibonacci confluence against distinct timeframes
  const otherTimeframeSetups = new Map<Timeframe, FibSetupCandidate>();
  for (const item of candidates.slice(1)) {
    if (item.timeframe === primary.timeframe) continue;
    if (!otherTimeframeSetups.has(item.timeframe)) {
      otherTimeframeSetups.set(item.timeframe, item);
    }
  }

  const detailAtr = computeLatestAtr(localPaCandles.length ? localPaCandles : detailCandles, 14, tickSize);
  const confluenceTol = Math.max(detailAtr * 0.38, primary.range * 0.018, tickSize * 3);

  for (const level of primary.levels) {
    if (level.ratio === 0 || level.ratio === 1) continue;
    for (const other of otherTimeframeSetups.values()) {
      const match = other.levels.find(
        (otherLevel) =>
          (otherLevel.ratio === 0.382 || otherLevel.ratio === 0.5 || otherLevel.ratio === 0.618 || otherLevel.ratio === 0.786)
          && Math.abs(otherLevel.price - level.price) <= confluenceTol
      );
      if (match) {
        const otherTag = other.label || timeframeConfigs[other.timeframe].shortLabel.toUpperCase();
        level.confluentWith = `${otherTag} ${(match.ratio * 100).toFixed(match.ratio === 0.5 ? 0 : 1)}%`;
        break;
      }
    }
  }

  return primary;
}

function extractCandidateFibLegs(
  sourceCandles: Candle[],
  timeframe: Timeframe,
  label: string,
  latestPrice: number,
  tickSize: number,
  isHigherTimeframe: boolean,
  priorityRank: number,
  detailSpan = 0
): FibSetupCandidate[] {
  const lookback = timeframe === '1D' ? 160 : timeframe === '1M' ? 48 : 140;
  const window = sourceCandles.slice(-lookback);
  if (window.length < 14) return [];

  const atr = computeLatestAtr(window, 14, tickSize);
  const minAmplitude = Math.max(atr * 2.2, tickSize * 10);
  const swings = extractZigZagSwings(window, 1.9, 2, tickSize);
  const rawPairs: Array<{ start: Pivot; end: Pivot }> = [];

  for (let index = Math.max(0, swings.length - 4); index < swings.length - 1; index += 1) {
    const start = swings[index]!;
    const end = swings[index + 1]!;
    if (start.type !== end.type && end.index > start.index) {
      rawPairs.push({ start, end });
    }
  }

  // Also include the overarching major swing over the recent structural window when swings fragmented a multi-leg impulse
  const majorWindowStart = Math.max(0, window.length - Math.min(window.length, 96));
  let majorHighIdx = majorWindowStart;
  let majorLowIdx = majorWindowStart;
  for (let index = majorWindowStart; index < window.length; index += 1) {
    if (window[index]!.high >= window[majorHighIdx]!.high) majorHighIdx = index;
    if (window[index]!.low <= window[majorLowIdx]!.low) majorLowIdx = index;
  }
  if (Math.abs(majorHighIdx - majorLowIdx) >= 3) {
    const upward = majorLowIdx < majorHighIdx;
    rawPairs.push({
      start: upward
        ? { index: majorLowIdx, price: window[majorLowIdx]!.low, type: 'low' }
        : { index: majorHighIdx, price: window[majorHighIdx]!.high, type: 'high' },
      end: upward
        ? { index: majorHighIdx, price: window[majorHighIdx]!.high, type: 'high' }
        : { index: majorLowIdx, price: window[majorLowIdx]!.low, type: 'low' }
    });
  }

  const results: FibSetupCandidate[] = [];
  const seen = new Set<string>();

  for (const pair of rawPairs) {
    const key = `${pair.start.index}:${pair.end.index}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const upwardSwing = pair.start.type === 'low' && pair.end.type === 'high';
    const high = upwardSwing ? pair.end.price : pair.start.price;
    const low = upwardSwing ? pair.start.price : pair.end.price;
    const range = high - low;
    if (!(range >= minAmplitude)) continue;

    // Check post-end invalidation: if closed decisively past 100% origin, leg is broken;
    // if broke far past 0% (> 28% beyond end) and pulled back, a newer leg superseded it.
    let invalidated = false;
    for (let k = pair.end.index + 1; k < window.length; k += 1) {
      const c = window[k]!;
      if (upwardSwing) {
        if (c.close < low - atr * 0.18) {
          invalidated = true;
          break;
        }
        if (c.high > high + range * 0.28) {
          invalidated = true;
          break;
        }
      } else {
        if (c.close > high + atr * 0.18) {
          invalidated = true;
          break;
        }
        if (c.low < low - range * 0.28) {
          invalidated = true;
          break;
        }
      }
    }
    if (invalidated) continue;

    const retracement = upwardSwing ? (high - latestPrice) / range : (latestPrice - low) / range;
    if (retracement < -0.28 || retracement > 1.03) continue;

    // Score candidate
    let score = isHigherTimeframe ? 26 - priorityRank * 4 : 10;
    if (retracement >= 0.22 && retracement <= 0.80) {
      score += 30;
      if (retracement >= 0.35 && retracement <= 0.66) score += 12;
    } else if (retracement >= 0.06 && retracement < 0.22) {
      score += 16;
    } else if (retracement > 0.80 && retracement <= 0.96) {
      score += 14;
    } else {
      score += 8;
    }
    score += Math.min(16, (range / atr) * 2.2);
    const ageFromEnd = window.length - 1 - pair.end.index;
    // Stale swing ends lose relevance fast: a leg whose extreme printed dozens of bars ago
    // is usually superseded by newer structure even when price still sits inside its range.
    score -= Math.max(0, ageFromEnd - 22) * 0.55;
    // Scale mismatch: a swing several times larger than the detail chart's visible span
    // frames levels the trader cannot act on at this zoom.
    if (detailSpan > 0 && range > detailSpan * 2.6) {
      score -= Math.min(30, (range / detailSpan - 2.6) * 9);
    }

    const levels: FibLevelComputed[] = FIB_RATIOS.map((item) => ({
      ratio: item.ratio,
      price: upwardSwing ? high - range * item.ratio : low + range * item.ratio,
      color: item.color,
      confluentWith: null
    }));

    results.push({
      timeframe,
      label,
      candles: window,
      startIndex: pair.start.index,
      endIndex: pair.end.index,
      startCandle: window[pair.start.index]!,
      endCandle: window[pair.end.index]!,
      upwardSwing,
      high,
      low,
      range,
      retracement,
      atr,
      score,
      isHigherTimeframe,
      levels
    });
  }

  return results;
}

function resolveFibAnchorDetailIndex(
  detailCandles: Candle[],
  setup: FibSetupCandidate,
  which: 'start' | 'end',
  tickSize: number
): number {
  if (!detailCandles.length) return -1;
  const targetIndex = which === 'start' ? setup.startIndex : setup.endIndex;
  const targetCandle = which === 'start' ? setup.startCandle : setup.endCandle;
  const firstDetail = detailCandles[0]!;
  const isHigh = which === 'start' ? !setup.upwardSwing : setup.upwardSwing;
  const targetPrice = isHigh ? setup.high : setup.low;
  const priceTolerance = Math.max(setup.atr * 0.02, tickSize * 5);

  const pickExtreme = (indices: number[]): { idx: number; diff: number } | null => {
    if (!indices.length) return null;
    let bestIdx = indices[0]!;
    let bestVal = isHigh ? detailCandles[bestIdx]!.high : detailCandles[bestIdx]!.low;
    for (let i = 1; i < indices.length; i += 1) {
      const idx = indices[i]!;
      const value = isHigh ? detailCandles[idx]!.high : detailCandles[idx]!.low;
      if (isHigh ? value > bestVal : value < bestVal) {
        bestVal = value;
        bestIdx = idx;
      }
    }
    return { idx: bestIdx, diff: Math.abs(bestVal - targetPrice) };
  };

  if (!setup.isHigherTimeframe) {
    const exact = detailCandles.findIndex((item) => item.time_key === targetCandle.time_key);
    if (exact >= 0) return exact;
    if (targetCandle.time_key >= firstDetail.time_key) {
      return detailCandles.findIndex((item) => item.time_key >= targetCandle.time_key);
    }
    return -1;
  }

  const tfConfig = timeframeConfigs[setup.timeframe];
  const prevHtf = setup.candles[targetIndex - 1];
  const nextHtf = setup.candles[targetIndex + 1];

  // Collect detail bars belonging to the HTF candle.
  let candidates: number[] = [];
  if (setup.timeframe === '1D' && targetCandle.date > 0) {
    for (let i = 0; i < detailCandles.length; i += 1) {
      if (detailCandles[i]!.date === targetCandle.date) candidates.push(i);
    }
  } else if (tfConfig.calendar) {
    const winStart = targetCandle.time_key;
    const winEnd = nextHtf ? nextHtf.time_key : Infinity;
    for (let i = 0; i < detailCandles.length; i += 1) {
      const t = detailCandles[i]!.time_key;
      if (t >= winStart && t < winEnd) candidates.push(i);
    }
  } else {
    const winStart = prevHtf ? prevHtf.time_key : targetCandle.time_key - tfConfig.durationMs;
    const winEnd = targetCandle.time_key;
    for (let i = 0; i < detailCandles.length; i += 1) {
      const t = detailCandles[i]!.time_key;
      if (t > winStart && t <= winEnd) candidates.push(i);
    }
  }

  let best = pickExtreme(candidates);
  // If the primary window missed the true extreme (e.g. DST/timezone rollover mismatch between
  // HTF and detail timestamps), widen by one neighboring HTF bar and pick the bar closest to it.
  if (!best || best.diff > priceTolerance) {
    const padMs = Math.max(tfConfig.durationMs, 24 * 60 * 60_000);
    const wideStart = prevHtf ? Math.min(prevHtf.time_key, targetCandle.time_key - padMs) : targetCandle.time_key - padMs;
    const wideEnd = nextHtf ? Math.max(nextHtf.time_key, targetCandle.time_key + padMs) : targetCandle.time_key + padMs;
    const wideCandidates: number[] = [];
    for (let i = 0; i < detailCandles.length; i += 1) {
      const t = detailCandles[i]!.time_key;
      if (t >= wideStart && t <= wideEnd) wideCandidates.push(i);
    }
    if (wideCandidates.length) {
      let closestIdx = wideCandidates[0]!;
      let closestDiff = Math.abs((isHigh ? detailCandles[closestIdx]!.high : detailCandles[closestIdx]!.low) - targetPrice);
      for (let i = 1; i < wideCandidates.length; i += 1) {
        const idx = wideCandidates[i]!;
        const diff = Math.abs((isHigh ? detailCandles[idx]!.high : detailCandles[idx]!.low) - targetPrice);
        if (diff < closestDiff) {
          closestDiff = diff;
          closestIdx = idx;
        }
      }
      if (closestDiff <= priceTolerance && (!best || closestDiff < best.diff)) {
        best = { idx: closestIdx, diff: closestDiff };
      }
    }
  }

  if (best) return best.idx;
  if (targetCandle.time_key >= firstDetail.time_key) {
    return detailCandles.findIndex((item) => item.time_key >= targetCandle.time_key);
  }
  return -1;
}

function renderFibonacciBundle(
  detailCandles: Candle[],
  prefix: string,
  setup: FibSetupCandidate,
  compactLabels: boolean,
  tickSize = 0.001
): ChartOverlayBundle | null {
  if (detailCandles.length < 2) return null;
  const lastDetail = detailCandles[detailCandles.length - 1]!;

  // Clip levels to the neighborhood of the visible price action: macro swings on HTF anchors
  // otherwise paint horizontal rays far outside the traded range, which reads as drawing errors.
  let detailHigh = -Infinity;
  let detailLow = Infinity;
  for (const item of detailCandles) {
    if (item.high > detailHigh) detailHigh = item.high;
    if (item.low < detailLow) detailLow = item.low;
  }
  const detailSpan = Math.max(detailHigh - detailLow, tickSize * 10);
  const latestClose = lastDetail.close;
  const renderMin = Math.min(detailLow, latestClose) - detailSpan * 0.32;
  const renderMax = Math.max(detailHigh, latestClose) + detailSpan * 0.32;
  const renderableLevels = setup.levels.filter((level) => level.price >= renderMin && level.price <= renderMax);
  if (renderableLevels.length < 2) return null;

  // Snap horizontal projection inside detailCandles so HTF timestamps never create phantom axis slots.
  // Resolve HTF swing anchors to the actual extreme detail bar inside the HTF bar window so
  // `起点` / `终点` markers land on the wick that printed the Fib high/low instead of the first bar.
  // When the swing origin is older than the visible detail window the ray spans the full chart —
  // starting it mid-chart read as a rendering artifact rather than a meaningful boundary.
  const startDetailIdx = resolveFibAnchorDetailIndex(detailCandles, setup, 'start', tickSize);
  const startVisibleInDetail = startDetailIdx >= 0;
  const plotStartIdx = startVisibleInDetail ? Math.min(startDetailIdx, detailCandles.length - 2) : 0;
  const plotStartCandle = detailCandles[plotStartIdx]!;
  const endDetailIdx = resolveFibAnchorDetailIndex(detailCandles, setup, 'end', tickSize);

  const tfTag = setup.label ? `${setup.label} ` : '';
  const lines: ChartOverlayLine[] = [];
  const markers: ChartMarker[] = [];

  renderableLevels.forEach((level) => {
    const pctText = `${(level.ratio * 100).toFixed(level.ratio === 0 || level.ratio === 1 ? 0 : 1)}%`;
    const isConfluent = Boolean(level.confluentWith);
    const lineStyle = level.ratio === 0 || level.ratio === 1
      ? 'dashed'
      : isConfluent
        ? 'solid'
        : 'dotted';
    const lineWidth = isConfluent ? 2 : 1;
    const line = makeLine(
      `${prefix}-fib-${String(level.ratio).replace('.', '_')}`,
      `${tfTag}Fib ${pctText}${isConfluent ? '★' : ''}`,
      level.color,
      [point(plotStartCandle, level.price), point(lastDetail, level.price)],
      lineStyle,
      lineWidth
    );
    if (line) lines.push(line);

    // End-of-line level labels are rendered as solid right-edge tags inside
    // CandleChart (superseding the old per-price circle markers).
  });

  // If price just broke beyond 0% into active extension, show 127.2% Fib extension target
  if (setup.retracement < -0.02 && setup.retracement >= -0.28) {
    const extPrice = setup.upwardSwing ? setup.high + setup.range * 0.272 : setup.low - setup.range * 0.272;
    if (extPrice >= renderMin && extPrice <= renderMax) {
      const extLine = makeLine(
        `${prefix}-fib-ext127`,
        `${tfTag}Fib 127.2%`,
        '#22d3ee',
        [point(plotStartCandle, extPrice), point(lastDetail, extPrice)],
        'dashed',
        1
      );
      if (extLine) {
        lines.push(extLine);
      }
    }
  }

  if (startVisibleInDetail) {
    markers.push({
      time_key: plotStartCandle.time_key,
      date: plotStartCandle.date,
      position: setup.upwardSwing ? 'belowBar' : 'aboveBar',
      shape: 'square',
      color: '#67e8f9',
      text: `${tfTag}起点`.trim(),
      size: 0.52
    });
  }
  if (endDetailIdx >= 0 && endDetailIdx < detailCandles.length) {
    const endSnap = detailCandles[endDetailIdx]!;
    markers.push({
      time_key: endSnap.time_key,
      date: endSnap.date,
      position: setup.upwardSwing ? 'aboveBar' : 'belowBar',
      shape: 'square',
      color: '#67e8f9',
      text: `${tfTag}终点`.trim(),
      size: 0.52
    });
  }

  if (!compactLabels) {
    const summaryCandle = detailCandles[Math.max(plotStartIdx, Math.floor((detailCandles.length - 1) * 0.82))]!;
    markers.push({
      time_key: summaryCandle.time_key,
      date: summaryCandle.date,
      position: 'belowBar',
      shape: 'square',
      color: '#67e8f9',
      text: `${tfTag}${setup.upwardSwing ? 'Fib回撤' : 'Fib反弹'}`,
      size: 0.65
    });
  }

  return { lines, markers };
}

function addFibKeyLevels(target: KeyLevelZone[], setup: FibSetupCandidate) {
  const tfName = setup.label || timeframeConfigs[setup.timeframe].shortLabel.toUpperCase();
  const zoneWidth = Math.max(setup.atr * 0.24, setup.range * 0.02);
  for (const level of setup.levels) {
    if (level.ratio !== 0 && level.ratio !== 0.382 && level.ratio !== 0.5 && level.ratio !== 0.618 && level.ratio !== 0.786 && level.ratio !== 1) {
      continue;
    }
    const pct = `${(level.ratio * 100).toFixed(level.ratio === 0 || level.ratio === 1 ? 0 : 1)}%`;
    const isGolden = level.ratio === 0.5 || level.ratio === 0.618 || level.ratio === 0.382;
    const kind: KeyLevelZone['kind'] = setup.upwardSwing
      ? level.ratio === 0 ? 'resistance' : 'support'
      : level.ratio === 0 ? 'support' : 'resistance';
    target.push({
      key: `fib-${setup.timeframe}-${pct}`,
      label: `${tfName} Fib ${pct}`,
      price: level.price,
      kind,
      weight: (setup.isHigherTimeframe ? 2.6 : 1.7) + (isGolden ? 0.6 : 0) + (level.confluentWith ? 1.1 : 0),
      sourceTimeframe: tfName,
      zoneWidth,
      confluentWith: level.confluentWith ?? undefined
    });
  }
}

// --- Structural Support & Resistance (PDH/PDL + HTF Major Swings) ---

function buildStructuralLevels(
  detailCandles: Candle[],
  localPaCandles: Candle[],
  timeframe: Timeframe,
  anchorSeries: AnchorTimeframeInput[],
  dailyCandles: Candle[],
  symbol: string,
  tickSize: number,
  detailAtr: number
): {
  lines: ChartOverlayLine[];
  zones: KeyLevelZone[];
  breakout: boolean;
  breakdown: boolean;
  statusLabel: string;
} {
  const zones: KeyLevelZone[] = [];
  const lines: ChartOverlayLine[] = [];
  const latest = detailCandles.at(-1);
  if (!latest || detailCandles.length < 2) {
    return { lines, zones, breakout: false, breakdown: false, statusLabel: '无' };
  }

  const subdaily = !isDailyPlusTimeframe(timeframe);
  const dedupTol = Math.max(detailAtr * 0.32, tickSize * 3);
  const startIdx = Math.max(0, detailCandles.length - Math.min(detailCandles.length, 160));

  // 1. Previous Trading Day High / Low (PDH / PDL) on subdaily charts
  if (subdaily) {
    const currentDay = candleDateKey(latest, symbol);
    const priorDaily = [...dailyCandles].reverse().find((item) => candleDateKey(item, symbol) < currentDay);
    let pdh: number | null = priorDaily && priorDaily.high > 0 ? priorDaily.high : null;
    let pdl: number | null = priorDaily && priorDaily.low > 0 ? priorDaily.low : null;

    if (pdh === null || pdl === null) {
      // Fallback: derive prior session high/low from multi-day intraday candles
      const byDate = new Map<number, Candle[]>();
      for (const item of detailCandles) {
        const d = candleDateKey(item, symbol);
        if (d < currentDay) {
          const list = byDate.get(d) ?? [];
          list.push(item);
          byDate.set(d, list);
        }
      }
      const priorDates = [...byDate.keys()].sort((a, b) => a - b);
      const lastPriorDate = priorDates.at(-1);
      if (lastPriorDate !== undefined) {
        const sessionItems = byDate.get(lastPriorDate) ?? [];
        if (sessionItems.length >= 3) {
          pdh = Math.max(...sessionItems.map((x) => x.high));
          pdl = Math.min(...sessionItems.map((x) => x.low));
        }
      }
    }

    if (pdh !== null && pdh > 0) {
      zones.push({ key: 'pdh', label: '昨高', price: pdh, kind: 'resistance', weight: 2.8, sourceTimeframe: '1D' });
      pushLine(lines, horizontalOverlay(detailCandles, pdh, 'sr-pdh', '昨高', '#f87171', 'dashed', startIdx));
    }
    if (pdl !== null && pdl > 0) {
      zones.push({ key: 'pdl', label: '昨低', price: pdl, kind: 'support', weight: 2.8, sourceTimeframe: '1D' });
      pushLine(lines, horizontalOverlay(detailCandles, pdl, 'sr-pdl', '昨低', '#4ade80', 'dashed', startIdx));
    }
  }

  // 2. Primary Anchor HTF Major Swing High / Low
  const currentDuration = timeframeConfigs[timeframe].durationMs;
  const primaryAnchor = anchorSeries.find(
    (item) => item.durationMs > currentDuration && item.timeframe !== '1D' && item.candles.length >= 16
  ) ?? anchorSeries.find((item) => item.durationMs > currentDuration && item.candles.length >= 16);

  if (primaryAnchor) {
    const anchorSwings = extractZigZagSwings(primaryAnchor.candles.slice(-120), 1.9, 2, tickSize);
    const lastSwingHigh = [...anchorSwings].reverse().find((item) => item.type === 'high');
    const lastSwingLow = [...anchorSwings].reverse().find((item) => item.type === 'low');
    if (lastSwingHigh && !zones.some((z) => Math.abs(z.price - lastSwingHigh.price) <= dedupTol)) {
      zones.push({
        key: `htf-high-${primaryAnchor.timeframe}`,
        label: `${primaryAnchor.label}前高`,
        price: lastSwingHigh.price,
        kind: 'resistance',
        weight: 2.5,
        sourceTimeframe: primaryAnchor.label
      });
      pushLine(
        lines,
        horizontalOverlay(detailCandles, lastSwingHigh.price, `sr-${primaryAnchor.timeframe}-high`, `${primaryAnchor.label}前高`, '#fb7185', 'dotted', startIdx)
      );
    }
    if (lastSwingLow && !zones.some((z) => Math.abs(z.price - lastSwingLow.price) <= dedupTol)) {
      zones.push({
        key: `htf-low-${primaryAnchor.timeframe}`,
        label: `${primaryAnchor.label}前低`,
        price: lastSwingLow.price,
        kind: 'support',
        weight: 2.5,
        sourceTimeframe: primaryAnchor.label
      });
      pushLine(
        lines,
        horizontalOverlay(detailCandles, lastSwingLow.price, `sr-${primaryAnchor.timeframe}-low`, `${primaryAnchor.label}前低`, '#34d399', 'dotted', startIdx)
      );
    }
  }

  // 3. Fallback when no HTF/PDH zones exist (e.g. standalone 1D+ or local mode)
  if (zones.length === 0 && localPaCandles.length >= 20) {
    const prior = localPaCandles.slice(-21, -1);
    const high = Math.max(...prior.map((item) => item.high));
    const low = Math.min(...prior.map((item) => item.low));
    const tfTag = isDailyPlusTimeframe(timeframe) ? '波段' : '近期';
    zones.push(
      { key: 'local-range-high', label: `${tfTag}高点`, price: high, kind: 'resistance', weight: 2.0, sourceTimeframe: timeframeConfigs[timeframe].shortLabel },
      { key: 'local-range-low', label: `${tfTag}低点`, price: low, kind: 'support', weight: 2.0, sourceTimeframe: timeframeConfigs[timeframe].shortLabel }
    );
    const localStart = Math.max(0, detailCandles.length - 22);
    pushLine(lines, horizontalOverlay(detailCandles, high, 'tf-range-high', `${tfTag}高点`, '#f87171', 'dotted', localStart));
    pushLine(lines, horizontalOverlay(detailCandles, low, 'tf-range-low', `${tfTag}低点`, '#4ade80', 'dotted', localStart));
  }

  // Evaluate current close against structural highs/lows
  const resistances = zones.filter((z) => z.kind === 'resistance').sort((a, b) => a.price - b.price);
  const supports = zones.filter((z) => z.kind === 'support').sort((a, b) => b.price - a.price);
  const breakTol = Math.max(detailAtr * 0.08, tickSize);
  const testTol = Math.max(detailAtr * 0.35, tickSize * 3);

  const brokenRes = [...resistances].reverse().find((z) => latest.close > z.price + breakTol);
  const brokenSup = [...supports].reverse().find((z) => latest.close < z.price - breakTol);
  const testingZone = zones
    .map((z) => ({ zone: z, dist: Math.abs(latest.close - z.price) }))
    .filter((item) => item.dist <= testTol)
    .sort((a, b) => a.dist - b.dist)[0]?.zone;

  let statusLabel = '区间内';
  let breakout = false;
  let breakdown = false;
  if (brokenRes) {
    breakout = true;
    statusLabel = `突破${brokenRes.label}`;
  } else if (brokenSup) {
    breakdown = true;
    statusLabel = `跌破${brokenSup.label}`;
  } else if (testingZone) {
    statusLabel = `测试${testingZone.label}`;
  }

  return { lines, zones, breakout, breakdown, statusLabel };
}

function addChannelKeyLevels(target: KeyLevelZone[], summary: ChannelSummary) {
  const prefix = summary.timeframeLabel || '本级';
  const weight = summary.timeframeLabel === '4H' || summary.timeframeLabel === '1D'
    ? 2.8
    : summary.timeframeLabel === '1H'
      ? 2.5
      : 1.8;
  target.push(
    {
      key: `ch-${prefix}-upper`,
      label: `${prefix}通道上轨`,
      price: summary.upperNow,
      kind: 'resistance',
      weight,
      sourceTimeframe: prefix
    },
    {
      key: `ch-${prefix}-lower`,
      label: `${prefix}通道下轨`,
      price: summary.lowerNow,
      kind: 'support',
      weight,
      sourceTimeframe: prefix
    }
  );
}

// --- Pivot Channel & Triangle Geometry (with Detail-Safe Projection) ---

function channelOverlayWithSummary(
  candles: Candle[],
  prefix: string,
  lookback: number,
  options: {
    labelPrefix?: string;
    color?: string;
    pivotWidth?: number;
    projectTo?: Candle | undefined;
    detailCandles?: Candle[];
    projectionStepMs?: number;
    markerFraction?: number;
    tickSize?: number;
    minWindow?: number;
  } = {}
): { bundle: ChartOverlayBundle; summary: ChannelSummary } | null {
  const window = candles.slice(-lookback);
  const minWindow = options.minWindow ?? 18;
  if (window.length < minWindow) return null;
  const pivotWidth = options.pivotWidth ?? Math.max(1, Math.round(window.length / 44));
  const pivots = findPivots(window, pivotWidth);
  const highs = pivots.filter((item) => item.type === 'high').slice(-3);
  const lows = pivots.filter((item) => item.type === 'low').slice(-3);
  if (highs.length < 2 || lows.length < 2) return null;

  const lastHigh = highs[highs.length - 1]!;
  const lastLow = lows[lows.length - 1]!;
  const minPivotSpan = Math.max(4, Math.floor(window.length * 0.09));
  if (lastHigh.index - highs[0]!.index < minPivotSpan || lastLow.index - lows[0]!.index < minPivotSpan) return null;

  const upperFit = fitPivotTrendline(highs, 'high');
  const lowerFit = fitPivotTrendline(lows, 'low');
  if (!upperFit || !lowerFit) return null;

  const lineStart = Math.max(0, Math.max(highs[0]!.index, lows[0]!.index) - pivotWidth);
  const lineEnd = window.length - 1;
  const span = lineEnd - lineStart;
  if (span < Math.max(8, Math.floor(window.length * 0.2))) return null;
  const newestPivot = Math.max(lastHigh.index, lastLow.index);
  if (newestPivot < lineStart + span * 0.38) return null;

  const upperAt = (x: number) => upperFit.intercept + upperFit.slope * x;
  const lowerAt = (x: number) => lowerFit.intercept + lowerFit.slope * x;
  const startWidth = upperAt(lineStart) - lowerAt(lineStart);
  const endWidth = upperAt(lineEnd) - lowerAt(lineEnd);
  if (startWidth <= 0 || endWidth <= 0) return null;

  const averageWidth = (startWidth + endWidth) / 2;
  const widthRatio = Math.max(startWidth, endWidth) / Math.min(startWidth, endWidth);
  const parallelShift = Math.abs(upperFit.slope - lowerFit.slope) * span / averageWidth;
  if (widthRatio > 1.45 || parallelShift > 0.42) return null;

  const ranges = window.map((item) => item.high - item.low).filter((item) => Number.isFinite(item) && item > 0);
  const medianRange = median(ranges) ?? averageWidth / 4;
  if (averageWidth < medianRange * 1.45) return null;

  const containmentTolerance = Math.max(medianRange * 0.12, averageWidth * 0.04);
  let violations = 0;
  let containmentCount = 0;
  for (let index = lineStart; index < lineEnd; index += 1) {
    const candle = window[index]!;
    containmentCount += 1;
    if (candle.high > upperAt(index) + containmentTolerance || candle.low < lowerAt(index) - containmentTolerance) {
      violations += 1;
    }
  }
  if (!containmentCount || violations / containmentCount > 0.24) return null;

  const touchTolerance = Math.max(medianRange * 0.18, averageWidth * 0.06);
  const upperTouches = highs.filter((item) => Math.abs(item.price - upperAt(item.index)) <= touchTolerance).length;
  const lowerTouches = lows.filter((item) => Math.abs(item.price - lowerAt(item.index)) <= touchTolerance).length;
  if (upperTouches < 2 || lowerTouches < 2) return null;

  const averageSlope = (upperFit.slope + lowerFit.slope) / 2;
  const directionalMove = averageSlope * span / averageWidth;
  const kind: ChannelSummary['kind'] = directionalMove > 0.28 ? '上升通道' : directionalMove < -0.28 ? '下降通道' : '震荡通道';
  const direction: ChannelSummary['direction'] = directionalMove > 0.28 ? 'up' : directionalMove < -0.28 ? 'down' : 'flat';
  const color = options.color ?? '#a78bfa';
  const labelPrefix = options.labelPrefix ?? '';

  const latest = window[lineEnd]!;
  let outputEndX = lineEnd;
  if (options.projectTo && options.projectionStepMs && options.projectionStepMs > 0) {
    const forwardBars = (options.projectTo.time_key - latest.time_key) / options.projectionStepMs;
    if (forwardBars > 0) {
      outputEndX = lineEnd + Math.min(forwardBars, 1.5);
    }
  }

  let upperPoints: ChartOverlayPoint[];
  let midPoints: ChartOverlayPoint[];
  let lowerPoints: ChartOverlayPoint[];
  let markerCandle: Candle;

  if (options.detailCandles && options.detailCandles.length >= 2 && options.projectionStepMs && options.projectionStepMs > 0) {
    const mapped = mapHtfChannelPointsToDetail(
      window,
      lineStart,
      lineEnd,
      upperAt,
      lowerAt,
      options.detailCandles,
      options.projectionStepMs,
      options.markerFraction ?? 0.76
    );
    upperPoints = mapped.upperPoints;
    midPoints = mapped.midPoints;
    lowerPoints = mapped.lowerPoints;
    markerCandle = mapped.markerCandle;
  } else {
    const first = window[lineStart]!;
    const outputEnd: Candle = options.projectTo && options.projectTo.time_key > latest.time_key
      ? { ...latest, time_key: options.projectTo.time_key, date: options.projectTo.date }
      : latest;
    const upperEnd = upperAt(outputEndX);
    const lowerEnd = lowerAt(outputEndX);
    upperPoints = [point(first, upperAt(lineStart)), point(outputEnd, upperEnd)];
    midPoints = [
      point(first, (upperAt(lineStart) + lowerAt(lineStart)) / 2),
      point(outputEnd, (upperEnd + lowerEnd) / 2)
    ];
    lowerPoints = [point(first, lowerAt(lineStart)), point(outputEnd, lowerEnd)];
    const markerFraction = Math.min(0.92, Math.max(0.2, options.markerFraction ?? 0.76));
    markerCandle = window[Math.max(lineStart, Math.min(lineEnd, Math.floor(lineStart + span * markerFraction)))]!;
  }

  const lines = [
    makeLine(`${prefix}-channel-upper`, `${labelPrefix}通道上轨`, color, upperPoints, 'dashed', 1),
    makeLine(`${prefix}-channel-mid`, `${labelPrefix}通道中轨`, color, midPoints, 'solid', 1),
    makeLine(`${prefix}-channel-lower`, `${labelPrefix}通道下轨`, color, lowerPoints, 'dashed', 1)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
  if (lines.length < 3) return null;

  const upperNow = upperAt(outputEndX);
  const lowerNow = lowerAt(outputEndX);

  return {
    bundle: {
      lines,
      markers: [{
        time_key: markerCandle.time_key,
        date: markerCandle.date,
        position: directionalMove < -0.28 ? 'aboveBar' : 'belowBar',
        shape: 'square',
        color,
        text: `${labelPrefix}${kind}`,
        size: 0.8
      }]
    },
    summary: {
      timeframeLabel: labelPrefix,
      kind,
      direction,
      upperNow,
      midNow: (upperNow + lowerNow) / 2,
      lowerNow,
      averageWidth
    }
  };
}

function mapHtfChannelPointsToDetail(
  htfWindow: Candle[],
  lineStart: number,
  lineEnd: number,
  upperAt: (x: number) => number,
  lowerAt: (x: number) => number,
  detailCandles: Candle[],
  stepMs: number,
  markerFraction: number
): {
  upperPoints: ChartOverlayPoint[];
  midPoints: ChartOverlayPoint[];
  lowerPoints: ChartOverlayPoint[];
  markerCandle: Candle;
} {
  const startTime = htfWindow[lineStart]!.time_key;
  let detailStartIdx = detailCandles.findIndex((item) => item.time_key >= startTime);
  if (detailStartIdx < 0) detailStartIdx = 0;
  detailStartIdx = Math.min(detailStartIdx, detailCandles.length - 2);

  const htfIndexAtTime = (timeMs: number): number => {
    const firstHtf = htfWindow[lineStart]!;
    const lastHtf = htfWindow[lineEnd]!;
    if (timeMs <= firstHtf.time_key) {
      return Math.max(0, lineStart - Math.min(1, (firstHtf.time_key - timeMs) / stepMs));
    }
    if (timeMs >= lastHtf.time_key) {
      return lineEnd + Math.min(1.5, Math.max(0, (timeMs - lastHtf.time_key) / stepMs));
    }
    let left = lineStart;
    let right = lineEnd;
    while (left + 1 < right) {
      const mid = Math.floor((left + right) / 2);
      if (htfWindow[mid]!.time_key <= timeMs) left = mid;
      else right = mid;
    }
    const t0 = htfWindow[left]!.time_key;
    const t1 = htfWindow[left + 1]!.time_key;
    const frac = t1 > t0 ? (timeMs - t0) / (t1 - t0) : 0;
    return left + Math.max(0, Math.min(1, frac));
  };

  // Sample at detail start, every HTF bar boundary inside detailCandles, and detail end.
  // Samples beyond the projection horizon (last HTF bar + 1.5 steps) are dropped instead of
  // clamped — clamping them to the same x produced a horizontal tail segment at the right edge.
  const maxProjectTime = htfWindow[lineEnd]!.time_key + stepMs * 1.5;
  const sampleIndices = new Set<number>([detailStartIdx]);
  const lastDetailIdx = detailCandles.length - 1;
  if (detailCandles[lastDetailIdx]!.time_key <= maxProjectTime) {
    sampleIndices.add(lastDetailIdx);
  }
  for (let hIdx = lineStart; hIdx <= lineEnd; hIdx += 1) {
    const targetTime = htfWindow[hIdx]!.time_key;
    if (targetTime <= detailCandles[detailStartIdx]!.time_key || targetTime >= detailCandles[lastDetailIdx]!.time_key) {
      continue;
    }
    const dIdx = detailCandles.findIndex((item) => item.time_key >= targetTime);
    if (dIdx > detailStartIdx && dIdx < lastDetailIdx) {
      sampleIndices.add(dIdx);
    }
  }
  // Ensure the line terminates at the last detail candle still inside the projection horizon
  if (!sampleIndices.has(lastDetailIdx)) {
    let tailIdx = -1;
    for (let index = lastDetailIdx; index > detailStartIdx; index -= 1) {
      if (detailCandles[index]!.time_key <= maxProjectTime) {
        tailIdx = index;
        break;
      }
    }
    if (tailIdx > detailStartIdx) {
      sampleIndices.add(tailIdx);
    }
  }

  const orderedIndices = [...sampleIndices].sort((a, b) => a - b);
  const upperPoints: ChartOverlayPoint[] = [];
  const midPoints: ChartOverlayPoint[] = [];
  const lowerPoints: ChartOverlayPoint[] = [];

  for (const dIdx of orderedIndices) {
    const dCandle = detailCandles[dIdx]!;
    const x = htfIndexAtTime(dCandle.time_key);
    const u = upperAt(x);
    const l = lowerAt(x);
    upperPoints.push(point(dCandle, u));
    midPoints.push(point(dCandle, (u + l) / 2));
    lowerPoints.push(point(dCandle, l));
  }

  const clampedFrac = Math.min(0.92, Math.max(0.25, markerFraction));
  const detailSpan = detailCandles.length - 1 - detailStartIdx;
  const markerDetailIdx = Math.min(
    detailCandles.length - 1,
    Math.max(detailStartIdx, Math.floor(detailStartIdx + detailSpan * clampedFrac))
  );

  return {
    upperPoints,
    midPoints,
    lowerPoints,
    markerCandle: detailCandles[markerDetailIdx]!
  };
}

function triangleOverlay(
  candles: Candle[],
  prefix: string,
  lookback: number,
  pivotWidth: number,
  tickSize = 0.001
): ChartOverlayBundle | null {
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

  const overlapStart = Math.max(highs[0]!.index, lows[0]!.index);
  const overlapEnd = Math.min(lastHigh.index, lastLow.index);
  if (overlapEnd - overlapStart < minPivotSpan * 0.5) return null;

  const lineStart = Math.max(0, overlapStart);
  const lineEnd = window.length - 1;
  const span = lineEnd - lineStart;
  if (span < Math.max(10, Math.floor(window.length * 0.18))) return null;
  const newestPivot = Math.max(lastHigh.index, lastLow.index);
  if (newestPivot < lineStart + span * 0.4) return null;

  const upperAt = (x: number) => upperFit.intercept + upperFit.slope * x;
  const lowerAt = (x: number) => lowerFit.intercept + lowerFit.slope * x;
  const startWidth = upperAt(lineStart) - lowerAt(lineStart);
  const endWidth = upperAt(lineEnd) - lowerAt(lineEnd);
  if (startWidth <= 0 || upperFit.slope >= lowerFit.slope) return null;

  const slopeGap = lowerFit.slope - upperFit.slope;
  const apexX = lineStart + startWidth / slopeGap;
  const structureEnd = Math.min(lineEnd, Math.max(lineStart + 1, Math.floor(apexX)));
  const structureEndWidth = upperAt(structureEnd) - lowerAt(structureEnd);
  if (structureEndWidth <= 0) return null;
  const structureExpired = endWidth <= 0 || apexX < lineEnd - 1;

  const ranges = window.map((item) => item.high - item.low).filter((item) => Number.isFinite(item) && item > 0);
  const medianRange = median(ranges) ?? startWidth / 4;
  if (startWidth < Math.max(medianRange * 1.2, tickSize * 6)) return null;
  const contractionRatio = startWidth / structureEndWidth;
  if (contractionRatio < 1.28) return null;

  const containmentTolerance = Math.max(medianRange * 0.12, startWidth * 0.03, tickSize);
  const containmentEnd = Math.min(lineEnd, Math.floor(apexX) + 1);
  let violations = 0;
  let containmentCount = 0;
  for (let index = lineStart; index < containmentEnd; index += 1) {
    const candle = window[index]!;
    containmentCount += 1;
    if (candle.high > upperAt(index) + containmentTolerance || candle.low < lowerAt(index) - containmentTolerance) {
      violations += 1;
    }
  }
  if (!containmentCount || violations / containmentCount > 0.28) return null;

  const touchTolerance = Math.max(medianRange * 0.2, startWidth * 0.06, tickSize);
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
  const outputEndIndex = structureExpired ? structureEnd : lineEnd;
  const outputEnd = window[outputEndIndex]!;
  const lines = [
    makeLine(`${prefix}-triangle-upper`, '三角上轨', '#fbbf24', [point(first, upperAt(lineStart)), point(outputEnd, upperAt(outputEndIndex))], 'solid', 2),
    makeLine(`${prefix}-triangle-lower`, '三角下轨', '#fbbf24', [point(first, lowerAt(lineStart)), point(outputEnd, lowerAt(outputEndIndex))], 'solid', 2)
  ].filter((item): item is ChartOverlayLine => Boolean(item));
  if (lines.length < 2) return null;

  const breakoutTolerance = Math.max(medianRange * 0.08, tickSize * 1.5);
  const upperNow = upperAt(lineEnd);
  const lowerNow = lowerAt(lineEnd);
  const breakoutBase = structureLabel.includes('楔形') ? '楔形' : '三角';
  let brokeUp = !structureExpired && latest.close > upperNow + breakoutTolerance;
  let brokeDown = !structureExpired && latest.close < lowerNow - breakoutTolerance;
  let breakoutIndex = lineEnd;
  if (structureExpired) {
    const scanEnd = Math.min(lineEnd, Math.floor(apexX) + 1);
    const recencyWindow = Math.max(6, Math.floor(span * 0.2));
    let scanDirection: 'up' | 'down' | null = null;
    let scanIndex = -1;
    for (let index = Math.max(lineStart, overlapEnd); index <= scanEnd; index += 1) {
      const close = window[index]!.close;
      if (close > upperAt(index) + breakoutTolerance) {
        scanDirection = 'up';
        scanIndex = index;
      } else if (close < lowerAt(index) - breakoutTolerance) {
        scanDirection = 'down';
        scanIndex = index;
      }
    }
    if (scanDirection && scanIndex >= 0 && lineEnd - scanIndex <= recencyWindow) {
      brokeUp = scanDirection === 'up';
      brokeDown = scanDirection === 'down';
      breakoutIndex = scanIndex;
    }
  }
  if (structureExpired && !brokeUp && !brokeDown) return null;
  const markerIndex = brokeUp || brokeDown
    ? breakoutIndex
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
  const slopes: number[] = [];
  for (let left = 0; left < pivots.length - 1; left += 1) {
    for (let right = left + 1; right < pivots.length; right += 1) {
      const dx = pivots[right]!.index - pivots[left]!.index;
      if (dx > 0) slopes.push((pivots[right]!.price - pivots[left]!.price) / dx);
    }
  }
  const slope = median(slopes);
  if (slope === null || !Number.isFinite(slope)) return null;
  const intercepts = pivots.map((item) => item.price - slope * item.index);
  return {
    slope,
    intercept: type === 'high' ? Math.max(...intercepts) : Math.min(...intercepts)
  };
}

function findPivots(candles: Candle[], width: number): Pivot[] {
  const raw: Pivot[] = [];
  for (let index = width; index < candles.length - width; index += 1) {
    const candle = candles[index]!;
    let highPivot = true;
    let lowPivot = true;
    for (let offset = 1; offset <= width; offset += 1) {
      if (candles[index - offset]!.high > candle.high || candles[index + offset]!.high > candle.high) highPivot = false;
      if (candles[index - offset]!.low < candle.low || candles[index + offset]!.low < candle.low) lowPivot = false;
    }
    if (highPivot) raw.push({ index, price: candle.high, type: 'high' });
    if (lowPivot) raw.push({ index, price: candle.low, type: 'low' });
  }

  const result: Pivot[] = [];
  const minSeparation = Math.max(2, width * 2);
  for (const pivot of raw) {
    let sameIndex = -1;
    for (let index = result.length - 1; index >= 0; index -= 1) {
      if (result[index]!.type === pivot.type) {
        sameIndex = index;
        break;
      }
    }
    const same = sameIndex >= 0 ? result[sameIndex]! : null;
    if (same && pivot.index - same.index <= minSeparation) {
      const better = pivot.type === 'high' ? pivot.price > same.price : pivot.price < same.price;
      if (better) result[sameIndex] = pivot;
      continue;
    }
    result.push(pivot);
  }
  return result;
}

// --- Upgraded Local Price Action Event Engine ---

interface PriceActionEvent {
  kind: string;
  index: number;
  label: string;
  color: string;
  position: ChartMarker['position'];
  shape: ChartMarker['shape'];
  priority: number;
  size: number;
  direction: 'up' | 'down' | 'flat';
  matchedLevel?: string | undefined;
}

interface PaSignalSummary {
  latestBullTrigger: PriceActionEvent | null;
  latestBearTrigger: PriceActionEvent | null;
  recentEvents: PriceActionEvent[];
  activeMeasuredMoveTarget: number | null;
  activeGapDirection: 'up' | 'down' | null;
}

function priceActionOverlay(
  candles: Candle[],
  prefix: string,
  lookback: number,
  pivotWidth: number,
  options: {
    compactLabels?: boolean;
    tickSize?: number;
    keyLevels?: KeyLevelZone[];
    htfBias?: number;
    subminute?: boolean;
    minWindow?: number;
  } = {}
): { bundle: ChartOverlayBundle | null; signals: PaSignalSummary } {
  const emptySignals: PaSignalSummary = {
    latestBullTrigger: null,
    latestBearTrigger: null,
    recentEvents: [],
    activeMeasuredMoveTarget: null,
    activeGapDirection: null
  };
  const window = candles.slice(-lookback);
  const minWindow = options.minWindow ?? 24;
  if (window.length < minWindow) return { bundle: null, signals: emptySignals };

  const compactLabels = options.compactLabels ?? false;
  const tickSize = options.tickSize ?? inferTickSize(window);
  const keyLevels = options.keyLevels ?? [];
  const htfBias = options.htfBias ?? 0;
  const subminute = options.subminute ?? false;

  const lines: ChartOverlayLine[] = [];
  const events: PriceActionEvent[] = [];
  const latest = window[window.length - 1]!;
  const atrSeries = computeAtrSeries(window, 14);
  const ema20Series = computeEmaSeries(window, 20);
  const recentRanges = window.slice(-60).map((item) => Math.max(item.high - item.low, 0)).filter((item) => item > 0);
  const medianRange = median(recentRanges) ?? Math.max(tickSize * 4, latest.close * 0.0015);
  const latestAtr = Math.max(atrSeries.at(-1) ?? medianRange, tickSize * 2);

  // Track latest bar's regime strictly causally for the regime badge.
  const regime = classifyPriceActionRegime(window, latestAtr);
  if (!compactLabels && !subminute) {
    events.push({
      kind: 'regime',
      index: window.length - 1,
      label: regime.label,
      color: regime.color,
      position: regime.direction === 'down' ? 'aboveBar' : 'belowBar',
      shape: 'square',
      priority: 2,
      size: 0.55,
      direction: regime.direction
    });
  }

  const locationTol = Math.max(latestAtr * 0.35, tickSize * 3);
  const findLevelMatch = (low: number, high: number, requiredKind: 'support' | 'resistance'): KeyLevelZone | null => {
    let best: KeyLevelZone | null = null;
    let bestScore = -Infinity;
    for (const zone of keyLevels) {
      const compatible = zone.kind === requiredKind
        || (zone.kind === 'magnet' && ((requiredKind === 'support' && htfBias >= 12) || (requiredKind === 'resistance' && htfBias <= -12)));
      if (!compatible) continue;
      const tol = Math.max(locationTol, zone.zoneWidth ?? 0);
      if (zone.price < low - tol || zone.price > high + tol) continue;
      const distPenalty = Math.abs((low + high) / 2 - zone.price) / Math.max(tol, tickSize) * 0.3;
      const score = zone.weight - distPenalty;
      if (score > bestScore) {
        bestScore = score;
        best = zone;
      }
    }
    return best;
  };

  let measuredMove: {
    index: number;
    target: number;
    origin: number;
    breakoutLevel: number;
    atrAtBreakout: number;
    direction: 'up' | 'down';
  } | null = null;

  const candidateGaps: Array<{
    index: number;
    direction: 'up' | 'down';
    upper: number;
    lower: number;
    isFvg: boolean;
  }> = [];

  let lastBullBreakoutIdx = -999;
  let lastBearBreakoutIdx = -999;

  const scanStart = Math.max(6, window.length - 40);
  for (let index = scanStart; index < window.length; index += 1) {
    const candle = window[index]!;
    const previous = window[index - 1]!;
    const barAtr = Math.max(atrSeries[index] ?? latestAtr, tickSize * 2);
    const barEma20 = ema20Series[index] ?? candle.close;
    const emaExtensionAtr = Math.abs(candle.close - barEma20) / barAtr;
    const range = Math.max(candle.high - candle.low, 1e-9);
    const body = Math.abs(candle.close - candle.open);
    const bodyRatio = body / range;
    const closePosition = (candle.close - candle.low) / range;
    const bullish = candle.close > candle.open;
    const bearish = candle.close < candle.open;
    // Causal range & regime computed strictly up to `index` to avoid look-ahead repainting.
    const causalRangeSlice = window.slice(Math.max(0, index - 35), index + 1);
    let rangeHigh36 = -Infinity;
    let rangeLow36 = Infinity;
    for (const bar of causalRangeSlice) {
      if (bar.high > rangeHigh36) rangeHigh36 = bar.high;
      if (bar.low < rangeLow36) rangeLow36 = bar.low;
    }
    const rangeSpan36 = Math.max(rangeHigh36 - rangeLow36, tickSize);
    const barRegime = classifyPriceActionRegime(window.slice(Math.max(0, index - 41), index + 1), barAtr);
    const posInRange36 = (candle.close - rangeLow36) / rangeSpan36;
    const inRangeChopCenter = barRegime.direction === 'flat' && posInRange36 > 0.32 && posInRange36 < 0.68;

    // 1. Trend Bars & Surprise Bars (suppress ordinary trend bars on subminute noise)
    const surpriseThreshold = subminute ? 2.4 : 2.1;
    if (bodyRatio >= 0.64 && range >= Math.max(barAtr * (subminute ? 1.8 : 1.15), tickSize * 4)) {
      if (bullish && closePosition >= 0.68 && (!subminute || range >= barAtr * surpriseThreshold)) {
        events.push({
          kind: 'bull-trend-bar',
          index,
          label: range >= barAtr * surpriseThreshold ? '多头意外K' : '多趋势K',
          color: '#f87171',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: range >= barAtr * surpriseThreshold ? 5 : 2,
          size: 0.62,
          direction: 'up'
        });
      } else if (bearish && closePosition <= 0.32 && (!subminute || range >= barAtr * surpriseThreshold)) {
        events.push({
          kind: 'bear-trend-bar',
          index,
          label: range >= barAtr * surpriseThreshold ? '空头意外K' : '空趋势K',
          color: '#4ade80',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: range >= barAtr * surpriseThreshold ? 5 : 2,
          size: 0.62,
          direction: 'down'
        });
      }
    }

    // 2. Key-Level Rejection Pin Bar (wick pierces HTF/structural level and closes decisively inside)
    if (range >= Math.max(barAtr * 0.85, tickSize * 4)) {
      const lowerWick = Math.min(candle.open, candle.close) - candle.low;
      const upperWick = candle.high - Math.max(candle.open, candle.close);
      const supportHit = findLevelMatch(candle.low, Math.min(candle.open, candle.close) + tickSize, 'support');
      const resistanceHit = findLevelMatch(Math.max(candle.open, candle.close) - tickSize, candle.high, 'resistance');

      if (
        supportHit
        && supportHit.weight >= 2.2
        && lowerWick / range >= 0.52
        && closePosition >= 0.58
        && !(barRegime.tight && barRegime.direction === 'down' && emaExtensionAtr < 1.8)
      ) {
        events.push({
          kind: 'bull-rejection',
          index,
          label: '支撑企稳',
          color: '#fb7185',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: 6,
          size: 0.64,
          direction: 'up',
          matchedLevel: supportHit.label
        });
      }
      if (
        resistanceHit
        && resistanceHit.weight >= 2.2
        && upperWick / range >= 0.52
        && closePosition <= 0.42
        && !(barRegime.tight && barRegime.direction === 'up' && emaExtensionAtr < 1.8)
      ) {
        events.push({
          kind: 'bear-rejection',
          index,
          label: '阻力拒绝',
          color: '#34d399',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: 6,
          size: 0.64,
          direction: 'down',
          matchedLevel: resistanceHit.label
        });
      }
    }

    // 3. Location-Gated Engulfing & Two-Bar Reversal
    const supportContext = findLevelMatch(Math.min(candle.low, previous.low), candle.close, 'support');
    const resistanceContext = findLevelMatch(candle.close, Math.max(candle.high, previous.high), 'resistance');
    const bullLocationValid = !inRangeChopCenter
      && !(barRegime.tight && barRegime.direction === 'down' && emaExtensionAtr < 2.1)
      && (supportContext !== null || emaExtensionAtr >= 2.0 || (!subminute && range >= barAtr * 1.75 && posInRange36 <= 0.25));
    const bearLocationValid = !inRangeChopCenter
      && !(barRegime.tight && barRegime.direction === 'up' && emaExtensionAtr < 2.1)
      && (resistanceContext !== null || emaExtensionAtr >= 2.0 || (!subminute && range >= barAtr * 1.75 && posInRange36 >= 0.75));

    const previousBody = Math.abs(previous.close - previous.open);
    if (
      bullLocationValid
      && bullish
      && previous.close < previous.open
      && range >= Math.max(barAtr * 0.9, tickSize * 4)
      && body > Math.max(previousBody * 1.18, barAtr * 0.38)
      && candle.close >= previous.open
      && closePosition >= 0.62
    ) {
      events.push({
        kind: 'bull-engulfing',
        index,
        label: '看涨吞没',
        color: '#fb7185',
        position: 'belowBar',
        shape: 'arrowUp',
        priority: supportContext && supportContext.weight >= 2.4 ? 5 : 4,
        size: 0.58,
        direction: 'up',
        matchedLevel: supportContext?.label
      });
    }
    if (
      bearLocationValid
      && bearish
      && previous.close > previous.open
      && range >= Math.max(barAtr * 0.9, tickSize * 4)
      && body > Math.max(previousBody * 1.18, barAtr * 0.38)
      && candle.close <= previous.open
      && closePosition <= 0.38
    ) {
      events.push({
        kind: 'bear-engulfing',
        index,
        label: '看跌吞没',
        color: '#34d399',
        position: 'aboveBar',
        shape: 'arrowDown',
        priority: resistanceContext && resistanceContext.weight >= 2.4 ? 5 : 4,
        size: 0.58,
        direction: 'down',
        matchedLevel: resistanceContext?.label
      });
    }

    if (index >= 8) {
      const priorMove = window[index - 2]!.close - window[index - 7]!.close;
      if (
        bullLocationValid
        && priorMove < -barAtr * 1.35
        && bullish
        && previous.close < previous.open
        && candle.close > previous.high
        && closePosition >= 0.65
      ) {
        events.push({
          kind: 'bull-two-bar-reversal',
          index,
          label: '双K反转',
          color: '#f97316',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: supportContext && supportContext.weight >= 2.4 ? 6 : 4,
          size: 0.6,
          direction: 'up',
          matchedLevel: supportContext?.label
        });
      }
      if (
        bearLocationValid
        && priorMove > barAtr * 1.35
        && bearish
        && previous.close > previous.open
        && candle.close < previous.low
        && closePosition <= 0.35
      ) {
        events.push({
          kind: 'bear-two-bar-reversal',
          index,
          label: '双K反转',
          color: '#22c55e',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: resistanceContext && resistanceContext.weight >= 2.4 ? 6 : 4,
          size: 0.6,
          direction: 'down',
          matchedLevel: resistanceContext?.label
        });
      }
    }

    // 4. Tick-Aware Bar Gap & 3-Bar Fair Value Gap (mitigation checked after loop)
    const minGap = Math.max(tickSize * 2.5, barAtr * 0.15);
    if (candle.low - previous.high >= minGap) {
      candidateGaps.push({
        index,
        direction: 'up',
        lower: previous.high,
        upper: candle.low,
        isFvg: false
      });
    } else if (previous.low - candle.high >= minGap) {
      candidateGaps.push({
        index,
        direction: 'down',
        lower: candle.high,
        upper: previous.low,
        isFvg: false
      });
    } else if (index >= 2 && !subminute) {
      const twoBack = window[index - 2]!;
      const middle = previous;
      const midRange = Math.max(middle.high - middle.low, 1e-9);
      const midBodyRatio = Math.abs(middle.close - middle.open) / midRange;
      if (middle.close > middle.open && midBodyRatio >= 0.62 && midRange >= barAtr * 1.25 && candle.low - twoBack.high >= minGap * 1.15) {
        candidateGaps.push({
          index,
          direction: 'up',
          lower: twoBack.high,
          upper: candle.low,
          isFvg: true
        });
      } else if (middle.close < middle.open && midBodyRatio >= 0.62 && midRange >= barAtr * 1.25 && twoBack.low - candle.high >= minGap * 1.15) {
        candidateGaps.push({
          index,
          direction: 'down',
          lower: candle.high,
          upper: twoBack.low,
          isFvg: true
        });
      }
    }

    // 5. Structural Breakout & Measured Move
    if (index >= 21) {
      const prior = window.slice(index - 20, index);
      const priorHigh = Math.max(...prior.map((item) => item.high));
      const priorLow = Math.min(...prior.map((item) => item.low));
      const averageVolume = prior.reduce((sum, item) => sum + item.volume, 0) / prior.length;
      const volumeConfirmed = !averageVolume || candle.volume >= averageVolume * 1.18;
      const breakoutMargin = Math.max(barAtr * 0.08, tickSize * 1.5);

      if (
        index - lastBullBreakoutIdx >= 6
        && bullish
        && candle.close > priorHigh + breakoutMargin
        && previous.close <= priorHigh + breakoutMargin * 0.5
        && range >= barAtr * 1.15
        && bodyRatio >= 0.5
        && closePosition >= 0.68
        && volumeConfirmed
      ) {
        lastBullBreakoutIdx = index;
        events.push({
          kind: 'bull-breakout',
          index,
          label: '强突破',
          color: '#f43f5e',
          position: 'belowBar',
          shape: 'arrowUp',
          priority: 5,
          size: 0.68,
          direction: 'up'
        });
        const legLow = Math.min(...window.slice(Math.max(0, index - 14), index).map((item) => item.low));
        const height = priorHigh - legLow;
        if (height > barAtr * 1.6 && height < barAtr * 12) {
          measuredMove = {
            index,
            target: priorHigh + height,
            origin: legLow,
            breakoutLevel: priorHigh,
            atrAtBreakout: barAtr,
            direction: 'up'
          };
        }
      }

      if (
        index - lastBearBreakoutIdx >= 6
        && bearish
        && candle.close < priorLow - breakoutMargin
        && previous.close >= priorLow - breakoutMargin * 0.5
        && range >= barAtr * 1.15
        && bodyRatio >= 0.5
        && closePosition <= 0.32
        && volumeConfirmed
      ) {
        lastBearBreakoutIdx = index;
        events.push({
          kind: 'bear-breakout',
          index,
          label: '强跌破',
          color: '#10b981',
          position: 'aboveBar',
          shape: 'arrowDown',
          priority: 5,
          size: 0.68,
          direction: 'down'
        });
        const legHigh = Math.max(...window.slice(Math.max(0, index - 14), index).map((item) => item.high));
        const height = legHigh - priorLow;
        if (height > barAtr * 1.6 && height < barAtr * 12) {
          measuredMove = {
            index,
            target: priorLow - height,
            origin: legHigh,
            breakoutLevel: priorLow,
            atrAtBreakout: barAtr,
            direction: 'down'
          };
        }
      }
    }
  }

  // 6. Classical Reversal Structures (双顶/双底/头肩) & Strict Three-Push Wedge
  if (!subminute) {
    const classical = classicalPatternSignals(window, pivotWidth, latestAtr, tickSize);
    events.push(...classical.events);
    for (const neck of classical.necklines) {
      const startCandle = window[neck.startIndex];
      if (!startCandle) continue;
      const line = makeLine(
        `${prefix}-pa-neckline-${neck.kind}`,
        neck.label,
        neck.color,
        [point(startCandle, neck.startValue), point(latest, neck.endValue)],
        'dashed',
        1
      );
      if (line) lines.push(line);
    }
    events.push(...strictWedgeEvents(window, pivotWidth, latestAtr, tickSize));
  }

  // 7. Filter Gaps: Keep only the latest STILL-UNFILLED gap
  let activeGap: {
    index: number;
    direction: 'up' | 'down';
    upper: number;
    lower: number;
    isFvg: boolean;
  } | null = null;

  for (let g = candidateGaps.length - 1; g >= 0; g -= 1) {
    const gap = candidateGaps[g]!;
    let remainingUpper = gap.upper;
    let remainingLower = gap.lower;
    let filled = false;
    for (let k = gap.index + 1; k < window.length; k += 1) {
      const c = window[k]!;
      if (gap.direction === 'up') {
        if (c.low <= gap.lower + tickSize) {
          filled = true;
          break;
        }
        remainingUpper = Math.min(remainingUpper, c.low);
      } else {
        if (c.high >= gap.upper - tickSize) {
          filled = true;
          break;
        }
        remainingLower = Math.max(remainingLower, c.high);
      }
    }
    if (!filled && remainingUpper - remainingLower >= Math.max(tickSize * 2, latestAtr * 0.08)) {
      activeGap = { ...gap, upper: remainingUpper, lower: remainingLower };
      break;
    }
  }

  if (activeGap) {
    const gapCandle = window[Math.max(0, activeGap.index - (activeGap.isFvg ? 2 : 1))]!;
    const gapColor = activeGap.direction === 'up' ? '#22d3ee' : '#f97316';
    const gapLabel = activeGap.isFvg
      ? activeGap.direction === 'up' ? '多头失衡缺口' : '空头失衡缺口'
      : activeGap.direction === 'up' ? '向上缺口' : '向下缺口';
    const upperLine = makeLine(
      `${prefix}-pa-gap-upper`,
      '缺口上沿',
      gapColor,
      [point(gapCandle, activeGap.upper), point(latest, activeGap.upper)],
      'dotted',
      1
    );
    const lowerLine = makeLine(
      `${prefix}-pa-gap-lower`,
      '缺口下沿',
      gapColor,
      [point(gapCandle, activeGap.lower), point(latest, activeGap.lower)],
      'dotted',
      1
    );
    if (upperLine) lines.push(upperLine);
    if (lowerLine) lines.push(lowerLine);
    events.push({
      kind: activeGap.direction === 'up' ? 'up-gap' : 'down-gap',
      index: activeGap.index,
      label: gapLabel,
      color: gapColor,
      position: activeGap.direction === 'up' ? 'belowBar' : 'aboveBar',
      shape: 'square',
      priority: 4,
      size: 0.52,
      direction: activeGap.direction
    });
  }

  // 8. Validate Measured Move: Hide if invalidated or long-since completed
  let activeMeasuredMoveTarget: number | null = null;
  if (measuredMove) {
    let invalidated = false;
    let reachedAt = -1;
    for (let k = measuredMove.index + 1; k < window.length; k += 1) {
      const c = window[k]!;
      if (measuredMove.direction === 'up') {
        if (c.close < Math.max(measuredMove.origin, measuredMove.breakoutLevel - measuredMove.atrAtBreakout * 0.9)) {
          invalidated = true;
          break;
        }
        if (reachedAt < 0 && c.high >= measuredMove.target - tickSize) {
          reachedAt = k;
        }
      } else {
        if (c.close > Math.min(measuredMove.origin, measuredMove.breakoutLevel + measuredMove.atrAtBreakout * 0.9)) {
          invalidated = true;
          break;
        }
        if (reachedAt < 0 && c.low <= measuredMove.target + tickSize) {
          reachedAt = k;
        }
      }
    }
    const stillRelevant = !invalidated && (reachedAt < 0 || window.length - 1 - reachedAt <= 2);
    if (stillRelevant) {
      activeMeasuredMoveTarget = measuredMove.target;
      const breakoutCandle = window[measuredMove.index]!;
      const measuredLine = makeLine(
        `${prefix}-pa-measured-move`,
        'MM目标',
        '#c084fc',
        [point(breakoutCandle, measuredMove.target), point(latest, measuredMove.target)],
        'dashed',
        1
      );
      if (measuredLine) lines.push(measuredLine);
      events.push({
        kind: 'measured-move',
        index: measuredMove.index,
        label: reachedAt >= 0 ? 'MM已达标' : 'MM目标',
        color: '#c084fc',
        position: measuredMove.direction === 'up' ? 'aboveBar' : 'belowBar',
        shape: 'square',
        priority: 3,
        size: 0.5,
        direction: measuredMove.direction
      });
    }
  }

  const selectedEvents = selectPriceActionEvents(events, window.length, compactLabels ? 5 : 8);
  const markers = selectedEvents.map((event) => {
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

  // Summarize recent actionable triggers (within last 6 closed bars)
  const freshCutoff = Math.max(0, window.length - 6);
  const recentActionable = events
    .filter((item) => item.index >= freshCutoff && item.priority >= 4 && item.kind !== 'measured-move')
    .sort((a, b) => b.index - a.index || b.priority - a.priority);
  const latestBullTrigger = recentActionable.find((item) => item.direction === 'up') ?? null;
  const latestBearTrigger = recentActionable.find((item) => item.direction === 'down') ?? null;

  return {
    bundle: !lines.length && !markers.length ? null : { lines, markers },
    signals: {
      latestBullTrigger,
      latestBearTrigger,
      recentEvents: recentActionable,
      activeMeasuredMoveTarget,
      activeGapDirection: activeGap?.direction ?? null
    }
  };
}

function classifyPriceActionRegime(
  candles: Candle[],
  atr: number
): { label: string; color: string; direction: 'up' | 'down' | 'flat'; tight: boolean } {
  const window = candles.slice(-42);
  const first = window[0]!;
  const last = window[window.length - 1]!;
  const netMove = last.close - first.close;
  const path = window.slice(1).reduce((sum, candle, index) => sum + Math.abs(candle.close - window[index]!.close), 0);
  const efficiency = path > 0 ? Math.abs(netMove) / path : 0;
  const directionalStrength = atr > 0 ? Math.abs(netMove) / atr : 0;
  if (directionalStrength < 2.2 || efficiency < 0.27) {
    return { label: '震荡区间', color: '#94a3b8', direction: 'flat', tight: false };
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
  if (pullbackRatio <= 0.36 && efficiency >= 0.43) {
    return {
      label: direction === 'up' ? '窄多头通道' : '窄空头通道',
      color: direction === 'up' ? '#f87171' : '#4ade80',
      direction,
      tight: true
    };
  }
  return {
    label: direction === 'up' ? '宽多头通道' : '宽空头通道',
    color: direction === 'up' ? '#fb923c' : '#34d399',
    direction,
    tight: false
  };
}

interface ClassicalNeckline {
  kind: string;
  startIndex: number;
  startValue: number;
  endValue: number;
  label: string;
  color: string;
}

function alternatingPivots(pivots: Pivot[]): Pivot[] {
  const out: Pivot[] = [];
  for (const pivot of pivots) {
    const last = out[out.length - 1];
    if (!last) {
      out.push(pivot);
      continue;
    }
    if (last.type === pivot.type) {
      const better = pivot.type === 'high' ? pivot.price >= last.price : pivot.price <= last.price;
      if (better) out[out.length - 1] = pivot;
      continue;
    }
    out.push(pivot);
  }
  return out;
}

function classicalPatternSignals(
  candles: Candle[],
  pivotWidth: number,
  atr: number,
  tickSize: number
): { events: PriceActionEvent[]; necklines: ClassicalNeckline[] } {
  const events: PriceActionEvent[] = [];
  const necklines: ClassicalNeckline[] = [];
  if (candles.length < 30 || atr <= 0) return { events, necklines };

  const alt = alternatingPivots(extractZigZagSwings(candles, 1.9, 2, tickSize));
  const recencyMax = Math.max(24, Math.floor(candles.length * 0.55));
  const latestIndex = candles.length - 1;
  const lastClose = candles[latestIndex]!.close;
  const highs = alt.filter((item) => item.type === 'high');
  const lows = alt.filter((item) => item.type === 'low');

  const lowBetween = (from: number, to: number): Pivot | null => {
    let best: Pivot | null = null;
    for (const pivot of alt) {
      if (pivot.type !== 'low' || pivot.index <= from || pivot.index >= to) continue;
      if (!best || pivot.price < best.price) best = pivot;
    }
    return best;
  };
  const highBetween = (from: number, to: number): Pivot | null => {
    let best: Pivot | null = null;
    for (const pivot of alt) {
      if (pivot.type !== 'high' || pivot.index <= from || pivot.index >= to) continue;
      if (!best || pivot.price > best.price) best = pivot;
    }
    return best;
  };
  const closeBeyondSince = (level: number, since: number, direction: 'up' | 'down', pad: number): boolean => {
    for (let index = since + 1; index < candles.length; index += 1) {
      const close = candles[index]!.close;
      if (direction === 'up' && close > level + pad) return true;
      if (direction === 'down' && close < level - pad) return true;
    }
    return false;
  };

  const minSeparation = Math.max(4, pivotWidth * 2);
  let windowHigh = -Infinity;
  let windowLow = Infinity;
  for (const candle of candles) {
    windowHigh = Math.max(windowHigh, candle.high);
    windowLow = Math.min(windowLow, candle.low);
  }
  const windowRange = Math.max(windowHigh - windowLow, tickSize);

  // ---- 双顶 / 双底 (double top / bottom) ----
  if (highs.length >= 2) {
    const h1 = highs[highs.length - 2]!;
    const h2 = highs[highs.length - 1]!;
    const mid = lowBetween(h1.index, h2.index);
    if (mid) {
      const minDepth = Math.max(atr * 2.2, tickSize * 8);
      const depth = Math.min(h1.price, h2.price) - mid.price;
      const similarity = Math.max(depth * 0.2, tickSize * 3);
      const peak = Math.max(h1.price, h2.price);
      const recentEnough = latestIndex - h2.index <= recencyMax;
      const playedOut = lastClose < mid.price - depth * 1.5;
      const rangePosition = (Math.min(h1.price, h2.price) - windowLow) / windowRange;
      if (
        rangePosition >= 0.55
        && Math.abs(h1.price - h2.price) <= similarity
        && depth >= minDepth
        && h2.index - h1.index >= Math.max(minSeparation, Math.floor(candles.length * 0.07))
        && recentEnough
        && !playedOut
        && !closeBeyondSince(peak, h2.index, 'up', atr * 0.15)
      ) {
        const confirmed = closeBeyondSince(mid.price, h2.index, 'down', Math.max(atr * 0.1, tickSize));
        events.push({
          kind: 'double-top',
          index: h2.index,
          label: confirmed ? '双顶' : '潜在双顶',
          color: '#fb7185',
          position: 'aboveBar',
          shape: 'square',
          priority: confirmed ? 6 : 4,
          size: 0.6,
          direction: 'down'
        });
        necklines.push({
          kind: 'double-top',
          startIndex: mid.index,
          startValue: mid.price,
          endValue: mid.price,
          label: confirmed ? '双顶颈线' : '潜在双顶颈线',
          color: '#fb7185'
        });
      }
    }
  }

  if (lows.length >= 2) {
    const l1 = lows[lows.length - 2]!;
    const l2 = lows[lows.length - 1]!;
    const mid = highBetween(l1.index, l2.index);
    if (mid) {
      const minDepth = Math.max(atr * 2.2, tickSize * 8);
      const depth = mid.price - Math.max(l1.price, l2.price);
      const similarity = Math.max(depth * 0.2, tickSize * 3);
      const trough = Math.min(l1.price, l2.price);
      const recentEnough = latestIndex - l2.index <= recencyMax;
      const playedOut = lastClose > mid.price + depth * 1.5;
      const rangePosition = (windowHigh - Math.max(l1.price, l2.price)) / windowRange;
      if (
        rangePosition >= 0.55
        && Math.abs(l1.price - l2.price) <= similarity
        && depth >= minDepth
        && l2.index - l1.index >= Math.max(minSeparation, Math.floor(candles.length * 0.07))
        && recentEnough
        && !playedOut
        && !closeBeyondSince(trough, l2.index, 'down', atr * 0.15)
      ) {
        const confirmed = closeBeyondSince(mid.price, l2.index, 'up', Math.max(atr * 0.1, tickSize));
        events.push({
          kind: 'double-bottom',
          index: l2.index,
          label: confirmed ? '双底' : '潜在双底',
          color: '#34d399',
          position: 'belowBar',
          shape: 'square',
          priority: confirmed ? 6 : 4,
          size: 0.6,
          direction: 'up'
        });
        necklines.push({
          kind: 'double-bottom',
          startIndex: mid.index,
          startValue: mid.price,
          endValue: mid.price,
          label: confirmed ? '双底颈线' : '潜在双底颈线',
          color: '#34d399'
        });
      }
    }
  }

  // ---- 头肩顶 / 头肩底 (head & shoulders) ----
  if (highs.length >= 3) {
    const h1 = highs[highs.length - 3]!;
    const h2 = highs[highs.length - 2]!;
    const h3 = highs[highs.length - 1]!;
    const m1 = lowBetween(h1.index, h2.index);
    const m2 = lowBetween(h2.index, h3.index);
    if (m1 && m2) {
      const headEdge = Math.max(atr * 0.22, tickSize * 2);
      const shoulderTolerance = Math.max(atr * 0.55, tickSize * 5);
      const minTroughDepth = Math.max(atr * 1.1, tickSize * 5);
      const recentEnough = latestIndex - h3.index <= recencyMax;
      const neckLevel = (m1.price + m2.price) / 2;
      const headHeight = h2.price - neckLevel;
      const playedOut = lastClose < neckLevel - headHeight * 1.5;
      const rangePosition = (Math.min(h1.price, h2.price, h3.price) - windowLow) / windowRange;
      if (
        rangePosition >= 0.55
        && h2.price - Math.max(h1.price, h3.price) >= headEdge
        && Math.abs(h1.price - h3.price) <= shoulderTolerance
        && Math.min(h1.price, h2.price) - m1.price >= minTroughDepth
        && Math.min(h2.price, h3.price) - m2.price >= minTroughDepth
        && h3.index - h1.index >= minSeparation * 2
        && recentEnough
        && !playedOut
        && !closeBeyondSince(h2.price, h3.index, 'up', atr * 0.15)
      ) {
        const span = Math.max(1, m2.index - m1.index);
        const slope = (m2.price - m1.price) / span;
        const neckAtEnd = m2.price + slope * (latestIndex - m2.index);
        const confirmed = lastClose < neckAtEnd - Math.max(atr * 0.1, tickSize);
        events.push({
          kind: 'head-shoulders-top',
          index: h3.index,
          label: confirmed ? '头肩顶' : '潜在头肩顶',
          color: '#f87171',
          position: 'aboveBar',
          shape: 'square',
          priority: confirmed ? 6 : 4,
          size: 0.66,
          direction: 'down'
        });
        necklines.push({
          kind: 'hs-top',
          startIndex: m1.index,
          startValue: m1.price,
          endValue: neckAtEnd,
          label: confirmed ? '头肩顶颈线' : '潜在头肩顶颈线',
          color: '#f87171'
        });
      }
    }
  }

  if (lows.length >= 3) {
    const l1 = lows[lows.length - 3]!;
    const l2 = lows[lows.length - 2]!;
    const l3 = lows[lows.length - 1]!;
    const m1 = highBetween(l1.index, l2.index);
    const m2 = highBetween(l2.index, l3.index);
    if (m1 && m2) {
      const headEdge = Math.max(atr * 0.22, tickSize * 2);
      const shoulderTolerance = Math.max(atr * 0.55, tickSize * 5);
      const minTroughDepth = Math.max(atr * 1.1, tickSize * 5);
      const recentEnough = latestIndex - l3.index <= recencyMax;
      const neckLevel = (m1.price + m2.price) / 2;
      const headHeight = neckLevel - l2.price;
      const playedOut = lastClose > neckLevel + headHeight * 1.5;
      const rangePosition = (windowHigh - Math.max(l1.price, l2.price, l3.price)) / windowRange;
      if (
        rangePosition >= 0.55
        && Math.min(l1.price, l3.price) - l2.price >= headEdge
        && Math.abs(l1.price - l3.price) <= shoulderTolerance
        && m1.price - Math.max(l1.price, l2.price) >= minTroughDepth
        && m2.price - Math.max(l2.price, l3.price) >= minTroughDepth
        && l3.index - l1.index >= minSeparation * 2
        && recentEnough
        && !playedOut
        && !closeBeyondSince(l2.price, l3.index, 'down', atr * 0.15)
      ) {
        const span = Math.max(1, m2.index - m1.index);
        const slope = (m2.price - m1.price) / span;
        const neckAtEnd = m2.price + slope * (latestIndex - m2.index);
        const confirmed = lastClose > neckAtEnd + Math.max(atr * 0.1, tickSize);
        events.push({
          kind: 'head-shoulders-bottom',
          index: l3.index,
          label: confirmed ? '头肩底' : '潜在头肩底',
          color: '#4ade80',
          position: 'belowBar',
          shape: 'square',
          priority: confirmed ? 6 : 4,
          size: 0.66,
          direction: 'up'
        });
        necklines.push({
          kind: 'hs-bottom',
          startIndex: m1.index,
          startValue: m1.price,
          endValue: neckAtEnd,
          label: confirmed ? '头肩底颈线' : '潜在头肩底颈线',
          color: '#4ade80'
        });
      }
    }
  }

  return { events, necklines };
}

function strictWedgeEvents(
  candles: Candle[],
  pivotWidth: number,
  atr: number,
  tickSize: number
): PriceActionEvent[] {
  const pivots = findPivots(candles, Math.max(1, pivotWidth));
  const events: PriceActionEvent[] = [];
  const recencyMax = Math.max(10, Math.floor(candles.length * 0.18));

  // Rising 3-push wedge (bearish reversal warning): 3 rising highs + converging rising lows + recent rejection
  const highs = pivots.filter((item) => item.type === 'high').slice(-3);
  if (highs.length === 3) {
    const [h1, h2, h3] = highs as [Pivot, Pivot, Pivot];
    const recentEnough = candles.length - 1 - h3.index <= recencyMax;
    const step1 = h2.price - h1.price;
    const step2 = h3.price - h2.price;
    const minStep = Math.max(atr * 0.35, tickSize * 3);
    const interveningLows = pivots.filter((item) => item.type === 'low' && item.index > h1.index && item.index < h3.index);
    if (
      recentEnough
      && step1 >= minStep
      && step2 > tickSize
      && step2 <= step1 * 0.95
      && interveningLows.length >= 2
    ) {
      const lFirst = interveningLows[0]!;
      const lLast = interveningLows[interveningLows.length - 1]!;
      const upperSlope = (h3.price - h1.price) / Math.max(1, h3.index - h1.index);
      const lowerSlope = (lLast.price - lFirst.price) / Math.max(1, lLast.index - lFirst.index);
      const thirdCandle = candles[h3.index]!;
      const nextCandle = candles[Math.min(candles.length - 1, h3.index + 1)]!;
      const rejected = (thirdCandle.high - thirdCandle.close) >= (thirdCandle.high - thirdCandle.low) * 0.4
        || nextCandle.close < thirdCandle.low;
      if (lowerSlope > upperSlope && lLast.price > lFirst.price && rejected) {
        events.push({
          kind: 'rising-wedge',
          index: h3.index,
          label: '三推楔形',
          color: '#fbbf24',
          position: 'aboveBar',
          shape: 'square',
          priority: 5,
          size: 0.62,
          direction: 'down'
        });
      }
    }
  }

  // Falling 3-push wedge (bullish reversal warning)
  const lows = pivots.filter((item) => item.type === 'low').slice(-3);
  if (lows.length === 3) {
    const [l1, l2, l3] = lows as [Pivot, Pivot, Pivot];
    const recentEnough = candles.length - 1 - l3.index <= recencyMax;
    const step1 = l1.price - l2.price;
    const step2 = l2.price - l3.price;
    const minStep = Math.max(atr * 0.35, tickSize * 3);
    const interveningHighs = pivots.filter((item) => item.type === 'high' && item.index > l1.index && item.index < l3.index);
    if (
      recentEnough
      && step1 >= minStep
      && step2 > tickSize
      && step2 <= step1 * 0.95
      && interveningHighs.length >= 2
    ) {
      const hFirst = interveningHighs[0]!;
      const hLast = interveningHighs[interveningHighs.length - 1]!;
      const lowerSlope = (l3.price - l1.price) / Math.max(1, l3.index - l1.index);
      const upperSlope = (hLast.price - hFirst.price) / Math.max(1, hLast.index - hFirst.index);
      const thirdCandle = candles[l3.index]!;
      const nextCandle = candles[Math.min(candles.length - 1, l3.index + 1)]!;
      const rejected = (thirdCandle.close - thirdCandle.low) >= (thirdCandle.high - thirdCandle.low) * 0.4
        || nextCandle.close > thirdCandle.high;
      if (upperSlope < lowerSlope && hLast.price < hFirst.price && rejected) {
        events.push({
          kind: 'falling-wedge',
          index: l3.index,
          label: '三推楔形',
          color: '#fbbf24',
          position: 'belowBar',
          shape: 'square',
          priority: 5,
          size: 0.62,
          direction: 'up'
        });
      }
    }
  }

  return events;
}

function selectPriceActionEvents(events: PriceActionEvent[], windowLength: number, maxEvents = 8): PriceActionEvent[] {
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

// --- 3-Layer Multi-Timeframe Synthesis & Scoring ---

function summarizeHigherTimeframeContext(
  htfAssessments: Array<{ input: AnchorTimeframeInput; assessment: SwingAssessment }>,
  htfChannels: ChannelSummary[],
  fibSetup: FibSetupCandidate | null
): {
  contextLabel: string | null;
  score: number;
  direction: 'up' | 'down' | 'flat';
  anchorLabel: string | null;
  details: string[];
} {
  if (!htfAssessments.length && !htfChannels.length && (!fibSetup || !fibSetup.isHigherTimeframe)) {
    return { contextLabel: null, score: 0, direction: 'flat', anchorLabel: null, details: [] };
  }

  const parts: string[] = [];
  const details: string[] = [];
  let weightedScore = 0;
  let totalWeight = 0;

  for (let idx = 0; idx < Math.min(2, htfAssessments.length); idx += 1) {
    const { input, assessment } = htfAssessments[idx]!;
    const weight = idx === 0 ? 1.0 : 0.75;
    weightedScore += assessment.score * weight;
    totalWeight += weight;
    parts.push(`${input.label} ${assessment.structure.replace(/\s*\([^)]*\)/, '')}`);
    details.push(`${input.label} 结构为「${assessment.structure}」`);
  }

  for (const ch of htfChannels.slice(0, 2)) {
    const chScore = ch.direction === 'up' ? 28 : ch.direction === 'down' ? -28 : 0;
    weightedScore += chScore * 0.6;
    totalWeight += 0.6;
    const chText = `${ch.timeframeLabel}${ch.kind}`;
    if (!parts.some((p) => p.includes(ch.timeframeLabel))) {
      parts.push(chText);
    }
    details.push(`高周期存在有效 ${chText}`);
  }

  if (fibSetup && fibSetup.isHigherTimeframe) {
    const fibBias = fibSetup.upwardSwing
      ? (fibSetup.retracement <= 0.72 ? 22 : 6)
      : (fibSetup.retracement <= 0.72 ? -22 : -6);
    weightedScore += fibBias * 0.55;
    totalWeight += 0.55;
  }

  const normalizedScore = totalWeight > 0 ? Math.max(-60, Math.min(60, weightedScore / totalWeight)) : 0;
  const direction: 'up' | 'down' | 'flat' = normalizedScore >= 14 ? 'up' : normalizedScore <= -14 ? 'down' : 'flat';
  const anchorLabel = fibSetup?.isHigherTimeframe
    ? fibSetup.label
    : htfAssessments[0]?.input.label ?? htfChannels[0]?.timeframeLabel ?? null;

  return {
    contextLabel: parts.slice(0, 2).join(' · ') || null,
    score: round2(normalizedScore),
    direction,
    anchorLabel,
    details
  };
}

function buildMultiTimeframeAnalysis(params: {
  candles: Candle[];
  paCandles: Candle[];
  timeframe: Timeframe;
  subdaily: boolean;
  volumeSupported: boolean;
  priceDigits: number;
  tickSize: number;
  detailAtr: number;
  localSwing: SwingAssessment;
  latestEma20: number | null;
  latestEma50: number | null;
  sessionVwap: number | null;
  htfSummary: ReturnType<typeof summarizeHigherTimeframeContext>;
  fibSetup: FibSetupCandidate | null;
  srLevels: ReturnType<typeof buildStructuralLevels>;
  keyLevels: KeyLevelZone[];
  paSignals: PaSignalSummary;
  anchorMode: PaAnchorMode;
}): IntradayAnalysis {
  const {
    candles,
    paCandles,
    timeframe,
    subdaily,
    volumeSupported,
    priceDigits,
    tickSize,
    detailAtr,
    localSwing,
    latestEma20,
    latestEma50,
    sessionVwap,
    htfSummary,
    fibSetup,
    srLevels,
    keyLevels,
    paSignals,
    anchorMode
  } = params;

  const latest = candles.at(-1)!;
  const close = latest.close;
  const evidence: string[] = [];
  const risks: string[] = [];

  if (paCandles.length < 12) {
    return emptyAnalysis(candles);
  }

  // Indicators
  const vwapDistancePct = sessionVwap && sessionVwap > 0 ? ((close - sessionVwap) / sessionVwap) * 100 : null;
  const vwapDistanceAtr = sessionVwap && detailAtr > 0 ? (close - sessionVwap) / detailAtr : null;
  const intradayClassicEligible = volumeSupported && subdaily && timeframeConfigs[timeframe].durationMs <= 30 * 60_000;
  const sessionVolumeRatio = intradayClassicEligible ? computeSessionVolumeRatio(paCandles) : null;
  const volumeRatio = sessionVolumeRatio ?? (volumeSupported ? computeVolumeRatio(paCandles, 5, 20) : null);
  const rsi14 = computeWilderRsi(paCandles, 14);
  const atrPct = close > 0 ? (detailAtr / close) * 100 : null;
  const emaDistAtr = latestEma20 && detailAtr > 0 ? (close - latestEma20) / detailAtr : 0;

  // Active Fib summary
  let activeFibSummary: string | null = null;
  if (fibSetup) {
    const tfTag = fibSetup.label || timeframeConfigs[fibSetup.timeframe].shortLabel.toUpperCase();
    const retracePct = Math.round(fibSetup.retracement * 100);
    if (fibSetup.retracement < -0.02) {
      activeFibSummary = `${tfTag} ${fibSetup.upwardSwing ? '突破前高扩展' : '跌破前低扩展'} ${Math.abs(retracePct)}%`;
    } else {
      activeFibSummary = `${tfTag} ${fibSetup.upwardSwing ? '多头回撤' : '空头反弹'} ${retracePct}%`;
    }
  }

  // Nearest Structural Key Level Location Assessment
  const majorLevels = keyLevels.filter((z) => z.weight >= 2.0);
  const sortedByDist = majorLevels
    .map((zone) => ({ zone, dist: Math.abs(close - zone.price), signedAtr: detailAtr > 0 ? (close - zone.price) / detailAtr : 0 }))
    .sort((a, b) => a.dist - b.dist);
  const nearestMajor = sortedByDist[0] ?? null;

  let keyLocation: string | null = null;
  let locationEdgeScore = 0;

  if (nearestMajor && nearestMajor.dist <= Math.max(detailAtr * 0.65, nearestMajor.zone.zoneWidth ?? 0, tickSize * 4)) {
    const z = nearestMajor.zone;
    const confSuffix = z.confluentWith ? ` ★${z.confluentWith}共振` : '';
    keyLocation = `贴近 ${z.label} (${formatFixedPrice(z.price, priceDigits)})${confSuffix}`;
    if (z.kind === 'support' && htfSummary.direction !== 'down') {
      locationEdgeScore += 12;
      evidence.push(`当前价格正在测试关键支撑「${z.label}」${confSuffix}`);
    } else if (z.kind === 'resistance' && htfSummary.direction !== 'up') {
      locationEdgeScore -= 12;
      evidence.push(`当前价格受制于关键阻力「${z.label}」${confSuffix}`);
    } else if (z.kind === 'resistance' && htfSummary.direction === 'up') {
      risks.push(`上方紧邻「${z.label}」阻力 (${formatFixedPrice(z.price, priceDigits)})，未有效突破前谨防冲高回落`);
    } else if (z.kind === 'support' && htfSummary.direction === 'down') {
      risks.push(`下方紧邻「${z.label}」支撑 (${formatFixedPrice(z.price, priceDigits)})，贴近支撑追空盈亏比下降`);
    }
  } else if (fibSetup) {
    keyLocation = activeFibSummary;
  } else if (srLevels.statusLabel !== '区间内') {
    keyLocation = srLevels.statusLabel;
  } else {
    keyLocation = latestEma20
      ? Math.abs(emaDistAtr) <= 0.6
        ? '贴近 EMA20 均线价值区'
        : emaDistAtr > 0
          ? `高于 EMA20 (+${emaDistAtr.toFixed(1)} ATR)`
          : `低于 EMA20 (${emaDistAtr.toFixed(1)} ATR)`
      : '区间中部';
  }

  // Local Execution Score
  let ltfScore = localSwing.score;
  evidence.push(`本周期波段结构：${localSwing.structure}`);

  if (vwapDistanceAtr !== null && vwapDistancePct !== null) {
    if (vwapDistanceAtr > 0.35) {
      ltfScore += 10;
      evidence.push(`价格位于日内 VWAP 上方 (${vwapDistancePct >= 0 ? '+' : ''}${vwapDistancePct.toFixed(2)}%)`);
    } else if (vwapDistanceAtr < -0.35) {
      ltfScore -= 10;
      evidence.push(`价格位于日内 VWAP 下方 (${vwapDistancePct.toFixed(2)}%)`);
    }
    if (Math.abs(vwapDistanceAtr) > 2.2) {
      risks.push(`偏离日内 VWAP 达 ${Math.abs(vwapDistanceAtr).toFixed(1)} ATR，短线追单面临均值回归风险`);
    }
  } else if (!volumeSupported) {
    evidence.push('该品种无有效成交量，评估纯基于多周期价格行为');
  }

  if (Math.abs(emaDistAtr) > 2.3) {
    risks.push(`短线偏离 EMA20 达 ${Math.abs(emaDistAtr).toFixed(1)} ATR，存在动能透支/回调需求`);
  }

  if (srLevels.breakout) {
    ltfScore += 12;
    evidence.push(`当前收盘已站上关键结构位（${srLevels.statusLabel}）`);
  } else if (srLevels.breakdown) {
    ltfScore -= 12;
    risks.push(`当前收盘已跌破关键结构位（${srLevels.statusLabel}）`);
  }

  let ltfTriggerText = '等待结构边界或回调信号';
  if (paSignals.latestBullTrigger && (!paSignals.latestBearTrigger || paSignals.latestBullTrigger.index >= paSignals.latestBearTrigger.index)) {
    const trig = paSignals.latestBullTrigger;
    ltfScore += trig.priority >= 6 ? 16 : 11;
    const locNote = trig.matchedLevel ? `（于 ${trig.matchedLevel}）` : '';
    ltfTriggerText = `多头触发：${trig.label}${locNote}`;
    evidence.push(`近期已收盘 K 线出现「${trig.label}」${locNote}`);
  } else if (paSignals.latestBearTrigger) {
    const trig = paSignals.latestBearTrigger;
    ltfScore -= trig.priority >= 6 ? 16 : 11;
    const locNote = trig.matchedLevel ? `（于 ${trig.matchedLevel}）` : '';
    ltfTriggerText = `空头触发：${trig.label}${locNote}`;
    evidence.push(`近期已收盘 K 线出现「${trig.label}」${locNote}`);
  } else if (isSubminuteTimeframe(timeframe)) {
    ltfTriggerText = '秒级微观观察：仅关注高周期关键位反应';
  } else if (localSwing.structure === '多头深回撤/转弱') {
    ltfTriggerText = '冲高回落失守 EMA20，等待止跌企稳或重新站回均线';
  } else if (localSwing.structure === '空头深反弹/转强') {
    ltfTriggerText = '急跌反抽站上 EMA20，等待回踩确认或受阻信号';
  } else if (localSwing.direction === 'up') {
    if (emaDistAtr < -0.7) {
      ltfTriggerText = '跌破 EMA20 回调转弱，等待重新站回或企稳';
    } else if (Math.abs(emaDistAtr) <= 0.7) {
      ltfTriggerText = '回踩 EMA20 观察企稳';
    } else {
      ltfTriggerText = '多头推进中，等待回调企稳或双底结构';
    }
  } else if (localSwing.direction === 'down') {
    if (emaDistAtr > 0.7) {
      ltfTriggerText = '站上 EMA20 反弹转强，等待回踩确认或突破';
    } else if (Math.abs(emaDistAtr) <= 0.7) {
      ltfTriggerText = '反抽 EMA20 观察受阻';
    } else {
      ltfTriggerText = '空头推进中，等待反抽受阻或双顶结构';
    }
  }

  if (volumeRatio !== null) {
    const volumeBasis = sessionVolumeRatio !== null ? '今日同时段量能比' : '近 5 根均量/前段均量';
    if (volumeRatio >= 1.65 && ltfScore > 0) {
      ltfScore += 8;
      evidence.push(`${volumeBasis} ${volumeRatio.toFixed(2)}x，放量确认上攻`);
    } else if (volumeRatio >= 1.65 && ltfScore < 0) {
      ltfScore -= 8;
      risks.push(`下跌伴随放量（${volumeBasis} ${volumeRatio.toFixed(2)}x），抛压偏重`);
    } else if (volumeRatio < 0.62 && (srLevels.breakout || srLevels.breakdown)) {
      risks.push(`突破过程量能比仅 ${volumeRatio.toFixed(2)}x，需防缩量假突破`);
    }
  }

  if (rsi14 !== null) {
    if (rsi14 >= 76) risks.push(`RSI14 达 ${rsi14.toFixed(1)}，短线处于超买区，不宜追高`);
    else if (rsi14 <= 25) risks.push(`RSI14 跌至 ${rsi14.toFixed(1)}，短线急跌超卖，注意反抽波动`);
  }

  for (const detail of htfSummary.details.slice(0, 2)) {
    evidence.unshift(detail);
  }
  if (fibSetup) {
    const goldenConfluence = fibSetup.levels.find((l) => {
      if (!l.confluentWith || (l.ratio !== 0.382 && l.ratio !== 0.5 && l.ratio !== 0.618)) return false;
      const distPct = latest.close > 0 ? Math.abs(l.price - latest.close) / latest.close : 0;
      return distPct <= 0.05;
    });
    if (goldenConfluence) {
      const tfTag = fibSetup.label || timeframeConfigs[fibSetup.timeframe].shortLabel.toUpperCase();
      evidence.unshift(
        `${tfTag} Fib ${(goldenConfluence.ratio * 100).toFixed(goldenConfluence.ratio === 0.5 ? 0 : 1)}% 与 ${goldenConfluence.confluentWith} 在 ${formatFixedPrice(goldenConfluence.price, priceDigits)} 形成多周期共振`
      );
    }
  }

  // Combine HTF + Location + LTF with Resonance Gating
  const hasHtf = htfSummary.contextLabel !== null && anchorMode !== 'local';
  const clampedLtf = Math.max(-75, Math.min(75, ltfScore));
  let finalScore: number;
  let alignment: IntradayAnalysis['alignment'] = 'neutral';
  let state: string;

  if (hasHtf) {
    const rawCombined = htfSummary.score * 0.46 + clampedLtf * 0.38 + locationEdgeScore * 0.8;
    const sameSign = (htfSummary.score >= 14 && clampedLtf >= 12) || (htfSummary.score <= -14 && clampedLtf <= -12);
    const conflicting = (htfSummary.score >= 16 && clampedLtf <= -12) || (htfSummary.score <= -16 && clampedLtf >= 12);

    if (sameSign) {
      alignment = 'aligned';
      finalScore = Math.max(-95, Math.min(95, rawCombined * 1.15));
      state = finalScore >= 28 ? '大小周期共振偏多' : finalScore <= -28 ? '大小周期共振偏空' : finalScore > 0 ? '顺势偏多' : '顺势偏空';
    } else if (conflicting) {
      alignment = 'counter';
      // Dampen misleading LTF counter-moves!
      finalScore = Math.max(-45, Math.min(45, htfSummary.score * 0.5 + clampedLtf * 0.22 + locationEdgeScore * 0.5));
      if (htfSummary.score >= 16 && clampedLtf <= -12) {
        state = '多头回撤 · 观察企稳';
        risks.unshift('高周期仍处多头结构，当前细周期回落属顺大逆小回调，关键支撑附近不宜盲目追空');
      } else {
        state = '空头反弹 · 谨慎追多';
        risks.unshift('高周期处于空头结构，当前细周期上行属逆大周期反弹，临近高周期阻力需防受阻回落');
      }
    } else {
      finalScore = Math.max(-85, Math.min(85, rawCombined));
      state = finalScore >= 28
        ? '偏多趋势'
        : finalScore <= -28
          ? '偏空趋势'
          : Math.abs(finalScore) < 11
            ? '区间震荡'
            : finalScore > 0
              ? '震荡偏多'
              : '震荡偏空';
    }
  } else {
    finalScore = Math.max(-90, Math.min(90, clampedLtf + locationEdgeScore * 0.5));
    state = finalScore >= 30
      ? '偏多趋势'
      : finalScore <= -30
        ? '偏空趋势'
        : Math.abs(finalScore) < 12
          ? '区间震荡'
          : finalScore > 0
            ? '震荡偏强'
            : '震荡偏弱';
  }

  let confidence: '高' | '中' | '低';
  if (subminuteCheck(timeframe) || paCandles.length < 30 || alignment === 'counter') {
    confidence = paCandles.length >= 35 && alignment === 'counter' ? '中' : '低';
  } else if (alignment === 'aligned' && paCandles.length >= 50 && Math.abs(finalScore) >= 30 && Math.abs(emaDistAtr) <= 2.3) {
    confidence = '高';
  } else if (!hasHtf && paCandles.length >= 70 && Math.abs(finalScore) >= 36) {
    confidence = '高';
  } else if (paCandles.length >= 30) {
    confidence = '中';
  } else {
    confidence = '低';
  }

  return {
    state,
    score: round2(finalScore),
    confidence,
    close,
    vwap: sessionVwap,
    vwap_distance_pct: vwapDistancePct !== null ? round2(vwapDistancePct) : null,
    ma_fast: latestEma20,
    ma_slow: latestEma50,
    volume_ratio: volumeRatio !== null ? round2(volumeRatio) : null,
    rsi14: rsi14 !== null ? round2(rsi14) : null,
    atr_pct: atrPct !== null ? round2(atrPct) : null,
    breakout: srLevels.breakout,
    breakdown: srLevels.breakdown,
    structure: localSwing.structure,
    evidence: evidence.slice(0, 6),
    risks: risks.slice(0, 5),
    htf_context: htfSummary.contextLabel,
    htf_score: htfSummary.contextLabel ? htfSummary.score : null,
    key_location: keyLocation,
    ltf_trigger: ltfTriggerText,
    active_fib_summary: activeFibSummary,
    key_level_status: srLevels.statusLabel,
    anchor_label: htfSummary.anchorLabel,
    alignment
  };
}

function subminuteCheck(timeframe: Timeframe): boolean {
  return isSubminuteTimeframe(timeframe);
}

// Classic 量比: today's cumulative volume per elapsed bar versus the same elapsed
// window averaged over prior sessions. Counting bars instead of wall-clock minutes
// absorbs lunch breaks and session gaps naturally. Requires >=2 comparable prior
// sessions, otherwise null so callers can fall back to the bar-average ratio.
function computeSessionVolumeRatio(candles: Candle[], maxPriorSessions = 5): number | null {
  if (candles.length < 30) return null;
  const sessions = new Map<number, number[]>();
  for (const candle of candles) {
    if (!(candle.volume > 0) || !(candle.date > 0)) continue;
    const list = sessions.get(candle.date) ?? [];
    list.push(candle.volume);
    sessions.set(candle.date, list);
  }
  const keys = [...sessions.keys()].sort((left, right) => left - right);
  if (keys.length < 3) return null;
  const today = sessions.get(keys.at(-1)!)!;
  const elapsedBars = today.length;
  if (elapsedBars < 3) return null;
  const todayCumulative = today.reduce((sum, volume) => sum + volume, 0);
  const priorKeys = keys.slice(-1 - maxPriorSessions, -1);
  const priorCumulatives = priorKeys
    .map((key) => sessions.get(key)!)
    .filter((volumes) => volumes.length >= elapsedBars)
    .map((volumes) => volumes.slice(0, elapsedBars).reduce((sum, volume) => sum + volume, 0));
  if (priorCumulatives.length < 2) return null;
  const averagePrior = priorCumulatives.reduce((sum, value) => sum + value, 0) / priorCumulatives.length;
  return averagePrior > 0 ? todayCumulative / averagePrior : null;
}

function computeVolumeRatio(candles: Candle[], recent: number, baseline: number): number | null {
  if (candles.length < recent + baseline) return null;
  const end = candles.length;
  const recentAvg = candles.slice(end - recent).reduce((sum, item) => sum + item.volume, 0) / recent;
  const baseAvg = candles.slice(end - recent - baseline, end - recent).reduce((sum, item) => sum + item.volume, 0) / baseline;
  return baseAvg > 0 ? recentAvg / baseAvg : null;
}

function computeWilderRsi(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = candles[i]!.close - candles[i - 1]!.close;
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < candles.length; i += 1) {
    const diff = candles[i]!.close - candles[i - 1]!.close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function formatFixedPrice(value: number, digits: number): string {
  return value.toFixed(Math.max(0, Math.min(6, digits)));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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

export type TargetPriceMode =
  | 'trend-bull'
  | 'trend-bear'
  | 'reversal-bull'
  | 'reversal-bear'
  | 'range';

export type TargetPriceStatus = 'active' | 'reached-t1' | 'reached-t2' | 'invalidated';

export interface TargetPricePlan {
  mode: TargetPriceMode;
  modeLabel: string;
  target1: number | null;
  target2: number | null;
  invalidation: number | null;
  risk: number | null;
  rr1: number | null;
  rr2: number | null;
  lowRrWarning: boolean;
  t1Confluent: boolean;
  t2Confluent: boolean;
  t1Source: string;
  t2Source: string;
  atr: number;
  anchorBarTimeKey: number;
  anchorBarDate: number;
  anchorBarClose: number;
  lines: ChartOverlayLine[];
}

export interface TargetPriceOptions {
  directionBias?: number;
  htfBias?: number;
  vwap?: number | null;
  keyPrefix?: string;
  htfObstacles?: number[];
  pivotWidth?: number;
  strategyPlan?: MultiTimeframeActionPlan | null;
}

export type StrategySignalTone = 'bull' | 'bear' | 'warn' | 'neutral';

export interface StrategySignalChip {
  label: string;
  value: string;
  tone: StrategySignalTone;
}

export interface StrategyPriceZone {
  label: string;
  low: number;
  high: number;
  sources: string[];
  hint: string;
}

export interface MultiTimeframeActionInput {
  candles5m: Candle[];
  candles15m: Candle[];
  candles60m: Candle[];
  dailyCandles: Candle[];
  activeCandles?: Candle[];
  livePrice?: number | null;
  symbol?: string;
  priceDigits?: number;
  volumeSupported?: boolean;
  dailyDirectionScore?: number;
}

export interface MultiTimeframeActionPlan {
  ready: boolean;
  framesUsed: string[];
  missingFrames: string[];
  bias: 'bull' | 'bear' | 'neutral';
  biasLabel: string;
  actionBadge: string;
  actionTone: StrategySignalTone;
  signals: StrategySignalChip[];
  sellZone: StrategyPriceZone | null;
  buyZone1: StrategyPriceZone | null;
  buyZone2: StrategyPriceZone | null;
  confirmAddPrice: number | null;
  confirmAddCondition: string;
  riskCutPrice: number | null;
  riskCutCondition: string;
  invalidationPrice: number | null;
  invalidationCondition: string;
  rules: string[];
  target1: number | null;
  target2: number | null;
  t1Confluent: boolean;
  t2Confluent: boolean;
}

interface CandidateLevel {
  price: number;
  source: string;
  weight: number;
}

function extractAbcdCandidates(
  swings: Pivot[],
  direction: 'down' | 'up',
  labelPrefix: string,
  refPrice: number
): CandidateLevel[] {
  const out: CandidateLevel[] = [];
  if (swings.length < 3) return out;
  const last = swings[swings.length - 1]!;
  if (direction === 'down') {
    let h1: Pivot | null = null;
    let l1: Pivot | null = null;
    let h2: Pivot | null = null;
    if (last.type === 'low' && swings.length >= 4) {
      h1 = swings[swings.length - 4]!;
      l1 = swings[swings.length - 3]!;
      h2 = swings[swings.length - 2]!;
    } else if (last.type === 'high' && swings.length >= 3) {
      h1 = swings[swings.length - 3]!;
      l1 = swings[swings.length - 2]!;
      h2 = swings[swings.length - 1]!;
    }
    if (h1 && l1 && h2 && h1.type === 'high' && l1.type === 'low' && h2.type === 'high') {
      const leg1 = h1.price - l1.price;
      if (leg1 > 0) {
        const mm618 = h2.price - leg1 * 0.618;
        const mm100 = h2.price - leg1;
        const mm1272 = h2.price - leg1 * 1.272;
        if (mm618 > 0 && mm618 < refPrice) out.push({ price: mm618, source: `${labelPrefix} MM0.618`, weight: 2.2 });
        if (mm100 > 0 && mm100 < refPrice) out.push({ price: mm100, source: `${labelPrefix} MM1.0`, weight: 2.8 });
        if (mm1272 > 0 && mm1272 < refPrice) out.push({ price: mm1272, source: `${labelPrefix} MM1.272`, weight: 1.8 });
      }
    }
  } else {
    let l1: Pivot | null = null;
    let h1: Pivot | null = null;
    let l2: Pivot | null = null;
    if (last.type === 'high' && swings.length >= 4) {
      l1 = swings[swings.length - 4]!;
      h1 = swings[swings.length - 3]!;
      l2 = swings[swings.length - 2]!;
    } else if (last.type === 'low' && swings.length >= 3) {
      l1 = swings[swings.length - 3]!;
      h1 = swings[swings.length - 2]!;
      l2 = swings[swings.length - 1]!;
    }
    if (l1 && h1 && l2 && l1.type === 'low' && h1.type === 'high' && l2.type === 'low') {
      const leg1 = h1.price - l1.price;
      if (leg1 > 0) {
        const mm618 = l2.price + leg1 * 0.618;
        const mm100 = l2.price + leg1;
        const mm1272 = l2.price + leg1 * 1.272;
        if (mm618 > refPrice) out.push({ price: mm618, source: `${labelPrefix} MM0.618`, weight: 2.2 });
        if (mm100 > refPrice) out.push({ price: mm100, source: `${labelPrefix} MM1.0`, weight: 2.8 });
        if (mm1272 > refPrice) out.push({ price: mm1272, source: `${labelPrefix} MM1.272`, weight: 1.8 });
      }
    }
  }
  return out;
}

function clusterPriceZones(
  candidates: CandidateLevel[],
  tolerance: number,
  direction: 'down' | 'up',
  refPrice: number,
  maxZones = 2
): StrategyPriceZone[] {
  const filtered = candidates
    .filter((item) => Number.isFinite(item.price) && item.price > 0)
    .filter((item) => (direction === 'down' ? item.price < refPrice - tolerance * 0.15 : item.price > refPrice + tolerance * 0.15))
    .sort((a, b) => (direction === 'down' ? b.price - a.price : a.price - b.price));

  const clusters: { low: number; high: number; sources: string[]; weight: number }[] = [];
  for (const item of filtered) {
    const existing = clusters.find(
      (c) => item.price >= c.low - tolerance && item.price <= c.high + tolerance && Math.max(c.high, item.price) - Math.min(c.low, item.price) <= tolerance * 1.6
    );
    if (existing) {
      existing.low = Math.min(existing.low, item.price);
      existing.high = Math.max(existing.high, item.price);
      if (!existing.sources.includes(item.source)) existing.sources.push(item.source);
      existing.weight += item.weight;
    } else {
      clusters.push({ low: item.price, high: item.price, sources: [item.source], weight: item.weight });
    }
  }

  return clusters.slice(0, maxZones).map((c, idx) => ({
    label: direction === 'down' ? (idx === 0 ? '第一接回区' : '第二接回区') : (idx === 0 ? '第一卖出区' : '第二卖出区'),
    low: c.low,
    high: c.high,
    sources: c.sources.slice(0, 3),
    hint: c.sources.length >= 2 ? '多周期共振' : '单周期结构'
  }));
}

/**
 * Multi-timeframe quantitative strategy engine:
 * 1D (macro direction & Fib/swing bounds)
 * -> 60m (primary wave structure & core targets) + 15m (confluence & turning-point confirmation)
 * -> 5m (intraday volume expansion, hold/break confirmation, execution & risk-cut triggers)
 * Excludes noisy subminute (10s/30s), non-pushable (10m/240m), and coarse (1M) series.
 */
export function buildMultiTimeframeActionPlan(
  input: MultiTimeframeActionInput
): MultiTimeframeActionPlan {
  const c5 = input.candles5m ?? [];
  const c15 = input.candles15m ?? [];
  const c60 = input.candles60m ?? [];
  const cD = input.dailyCandles ?? [];
  const fallback = input.activeCandles ?? [];

  const framesUsed: string[] = [];
  const missingFrames: string[] = [];
  if (cD.length >= 12) framesUsed.push('1D'); else missingFrames.push('1D');
  if (c60.length >= 12) framesUsed.push('60m'); else missingFrames.push('60m');
  if (c15.length >= 12) framesUsed.push('15m'); else missingFrames.push('15m');
  if (c5.length >= 12) framesUsed.push('5m'); else missingFrames.push('5m');

  const refSeries = c5.length ? c5 : c15.length ? c15 : c60.length ? c60 : cD.length ? cD : fallback;
  const latestBar = refSeries[refSeries.length - 1];
  const refPrice = input.livePrice && input.livePrice > 0 ? input.livePrice : (latestBar?.close ?? 0);

  if (!(refPrice > 0) || (c60.length < 12 && c15.length < 12 && c5.length < 12)) {
    return {
      ready: false,
      framesUsed,
      missingFrames,
      bias: 'neutral',
      biasLabel: '数据加载中',
      actionBadge: '等待多周期数据',
      actionTone: 'neutral',
      signals: [],
      sellZone: null,
      buyZone1: null,
      buyZone2: null,
      confirmAddPrice: null,
      confirmAddCondition: '',
      riskCutPrice: null,
      riskCutCondition: '',
      invalidationPrice: null,
      invalidationCondition: '',
      rules: ['等待 60m / 15m / 5m K 线加载完成后生成定量操作提示。'],
      target1: null,
      target2: null,
      t1Confluent: false,
      t2Confluent: false
    };
  }

  const digits = input.priceDigits ?? inferPriceDigits(refSeries);
  const tickSize = Math.pow(10, -Math.max(0, Math.min(8, digits)));
  const fmt = (val: number) => val.toFixed(digits);
  const fmtZone = (z: StrategyPriceZone) =>
    Math.abs(z.high - z.low) <= tickSize * 0.5 ? fmt(z.low) : `${fmt(z.low)} ~ ${fmt(z.high)}`;
  const symbol = input.symbol ?? '';
  const volumeSupported = input.volumeSupported ?? refSeries.some((c) => c.volume > 0);

  const assess60 = c60.length >= 12 ? assessTimeframeSwings(c60, tickSize) : null;
  const assess15 = c15.length >= 12 ? assessTimeframeSwings(c15, tickSize) : null;
  const assess5 = c5.length >= 12 ? assessTimeframeSwings(c5, tickSize) : null;

  const atr60 = assess60 ? Math.max(assess60.atr, tickSize * 3) : (assess15 ? Math.max(assess15.atr * 1.8, tickSize * 3) : Math.max(computeLatestAtr(refSeries, 14, tickSize), tickSize * 3));
  const atr5 = assess5 ? Math.max(assess5.atr, tickSize * 2) : Math.max(atr60 * 0.3, tickSize * 2);

  const rsi60 = c60.length >= 16 ? computeWilderRsi(c60, 14) : null;
  const rsi15 = c15.length >= 16 ? computeWilderRsi(c15, 14) : null;
  const ema20DistAtr60 = assess60?.ema20 && assess60.atr > 0 ? (refPrice - assess60.ema20) / assess60.atr : 0;
  const ema20DistAtr15 = assess15?.ema20 && assess15.atr > 0 ? (refPrice - assess15.ema20) / assess15.atr : 0;

  const swings60 = c60.length >= 12 ? alternatingPivots(extractZigZagSwings(c60.slice(-260), 1.9, 2, tickSize)) : [];
  const swings15 = c15.length >= 12 ? alternatingPivots(extractZigZagSwings(c15.slice(-260), 1.9, 2, tickSize)) : [];
  const swings1D = cD.length >= 16 ? alternatingPivots(extractZigZagSwings(cD.slice(-180), 1.9, 2, tickSize)) : [];

  // Previous completed daily bar (PDH / PDL)
  const latestDate = latestBar?.date ?? 0;
  let prevDayHigh: number | null = null;
  let prevDayLow: number | null = null;
  for (let i = cD.length - 1; i >= 0; i -= 1) {
    const d = cD[i]!;
    if (latestDate > 0 && d.date >= latestDate) continue;
    prevDayHigh = d.high;
    prevDayLow = d.low;
    break;
  }

  // 5m execution metrics: 20-bar range, today's low/high, VWAP, EMA20, volume expansion
  const c5Prior = c5.length >= 21 ? c5.slice(-21, -1) : c5.slice(0, -1);
  const rangeHigh20 = c5Prior.length ? Math.max(...c5Prior.map((b) => b.high)) : refPrice;
  const rangeLow20 = c5Prior.length ? Math.min(...c5Prior.map((b) => b.low)) : refPrice;
  const todayDateKey = latestBar ? candleDateKey(latestBar, symbol) : 0;
  const todayBars5 = todayDateKey > 0 ? c5.filter((b) => candleDateKey(b, symbol) === todayDateKey) : [];
  const intradayLow = todayBars5.length ? Math.min(...todayBars5.map((b) => b.low)) : rangeLow20;
  const intradayHigh = todayBars5.length ? Math.max(...todayBars5.map((b) => b.high)) : rangeHigh20;
  const vwap5 = volumeSupported && c5.length >= 2 ? (computeSessionVwap(c5, symbol)?.latest ?? null) : null;
  const ema20_5 = assess5?.ema20 ?? null;

  // Volume expansion check on 5m (latest completed bar vs prior 20-bar average)
  const volRatio5 = volumeSupported && c5.length >= 22 ? computeVolumeRatio(c5, 1, 20) : null;
  const isVolumeExpanded = volRatio5 !== null && volRatio5 >= 1.45;
  const isVolumeShrunk = volRatio5 !== null && volRatio5 <= 0.65;

  // 15m turning-point detection on latest completed 15m bars
  let pivot15mState: 'stop-fall' | 'stall-top' | 'none' = 'none';
  if (c15.length >= 3) {
    const last15 = c15[c15.length - 1]!;
    const prev15 = c15[c15.length - 2]!;
    const rng15 = Math.max(last15.high - last15.low, tickSize);
    const lowerWickRatio = (Math.min(last15.open, last15.close) - last15.low) / rng15;
    const upperWickRatio = (last15.high - Math.max(last15.open, last15.close)) / rng15;
    const closePos = (last15.close - last15.low) / rng15;
    if (
      (lowerWickRatio >= 0.42 && closePos >= 0.55)
      || last15.close > prev15.high
      || (last15.low >= prev15.low && last15.close > last15.open && prev15.close <= prev15.open)
    ) {
      pivot15mState = 'stop-fall';
    } else if (
      (upperWickRatio >= 0.42 && closePos <= 0.45)
      || last15.close < prev15.low
      || (last15.high <= prev15.high && last15.close < last15.open && prev15.close >= prev15.open)
    ) {
      pivot15mState = 'stall-top';
    }
  }

  // Composite directional bias driven by 60m + 15m + 1D
  const score60 = assess60?.score ?? 0;
  const score15 = assess15?.score ?? 0;
  const score1D = input.dailyDirectionScore ?? 0;
  const weightedBias = score60 * 0.5 + score15 * 0.3 + score1D * 0.2;
  const bias: 'bull' | 'bear' | 'neutral' =
    weightedBias <= -12 || (score60 <= -20 && score15 <= -15)
      ? 'bear'
      : weightedBias >= 12 || (score60 >= 20 && score15 >= 15)
        ? 'bull'
        : 'neutral';
  const biasLabel = bias === 'bear' ? '偏空' : bias === 'bull' ? '偏多' : '震荡';

  const oversoldExtreme = (rsi60 !== null && rsi60 <= 30) || ema20DistAtr60 <= -2.2 || (rsi15 !== null && rsi15 <= 28 && ema20DistAtr15 <= -2.0);
  const overboughtExtreme = (rsi60 !== null && rsi60 >= 70) || ema20DistAtr60 >= 2.2 || (rsi15 !== null && rsi15 >= 72 && ema20DistAtr15 >= 2.0);

  // Collect downside support & upside resistance candidates from 60m + 15m + 1D
  const downCandidates: CandidateLevel[] = [];
  const upCandidates: CandidateLevel[] = [];

  downCandidates.push(...extractAbcdCandidates(swings60, 'down', '60m', refPrice));
  downCandidates.push(...extractAbcdCandidates(swings15, 'down', '15m', refPrice));
  upCandidates.push(...extractAbcdCandidates(swings60, 'up', '60m', refPrice));
  upCandidates.push(...extractAbcdCandidates(swings15, 'up', '15m', refPrice));

  for (const s of swings60.slice(-14)) {
    if (s.type === 'low' && s.price < refPrice) downCandidates.push({ price: s.price, source: '60m 前低', weight: 2.4 });
    if (s.type === 'high' && s.price > refPrice) upCandidates.push({ price: s.price, source: '60m 前高', weight: 2.4 });
  }
  for (const s of swings15.slice(-14)) {
    if (s.type === 'low' && s.price < refPrice) downCandidates.push({ price: s.price, source: '15m 前低', weight: 1.8 });
    if (s.type === 'high' && s.price > refPrice) upCandidates.push({ price: s.price, source: '15m 前高', weight: 1.8 });
  }
  for (const s of swings1D.slice(-10)) {
    if (s.type === 'low' && s.price < refPrice) downCandidates.push({ price: s.price, source: '1D 前低', weight: 2.6 });
    if (s.type === 'high' && s.price > refPrice) upCandidates.push({ price: s.price, source: '1D 前高', weight: 2.6 });
  }

  // 1D major swing Fib retracements (latest completed impulse leg)
  if (swings1D.length >= 2) {
    const p2 = swings1D[swings1D.length - 1]!;
    const p1 = swings1D[swings1D.length - 2]!;
    const dHigh = Math.max(p1.price, p2.price);
    const dLow = Math.min(p1.price, p2.price);
    const dRng = dHigh - dLow;
    if (dRng > tickSize * 10) {
      for (const ratio of [0.382, 0.5, 0.618, 0.786]) {
        const lvlDown = dHigh - dRng * ratio;
        const lvlUp = dLow + dRng * ratio;
        if (lvlDown < refPrice && lvlDown > 0) {
          downCandidates.push({ price: lvlDown, source: `1D Fib${ratio}`, weight: ratio === 0.618 || ratio === 0.786 ? 2.4 : 1.6 });
        }
        if (lvlUp > refPrice) {
          upCandidates.push({ price: lvlUp, source: `1D Fib${ratio}`, weight: ratio === 0.618 || ratio === 0.382 ? 2.0 : 1.5 });
        }
      }
    }
  }

  const zoneTol = Math.max(atr60 * 0.55, refPrice * 0.011, tickSize * 4);
  const downZones = clusterPriceZones(downCandidates, zoneTol, 'down', refPrice, 2);
  const upZones = clusterPriceZones(upCandidates, zoneTol, 'up', refPrice, 2);

  // Near-term rebound resistance zone for bear bias (PDL + 5m EMA20 + VWAP + 15m 0.382/0.5 rebound)
  const reboundCandidates: CandidateLevel[] = [];
  if (prevDayLow !== null && prevDayLow > refPrice) reboundCandidates.push({ price: prevDayLow, source: '昨低', weight: 2.2 });
  if (ema20_5 !== null && ema20_5 > refPrice) reboundCandidates.push({ price: ema20_5, source: '5m EMA20', weight: 1.8 });
  if (vwap5 !== null && vwap5 > refPrice) reboundCandidates.push({ price: vwap5, source: 'VWAP', weight: 2.4 });
  if (swings15.length >= 2) {
    const lastHigh15 = [...swings15].reverse().find((s) => s.type === 'high');
    if (lastHigh15 && lastHigh15.price > refPrice) {
      const leg15 = lastHigh15.price - Math.min(refPrice, intradayLow);
      const r382 = Math.min(refPrice, intradayLow) + leg15 * 0.382;
      const r500 = Math.min(refPrice, intradayLow) + leg15 * 0.5;
      if (r382 > refPrice) reboundCandidates.push({ price: r382, source: '15m 0.382', weight: 1.9 });
      if (r500 > refPrice) reboundCandidates.push({ price: r500, source: '15m 0.5', weight: 1.6 });
    }
  }
  const nearSellZones = clusterPriceZones(reboundCandidates, Math.max(atr5 * 1.4, refPrice * 0.009, tickSize * 3), 'up', refPrice, 1);

  // Near-term pullback buy zone for bull bias (PDH + 5m EMA20 + VWAP + 15m 0.382 pullback)
  const pullbackCandidates: CandidateLevel[] = [];
  if (prevDayHigh !== null && prevDayHigh < refPrice) pullbackCandidates.push({ price: prevDayHigh, source: '昨高', weight: 2.2 });
  if (ema20_5 !== null && ema20_5 < refPrice) pullbackCandidates.push({ price: ema20_5, source: '5m EMA20', weight: 1.8 });
  if (vwap5 !== null && vwap5 < refPrice) pullbackCandidates.push({ price: vwap5, source: 'VWAP', weight: 2.4 });
  if (swings15.length >= 2) {
    const lastLow15 = [...swings15].reverse().find((s) => s.type === 'low');
    if (lastLow15 && lastLow15.price < refPrice) {
      const leg15 = Math.max(refPrice, intradayHigh) - lastLow15.price;
      const p382 = Math.max(refPrice, intradayHigh) - leg15 * 0.382;
      if (p382 < refPrice) pullbackCandidates.push({ price: p382, source: '15m 0.382', weight: 1.9 });
    }
  }
  const nearBuyZones = clusterPriceZones(pullbackCandidates, Math.max(atr5 * 1.4, refPrice * 0.009, tickSize * 3), 'down', refPrice, 1);

  // Key execution triggers on 5m
  const keyLow = Math.min(intradayLow, rangeLow20);
  const keyHigh = Math.max(intradayHigh, rangeHigh20);
  const lastCompleted5 = c5.length >= 2 ? c5[c5.length - 1]! : latestBar;
  const brokeLow5 = lastCompleted5 !== undefined && lastCompleted5.close < keyLow;
  const brokeHigh5 = lastCompleted5 !== undefined && lastCompleted5.close > keyHigh;
  const aboveVwap = vwap5 === null || refPrice >= vwap5;

  // Build live signal chips
  const signals: StrategySignalChip[] = [];
  if (volumeSupported && volRatio5 !== null) {
    signals.push({
      label: '5m量能',
      value: `${isVolumeExpanded ? '放量' : isVolumeShrunk ? '缩量' : '平量'} ${volRatio5.toFixed(2)}x`,
      tone: isVolumeExpanded ? (bias === 'bear' ? 'bear' : 'bull') : 'neutral'
    });
  }
  if (brokeHigh5 && aboveVwap) {
    signals.push({
      label: '5m站稳',
      value: isVolumeExpanded ? `放量站稳 ${fmt(keyHigh)}` : `站上 ${fmt(keyHigh)}`,
      tone: 'bull'
    });
  } else if (brokeLow5) {
    signals.push({
      label: '5m破位',
      value: isVolumeExpanded ? `放量破 ${fmt(keyLow)}` : `跌破 ${fmt(keyLow)}`,
      tone: 'bear'
    });
  } else if (bias === 'bear' && refPrice - keyLow <= atr5 * 0.8) {
    signals.push({ label: '5m状态', value: `测试低点 ${fmt(keyLow)}`, tone: 'warn' });
  } else if (vwap5 !== null) {
    signals.push({
      label: '5m位置',
      value: refPrice >= vwap5 ? `VWAP ${fmt(vwap5)} 上方` : `承压 VWAP ${fmt(vwap5)}`,
      tone: refPrice >= vwap5 ? 'bull' : 'bear'
    });
  }
  signals.push({
    label: '15m拐点',
    value: pivot15mState === 'stop-fall' ? '现止跌信号' : pivot15mState === 'stall-top' ? '现滞涨信号' : (bias === 'bear' ? '未现止跌' : '结构延续'),
    tone: pivot15mState === 'stop-fall' ? 'bull' : pivot15mState === 'stall-top' ? 'bear' : 'neutral'
  });
  if (oversoldExtreme) {
    signals.push({
      label: '60m偏离',
      value: `超卖 ${ema20DistAtr60.toFixed(1)}ATR`,
      tone: 'warn'
    });
  } else if (overboughtExtreme) {
    signals.push({
      label: '60m偏离',
      value: `超买 +${ema20DistAtr60.toFixed(1)}ATR`,
      tone: 'warn'
    });
  }

  // Assemble action guidance & zones by regime
  let sellZone: StrategyPriceZone | null = null;
  let buyZone1: StrategyPriceZone | null = null;
  let buyZone2: StrategyPriceZone | null = null;
  let confirmAddPrice: number | null = null;
  let confirmAddCondition = '';
  let riskCutPrice: number | null = null;
  let riskCutCondition = '';
  let invalidationPrice: number | null = null;
  let invalidationCondition = '';
  let actionBadge = '区间观望';
  let actionTone: StrategySignalTone = 'neutral';
  const rules: string[] = [];

  if (bias === 'bear') {
    sellZone = nearSellZones[0] ? { ...nearSellZones[0], label: '反抽减仓/做T区' } : (upZones[0] ? { ...upZones[0], label: '反弹阻力减仓区' } : null);
    buyZone1 = downZones[0] ?? null;
    buyZone2 = downZones[1] ?? null;
    riskCutPrice = keyLow;
    riskCutCondition = `${volumeSupported ? '放量' : ''}跌破 ${fmt(keyLow)} 且 5m 收盘不收回 → 先减仓控险`;
    confirmAddPrice = rangeHigh20;
    confirmAddCondition = vwap5 !== null
      ? `${volumeSupported ? '放量' : ''}站稳 ${fmt(rangeHigh20)} 且守住 VWAP ${fmt(vwap5)} → 日内转强加仓`
      : `${volumeSupported ? '放量' : ''}站稳 ${fmt(rangeHigh20)} → 日内转强加仓`;
    invalidationPrice = prevDayHigh ?? (upZones[0]?.high ?? rangeHigh20 + atr5);
    invalidationCondition = `收盘站回 ${fmt(invalidationPrice)} 上方解除偏空`;

    const inSupport1 = buyZone1 !== null && refPrice <= buyZone1.high + atr5 * 0.4 && refPrice >= buyZone1.low - atr5 * 0.4;
    if (brokeLow5) {
      actionBadge = isVolumeExpanded ? '放量破位 · 控险减仓' : '破位未收回 · 先减仓';
      actionTone = 'bear';
    } else if (inSupport1 && pivot15mState === 'stop-fall') {
      actionBadge = '支撑区15m止跌 · 分批接回';
      actionTone = 'bull';
    } else if (oversoldExtreme) {
      actionBadge = '超卖慎追空 · 反抽阻力减仓做T';
      actionTone = 'warn';
    } else {
      actionBadge = '偏空承压 · 禁盲目抄底';
      actionTone = 'bear';
    }

    rules.push(pivot15mState === 'stop-fall'
      ? `15m 已出现止跌信号，仍需 5m 守住 ${fmt(keyLow)} 才可轻仓试接，禁止重仓梭哈。`
      : '禁止现价重仓抄底，右侧 15m 止跌未确认前加仓只会放大回撤。');
    rules.push(
      `${riskCutCondition}`
      + (buyZone1 ? `；下方第一接回区 ${fmtZone(buyZone1)}` : '')
      + (buyZone2 ? `，第二接回区 ${fmtZone(buyZone2)}` : '')
      + '，等 15m 止跌信号接回降本。'
    );
    if (sellZone) {
      rules.push(`若守住 ${fmt(keyLow)} 触发反抽，在 ${fmtZone(sellZone)} 先减仓做 T；${confirmAddCondition}。`);
    } else {
      rules.push(`${confirmAddCondition}；${invalidationCondition}。`);
    }
  } else if (bias === 'bull') {
    sellZone = upZones[0] ? { ...upZones[0], label: '目标减仓/止盈区' } : null;
    buyZone1 = nearBuyZones[0] ? { ...nearBuyZones[0], label: '回踩低吸/加仓区' } : (downZones[0] ? { ...downZones[0], label: '支撑接回区' } : null);
    buyZone2 = downZones[0] && nearBuyZones[0] && Math.abs(downZones[0].low - nearBuyZones[0].low) > zoneTol * 0.6
      ? { ...downZones[0], label: '深回踩支撑区' }
      : (downZones[1] ?? null);
    confirmAddPrice = keyHigh;
    confirmAddCondition = vwap5 !== null
      ? `${volumeSupported ? '放量' : ''}站稳 ${fmt(keyHigh)} 且守住 VWAP ${fmt(vwap5)} → 右侧顺势加仓`
      : `${volumeSupported ? '放量' : ''}站稳 ${fmt(keyHigh)} → 右侧顺势加仓`;
    riskCutPrice = buyZone1 ? buyZone1.low : rangeLow20;
    riskCutCondition = `${volumeSupported ? '放量' : ''}跌破 ${fmt(riskCutPrice)} 且 5m 不收回 → 减仓控险`;
    invalidationPrice = prevDayLow ?? (downZones[0]?.low ?? rangeLow20 - atr5);
    invalidationCondition = `收盘跌破 ${fmt(invalidationPrice)} 解除偏多`;

    if (brokeHigh5 && isVolumeExpanded && aboveVwap) {
      actionBadge = '放量站稳 · 右侧加仓';
      actionTone = 'bull';
    } else if (overboughtExtreme) {
      actionBadge = '超买慎追高 · 阻力区高抛减仓';
      actionTone = 'warn';
    } else if (buyZone1 && refPrice <= buyZone1.high + atr5 * 0.4 && pivot15mState === 'stop-fall') {
      actionBadge = '回踩企稳 · 低吸接回';
      actionTone = 'bull';
    } else {
      actionBadge = '偏多结构 · 回踩低吸或放量加仓';
      actionTone = 'bull';
    }

    rules.push(`${confirmAddCondition}${sellZone ? `，上方目标减仓区 ${fmtZone(sellZone)}` : ''}。`);
    if (buyZone1) {
      rules.push(`不追高，回踩 ${fmtZone(buyZone1)} 出现 15m 企稳信号时低吸接回。`);
    }
    rules.push(`${riskCutCondition}；${invalidationCondition}。`);
  } else {
    sellZone = upZones[0] ? { ...upZones[0], label: '上沿高抛减仓区' } : (nearSellZones[0] ?? null);
    buyZone1 = downZones[0] ? { ...downZones[0], label: '下沿低吸接回区' } : (nearBuyZones[0] ?? null);
    buyZone2 = downZones[1] ?? null;
    confirmAddPrice = keyHigh;
    confirmAddCondition = `${volumeSupported ? '放量' : ''}站稳 ${fmt(keyHigh)} → 向上突破加仓`;
    riskCutPrice = keyLow;
    riskCutCondition = `${volumeSupported ? '放量' : ''}跌破 ${fmt(keyLow)} 且 5m 不收回 → 向下破位减仓`;
    invalidationPrice = refPrice >= (keyHigh + keyLow) / 2 ? keyHigh + atr5 * 0.5 : keyLow - atr5 * 0.5;
    invalidationCondition = `突破区间边界后按 60m 趋势切换策略`;
    actionBadge = '震荡区间 · 高抛低吸';
    actionTone = 'neutral';

    rules.push(
      `多周期无单边共振，按区间操作`
      + (sellZone ? `：靠近 ${fmtZone(sellZone)} 高抛减仓` : '')
      + (buyZone1 ? `，回落 ${fmtZone(buyZone1)} 等 15m 止跌低吸` : '')
      + '。'
    );
    rules.push(`${confirmAddCondition}；${riskCutCondition}。`);
  }

  // Primary chart overlay targets derived from 60m + 15m + 1D zones
  let target1: number | null = null;
  let target2: number | null = null;
  let t1Confluent = false;
  let t2Confluent = false;
  if (bias === 'bear') {
    target1 = buyZone1 ? (buyZone1.low + buyZone1.high) / 2 : null;
    target2 = buyZone2 ? (buyZone2.low + buyZone2.high) / 2 : null;
    t1Confluent = (buyZone1?.sources.length ?? 0) >= 2;
    t2Confluent = (buyZone2?.sources.length ?? 0) >= 2;
  } else if (bias === 'bull') {
    target1 = upZones[0] ? (upZones[0].low + upZones[0].high) / 2 : null;
    target2 = upZones[1] ? (upZones[1].low + upZones[1].high) / 2 : null;
    t1Confluent = (upZones[0]?.sources.length ?? 0) >= 2;
    t2Confluent = (upZones[1]?.sources.length ?? 0) >= 2;
  } else {
    target1 = vwap5 ?? (keyHigh + keyLow) / 2;
    target2 = refPrice >= target1 ? keyLow : keyHigh;
  }

  return {
    ready: true,
    framesUsed,
    missingFrames,
    bias,
    biasLabel,
    actionBadge,
    actionTone,
    signals,
    sellZone,
    buyZone1,
    buyZone2,
    confirmAddPrice,
    confirmAddCondition,
    riskCutPrice,
    riskCutCondition,
    invalidationPrice,
    invalidationCondition,
    rules,
    target1,
    target2,
    t1Confluent,
    t2Confluent
  };
}

/**
 * 5-step structured target price planner (strictly uses completed candles passed in):
 * 1) Lock benchmark bar & mode (trend / reversal / range)
 * 2) Compute invalidation outside structural extreme by ATR buffer -> unit risk R
 * 3) Compute theoretical targets (MM / Fib 1.272 / reversal neckline height / range mid & edge)
 * 4) Clamp TP1 ahead of the first strong HTF obstacle & flag confluence within 0.3 ATR
 * 5) Compute RR ratios, flag RR < 1.0, and emit right-edge labeled overlay lines
 */
export function buildTargetPriceOverlays(
  candles: Candle[],
  dailyCandles: Candle[],
  optionsOrBias: TargetPriceOptions | number = 0,
  legacyKeyPrefix = 'target-price'
): TargetPricePlan {
  const opts: TargetPriceOptions =
    typeof optionsOrBias === 'number'
      ? { directionBias: optionsOrBias, keyPrefix: legacyKeyPrefix }
      : optionsOrBias;
  const directionBias = opts.directionBias ?? 0;
  const htfBias = opts.htfBias ?? directionBias;
  const keyPrefix = opts.keyPrefix ?? 'target-price';
  const pivotWidth = opts.pivotWidth ?? 2;

  const emptyPlan = (): TargetPricePlan => ({
    mode: 'range',
    modeLabel: '区间',
    target1: null,
    target2: null,
    invalidation: null,
    risk: null,
    rr1: null,
    rr2: null,
    lowRrWarning: false,
    t1Confluent: false,
    t2Confluent: false,
    t1Source: '',
    t2Source: '',
    atr: 0,
    anchorBarTimeKey: 0,
    anchorBarDate: 0,
    anchorBarClose: 0,
    lines: []
  });

  if (candles.length < 12) return emptyPlan();

  const window = candles.slice(-160);
  const latest = window[window.length - 1]!;
  const latestDate = latest.date;
  const entry = latest.close;
  const tickSize = inferTickSize(window);
  const atr = computeLatestAtr(window, 14, tickSize);
  const safeAtr = Math.max(atr, tickSize * 2);

  // Prior 20-bar range (excluding latest bar)
  const rangeStart = Math.max(0, window.length - 21);
  const priorSlice = window.slice(rangeStart, window.length - 1);
  let rangeHigh20 = -Infinity;
  let rangeLow20 = Infinity;
  for (const bar of priorSlice) {
    if (bar.high > rangeHigh20) rangeHigh20 = bar.high;
    if (bar.low < rangeLow20) rangeLow20 = bar.low;
  }

  // Build HTF obstacle pool: PDH/PDL + completed daily ZigZag swings + VWAP + caller-supplied obstacles
  const obstacles: number[] = [];
  if (opts.vwap !== null && opts.vwap !== undefined && Number.isFinite(opts.vwap) && opts.vwap > 0) {
    obstacles.push(opts.vwap);
  }
  if (opts.htfObstacles?.length) {
    for (const val of opts.htfObstacles) {
      if (Number.isFinite(val) && val > 0) obstacles.push(val);
    }
  }
  let prevHigh: number | null = null;
  let prevLow: number | null = null;
  for (let i = dailyCandles.length - 1; i >= 0; i -= 1) {
    const d = dailyCandles[i]!;
    if (latestDate > 0 && d.date >= latestDate) continue;
    prevHigh = d.high;
    prevLow = d.low;
    break;
  }
  if (prevHigh !== null) obstacles.push(prevHigh);
  if (prevLow !== null) obstacles.push(prevLow);
  if (dailyCandles.length >= 20) {
    const dailyCompleted = latestDate > 0 ? dailyCandles.filter((d) => d.date < latestDate) : dailyCandles.slice(0, -1);
    if (dailyCompleted.length >= 16) {
      const dSwings = extractZigZagSwings(dailyCompleted.slice(-120), 1.8, 2, tickSize);
      for (const s of dSwings.slice(-8)) {
        if (s.price > 0) obstacles.push(s.price);
      }
    }
  }

  // Step 1: Check confirmed classical reversal patterns first
  const classical = classicalPatternSignals(window, pivotWidth, safeAtr, tickSize);
  let confirmedReversal: { direction: 'up' | 'down'; neckline: number; height: number; extreme: number; label: string } | null = null;
  for (const neck of classical.necklines) {
    const isConfirmed = !neck.label.startsWith('潜在');
    if (!isConfirmed) continue;
    const isDown = neck.kind === 'double-top' || neck.kind === 'hs-top';
    const isUp = neck.kind === 'double-bottom' || neck.kind === 'hs-bottom';
    const related = classical.events.find((e) => e.direction === (isDown ? 'down' : 'up') && !e.label.startsWith('潜在'));
    if (!related) continue;
    const patSlice = window.slice(Math.max(0, neck.startIndex - 20), Math.min(window.length, related.index + 1));
    if (!patSlice.length) continue;
    if (isDown) {
      const peak = Math.max(...patSlice.map((c) => c.high));
      const h = peak - neck.endValue;
      if (h > safeAtr * 1.2) {
        confirmedReversal = { direction: 'down', neckline: neck.endValue, height: h, extreme: peak, label: '反转空' };
        break;
      }
    } else if (isUp) {
      const trough = Math.min(...patSlice.map((c) => c.low));
      const h = neck.endValue - trough;
      if (h > safeAtr * 1.2) {
        confirmedReversal = { direction: 'up', neckline: neck.endValue, height: h, extreme: trough, label: '反转多' };
        break;
      }
    }
  }

  // Extract ATR-ZigZag confirmed swings on current timeframe
  const swings = alternatingPivots(extractZigZagSwings(window, 1.5, 2, tickSize));
  const alignedBull = htfBias >= 8 && directionBias >= 8;
  const alignedBear = htfBias <= -8 && directionBias <= -8;
  const brokeUp = Number.isFinite(rangeHigh20) && entry > rangeHigh20;
  const brokeDown = Number.isFinite(rangeLow20) && entry < rangeLow20;

  let mode: TargetPriceMode = 'range';
  let modeLabel = '区间';
  if (confirmedReversal) {
    mode = confirmedReversal.direction === 'down' ? 'reversal-bear' : 'reversal-bull';
    modeLabel = confirmedReversal.label;
  } else if ((alignedBear || brokeDown) && !(alignedBull && !brokeDown)) {
    mode = 'trend-bear';
    modeLabel = '趋势空';
  } else if ((alignedBull || brokeUp) && !(alignedBear && !brokeUp)) {
    mode = 'trend-bull';
    modeLabel = '趋势多';
  }

  const validPrice = (value: number | null): value is number =>
    value !== null && Number.isFinite(value) && value > 0 && value < entry * 3;
  const hasConfluence = (price: number | null): boolean => {
    if (price === null) return false;
    return obstacles.some((obs) => Math.abs(obs - price) <= safeAtr * 0.3);
  };
  const firstObstacleBetween = (from: number, to: number, direction: 'up' | 'down'): number | null => {
    const candidates = obstacles.filter((obs) =>
      direction === 'up' ? obs > from + safeAtr * 0.2 && obs < to : obs < from - safeAtr * 0.2 && obs > to
    );
    if (!candidates.length) return null;
    return direction === 'up' ? Math.min(...candidates) : Math.max(...candidates);
  };

  let invalidation: number | null = null;
  let target1: number | null = null;
  let target2: number | null = null;
  let t1Source = '';
  let t2Source = '';

  if (mode === 'reversal-bear' && confirmedReversal) {
    invalidation = confirmedReversal.extreme + safeAtr * 0.15;
    const patTarget = confirmedReversal.neckline - confirmedReversal.height;
    const obs = firstObstacleBetween(entry, patTarget, 'down');
    target1 = obs !== null ? obs + safeAtr * 0.1 : patTarget;
    t1Source = obs !== null ? '障碍位' : '颈线等幅';
    target2 = patTarget;
    t2Source = '颈线等幅';
  } else if (mode === 'reversal-bull' && confirmedReversal) {
    invalidation = confirmedReversal.extreme - safeAtr * 0.15;
    const patTarget = confirmedReversal.neckline + confirmedReversal.height;
    const obs = firstObstacleBetween(entry, patTarget, 'up');
    target1 = obs !== null ? obs - safeAtr * 0.1 : patTarget;
    t1Source = obs !== null ? '障碍位' : '颈线等幅';
    target2 = patTarget;
    t2Source = '颈线等幅';
  } else if (mode === 'trend-bear') {
    const lastHigh = [...swings].reverse().find((s) => s.type === 'high');
    const priorLow = [...swings].reverse().find((s) => s.type === 'low' && (!lastHigh || s.index < lastHigh.index));
    const impulseHeight = lastHigh && priorLow && lastHigh.price > priorLow.price
      ? lastHigh.price - priorLow.price
      : Math.max(rangeHigh20 - rangeLow20, safeAtr * 2);
    const pullbackHigh = lastHigh ? lastHigh.price : rangeHigh20;
    invalidation = pullbackHigh + safeAtr * 0.15;
    const mmTarget = (priorLow ? priorLow.price : rangeLow20) - impulseHeight;
    const fib1272 = pullbackHigh - impulseHeight * 1.272;
    const rawT2 = Math.min(mmTarget, fib1272);
    const obs = firstObstacleBetween(entry, rawT2, 'down');
    const riskUnit = Math.max(Math.abs(invalidation - entry), safeAtr);
    target1 = obs !== null ? obs + safeAtr * 0.1 : Math.max(entry - riskUnit * 1.2, mmTarget);
    t1Source = obs !== null ? '障碍前' : '1.2R/MM';
    target2 = rawT2;
    t2Source = mmTarget <= fib1272 ? 'MM等幅' : 'Fib1.272';
  } else if (mode === 'trend-bull') {
    const lastLow = [...swings].reverse().find((s) => s.type === 'low');
    const priorHigh = [...swings].reverse().find((s) => s.type === 'high' && (!lastLow || s.index < lastLow.index));
    const impulseHeight = lastLow && priorHigh && priorHigh.price > lastLow.price
      ? priorHigh.price - lastLow.price
      : Math.max(rangeHigh20 - rangeLow20, safeAtr * 2);
    const pullbackLow = lastLow ? lastLow.price : rangeLow20;
    invalidation = pullbackLow - safeAtr * 0.15;
    const mmTarget = (priorHigh ? priorHigh.price : rangeHigh20) + impulseHeight;
    const fib1272 = pullbackLow + impulseHeight * 1.272;
    const rawT2 = Math.max(mmTarget, fib1272);
    const obs = firstObstacleBetween(entry, rawT2, 'up');
    const riskUnit = Math.max(Math.abs(entry - invalidation), safeAtr);
    target1 = obs !== null ? obs - safeAtr * 0.1 : Math.min(entry + riskUnit * 1.2, mmTarget);
    t1Source = obs !== null ? '障碍前' : '1.2R/MM';
    target2 = rawT2;
    t2Source = mmTarget >= fib1272 ? 'MM等幅' : 'Fib1.272';
  } else {
    const mid = (rangeHigh20 + rangeLow20) / 2;
    target1 = opts.vwap && opts.vwap >= rangeLow20 && opts.vwap <= rangeHigh20 ? opts.vwap : mid;
    t1Source = target1 === mid ? '区间中轴' : 'VWAP';
    target2 = entry >= mid ? rangeLow20 : rangeHigh20;
    t2Source = entry >= mid ? '区间下沿' : '区间上沿';
    invalidation = entry >= mid ? rangeHigh20 + safeAtr * 0.2 : rangeLow20 - safeAtr * 0.2;
  }

  // Ensure valid positive prices and avoid inverted targets
  const sp = opts.strategyPlan;
  let t1Confluent = false;
  let t2Confluent = false;
  if (sp?.ready && sp.target1 !== null) {
    mode = sp.bias === 'bear' ? 'trend-bear' : sp.bias === 'bull' ? 'trend-bull' : 'range';
    modeLabel = sp.bias === 'bear' ? '策略空·60m' : sp.bias === 'bull' ? '策略多·60m' : '策略区间';
    target1 = sp.target1;
    target2 = sp.target2;
    invalidation = sp.invalidationPrice;
    t1Confluent = sp.t1Confluent;
    t2Confluent = sp.t2Confluent;
    t1Source = sp.bias === 'bear' ? (sp.buyZone1?.sources.join('+') ?? '60m/15m') : (sp.sellZone?.sources.join('+') ?? '60m/15m');
    t2Source = sp.bias === 'bear' ? (sp.buyZone2?.sources.join('+') ?? '15m/1D') : '60m/1D';
  }

  if (!validPrice(target1)) target1 = null;
  if (!validPrice(target2)) target2 = null;
  if (!validPrice(invalidation)) invalidation = null;

  const risk = invalidation !== null ? Math.abs(entry - invalidation) : null;
  const rr1 = risk && risk > 0 && target1 !== null ? Math.abs(target1 - entry) / risk : null;
  const rr2 = risk && risk > 0 && target2 !== null ? Math.abs(target2 - entry) / risk : null;
  const lowRrWarning = mode !== 'range' && rr1 !== null && rr1 < 1.0;
  if (!sp?.ready) {
    t1Confluent = hasConfluence(target1);
    t2Confluent = hasConfluence(target2);
  }

  const anchorCandle = window[Math.max(0, window.length - 20)]!;
  const lines: ChartOverlayLine[] = [];
  const pushTargetLine = (
    id: string,
    label: string,
    price: number | null,
    color: string,
    style: 'dashed' | 'dotted'
  ) => {
    if (!validPrice(price)) return;
    const line = makeLine(
      `${keyPrefix}-${id}`,
      label,
      color,
      [point(anchorCandle, price), point(latest, price)],
      style,
      1
    );
    if (line) lines.push(line);
  };

  if (mode === 'trend-bear' || mode === 'reversal-bear') {
    pushTargetLine('t1', `接回1${t1Confluent ? '★' : ''}`, target1, '#22c55e', 'dashed');
    pushTargetLine('t2', `接回2${t2Confluent ? '★' : ''}`, target2, '#10b981', 'dotted');
    if (sp?.ready && sp.sellZone) {
      pushTargetLine('t0-sell', '减仓做T', (sp.sellZone.low + sp.sellZone.high) / 2, '#f59e0b', 'dotted');
    }
    pushTargetLine('inv', '失效位', invalidation, '#f97316', 'dashed');
  } else if (mode === 'trend-bull' || mode === 'reversal-bull') {
    pushTargetLine('t1', `止盈1${t1Confluent ? '★' : ''}`, target1, '#f43f5e', 'dashed');
    pushTargetLine('t2', `止盈2${t2Confluent ? '★' : ''}`, target2, '#fb7185', 'dotted');
    if (sp?.ready && sp.buyZone1) {
      pushTargetLine('t0-buy', '回踩低吸', (sp.buyZone1.low + sp.buyZone1.high) / 2, '#22c55e', 'dotted');
    }
    pushTargetLine('inv', '失效位', invalidation, '#38bdf8', 'dashed');
  } else {
    pushTargetLine('range-box-upper', '', rangeHigh20, '#94a3b8', 'dotted');
    pushTargetLine('range-box-lower', '', rangeLow20, '#94a3b8', 'dotted');
    pushTargetLine('mid', t1Source || '中轴', target1, '#94a3b8', 'dotted');
    pushTargetLine('edge', t2Source || '边界', target2, '#34d399', 'dotted');
    pushTargetLine('inv', '失效位', invalidation, '#f97316', 'dashed');
  }

  return {
    mode,
    modeLabel,
    target1,
    target2,
    invalidation,
    risk,
    rr1: rr1 !== null ? round2(rr1) : null,
    rr2: rr2 !== null ? round2(rr2) : null,
    lowRrWarning,
    t1Confluent,
    t2Confluent,
    t1Source,
    t2Source,
    atr: safeAtr,
    anchorBarTimeKey: latest.time_key,
    anchorBarDate: latest.date,
    anchorBarClose: latest.close,
    lines
  };
}

export function evaluateTargetPriceStatus(
  plan: TargetPricePlan,
  currentCandles: Candle[]
): TargetPriceStatus {
  if (!plan.anchorBarTimeKey || !currentCandles.length) return 'active';
  const afterBars = currentCandles.filter((c) => c.time_key > plan.anchorBarTimeKey);
  if (!afterBars.length) return 'active';
  const isBear = plan.mode === 'trend-bear' || plan.mode === 'reversal-bear';
  const isBull = plan.mode === 'trend-bull' || plan.mode === 'reversal-bull';
  let reachedT1 = false;
  for (const bar of afterBars) {
    if (isBear) {
      if (plan.invalidation !== null && bar.close > plan.invalidation) return 'invalidated';
      if (plan.target2 !== null && bar.low <= plan.target2) return 'reached-t2';
      if (plan.target1 !== null && bar.low <= plan.target1) reachedT1 = true;
    } else if (isBull) {
      if (plan.invalidation !== null && bar.close < plan.invalidation) return 'invalidated';
      if (plan.target2 !== null && bar.high >= plan.target2) return 'reached-t2';
      if (plan.target1 !== null && bar.high >= plan.target1) reachedT1 = true;
    } else if (plan.invalidation !== null) {
      if (
        (plan.target2 !== null && plan.target2 < plan.anchorBarClose && bar.close > plan.invalidation)
        || (plan.target2 !== null && plan.target2 > plan.anchorBarClose && bar.close < plan.invalidation)
      ) {
        return 'invalidated';
      }
    }
  }
  return reachedT1 ? 'reached-t1' : 'active';
}

function formatDateLabel(date: number): string {
  const text = String(date).padStart(8, '0');
  return `${text.slice(4, 6)}-${text.slice(6, 8)}`;
}
