<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    CandlestickSeries,
    ColorType,
    CrosshairMode,
    HistogramSeries,
    LineSeries,
    LineStyle,
    createChart,
    createSeriesMarkers,
    type AutoscaleInfo,
    type CreatePriceLineOptions,
    type IChartApi,
    type IPriceLine,
    type ISeriesApi,
    type SeriesMarker,
    type SeriesMarkerBarPosition,
    type SeriesMarkerPricePosition,
    type Time,
    type UTCTimestamp
  } from 'lightweight-charts';
  import { formatAmount, formatPercent, formatPrice, formatTime } from '../format';
  import {
    DEFAULT_CANDLE_SCHEME_ID,
    getCandleColorScheme,
    type CandleColorSchemeId
  } from '../candleThemes';
  import {
    buildCvdSeries,
    buildVolumeProfile,
    DEFAULT_RIGHT_OVERLAY_MODE,
    type CvdSummary,
    type RightOverlayMode
  } from '../orderflowIndicators';
  import { isForexSymbol, tradingDateKey } from '../market';
  import type { Candle, ChartMarker, ChartOverlayLine, ChartOverlayPoint, OrderBookSnapshot, OrderflowSnapshot } from '../types';

  export let candles: Candle[] = [];
  export let intraday = false;
  export let height = 330;
  export let fillHeight = false;
  export let overlays: ChartOverlayLine[] = [];
  export let markers: ChartMarker[] = [];
  export let visibleBars = 0;
  export let resetKey = '';
  export let countdownText = '';
  export let orderBook: OrderBookSnapshot | null = null;
  export let multiDayVolume = false;
  export let showSessionOpenLine = false;
  export let showPreviousCloseLine = false;
  export let showVolume = true;
  export let priceDigits = 3;
  export let symbol = '';
  export let reserveOrderBookSpace = true;
  export let secondsVisible = false;
  export let viewScaleKey = 'default';
  export let onNearLeftEdge: (() => void) | undefined = undefined;
  export let onCandleClick: ((payload: { candle: Candle; price: number }) => void) | undefined = undefined;
  // Last traded price from realtime quote pushes: ticks the stats line and the
  // right-edge quote badge between candle updates. Null falls back to candle close.
  export let livePrice: number | null = null;
  export let colorScheme: CandleColorSchemeId = DEFAULT_CANDLE_SCHEME_ID;
  export let rightOverlayMode: RightOverlayMode = DEFAULT_RIGHT_OVERLAY_MODE;
  export let showCvd = true;
  export let orderflow: OrderflowSnapshot | null = null;

  const viewScaleOptions = [
    { label: 'x0.5', value: 0.5 },
    { label: 'x0.75', value: 0.75 },
    { label: 'x1', value: 1 },
    { label: 'x1.5', value: 1.5 },
    { label: 'x2', value: 2 }
  ] as const;

  type ChartTime = string | UTCTimestamp;
  type MarkerPlugin = {
    setMarkers: (items: SeriesMarker<ChartTime>[]) => void;
    detach: () => void;
  };
  type BookGeometry = {
    x: number;
    barY: number;
    width: number;
    height: number;
    priceY: number;
    labelX: number;
    labelY: number;
  }

  interface LineTagGeometry {
    key: string;
    text: string;
    color: string;
    textColor: string;
    x: number;
    y: number;
  }
  interface RangeBoxGeometry {
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
    fill: string;
    border: string;
  }
  type ReferenceTagGeometry = {
    x: number;
    y: number;
  };
  interface VolumeProfileBarGeometry {
    index: number;
    top: number;
    height: number;
    right: number;
    upWidth: number;
    downWidth: number;
    totalWidth: number;
    isPoc: boolean;
    inValueArea: boolean;
    priceLow: number;
    priceHigh: number;
    totalVolume: number;
  }
  interface VolumeProfilePocGeometry {
    y: number;
    plotRight: number;
    price: number;
  }

  let container: HTMLDivElement;
  let chart: IChartApi | undefined;
  let candleSeries: ISeriesApi<'Candlestick'> | undefined;
  let volumeSeries: ISeriesApi<'Histogram'> | undefined;
  let volumeAverageSeries: ISeriesApi<'Line'> | undefined;
  let cvdSeries: ISeriesApi<'Line'> | undefined;
  let markerPlugin: MarkerPlugin | undefined;
  let overlaySeries = new Map<string, ISeriesApi<'Line'>>();
  let resizeObserver: ResizeObserver | undefined;
  let appliedRangeKey = '';
  let appliedCandleKey = '';
  let lastDataLength = 0;
  let lastTailTimeKey = 0;
  let lastHeadTimeKey = 0;
  let bidBookGeometry: BookGeometry | null = null;
  let lineTagGeometries: LineTagGeometry[] = [];
  let vpPocTagY: number | null = null;
  let rangeBoxGeometries: RangeBoxGeometry[] = [];
  let askBookGeometry: BookGeometry | null = null;
  let vpBarGeometries: VolumeProfileBarGeometry[] = [];
  let vpPocGeometry: VolumeProfilePocGeometry | null = null;
  let cvdSummary: CvdSummary | null = null;
  let bookLayoutFrame = 0;
  let showVolumeAverage = false;
  let sessionOpenPriceLine: IPriceLine | undefined;
  let previousClosePriceLine: IPriceLine | undefined;
  let sessionOpenTagGeometry: ReferenceTagGeometry | null = null;
  let previousCloseTagGeometry: ReferenceTagGeometry | null = null;
  let axisReferenceOpen: number | null = null;
  let latestQuoteY: number | null = null;
  let latestCandle: Candle | null = null;
  let viewScale: number = 1;
  let loadedViewScaleKey = '';
  let bookScaleVolume = 0;
  let bookScaleAt = 0;
  let bookScaleKey = '';
  let crosshairMagnet = false;

  function setCrosshairMagnet(active: boolean) {
    if (crosshairMagnet === active) return;
    crosshairMagnet = active;
    chart?.applyOptions({
      crosshair: {
        mode: active ? CrosshairMode.Magnet : CrosshairMode.Normal
      }
    });
  }

  const handleModifierKey = (event: KeyboardEvent) => {
    setCrosshairMagnet(event.metaKey || event.ctrlKey);
  };

  const handlePointerModifier = (event: PointerEvent) => {
    setCrosshairMagnet(event.metaKey || event.ctrlKey);
  };

  const handleWindowBlur = () => {
    setCrosshairMagnet(false);
  };

  $: activeColors = getCandleColorScheme(colorScheme);
  $: latestCandle = candles.at(-1) ?? null;
  $: bidDepthVolume = aggregateBookVolume(orderBook?.bids ?? []);
  $: askDepthVolume = aggregateBookVolume(orderBook?.asks ?? []);
  $: bidDepthCount = aggregateBookCount(orderBook?.bids ?? []);
  $: askDepthCount = aggregateBookCount(orderBook?.asks ?? []);
  $: sessionStats = intraday ? buildSessionStats(candles, livePrice) : null;
  $: if (livePrice !== null) scheduleBookLayout();
  $: axisReferenceOpen = sessionStats?.open ?? null;
  $: sessionReference = intraday ? buildSessionReference(candles) : null;
  $: if (candleSeries) {
    syncSessionReferenceLines(showSessionOpenLine, showPreviousCloseLine, candles);
    scheduleBookLayout();
  }
  $: bestBid = orderBook?.bids?.[0] ?? null;
  $: bestAsk = orderBook?.asks?.[0] ?? null;
  $: if (chart && orderBook !== undefined) {
    scheduleBookLayout();
  }
  $: if (chart && countdownText !== undefined) {
    scheduleBookLayout();
  }
  $: if (chart && rightOverlayMode !== undefined) {
    scheduleBookLayout();
  }
  $: if (viewScaleKey !== loadedViewScaleKey) {
    loadedViewScaleKey = viewScaleKey;
    viewScale = readPersistedViewScale(viewScaleKey);
    applyViewScaleLayout();
  }
  $: if (chart) {
    chart.applyOptions({ timeScale: { timeVisible: intraday, secondsVisible } });
  }
  $: if (chart && candleSeries) {
    candleSeries.applyOptions({
      upColor: activeColors.up,
      downColor: activeColors.down,
      borderUpColor: activeColors.borderUp,
      borderDownColor: activeColors.borderDown,
      wickUpColor: activeColors.wickUp,
      wickDownColor: activeColors.wickDown,
      priceFormat: { type: 'price', precision: priceDigits, minMove: 10 ** -priceDigits },
      lastValueVisible: !intraday,
      priceLineVisible: !intraday
    });
    chart.applyOptions({
      rightPriceScale: {
        minimumWidth: intraday ? (priceDigits >= 5 ? 112 : 100) : 0,
        scaleMargins: { top: 0.06, bottom: showVolume ? 0.23 : 0.035 }
      }
    });
    chart.priceScale('').applyOptions({ scaleMargins: volumeScaleMargins() });
  }

  let lastEdgeTriggerAt = 0;
  let edgeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  const maybeTriggerLeftEdge = () => {
    if (!onNearLeftEdge || !chart || candles.length < 100) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range || range.from >= Math.min(48, candles.length * 0.2)) return;
    const now = Date.now();
    const elapsed = now - lastEdgeTriggerAt;
    if (elapsed > 2_500) {
      lastEdgeTriggerAt = now;
      onNearLeftEdge();
    } else if (!edgeRetryTimer) {
      // Trailing edge: a hit inside the throttle window still pages once the window
      // elapses, so fast scrolling to the edge never swallows the load.
      edgeRetryTimer = setTimeout(() => {
        edgeRetryTimer = null;
        maybeTriggerLeftEdge();
      }, 2_500 - elapsed + 50);
    }
  };
  const handleVisibleRangeChange = () => {
    scheduleBookLayout();
    maybeTriggerLeftEdge();
  };

  function currentChartHeight(): number {
    if (fillHeight && container) {
      return Math.max(160, Math.round(container.clientHeight || height));
    }
    return height;
  }

  onMount(() => {
    chart = createChart(container, {
      width: container.clientWidth,
      height: currentChartHeight(),
      layout: {
        background: { type: ColorType.Solid, color: '#101418' },
        textColor: '#9aa7b2',
        fontSize: 12,
        attributionLogo: false
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.08)' }
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(125, 211, 252, 0.45)' },
        horzLine: { color: 'rgba(125, 211, 252, 0.45)' }
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.18)',
        scaleMargins: { top: 0.06, bottom: showVolume ? 0.23 : 0.035 },
        minimumWidth: intraday ? (priceDigits >= 5 ? 112 : 100) : 0
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.18)',
        timeVisible: intraday,
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: number) => formatTickMark(time, tickMarkType)
      },
      localization: {
        locale: 'zh-CN',
        timeFormatter: (time: number | string) => formatChartTime(time),
        tickmarksPriceFormatter: (prices: number[]) => prices.map((price) => formatTickmarkPrice(price))
      }
    });

    candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: activeColors.up,
      downColor: activeColors.down,
      borderUpColor: activeColors.borderUp,
      borderDownColor: activeColors.borderDown,
      wickUpColor: activeColors.wickUp,
      wickDownColor: activeColors.wickDown,
      priceFormat: { type: 'price', precision: priceDigits, minMove: 10 ** -priceDigits },
      lastValueVisible: !intraday,
      priceLineVisible: !intraday,
      autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => provideAutoscale(base)
    });
    volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: ''
    });
    volumeAverageSeries = chart.addSeries(LineSeries, {
      color: '#38bdf8',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      priceScaleId: '',
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    cvdSeries = chart.addSeries(LineSeries, {
      color: '#f59e0b',
      lineWidth: 2,
      priceScaleId: 'cvd',
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    markerPlugin = createSeriesMarkers(candleSeries, []) as MarkerPlugin;
    chart.priceScale('').applyOptions({
      scaleMargins: volumeScaleMargins()
    });
    chart.priceScale('cvd').applyOptions({
      visible: false,
      scaleMargins: { top: 0.81, bottom: 0.01 }
    });

    resizeObserver = new ResizeObserver(() => {
      if (chart && container) {
        const nextWidth = container.clientWidth;
        const nextHeight = fillHeight ? Math.max(160, Math.round(container.clientHeight || height)) : height;
        chart.applyOptions({ width: nextWidth, height: nextHeight });
        scheduleBookLayout();
      }
    });
    resizeObserver.observe(container);
    window.addEventListener('keydown', handleModifierKey);
    window.addEventListener('keyup', handleModifierKey);
    window.addEventListener('blur', handleWindowBlur);
    container.addEventListener('pointermove', handlePointerModifier, { passive: true });
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
    chart.subscribeClick(handleChartClick);
    updateSeries();
    if (import.meta.env.DEV) {
      const registry = ((window as unknown as { __hnCharts?: Record<string, unknown> }).__hnCharts ??= {});
      registry[viewScaleKey || 'default'] = chart;
    }
  });

  onDestroy(() => {
    if (import.meta.env.DEV) {
      const registry = (window as unknown as { __hnCharts?: Record<string, unknown> }).__hnCharts;
      if (registry) delete registry[viewScaleKey || 'default'];
    }
    if (edgeRetryTimer) clearTimeout(edgeRetryTimer);
    window.removeEventListener('keydown', handleModifierKey);
    window.removeEventListener('keyup', handleModifierKey);
    window.removeEventListener('blur', handleWindowBlur);
    container?.removeEventListener('pointermove', handlePointerModifier);
    resizeObserver?.disconnect();
    chart?.timeScale().unsubscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
    chart?.unsubscribeClick(handleChartClick);
    if (bookLayoutFrame) cancelAnimationFrame(bookLayoutFrame);
    markerPlugin?.detach();
    overlaySeries.clear();
    chart?.remove();
  });

  $: if (candleSeries && volumeSeries && (candles || overlays || markers || colorScheme || showCvd !== undefined)) {
    updateSeries();
  }

  function updateSeries() {
    if (!candleSeries || !volumeSeries || !chart) return;
    if (!candles.length) {
      candleSeries.setData([]);
      volumeSeries.setData([]);
      volumeAverageSeries?.setData([]);
      cvdSeries?.setData([]);
      cvdSummary = null;
      for (const series of overlaySeries.values()) series.setData([]);
      markerPlugin?.setMarkers([]);
      latestQuoteY = null;
      bidBookGeometry = null;
      askBookGeometry = null;
      vpBarGeometries = [];
      vpPocGeometry = null;
      lastDataLength = 0;
      lastTailTimeKey = 0;
      lastHeadTimeKey = 0;
      appliedRangeKey = '';
      appliedCandleKey = '';
      scheduleBookLayout();
      return;
    }

    const candleKey = `${candleDataFingerprint(candles)}|${showVolume ? 1 : 0}|${multiDayVolume ? 1 : 0}|${intraday ? 1 : 0}|${colorScheme}|${showCvd ? 1 : 0}`;
    const candlesChanged = candleKey !== appliedCandleKey;
    const rawVisibleRange = candlesChanged ? chart.timeScale().getVisibleLogicalRange() : null;
    const appendedCount = lastTailTimeKey > 0 ? countNewTailCandles(candles, lastTailTimeKey) : 0;
    const removedCount = lastDataLength > 0
      ? Math.max(0, lastDataLength + appendedCount - candles.length)
      : 0;
    // History paging prepends older candles ahead of the previous head: logical indices shift
    // right by that count, so the preserved viewport must shift with it to avoid a visual jump.
    const prependedCount = lastHeadTimeKey > 0 && candles.length && candles[0]!.time_key < lastHeadTimeKey
      ? countLeadingCandles(candles, lastHeadTimeKey)
      : 0;
    const indexShift = prependedCount - removedCount;
    const visibleRange = rawVisibleRange
      ? { from: rawVisibleRange.from + indexShift, to: rawVisibleRange.to + indexShift }
      : null;
    const geometry = scaledRangeGeometry();
    const expectedLatestEnd = lastDataLength + geometry.rightSlots;
    const wasFollowingLatest = lastDataLength === 0
      || !rawVisibleRange
      || Math.abs(rawVisibleRange.to - expectedLatestEnd) <= 0.45;
    if (candlesChanged) {
      candleSeries.setData(candles.map((item) => ({
        time: chartTime(item),
        open: item.open,
        high: item.high,
        low: item.low,
        close: item.close
      })));
      const dayOrder = orderedDayKeys(candles);
      const latestDay = dayOrder.at(-1);
      volumeSeries.setData(showVolume ? candles.map((item) => ({
        time: chartTime(item),
        value: item.volume,
        color: volumeColor(item, dayOrder, latestDay)
      })) : []);
      const averageData = showVolume && intraday && multiDayVolume ? buildPreviousDayVolumeAverage(candles) : [];
      volumeAverageSeries?.setData(averageData);
      showVolumeAverage = averageData.length > 1;
      if (showVolume && showCvd) {
        const computedCvd = buildCvdSeries(candles, intraday, candleDateKey);
        cvdSummary = computedCvd;
        cvdSeries?.setData(
          computedCvd
            ? computedCvd.points.map((point, index) => ({
                time: chartTime(candles[index]!),
                value: point.cvd
              }))
            : []
        );
      } else {
        cvdSummary = null;
        cvdSeries?.setData([]);
      }
      updateVisibleRange(wasFollowingLatest, visibleRange);
      appliedCandleKey = candleKey;
      lastDataLength = candles.length;
      lastTailTimeKey = candles.at(-1)?.time_key ?? 0;
      lastHeadTimeKey = candles[0]?.time_key ?? 0;
    }
    syncOverlays();
    syncMarkers();
    scheduleBookLayout();
  }


  function countNewTailCandles(items: Candle[], previousTailTimeKey: number): number {
    let count = 0;
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if ((items[index]?.time_key ?? 0) <= previousTailTimeKey) break;
      count += 1;
    }
    return count;
  }

  function countLeadingCandles(items: Candle[], previousHeadTimeKey: number): number {
    let count = 0;
    for (const item of items) {
      if (item.time_key >= previousHeadTimeKey) break;
      count += 1;
    }
    return count;
  }

  function candleDataFingerprint(items: Candle[]): string {
    return items
      .map((item) => [
        item.time_key,
        item.date,
        item.open,
        item.high,
        item.low,
        item.close,
        item.volume,
        item.last_close ?? 0
      ].join(':'))
      .join('|');
  }

  function updateVisibleRange(
    followLatest: boolean,
    previousRange: { from: number; to: number } | null
  ) {
    if (!chart) return;
    if (!candles.length) return;
    const needsInitialRange = appliedRangeKey !== resetKey;
    if (!needsInitialRange && !followLatest) {
      if (previousRange) {
        chart.timeScale().setVisibleLogicalRange(previousRange);
      }
      return;
    }
    if (needsInitialRange) {
      chart.priceScale('right').applyOptions({ autoScale: true });
      chart.applyOptions({
        localization: {
          locale: 'zh-CN',
          timeFormatter: (time: number | string) => formatChartTime(time),
          tickmarksPriceFormatter: (prices: number[]) => prices.map((price) => formatTickmarkPrice(price))
        }
      });
    }
    const geometry = scaledRangeGeometry();
    if (geometry.baseWidth > 2 && candles.length > geometry.baseWidth) {
      const defaultWidth = geometry.baseWidth + geometry.rightSlots;
      const previousRangeWidth = previousRange ? previousRange.to - previousRange.from : null;
      const width = needsInitialRange
        ? defaultWidth
        : Math.min(Math.max(previousRangeWidth ?? defaultWidth, 8), candles.length + geometry.rightSlots + 2);
      const to = candles.length + geometry.rightSlots;
      chart.timeScale().setVisibleLogicalRange({
        from: to - width,
        to
      });
    } else {
      chart.timeScale().fitContent();
    }
    appliedRangeKey = resetKey;
  }

  function volumeScaleMargins(): { top: number; bottom: number } {
    return showVolume ? { top: 0.81, bottom: 0 } : { top: 1, bottom: 0 };
  }

  function readPersistedViewScale(key: string): number {
    try {
      const raw = window.localStorage.getItem(`hnstockview.viewScale.${key}`);
      const value = raw === null ? NaN : Number(raw);
      return viewScaleOptions.some((option) => option.value === value) ? value : 1;
    } catch {
      return 1;
    }
  }

  function persistViewScale(key: string, scale: number): void {
    try {
      window.localStorage.setItem(`hnstockview.viewScale.${key}`, String(scale));
    } catch {
      // Ignore storage failures in restricted preview contexts.
    }
  }

  function scaledRangeGeometry(): { baseWidth: number; rightSlots: number } {
    const configuredBars = visibleBars > 2 ? visibleBars : candles.length;
    const scaledBars = Math.max(8, Math.round(configuredBars * viewScale));
    const baseWidth = visibleBars > 2 ? scaledBars + 2 : scaledBars;
    return {
      baseWidth,
      rightSlots: intraday && reserveOrderBookSpace ? reservedRightSlots(baseWidth) : 2
    };
  }

  function applyViewScaleLayout() {
    if (!chart || !candles.length) return;
    const geometry = scaledRangeGeometry();
    if (geometry.baseWidth > 2 && candles.length > geometry.baseWidth) {
      const to = candles.length + geometry.rightSlots;
      chart.timeScale().setVisibleLogicalRange({
        from: to - geometry.baseWidth - geometry.rightSlots,
        to
      });
    } else {
      chart.timeScale().fitContent();
    }
    scheduleBookLayout();
  }

  function setViewScale(scale: number) {
    if (!(scale > 0)) return;
    viewScale = scale;
    persistViewScale(viewScaleKey, scale);
    applyViewScaleLayout();
  }

  function handleViewScaleChange(event: Event) {
    setViewScale(Number((event.currentTarget as HTMLSelectElement).value));
  }

  function orderedDayKeys(items: Candle[]): number[] {
    const keys: number[] = [];
    for (const item of items) {
      const key = candleDateKey(item);
      if (!keys.includes(key)) keys.push(key);
    }
    return keys;
  }

  function volumeColor(item: Candle, dayOrder: number[], latestDay: number | undefined): string {
    const bullish = item.close >= item.open;
    const rgb = bullish ? activeColors.upRgb : activeColors.downRgb;
    if (!intraday || !multiDayVolume || latestDay === undefined) {
      return `rgba(${rgb}, 0.45)`;
    }
    const day = candleDateKey(item);
    const distance = Math.max(0, dayOrder.length - 1 - dayOrder.indexOf(day));
    const alpha = day === latestDay ? 0.5 : Math.max(0.1, 0.28 - distance * 0.045);
    return `rgba(${rgb}, ${alpha.toFixed(2)})`;
  }

  function buildPreviousDayVolumeAverage(items: Candle[]): Array<{ time: ChartTime; value: number }> {
    if (items.length < 8) return [];
    const latestDay = candleDateKey(items[items.length - 1]!);
    const byMinute = new Map<number, { sum: number; count: number }>();
    for (const item of items) {
      if (candleDateKey(item) === latestDay || !(item.volume > 0)) continue;
      const minute = chinaMinuteOfDay(item.time_key);
      const bucket = byMinute.get(minute) ?? { sum: 0, count: 0 };
      bucket.sum += item.volume;
      bucket.count += 1;
      byMinute.set(minute, bucket);
    }
    return items
      .filter((item) => candleDateKey(item) === latestDay)
      .map((item) => {
        const bucket = byMinute.get(chinaMinuteOfDay(item.time_key));
        if (!bucket || bucket.count === 0) return null;
        return {
          time: chartTime(item),
          value: bucket.sum / bucket.count
        };
      })
      .filter((item): item is { time: ChartTime; value: number } => Boolean(item));
  }

  function chinaMinuteOfDay(timeMs: number): number {
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  }

  function orderBookWidthForPlot(plotRight: number): number {
    return Math.min(Math.max(54, plotRight * 0.065), 68);
  }

  function reservedRightSlots(baseWidth: number): number {
    if (!chart || !intraday) return 2.7;
    const plotWidth = Math.max(1, chart.timeScale().width());
    const overlayPixels = orderBookWidthForPlot(plotWidth) + 10;
    const reserve = (overlayPixels * baseWidth) / Math.max(1, plotWidth - overlayPixels);
    return Math.min(Math.max(2.7, reserve), baseWidth * 0.28);
  }

  function scheduleBookLayout() {
    if (!chart || typeof requestAnimationFrame === 'undefined') return;
    if (bookLayoutFrame) cancelAnimationFrame(bookLayoutFrame);
    bookLayoutFrame = requestAnimationFrame(() => {
      bookLayoutFrame = 0;
      updateBookLayout();
    });
  }

  function updateBookLayout() {
    if (!chart || !candleSeries || !container) {
      return;
    }
    updateSessionReferenceTagLayout();
    updateLatestQuoteLayout();
    updateVolumeProfileLayout();
    updateLineTagLayout();
    updateRangeBoxLayout();
    if (rightOverlayMode !== 'orderbook') {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }
    const bid = orderBook?.bids?.[0] ?? null;
    const ask = orderBook?.asks?.[0] ?? null;
    if (!intraday || !candles.length || (!bid && !ask)) {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }
    const visibleRange = chart.timeScale().getVisibleLogicalRange();
    const paneWidth = chart.timeScale().width();
    const shellWidth = container.clientWidth;
    const priceAxisWidth = Math.max(0, Math.ceil(chart.priceScale('right').width() || 0));
    const plotRight = Math.max(1, Math.min(paneWidth, shellWidth - priceAxisWidth));
    if (!visibleRange || paneWidth <= 0 || shellWidth <= 0) {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }
    const logicalWidth = visibleRange.to - visibleRange.from;
    if (!(logicalWidth > 0)) {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }
    const pixelsPerBar = paneWidth / logicalWidth;
    const latestX = (candles.length - 1 - visibleRange.from) * pixelsPerBar;
    if (!Number.isFinite(latestX) || latestX < -pixelsPerBar || latestX > plotRight + pixelsPerBar) {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }

    const columnWidth = Math.min(11, Math.max(7, pixelsPerBar * 0.45));
    const columnGap = 3;
    const columnsWidth = columnWidth * 2 + columnGap;
    const maxX = plotRight - columnsWidth - 4;
    const preferredX = latestX + Math.max(8, pixelsPerBar * 0.5 + 10);
    const x = Math.max(4, Math.min(preferredX, maxX));
    const minimumBesideLatestX = latestX + Math.max(2, pixelsPerBar * 0.32);
    if (!Number.isFinite(x) || maxX < 4 || x < minimumBesideLatestX) {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }

    const currentMaxVolume = Math.max(1, bidDepthVolume, askDepthVolume);
    const scaleVolume = normalizedBookScale(currentMaxVolume, orderBook?.time_ms ?? Date.now());
    const chartHeight = currentChartHeight();
    const maxBarHeight = Math.min(58, Math.max(30, chartHeight * 0.11));
    const heightFor = (volume: number) => Math.max(6, maxBarHeight * (volume / scaleVolume));
    const geometryFor = (
      price: number,
      volume: number,
      direction: 'up' | 'down',
      columnX: number
    ): BookGeometry | null => {
      const priceY = candleSeries?.priceToCoordinate(price);
      if (priceY === null || priceY === undefined || !Number.isFinite(priceY)) return null;
      const barHeight = heightFor(volume);
      const barY = direction === 'up' ? priceY - barHeight : priceY;
      return {
        x: columnX,
        barY,
        width: columnWidth,
        height: barHeight,
        priceY,
        labelX: Math.min(Math.max(columnX + columnWidth / 2, 24), plotRight - 28),
        labelY: direction === 'up' ? barY - 4 : priceY + maxBarHeight + 6
      };
    };
    bidBookGeometry = bid ? geometryFor(bid.price, bidDepthVolume, 'down', x) : null;
    askBookGeometry = ask ? geometryFor(ask.price, askDepthVolume, 'up', x + columnWidth + columnGap) : null;
  }

  function updateVolumeProfileLayout() {
    if (!chart || !candleSeries || !container || rightOverlayMode !== 'volume-profile' || !showVolume || !candles.length) {
      vpBarGeometries = [];
      vpPocGeometry = null;
      return;
    }
    const visibleRange = chart.timeScale().getVisibleLogicalRange();
    const paneWidth = chart.timeScale().width();
    const shellWidth = container.clientWidth;
    const priceAxisWidth = Math.max(0, Math.ceil(chart.priceScale('right').width() || 0));
    const plotRight = Math.max(1, Math.min(paneWidth, shellWidth - priceAxisWidth));
    if (!visibleRange || paneWidth <= 0 || shellWidth <= 0) {
      vpBarGeometries = [];
      vpPocGeometry = null;
      return;
    }
    const fromIdx = Math.max(0, Math.floor(visibleRange.from));
    const toIdx = Math.min(candles.length - 1, Math.ceil(visibleRange.to));
    if (toIdx < fromIdx) {
      vpBarGeometries = [];
      vpPocGeometry = null;
      return;
    }
    const visibleSlice = candles.slice(fromIdx, toIdx + 1);
    const profile = buildVolumeProfile(visibleSlice, 26);
    if (!profile) {
      vpBarGeometries = [];
      vpPocGeometry = null;
      return;
    }
    const maxWidth = Math.min(108, Math.max(48, plotRight * 0.135));
    const rightOffset = Math.max(0, shellWidth - plotRight);
    const bars: VolumeProfileBarGeometry[] = [];
    let pocGeom: VolumeProfilePocGeometry | null = null;
    const chartHeight = currentChartHeight();
    const maxY = showVolume ? chartHeight * 0.78 : chartHeight - 6;

    for (const bucket of profile.buckets) {
      if (!(bucket.totalVolume > 0)) continue;
      const yTopRaw = candleSeries.priceToCoordinate(bucket.priceHigh);
      const yBottomRaw = candleSeries.priceToCoordinate(bucket.priceLow);
      if (
        yTopRaw === null || yTopRaw === undefined || !Number.isFinite(yTopRaw)
        || yBottomRaw === null || yBottomRaw === undefined || !Number.isFinite(yBottomRaw)
      ) {
        continue;
      }
      const top = Math.min(yTopRaw, yBottomRaw);
      const bottom = Math.max(yTopRaw, yBottomRaw);
      if (bottom < 4 || top > maxY) continue;
      const clampedTop = Math.max(4, top);
      const clampedBottom = Math.min(maxY, bottom);
      const barHeight = Math.max(2, clampedBottom - clampedTop - 1);
      const totalWidth = Math.max(3, (bucket.totalVolume / profile.maxBucketVolume) * maxWidth);
      const upWidth = totalWidth * (bucket.upVolume / bucket.totalVolume);
      const downWidth = Math.max(0, totalWidth - upWidth);
      bars.push({
        index: bucket.index,
        top: clampedTop,
        height: barHeight,
        right: rightOffset + 2,
        upWidth,
        downWidth,
        totalWidth,
        isPoc: bucket.isPoc,
        inValueArea: bucket.inValueArea,
        priceLow: bucket.priceLow,
        priceHigh: bucket.priceHigh,
        totalVolume: bucket.totalVolume
      });
      if (bucket.isPoc) {
        const pocY = (clampedTop + clampedBottom) / 2;
        pocGeom = {
          y: pocY,
          plotRight,
          price: profile.pocPrice
        };
      }
    }
    vpBarGeometries = bars;
    vpPocGeometry = pocGeom;
  }

  // Right-edge meaning tags: horizontal overlay rays (昨高/昨低/HTF 前高前低/Fib 等)
  // are otherwise indistinguishable — annotate each with a solid tag pinned to the
  // line's right end so the chart legend lives inside the chart itself.
  function horizontalOverlayLines(): ChartOverlayLine[] {
    return overlays.filter((line) => {
      if (!line.label?.trim() || line.points.length < 2) return false;
      const first = line.points[0]?.value ?? 0;
      if (!(first > 0)) return false;
      const tolerance = Math.max(first * 1e-6, 1e-9);
      return line.points.every((point) => Math.abs(point.value - first) <= tolerance);
    });
  }

  function tagTextColor(hexColor: string): string {
    const hex = hexColor.replace('#', '');
    if (hex.length < 6) return '#e2e8f0';
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luminance > 0.42 ? '#0b0f14' : '#f1f5f9';
  }

  function updateLineTagLayout() {
    if (!chart || !candleSeries || !container) {
      lineTagGeometries = [];
      vpPocTagY = null;
      return;
    }
    const horizontal = horizontalOverlayLines();
    if (!horizontal.length && !vpPocGeometry) {
      lineTagGeometries = [];
      vpPocTagY = null;
      return;
    }
    const chartHeight = currentChartHeight();
    const minY = 10;
    const maxY = Math.max(minY, chartHeight - 28);
    const items: Array<{ isPoc: boolean; rawY: number; y: number; tag?: LineTagGeometry }> = [];
    for (const line of horizontal) {
      const price = line.points.at(-1)?.value ?? 0;
      const coordinate = candleSeries.priceToCoordinate(price);
      if (coordinate === null || coordinate === undefined || !Number.isFinite(coordinate)) continue;
      if (coordinate < 2 || coordinate > chartHeight - 2) continue;
      const priceText = formatChartPrice(price);
      const text = `${line.label} ${priceText}`;
      items.push({
        isPoc: false,
        rawY: coordinate,
        y: Math.min(Math.max(coordinate, minY), maxY),
        tag: {
          key: line.key,
          text,
          color: line.color,
          textColor: tagTextColor(line.color),
          x: 6,
          y: Math.min(Math.max(coordinate, minY), maxY)
        }
      });
    }
    if (vpPocGeometry && Number.isFinite(vpPocGeometry.y) && vpPocGeometry.y >= 2 && vpPocGeometry.y <= chartHeight - 2) {
      items.push({
        isPoc: true,
        rawY: vpPocGeometry.y,
        y: Math.min(Math.max(vpPocGeometry.y, minY), maxY)
      });
    }
    // Vertical collision control: spread all rail tags (overlay lines + POC)
    // by a minimum pixel gap while keeping their order price-faithful.
    items.sort((a, b) => a.rawY - b.rawY);
    const minGap = 19;
    for (let index = 1; index < items.length; index += 1) {
      const previous = items[index - 1]!;
      const current = items[index]!;
      if (current.y - previous.y < minGap) current.y = previous.y + minGap;
    }
    if (items.length) {
      const overflow = items[items.length - 1]!.y - maxY;
      if (overflow > 0) {
        items[items.length - 1]!.y = maxY;
        for (let index = items.length - 2; index >= 0; index -= 1) {
          const next = items[index + 1]!;
          const current = items[index]!;
          if (next.y - current.y < minGap) current.y = next.y - minGap;
        }
        if (items[0]!.y < minY) {
          items[0]!.y = minY;
          for (let index = 1; index < items.length; index += 1) {
            const previous = items[index - 1]!;
            const current = items[index]!;
            if (current.y - previous.y < minGap) current.y = previous.y + minGap;
          }
        }
      }
    }
    let nextPocY: number | null = null;
    const nextTags: LineTagGeometry[] = [];
    for (const item of items) {
      if (item.isPoc) {
        nextPocY = item.y;
      } else if (item.tag) {
        nextTags.push({ ...item.tag, y: item.y });
      }
    }
    vpPocTagY = nextPocY;
    lineTagGeometries = nextTags;
  }

  function hexToRgba(hexColor: string, alpha: number): string {
    const hex = hexColor.replace('#', '');
    if (hex.length < 6) return `rgba(148, 163, 184, ${alpha})`;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if (![r, g, b].every(Number.isFinite)) return `rgba(148, 163, 184, ${alpha})`;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function isRangeBoxOverlayKey(key: string): boolean {
    return key.endsWith('-range-box-upper') || key.endsWith('-range-box-lower');
  }

  function updateRangeBoxLayout() {
    if (!chart || !candleSeries || !container) {
      rangeBoxGeometries = [];
      return;
    }
    const overlayByKey = new Map(overlays.map((item) => [item.key, item]));
    const rangeChannelPrefixes = new Set(
      markers
        .map((m) => m.text ?? '')
        .filter((text) => text.includes('震荡通道'))
        .map((text) => text.replace('震荡通道', '').trim())
    );
    const pairs: Array<{ key: string; upper: ChartOverlayLine; lower: ChartOverlayLine; color: string }> = [];
    for (const overlay of overlays) {
      if (overlay.key.endsWith('-range-box-upper')) {
        const prefix = overlay.key.slice(0, -'-range-box-upper'.length);
        const lower = overlayByKey.get(`${prefix}-range-box-lower`);
        if (lower) pairs.push({ key: `${prefix}-range-box`, upper: overlay, lower, color: overlay.color || '#94a3b8' });
      } else if (overlay.key.endsWith('-channel-upper') && rangeChannelPrefixes.size > 0) {
        const prefix = overlay.key.slice(0, -'-channel-upper'.length);
        const lower = overlayByKey.get(`${prefix}-channel-lower`);
        const labelPrefix = overlay.label.replace('通道上轨', '').trim();
        if (lower && rangeChannelPrefixes.has(labelPrefix)) {
          pairs.push({ key: `${prefix}-channel-box`, upper: overlay, lower, color: overlay.color || '#a78bfa' });
        }
      }
    }
    if (!pairs.length) {
      rangeBoxGeometries = [];
      return;
    }
    const chartHeight = currentChartHeight();
    const paneWidth = chart.timeScale().width();
    const shellWidth = container.clientWidth;
    const priceAxisWidth = Math.max(0, Math.ceil(chart.priceScale('right').width() || 0));
    const plotRight = Math.max(1, Math.min(paneWidth, shellWidth - priceAxisWidth));
    const boxes: RangeBoxGeometry[] = [];
    for (const pair of pairs) {
      const upperStart = pair.upper.points[0];
      const upperEnd = pair.upper.points.at(-1);
      const lowerStart = pair.lower.points[0];
      const lowerEnd = pair.lower.points.at(-1);
      if (!upperStart || !upperEnd || !lowerStart || !lowerEnd) continue;
      const x1 = chart.timeScale().timeToCoordinate(overlayPointTime(upperStart));
      const x2 = chart.timeScale().timeToCoordinate(overlayPointTime(upperEnd));
      const yUpper = candleSeries.priceToCoordinate(Math.max(upperStart.value, upperEnd.value, lowerStart.value, lowerEnd.value));
      const yLower = candleSeries.priceToCoordinate(Math.min(upperStart.value, upperEnd.value, lowerStart.value, lowerEnd.value));
      if (
        x1 === null || x2 === null || yUpper === null || yLower === null ||
        ![x1, x2, yUpper, yLower].every(Number.isFinite)
      ) continue;
      const left = Math.max(0, Math.min(x1, x2));
      const right = Math.min(plotRight, Math.max(x1, x2));
      const top = Math.max(0, Math.min(yUpper, yLower));
      const bottom = Math.min(chartHeight, Math.max(yUpper, yLower));
      if (right - left < 2 || bottom - top < 2) continue;
      boxes.push({
        key: pair.key,
        left,
        top,
        width: right - left,
        height: bottom - top,
        fill: hexToRgba(pair.color, 0.12),
        border: hexToRgba(pair.color, 0.42)
      });
    }
    rangeBoxGeometries = boxes;
  }

  function updateSessionReferenceTagLayout() {
    if (!candleSeries || !intraday || !sessionReference) {
      sessionOpenTagGeometry = null;
      previousCloseTagGeometry = null;
      return;
    }
    const tagFor = (price: number | null): ReferenceTagGeometry | null => {
      if (price === null || !(price > 0)) return null;
      const coordinate = candleSeries?.priceToCoordinate(price);
      if (coordinate === null || coordinate === undefined || !Number.isFinite(coordinate)) return null;
      return { x: coordinate < 36 ? 186 : 10, y: coordinate };
    };
    sessionOpenTagGeometry = showSessionOpenLine ? tagFor(sessionReference.open) : null;
    previousCloseTagGeometry = showPreviousCloseLine ? tagFor(sessionReference.previousClose) : null;
    if (sessionOpenTagGeometry && previousCloseTagGeometry && Math.abs(sessionOpenTagGeometry.y - previousCloseTagGeometry.y) < 20) {
      previousCloseTagGeometry = {
        ...previousCloseTagGeometry,
        x: sessionOpenTagGeometry.x + 76
      };
    }
  }

  function updateLatestQuoteLayout() {
    const latestClose = effectiveLatestClose(candles) ?? undefined;
    if (!intraday || !latestClose || !(latestClose > 0) || !candleSeries) {
      latestQuoteY = null;
      return;
    }
    const coordinate = candleSeries.priceToCoordinate(latestClose);
    if (coordinate === null || coordinate === undefined || !Number.isFinite(coordinate)) {
      latestQuoteY = null;
      return;
    }
    const chartHeight = currentChartHeight();
    latestQuoteY = Math.min(Math.max(coordinate, 16), Math.max(16, chartHeight - 36));
  }

  function formatCompactAmount(value: number): string {
    return formatAmount(value)
      .replace(/\.00(?=[万亿])/, '')
      .replace(/(\.\d)0(?=[万亿])/, '$1');
  }

  function aggregateBookVolume(levels: Array<{ volume: number }>, depth = 5): number {
    return levels.slice(0, depth).reduce((sum, level) => sum + Math.max(0, level.volume), 0);
  }

  function aggregateBookCount(levels: Array<{ order_count: number | null }>, depth = 5): number | null {
    const counts = levels.slice(0, depth).map((level) => level.order_count).filter((count): count is number => count !== null);
    if (!counts.length) return null;
    return counts.reduce((sum, count) => sum + count, 0);
  }

  function normalizedBookScale(currentMax: number, timeMs: number): number {
    if (bookScaleKey !== resetKey) {
      bookScaleKey = resetKey;
      bookScaleVolume = 0;
      bookScaleAt = 0;
    }
    if (bookScaleVolume > 0 && bookScaleAt > 0 && timeMs >= bookScaleAt) {
      const elapsedSeconds = (timeMs - bookScaleAt) / 1000;
      bookScaleVolume *= Math.pow(0.5, elapsedSeconds / 18);
    }
    bookScaleVolume = Math.max(1, bookScaleVolume, currentMax);
    bookScaleAt = timeMs;
    return bookScaleVolume;
  }

  function bookTitle(side: '买' | '卖', price: number, volume: number, count: number | null): string {
    const countText = count === null ? '订单数不可用' : `前五档合计 ${count} 笔订单`;
    return `${side}一价 ${formatChartPrice(price)}；${side}侧前五档累计挂单 ${formatAmount(volume)}股，${countText}，更新于 ${formatTime(orderBook?.time_ms ?? 0)}`;
  }

  function provideAutoscale(base: () => AutoscaleInfo | null): AutoscaleInfo | null {
    const result = base();
    if (!result?.priceRange) return result;
    if (viewScale !== 1) return scaleAutoscaleAroundLatest(result);
    if (!intraday) return result;
    // Session open/previous-close references belong to the latest session only:
    // when browsing older history they must not stretch autoscale and compress the candles.
    if (!isLatestCandleVisible()) return result;
    const reference = buildSessionReference(candles);
    if (!reference) return result;
    const prices: number[] = [];
    if (showSessionOpenLine) prices.push(reference.open);
    if (showPreviousCloseLine && reference.previousClose !== null) prices.push(reference.previousClose);
    if (!prices.length) return result;
    return {
      ...result,
      priceRange: {
        minValue: Math.min(result.priceRange.minValue, ...prices),
        maxValue: Math.max(result.priceRange.maxValue, ...prices)
      }
    };
  }

  function scaleAutoscaleAroundLatest(result: AutoscaleInfo): AutoscaleInfo | null {
    const priceRange = result.priceRange;
    if (!priceRange) return result;
    const range = priceRange.maxValue - priceRange.minValue;
    if (!(range > 0)) return result;
    const latestVisible = isLatestCandleVisible();
    const latestClose = candles.at(-1)?.close;
    const fallbackAnchor = priceRange.minValue + range / 2;
    const requestedAnchor = latestVisible && latestClose && latestClose > 0 ? latestClose : fallbackAnchor;
    const anchor = Math.min(priceRange.maxValue, Math.max(priceRange.minValue, requestedAnchor));
    const anchorRatio = (anchor - priceRange.minValue) / range;
    const scaledRange = range * viewScale;
    return {
      ...result,
      priceRange: {
        minValue: anchor - scaledRange * anchorRatio,
        maxValue: anchor + scaledRange * (1 - anchorRatio)
      }
    };
  }

  function isLatestCandleVisible(): boolean {
    if (!chart || !candles.length) return true;
    const visibleRange = chart.timeScale().getVisibleLogicalRange();
    if (!visibleRange) return true;
    return visibleRange.to >= candles.length - 1;
  }

  function syncSessionReferenceLines(showOpen: boolean, showPreviousClose: boolean, items: Candle[]) {
    const reference = intraday ? buildSessionReference(items) : null;
    sessionOpenPriceLine = syncPriceLine(
      sessionOpenPriceLine,
      showOpen ? reference?.open ?? null : null,
      {
        color: '#38bdf8',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: '开盘',
        axisLabelColor: '#0e7490',
        axisLabelTextColor: '#e0f2fe',
        hitTestTolerance: 4
      }
    );
    previousClosePriceLine = syncPriceLine(
      previousClosePriceLine,
      showPreviousClose ? reference?.previousClose ?? null : null,
      {
        color: '#fbbf24',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: false,
        title: '昨收',
        axisLabelColor: '#92400e',
        axisLabelTextColor: '#fff7ed',
        hitTestTolerance: 4
      }
    );
  }

  function syncPriceLine(
    line: IPriceLine | undefined,
    price: number | null,
    options: Omit<CreatePriceLineOptions, 'price'>
  ): IPriceLine | undefined {
    if (!candleSeries) return undefined;
    if (price === null || !(price > 0)) {
      if (line) candleSeries.removePriceLine(line);
      return undefined;
    }
    if (!line) {
      return candleSeries.createPriceLine({ ...options, price });
    }
    line.applyOptions({ ...options, price });
    return line;
  }

  function buildSessionReference(items: Candle[]): { open: number; previousClose: number | null } | null {
    const latest = items.at(-1);
    if (!latest) return null;
    const latestDate = candleDateKey(latest);
    const firstIndex = items.findIndex((item) => candleDateKey(item) === latestDate);
    if (firstIndex < 0) return null;
    const first = items[firstIndex]!;
    if (!(first.open > 0)) return null;
    const prior = firstIndex > 0 ? items[firstIndex - 1] : null;
    const previousClose = first.last_close && first.last_close > 0
      ? first.last_close
      : prior && prior.close > 0
        ? prior.close
        : null;
    return {
      open: first.open,
      previousClose
    };
  }

  function formatChartPrice(value: number | null | undefined): string {
    return formatPrice(value, priceDigits);
  }

  function formatTickmarkPrice(price: number): string {
    if (intraday && latestCandle && candleSeries) {
      const tickY = candleSeries.priceToCoordinate(price);
      const quotePrice = effectiveLatestClose(candles) ?? latestCandle.close;
      const quoteY = candleSeries.priceToCoordinate(quotePrice);
      if (
        tickY !== null && tickY !== undefined && Number.isFinite(tickY)
        && quoteY !== null && quoteY !== undefined && Number.isFinite(quoteY)
        && Math.abs(tickY - quoteY) < 13
      ) {
        return '';
      }
    }
    return formatAxisPrice(price);
  }

  function formatAxisPrice(price: number): string {
    const base = formatChartPrice(price);
    if (!intraday || !(axisReferenceOpen && axisReferenceOpen > 0)) return base;
    const pct = ((price - axisReferenceOpen) / axisReferenceOpen) * 100;
    return `${base}/${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
  }

  function effectiveLatestClose(items: Candle[]): number | null {
    if (livePrice !== null && livePrice > 0) return livePrice;
    const close = items.at(-1)?.close;
    return close && close > 0 ? close : null;
  }

  function buildSessionStats(items: Candle[], _tick: number | null = null): {
    close: number;
    open: number;
    previousClose: number | null;
    openChange: number;
    openPct: number;
    previousChange: number | null;
    previousPct: number | null;
  } | null {
    const latest = items.at(-1);
    const reference = buildSessionReference(items);
    const close = effectiveLatestClose(items);
    if (!latest || !reference || close === null) return null;
    const openChange = close - reference.open;
    const previousChange = reference.previousClose !== null ? close - reference.previousClose : null;
    return {
      close,
      open: reference.open,
      previousClose: reference.previousClose,
      openChange,
      openPct: (openChange / reference.open) * 100,
      previousChange,
      previousPct: reference.previousClose !== null ? (previousChange! / reference.previousClose) * 100 : null
    };
  }

  function candleDateKey(candle: Candle): number {
    if (!isForexSymbol(symbol) && candle.date > 0) return candle.date;
    return tradingDateKey(symbol, candle.time_key);
  }

  function syncOverlays() {
    if (!chart) return;
    const lineOverlays = overlays.filter((item) => !isRangeBoxOverlayKey(item.key));
    const wanted = new Set(lineOverlays.map((item) => item.key));
    for (const [key, series] of overlaySeries) {
      if (!wanted.has(key)) {
        chart.removeSeries(series);
        overlaySeries.delete(key);
      }
    }
    for (const overlay of lineOverlays) {
      let series = overlaySeries.get(overlay.key);
      const options = {
        color: overlay.color,
        lineWidth: normalizeLineWidth(overlay.line_width),
        lineStyle: lineStyle(overlay.line_style),
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null
      };
      if (!series) {
        series = chart.addSeries(LineSeries, options);
        overlaySeries.set(overlay.key, series);
      } else {
        series.applyOptions(options);
      }
      series.setData(overlay.points.map((item) => ({
        time: overlayPointTime(item),
        value: item.value
      })));
    }
  }

  function handleChartClick(param: { time?: Time; point?: { x: number; y: number } }) {
    if (!onCandleClick || param.time === undefined) return;
    const clickedKey = String(param.time);
    const matched = candles.find((item) => String(chartTime(item)) === clickedKey);
    if (!matched) return;
    const coordPrice =
      param.point && candleSeries ? candleSeries.coordinateToPrice(param.point.y) : null;
    const price =
      typeof coordPrice === 'number' && Number.isFinite(coordPrice) && coordPrice > 0
        ? coordPrice
        : matched.close;
    onCandleClick({ candle: matched, price });
  }

  function syncMarkers() {
    const items = markers.map((item) => toSeriesMarker(item));
    items.sort((a, b) => {
      if (typeof a.time === 'number' && typeof b.time === 'number') return a.time - b.time;
      return String(a.time).localeCompare(String(b.time));
    });
    markerPlugin?.setMarkers(items);
  }

  function toSeriesMarker(item: ChartMarker): SeriesMarker<ChartTime> {
    const base = {
      time: markerTime(item),
      shape: item.shape,
      color: item.color,
      ...(item.text ? { text: item.text } : {}),
      ...(item.size !== undefined ? { size: item.size } : {})
    };
    if (item.position.startsWith('atPrice')) {
      return {
        ...base,
        position: item.position as SeriesMarkerPricePosition,
        price: item.price ?? 0
      };
    }
    return {
      ...base,
      position: item.position as SeriesMarkerBarPosition
    };
  }

  function normalizeLineWidth(value: number | undefined): 1 | 2 | 3 | 4 {
    const width = Math.round(value ?? 1);
    return Math.min(4, Math.max(1, width)) as 1 | 2 | 3 | 4;
  }

  function lineStyle(value: ChartOverlayLine['line_style']): LineStyle {
    if (value === 'dashed') return LineStyle.Dashed;
    if (value === 'dotted') return LineStyle.Dotted;
    return LineStyle.Solid;
  }

  function chartTime(item: Candle): ChartTime {
    if (!intraday && item.date > 0) {
      return businessDate(item.date);
    }
    return Math.floor(item.time_key / 1000) as UTCTimestamp;
  }

  function overlayPointTime(item: ChartOverlayPoint): ChartTime {
    if (!intraday && item.date && item.date > 0) {
      return businessDate(item.date);
    }
    return Math.floor(item.time_key / 1000) as UTCTimestamp;
  }

  function markerTime(item: ChartMarker): ChartTime {
    if (!intraday && item.date && item.date > 0) {
      return businessDate(item.date);
    }
    return Math.floor(item.time_key / 1000) as UTCTimestamp;
  }

  function businessDate(value: number): string {
    const text = String(Math.trunc(value)).padStart(8, '0');
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  }

  function formatTickMark(time: Time, tickMarkType: number): string | null {
    if (typeof time === 'string') {
      if (tickMarkType <= 1) return time.slice(0, 7);
      return time.slice(5);
    }
    if (typeof time !== 'number') return null;
    const date = new Date(time * 1000);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    if (tickMarkType === 0) return String(year);
    if (tickMarkType === 1) return `${year}-${month}`;
    if (tickMarkType === 2) return `${month}-${day}`;
    const hour = String(date.getHours()).padStart(2, '0');
    const minute = String(date.getMinutes()).padStart(2, '0');
    if (!intraday) return `${month}-${day}`;
    if (secondsVisible) {
      const second = String(date.getSeconds()).padStart(2, '0');
      return `${hour}:${minute}:${second}`;
    }
    return `${hour}:${minute}`;
  }

  function formatChartTime(time: number | string): string {
    if (typeof time === 'string') return time;
    const date = new Date(time * 1000);
    if (intraday) {
      return date.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: secondsVisible ? '2-digit' : undefined,
        hour12: false
      });
    }
    return date.toLocaleDateString('zh-CN');
  }
</script>

<div
  class="chart-outer"
  class:fill-height={fillHeight}
  style={`${fillHeight ? `min-height:${height}px;` : `height:${height}px;`}--candle-text-up:${activeColors.textUp};--candle-text-down:${activeColors.textDown};--candle-border-up:rgba(${activeColors.upRgb}, 0.36);--candle-border-down:rgba(${activeColors.downRgb}, 0.36);--candle-badge-up:${activeColors.badgeTextUp};--candle-badge-down:${activeColors.badgeTextDown};--vp-up-rgb:${activeColors.upRgb};--vp-down-rgb:${activeColors.downRgb}`}
>
<div class="chart-shell">
  <div bind:this={container} class="chart"></div>
  {#if sessionStats}
    <div class="chart-stats">
      <span>最新 {formatChartPrice(sessionStats.close)}</span>
      {#if sessionStats.previousClose !== null && sessionStats.previousPct !== null}
        <strong class:positive={(sessionStats.previousChange ?? 0) >= 0} class:negative={(sessionStats.previousChange ?? 0) < 0}>
          较昨收 {(sessionStats.previousChange ?? 0) >= 0 ? '+' : ''}{sessionStats.previousPct.toFixed(2)}%
        </strong>
        <em class="chart-stats-ref">昨收 {formatChartPrice(sessionStats.previousClose)}</em>
      {/if}
    </div>
  {/if}
  {#if showVolumeAverage || (showCvd && cvdSummary)}
    <div class="bottom-legends">
      {#if showVolumeAverage}
        <div class="volume-average-legend" title="蓝色虚线：可取得历史样本中，前几日同一时钟时间的平均成交量">
          <i></i>前几日同时段均量
        </div>
      {/if}
      {#if showCvd && cvdSummary}
        <div
          class="cvd-legend"
          class:bull={cvdSummary.state === 'bullish' || cvdSummary.state === 'bull-div'}
          class:bear={cvdSummary.state === 'bearish' || cvdSummary.state === 'bear-div'}
          class:div={cvdSummary.state === 'bull-div' || cvdSummary.state === 'bear-div'}
          title="琥珀色折线：按收盘位置与成交量累计的量价净差 CVD；用于判断资金推升持续性与量价背离"
        >
          <i></i>
          <span>CVD {cvdSummary.label}</span>
          {#if intraday && orderflow && orderflow.tick_count > 0}
            <em>
              主动买 {formatPercent(orderflow.active_buy_ratio, 0)} · 净额 {orderflow.net_amount >= 0 ? '+' : ''}{formatCompactAmount(orderflow.net_amount)}
            </em>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  {#if intraday && latestQuoteY !== null && latestCandle}
    <div
      class="latest-price-line"
      class:positive={latestCandle.close >= latestCandle.open}
      class:negative={latestCandle.close < latestCandle.open}
      style={`top:${latestQuoteY}px`}
    ></div>
    <div
      class="latest-quote-badge"
      class:positive={latestCandle.close >= latestCandle.open}
      class:negative={latestCandle.close < latestCandle.open}
      title="最后一根 K 线实时报价与当前周期倒计时"
      style={`top:${latestQuoteY}px`}
    >
      <strong>{formatChartPrice(effectiveLatestClose(candles) ?? latestCandle.close)}</strong>
      {#if countdownText}<span>{countdownText}</span>{/if}
    </div>
  {/if}
  <label class="view-scale-control" title="View Scale：横向默认 K 线数量与纵向价格范围按同一比例缩放；x0.5 表示两者都减半；非 x1 时开盘/昨收参考线可能超出视野">
    <span>Scale</span>
    <select value={String(viewScale)} on:change={handleViewScaleChange}>
      {#each viewScaleOptions as option}
        <option value={String(option.value)} selected={viewScale === option.value}>{option.label}</option>
      {/each}
    </select>
  </label>
  {#if sessionOpenTagGeometry && sessionReference}
    <div
      class="session-ref-tag open"
      style={`left:${sessionOpenTagGeometry.x}px;top:${sessionOpenTagGeometry.y}px`}
    >
      开盘 {formatChartPrice(sessionReference.open)}
    </div>
  {/if}
  {#if previousCloseTagGeometry && sessionReference?.previousClose !== null}
    <div
      class="session-ref-tag previous"
      style={`left:${previousCloseTagGeometry.x}px;top:${previousCloseTagGeometry.y}px`}
    >
      昨收 {formatChartPrice(sessionReference?.previousClose ?? 0)}
    </div>
  {/if}
  {#each rangeBoxGeometries as box (box.key)}
    <div
      class="range-box-overlay"
      style={`left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;background:${box.fill};border-color:${box.border}`}
    ></div>
  {/each}
  {#if vpPocGeometry}
    <div
      class="vp-poc-line"
      style={`top:${vpPocGeometry.y}px;width:${vpPocGeometry.plotRight}px`}
    ></div>
  {/if}
  {#each vpBarGeometries as bar (bar.index)}
    <div
      class="vp-bar"
      class:poc={bar.isPoc}
      class:va={bar.inValueArea}
      style={`top:${bar.top}px;right:${bar.right}px;height:${bar.height}px;width:${bar.totalWidth}px`}
      title={`价位 ${formatChartPrice(bar.priceLow)}~${formatChartPrice(bar.priceHigh)} · 成交量 ${formatCompactAmount(bar.totalVolume)}${bar.isPoc ? ' (POC)' : ''}`}
    >
      <span class="vp-seg down" style={`width:${bar.downWidth}px`}></span>
      <span class="vp-seg up" style={`width:${bar.upWidth}px`}></span>
    </div>
  {/each}
  {#if bidBookGeometry && bestBid}
    <div
      class="book-price-line bid"
      style={`left:${bidBookGeometry.x - 3}px;top:${bidBookGeometry.priceY}px;width:${bidBookGeometry.width + 6}px`}
    ></div>
    <div
      class="book-volume-bar bid"
      style={`left:${bidBookGeometry.x}px;top:${bidBookGeometry.barY}px;width:${bidBookGeometry.width}px;height:${bidBookGeometry.height}px`}
    ></div>
    <div
      class="book-tag bid"
      title={bookTitle('买', bestBid.price, bidDepthVolume, bidDepthCount)}
      style={`left:${bidBookGeometry.labelX}px;top:${bidBookGeometry.labelY}px`}
    >
      买5档 {formatCompactAmount(bidDepthVolume)}
    </div>
  {/if}
  {#if askBookGeometry && bestAsk}
    <div
      class="book-price-line ask"
      style={`left:${askBookGeometry.x - 3}px;top:${askBookGeometry.priceY}px;width:${askBookGeometry.width + 6}px`}
    ></div>
    <div
      class="book-volume-bar ask"
      style={`left:${askBookGeometry.x}px;top:${askBookGeometry.barY}px;width:${askBookGeometry.width}px;height:${askBookGeometry.height}px`}
    ></div>
    <div
      class="book-tag ask"
      title={bookTitle('卖', bestAsk.price, askDepthVolume, askDepthCount)}
      style={`left:${askBookGeometry.labelX}px;top:${askBookGeometry.labelY}px`}
    >
      卖5档 {formatCompactAmount(askDepthVolume)}
    </div>
  {/if}
</div>
{#if lineTagGeometries.length > 0 || (vpPocGeometry && vpPocTagY !== null)}
  <div class="line-tag-rail" aria-label="价位标签栏">
    {#if vpPocGeometry && vpPocTagY !== null}
      <div
        class="vp-poc-tag rail"
        style={`top:${vpPocTagY}px`}
        title={`可见区间最大成交密集成交价位 POC ${formatChartPrice(vpPocGeometry.price)}`}
      >
        POC {formatChartPrice(vpPocGeometry.price)}
      </div>
    {/if}
    {#each lineTagGeometries as tag (tag.key)}
      <div
        class="line-tag"
        style={`top:${tag.y}px;background:${tag.color};color:${tag.textColor};--tag-bg:${tag.color}`}
        title={tag.text}
      >
        {tag.text}
      </div>
    {/each}
  </div>
{/if}
</div>

<style>
  .chart-outer {
    display: flex;
    align-items: stretch;
    width: 100%;
    overflow: hidden;
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 12px;
    background: #101418;
  }
  .chart-outer.fill-height {
    flex: 1 1 0;
    height: 100%;
  }
  .chart-shell {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    height: 100%;
    overflow: hidden;
  }
  .line-tag-rail {
    position: relative;
    flex: 0 0 132px;
    width: 132px;
    height: 100%;
    overflow: hidden;
    border-left: 1px solid rgba(148, 163, 184, 0.14);
    background: rgba(9, 13, 18, 0.94);
  }
  .chart {
    width: 100%;
    height: 100%;
  }

  .chart-stats {
    position: absolute;
    z-index: 3;
    top: 8px;
    left: 10px;
    display: flex;
    flex-wrap: wrap;
    max-width: min(72%, 560px);
    row-gap: 2px;
    column-gap: 8px;
    align-items: center;
    padding: 4px 7px;
    border: 1px solid rgba(148, 163, 184, 0.11);
    border-radius: 8px;
    color: #b8c7d3;
    background: rgba(10, 15, 20, 0.72);
    font-size: 11px;
    line-height: 1.2;
    pointer-events: none;
  }

  .chart-stats .chart-stats-ref {
    flex-basis: 100%;
    color: #7f8ea3;
    font-size: 10px;
    font-style: normal;
    letter-spacing: 0.01em;
  }

  .chart-stats strong.positive {
    color: var(--candle-text-up, #f87171);
  }

  .chart-stats strong.negative {
    color: var(--candle-text-down, #4ade80);
  }

  .bottom-legends {
    position: absolute;
    z-index: 3;
    bottom: 28px;
    left: 10px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    pointer-events: none;
  }

  .volume-average-legend,
  .cvd-legend {
    display: flex;
    gap: 5px;
    align-items: center;
    padding: 3px 7px;
    border-radius: 6px;
    background: rgba(10, 15, 20, 0.7);
    font-size: 10px;
    line-height: 1.2;
    pointer-events: auto;
  }

  .volume-average-legend {
    color: #7dd3fc;
  }

  .volume-average-legend i {
    display: inline-block;
    width: 16px;
    border-top: 2px dotted #38bdf8;
  }

  .cvd-legend {
    color: #fbbf24;
    border: 1px solid rgba(245, 158, 11, 0.22);
  }

  .cvd-legend i {
    display: inline-block;
    width: 14px;
    border-top: 2px solid #f59e0b;
  }

  .cvd-legend.bull {
    border-color: var(--candle-border-up, rgba(239, 68, 68, 0.36));
  }

  .cvd-legend.bear {
    border-color: var(--candle-border-down, rgba(34, 197, 94, 0.36));
  }

  .cvd-legend.div span {
    color: #fde68a;
    font-weight: 700;
  }

  .cvd-legend em {
    color: #cbd5e1;
    font-style: normal;
  }

  .vp-bar {
    position: absolute;
    z-index: 2;
    display: flex;
    justify-content: flex-end;
    overflow: hidden;
    border-radius: 2px 0 0 2px;
    pointer-events: auto;
    opacity: 0.42;
  }

  .vp-bar.va {
    opacity: 0.68;
  }

  .vp-bar.poc {
    opacity: 0.92;
    outline: 1px solid rgba(251, 191, 36, 0.8);
  }

  .vp-seg {
    display: block;
    height: 100%;
  }

  .vp-seg.up {
    background: rgba(var(--vp-up-rgb, 239, 68, 68), 0.72);
  }

  .vp-seg.down {
    background: rgba(var(--vp-down-rgb, 34, 197, 94), 0.72);
  }

  .vp-poc-line {
    position: absolute;
    z-index: 2;
    left: 0;
    height: 0;
    border-top: 1px dashed rgba(251, 191, 36, 0.55);
    pointer-events: none;
  }

  .vp-poc-tag {
    position: absolute;
    z-index: 4;
    transform: translate(-100%, -50%);
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid rgba(251, 191, 36, 0.65);
    background: rgba(15, 23, 32, 0.88);
    color: #fde68a;
    font-size: 9px;
    font-weight: 700;
    line-height: 1.3;
    white-space: nowrap;
    pointer-events: auto;
  }
  .vp-poc-tag.rail {
    left: 6px;
    right: 4px;
    transform: translateY(-50%);
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .latest-price-line {
    position: absolute;
    z-index: 4;
    left: 0;
    right: 0;
    height: 0;
    border-top: 1px dashed rgba(248, 250, 252, 0.72);
    pointer-events: none;
    transform: translateY(-0.5px);
  }

  .latest-price-line.positive {
    border-top-color: var(--candle-text-up, #f87171);
    opacity: 0.78;
  }

  .latest-price-line.negative {
    border-top-color: var(--candle-text-down, #4ade80);
    opacity: 0.78;
  }

  .latest-quote-badge {
    position: absolute;
    z-index: 6;
    right: 2px;
    display: flex;
    min-width: 72px;
    flex-direction: column;
    align-items: center;
    padding: 2px 6px;
    border: 1px solid rgba(148, 163, 184, 0.35);
    border-radius: 4px;
    background: rgba(8, 13, 19, 0.96);
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
    white-space: nowrap;
    pointer-events: none;
    transform: translateY(-50%);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
  }

  .latest-quote-badge strong {
    font-size: 11px;
    font-weight: 750;
  }

  .latest-quote-badge span {
    margin-top: 1px;
    color: #9edfff;
    font-size: 9px;
  }

  .latest-quote-badge.positive {
    border-color: var(--candle-border-up, rgba(239, 68, 68, 0.36));
  }

  .latest-quote-badge.positive strong {
    color: var(--candle-badge-up, #ff8f8f);
  }

  .latest-quote-badge.negative {
    border-color: var(--candle-border-down, rgba(34, 197, 94, 0.36));
  }

  .latest-quote-badge.negative strong {
    color: var(--candle-badge-down, #70e39b);
  }

  .view-scale-control {
    position: absolute;
    z-index: 6;
    top: 8px;
    right: 108px;
    display: flex;
    gap: 5px;
    align-items: center;
    padding: 3px 5px;
    border: 1px solid rgba(148, 163, 184, 0.12);
    border-radius: 7px;
    color: #7d8fa1;
    background: rgba(10, 15, 20, 0.66);
    font-size: 9px;
    line-height: 1;
  }

  .view-scale-control select {
    min-width: 58px;
    padding: 2px 4px;
    border: 1px solid rgba(125, 211, 252, 0.18);
    border-radius: 5px;
    outline: none;
    color: #c8d8e5;
    background: rgba(15, 23, 32, 0.92);
    font-size: 9px;
  }

  .view-scale-control select:focus {
    border-color: rgba(125, 211, 252, 0.48);
  }

  .session-ref-tag {
    position: absolute;
    z-index: 3;
    padding: 2px 5px;
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 5px;
    background: rgba(6, 11, 17, 0.72);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    line-height: 1.2;
    pointer-events: none;
    transform: translateY(-50%);
    white-space: nowrap;
  }

  .range-box-overlay {
    position: absolute;
    z-index: 1;
    border: 1px dashed;
    border-radius: 2px;
    pointer-events: none;
    box-sizing: border-box;
  }

  .line-tag {
    position: absolute;
    z-index: 3;
    left: 6px;
    right: 4px;
    transform: translateY(-50%);
    padding: 2px 6px;
    border-radius: 3px;
    font-size: 10px;
    font-weight: 600;
    line-height: 1.4;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: auto;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  }
  .line-tag::before {
    content: '';
    position: absolute;
    left: -5px;
    top: 50%;
    transform: translateY(-50%);
    border-top: 4.5px solid transparent;
    border-bottom: 4.5px solid transparent;
    border-right: 5px solid var(--tag-bg, transparent);
  }

  .session-ref-tag.open {
    border-color: rgba(56, 189, 248, 0.28);
    color: #7dd3fc;
  }

  .session-ref-tag.previous {
    border-color: rgba(251, 191, 36, 0.28);
    color: #fcd34d;
  }

  .book-price-line {
    position: absolute;
    z-index: 3;
    height: 1px;
    opacity: 0.52;
    pointer-events: none;
    transform: translateY(-0.5px);
  }

  .book-price-line.bid {
    background: rgba(248, 113, 113, 0.95);
  }

  .book-price-line.ask {
    background: rgba(74, 222, 128, 0.95);
  }

  .book-volume-bar {
    position: absolute;
    z-index: 4;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: 3px;
    pointer-events: none;
  }

  .book-volume-bar.bid {
    border-color: rgba(248, 113, 113, 0.32);
    background: linear-gradient(180deg, rgba(248, 113, 113, 0.46), rgba(248, 113, 113, 0.12));
    box-shadow: 0 0 8px rgba(248, 113, 113, 0.16);
  }

  .book-volume-bar.ask {
    border-color: rgba(74, 222, 128, 0.32);
    background: linear-gradient(180deg, rgba(74, 222, 128, 0.12), rgba(74, 222, 128, 0.46));
    box-shadow: 0 0 8px rgba(74, 222, 128, 0.16);
  }

  .book-tag {
    position: absolute;
    z-index: 5;
    width: max-content;
    color: #dce8f0;
    font-size: 9px;
    font-variant-numeric: tabular-nums;
    font-weight: 650;
    line-height: 1.15;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.92);
    white-space: nowrap;
  }

  .book-tag.bid {
    color: #fca5a5;
    transform: translateX(-50%);
  }

  .book-tag.ask {
    color: #86efac;
    transform: translate(-50%, -100%);
  }
</style>
