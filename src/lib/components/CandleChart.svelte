<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    CandlestickSeries,
    ColorType,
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
  import { formatAmount, formatPrice, formatTime } from '../format';
  import type { Candle, ChartMarker, ChartOverlayLine, ChartOverlayPoint, OrderBookSnapshot } from '../types';

  export let candles: Candle[] = [];
  export let intraday = false;
  export let height = 330;
  export let overlays: ChartOverlayLine[] = [];
  export let markers: ChartMarker[] = [];
  export let visibleBars = 0;
  export let resetKey = '';
  export let statusText = '';
  export let orderBook: OrderBookSnapshot | null = null;
  export let multiDayVolume = false;
  export let showSessionOpenLine = false;
  export let showPreviousCloseLine = false;

  type ChartTime = string | UTCTimestamp;
  type MarkerPlugin = {
    setMarkers: (items: SeriesMarker<ChartTime>[]) => void;
    detach: () => void;
  };
  type BookGeometry = {
    x: number;
    y: number;
    width: number;
    barWidth: number;
  };

  let container: HTMLDivElement;
  let chart: IChartApi | undefined;
  let candleSeries: ISeriesApi<'Candlestick'> | undefined;
  let volumeSeries: ISeriesApi<'Histogram'> | undefined;
  let volumeAverageSeries: ISeriesApi<'Line'> | undefined;
  let markerPlugin: MarkerPlugin | undefined;
  let overlaySeries = new Map<string, ISeriesApi<'Line'>>();
  let resizeObserver: ResizeObserver | undefined;
  let appliedRangeKey = '';
  let lastDataLength = 0;
  let bidBookGeometry: BookGeometry | null = null;
  let askBookGeometry: BookGeometry | null = null;
  let bookLayoutFrame = 0;
  let showVolumeAverage = false;
  let sessionOpenPriceLine: IPriceLine | undefined;
  let previousClosePriceLine: IPriceLine | undefined;
  let axisReferenceOpen: number | null = null;

  $: sessionStats = intraday ? buildSessionStats(candles) : null;
  $: axisReferenceOpen = sessionStats?.open ?? null;
  $: if (candleSeries) {
    syncSessionReferenceLines(showSessionOpenLine, showPreviousCloseLine, candles);
  }
  $: bestBid = orderBook?.bids?.[0] ?? null;
  $: bestAsk = orderBook?.asks?.[0] ?? null;
  $: if (chart && orderBook !== undefined) {
    scheduleBookLayout();
  }

  const handleVisibleRangeChange = () => scheduleBookLayout();

  onMount(() => {
    chart = createChart(container, {
      width: container.clientWidth,
      height,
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
        vertLine: { color: 'rgba(125, 211, 252, 0.45)' },
        horzLine: { color: 'rgba(125, 211, 252, 0.45)' }
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.18)',
        scaleMargins: { top: 0.06, bottom: 0.26 },
        minimumWidth: intraday ? 100 : 0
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
        tickmarksPriceFormatter: (prices: number[]) => prices.map((price) => formatAxisPrice(price))
      }
    });

    candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#ef4444',
      downColor: '#22c55e',
      borderUpColor: '#ef4444',
      borderDownColor: '#22c55e',
      wickUpColor: '#f87171',
      wickDownColor: '#4ade80',
      autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => expandAutoscaleForReferences(base)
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
    markerPlugin = createSeriesMarkers(candleSeries, []) as MarkerPlugin;
    chart.priceScale('').applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 }
    });

    resizeObserver = new ResizeObserver(() => {
      if (chart && container) {
        chart.applyOptions({ width: container.clientWidth, height });
        scheduleBookLayout();
      }
    });
    resizeObserver.observe(container);
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
    updateSeries();
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
    chart?.timeScale().unsubscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
    if (bookLayoutFrame) cancelAnimationFrame(bookLayoutFrame);
    markerPlugin?.detach();
    overlaySeries.clear();
    chart?.remove();
  });

  $: if (candleSeries && volumeSeries && (candles || overlays || markers)) {
    updateSeries();
  }

  function updateSeries() {
    if (!candleSeries || !volumeSeries || !chart) return;
    const visibleRange = chart.timeScale().getVisibleLogicalRange();
    const previousRangeWidth = visibleRange ? visibleRange.to - visibleRange.from : null;
    const wasFollowingLatest = lastDataLength === 0
      || !visibleRange
      || visibleRange.to >= lastDataLength - 0.75;
    candleSeries.setData(candles.map((item) => ({
      time: chartTime(item),
      open: item.open,
      high: item.high,
      low: item.low,
      close: item.close
    })));
    const dayOrder = orderedDayKeys(candles);
    const latestDay = dayOrder.at(-1);
    volumeSeries.setData(candles.map((item) => ({
      time: chartTime(item),
      value: item.volume,
      color: volumeColor(item, dayOrder, latestDay)
    })));
    const averageData = intraday && multiDayVolume ? buildPreviousDayVolumeAverage(candles) : [];
    volumeAverageSeries?.setData(averageData);
    showVolumeAverage = averageData.length > 1;
    syncOverlays();
    syncMarkers();
    updateVisibleRange(wasFollowingLatest, previousRangeWidth);
    lastDataLength = candles.length;
    scheduleBookLayout();
  }

  function updateVisibleRange(followLatest: boolean, previousRangeWidth: number | null) {
    if (!chart) return;
    if (!intraday) {
      chart.timeScale().fitContent();
      return;
    }
    if (!candles.length) return;
    const needsInitialRange = appliedRangeKey !== resetKey;
    if (!needsInitialRange && !followLatest) return;
    if (visibleBars > 2 && candles.length > visibleBars) {
      const defaultWidth = visibleBars + 2;
      const width = needsInitialRange
        ? defaultWidth
        : Math.min(Math.max(previousRangeWidth ?? defaultWidth, 8), candles.length + 4);
      const rightSlots = 2.7;
      const to = candles.length + rightSlots;
      chart.timeScale().setVisibleLogicalRange({
        from: to - width,
        to
      });
    } else {
      chart.timeScale().fitContent();
    }
    appliedRangeKey = resetKey;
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
    if (!intraday || !multiDayVolume || latestDay === undefined) {
      return bullish ? 'rgba(239, 68, 68, 0.45)' : 'rgba(34, 197, 94, 0.45)';
    }
    const day = candleDateKey(item);
    const distance = Math.max(0, dayOrder.length - 1 - dayOrder.indexOf(day));
    const alpha = day === latestDay ? 0.5 : Math.max(0.1, 0.28 - distance * 0.045);
    return bullish
      ? `rgba(239, 68, 68, ${alpha.toFixed(2)})`
      : `rgba(34, 197, 94, ${alpha.toFixed(2)})`;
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
    const width = Math.min(Math.max(118, plotRight * 0.24), 146);
    const x = plotRight - width - 4;
    if (!Number.isFinite(x) || !Number.isFinite(width) || width < 100 || x < 0) {
      bidBookGeometry = null;
      askBookGeometry = null;
      return;
    }
    const maxVolume = Math.max(1, bid?.volume ?? 0, ask?.volume ?? 0);
    const geometryFor = (price: number, volume: number): BookGeometry | null => {
      const y = candleSeries?.priceToCoordinate(price);
      if (y === null || y === undefined || !Number.isFinite(y)) return null;
      return {
        x,
        y,
        width,
        barWidth: Math.max(4, width * (volume / maxVolume))
      };
    };
    bidBookGeometry = bid ? geometryFor(bid.price, bid.volume) : null;
    askBookGeometry = ask ? geometryFor(ask.price, ask.volume) : null;
  }

  function bookTitle(side: '买' | '卖', price: number, volume: number, count: number | null): string {
    const countText = count === null ? '订单数不可用' : `${count} 笔订单`;
    return `${side}一 ${formatPrice(price)}，挂单 ${formatAmount(volume)}股，${countText}，更新于 ${formatTime(orderBook?.time_ms ?? 0)}`;
  }

  function expandAutoscaleForReferences(base: () => AutoscaleInfo | null): AutoscaleInfo | null {
    const result = base();
    if (!result?.priceRange || !intraday) return result;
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

  function syncSessionReferenceLines(showOpen: boolean, showPreviousClose: boolean, items: Candle[]) {
    const reference = intraday ? buildSessionReference(items) : null;
    sessionOpenPriceLine = syncPriceLine(
      sessionOpenPriceLine,
      showOpen ? reference?.open ?? null : null,
      {
        color: '#38bdf8',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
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
        axisLabelVisible: true,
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
    const previousClose = prior && prior.close > 0
      ? prior.close
      : first.last_close && first.last_close > 0
        ? first.last_close
        : null;
    return {
      open: first.open,
      previousClose
    };
  }

  function formatAxisPrice(price: number): string {
    const base = formatPrice(price);
    if (!intraday || !(axisReferenceOpen && axisReferenceOpen > 0)) return base;
    const pct = ((price - axisReferenceOpen) / axisReferenceOpen) * 100;
    return `${base}/${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
  }

  function buildSessionStats(items: Candle[]): { close: number; open: number; change: number; pct: number } | null {
    const latest = items.at(-1);
    if (!latest) return null;
    const latestDate = candleDateKey(latest);
    const first = items.find((item) => candleDateKey(item) === latestDate);
    if (!first || !(first.open > 0)) return null;
    const change = latest.close - first.open;
    return {
      close: latest.close,
      open: first.open,
      change,
      pct: (change / first.open) * 100
    };
  }

  function candleDateKey(candle: Candle): number {
    if (candle.date > 0) return candle.date;
    const date = new Date(candle.time_key + 8 * 3600 * 1000);
    return Number(
      `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`
    );
  }

  function syncOverlays() {
    if (!chart) return;
    const wanted = new Set(overlays.map((item) => item.key));
    for (const [key, series] of overlaySeries) {
      if (!wanted.has(key)) {
        chart.removeSeries(series);
        overlaySeries.delete(key);
      }
    }
    for (const overlay of overlays) {
      let series = overlaySeries.get(overlay.key);
      const options = {
        color: overlay.color,
        lineWidth: normalizeLineWidth(overlay.line_width),
        lineStyle: lineStyle(overlay.line_style),
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false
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

  function syncMarkers() {
    markerPlugin?.setMarkers(markers.map((item) => toSeriesMarker(item)));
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
    return intraday ? `${hour}:${minute}` : `${month}-${day}`;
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
        hour12: false
      });
    }
    return date.toLocaleDateString('zh-CN');
  }
</script>

<div class="chart-shell" style={`height:${height}px`}>
  <div bind:this={container} class="chart"></div>
  {#if sessionStats}
    <div class="chart-stats">
      <span>最新 {sessionStats.close.toFixed(3)}</span>
      <strong class:positive={sessionStats.change >= 0} class:negative={sessionStats.change < 0}>
        较开盘 {sessionStats.change >= 0 ? '+' : ''}{sessionStats.pct.toFixed(2)}%
      </strong>
      {#if statusText}<em>{statusText}</em>{/if}
    </div>
  {/if}
  {#if showVolumeAverage}
    <div class="volume-average-legend" title="蓝色虚线：可取得历史样本中，前几日同一时钟时间的平均成交量">
      <i></i>前几日同时段均量
    </div>
  {/if}
  {#if bidBookGeometry && bestBid}
    <div
      class="book-price-line bid"
      style={`left:${bidBookGeometry.x}px;top:${bidBookGeometry.y}px;width:${bidBookGeometry.width}px`}
    ></div>
    <div
      class="book-volume-bar bid"
      style={`left:${bidBookGeometry.x}px;top:${bidBookGeometry.y}px;width:${bidBookGeometry.barWidth}px`}
    ></div>
    <div
      class="book-tag bid"
      title={bookTitle('买', bestBid.price, bestBid.volume, bestBid.order_count)}
      style={`left:${bidBookGeometry.x + 2}px;top:${bidBookGeometry.y}px`}
    >
      <span>买{formatPrice(bestBid.price)}</span>
      <strong>{formatAmount(bestBid.volume)}股</strong>
    </div>
  {/if}
  {#if askBookGeometry && bestAsk}
    <div
      class="book-price-line ask"
      style={`left:${askBookGeometry.x}px;top:${askBookGeometry.y}px;width:${askBookGeometry.width}px`}
    ></div>
    <div
      class="book-volume-bar ask"
      style={`left:${askBookGeometry.x}px;top:${askBookGeometry.y}px;width:${askBookGeometry.barWidth}px`}
    ></div>
    <div
      class="book-tag ask"
      title={bookTitle('卖', bestAsk.price, bestAsk.volume, bestAsk.order_count)}
      style={`left:${askBookGeometry.x + 2}px;top:${askBookGeometry.y}px`}
    >
      <span>卖{formatPrice(bestAsk.price)}</span>
      <strong>{formatAmount(bestAsk.volume)}股</strong>
    </div>
  {/if}
</div>

<style>
  .chart-shell {
    position: relative;
    width: 100%;
    overflow: hidden;
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 12px;
    background: #101418;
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
    gap: 8px;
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

  .chart-stats strong.positive {
    color: #f87171;
  }

  .chart-stats strong.negative {
    color: #4ade80;
  }

  .chart-stats em {
    color: #7dd3fc;
    font-style: normal;
  }

  .volume-average-legend {
    position: absolute;
    z-index: 3;
    bottom: 28px;
    left: 10px;
    display: flex;
    gap: 5px;
    align-items: center;
    padding: 3px 6px;
    border-radius: 6px;
    color: #7dd3fc;
    background: rgba(10, 15, 20, 0.62);
    font-size: 10px;
    line-height: 1.2;
    pointer-events: auto;
  }

  .volume-average-legend i {
    display: inline-block;
    width: 18px;
    border-top: 2px dotted #38bdf8;
  }

  .book-price-line {
    position: absolute;
    z-index: 3;
    height: 1px;
    opacity: 0.24;
    pointer-events: none;
    transform: translateY(-0.5px);
  }

  .book-price-line.bid {
    background: linear-gradient(90deg, rgba(248, 113, 113, 0.95), rgba(248, 113, 113, 0.18));
  }

  .book-price-line.ask {
    background: linear-gradient(90deg, rgba(74, 222, 128, 0.95), rgba(74, 222, 128, 0.18));
  }

  .book-volume-bar {
    position: absolute;
    z-index: 4;
    height: 5px;
    border-radius: 99px;
    pointer-events: none;
  }

  .book-volume-bar.bid {
    background: linear-gradient(90deg, rgba(248, 113, 113, 0.96), rgba(248, 113, 113, 0.5));
    box-shadow: 0 0 8px rgba(248, 113, 113, 0.24);
    transform: translateY(2px);
  }

  .book-volume-bar.ask {
    background: linear-gradient(90deg, rgba(74, 222, 128, 0.96), rgba(74, 222, 128, 0.5));
    box-shadow: 0 0 8px rgba(74, 222, 128, 0.24);
    transform: translateY(-5px);
  }

  .book-tag {
    position: absolute;
    z-index: 5;
    display: inline-flex;
    gap: 6px;
    align-items: center;
    box-sizing: border-box;
    width: max-content;
    max-width: 150px;
    height: 17px;
    padding: 2px 4px;
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 5px;
    color: #dce8f0;
    background: rgba(6, 11, 17, 0.82);
    font-size: 9px;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    white-space: nowrap;
  }

  .book-tag.bid {
    border-color: rgba(248, 113, 113, 0.28);
    transform: translateY(4px);
  }

  .book-tag.ask {
    border-color: rgba(74, 222, 128, 0.28);
    transform: translateY(calc(-100% - 4px));
  }

  .book-tag span,
  .book-tag strong {
    overflow: hidden;
    font-weight: 650;
    text-overflow: ellipsis;
  }

  .book-tag.bid span,
  .book-tag.bid strong {
    color: #fca5a5;
  }

  .book-tag.ask span,
  .book-tag.ask strong {
    color: #86efac;
  }

</style>
