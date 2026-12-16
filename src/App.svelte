<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import CandleChart from './lib/components/CandleChart.svelte';
  import PriceActionHelp from './lib/components/PriceActionHelp.svelte';
  import SectorFlowLines from './lib/components/SectorFlowLines.svelte';
  import {
    beginOauth,
    clearAuth,
    getAuthStatus,
    loadSectorFlowDetail as fetchSectorFlowDetail,
    loadSectorFlows as fetchSectorFlows,
    loadSectorFlowSeries as fetchSectorFlowSeries,
    loadIntradayCandles,
    loadOrderBook as fetchOrderBook,
    loadSymbolAnalysis,
    normalizeSecuritySymbol,
    onRealtimeEvent,
    realtimeStatus,
    setManualToken,
    startRealtime,
    stopRealtime
  } from './lib/api';
  import { buildDailyOverlays, buildMinuteOverlays, buildMonthlyOverlays, type ChartOverlayBundle } from './lib/chartAnalysis';
  import { createDemoAnalysis, createDemoIntradayCandles, createDemoSectorDetail, createDemoSectorFlows, createDemoSectorFlowSeries } from './lib/demo';
  import { formatAmount, formatDateNumber, formatFactorValue, formatPercent, formatPrice, formatTime, signedClass } from './lib/format';
  import type { AnalysisPayload, AuthStatus, Candle, IntradayPeriod, OrderBookLevel, OrderBookSnapshot, OrderflowSnapshot, QuantFactor, RealtimeEvent, SectorDimension, SectorFlowDetail, SectorFlowItem, SectorFlowResponse, SectorFlowSeriesResponse } from './lib/types';

  const intradayPeriodConfigs: Record<IntradayPeriod, { label: string; ktype: number; durationMs: number; visibleBars: number }> = {
    '1m': { label: '1 分钟', ktype: 1, durationMs: 60_000, visibleBars: 180 },
    '5m': { label: '5 分钟', ktype: 6, durationMs: 5 * 60_000, visibleBars: 96 },
    '15m': { label: '15 分钟', ktype: 7, durationMs: 15 * 60_000, visibleBars: 64 }
  };
  const intradayPeriodOrder: IntradayPeriod[] = ['1m', '5m', '15m'];

  function emptyIntradayCandles(): Record<IntradayPeriod, Candle[]> {
    return { '1m': [], '5m': [], '15m': [] };
  }

  let symbol = '588170';
  let normalizedSymbol = 'SH.588170';
  let auth: AuthStatus | null = null;
  let analysis: AnalysisPayload | null = null;
  let loading = false;
  let authorizing = false;
  let realtimeRunning = false;
  let errorMessage = '';
  let noticeMessage = '';
  let manualToken = '';
  let showManualToken = false;
  let events: RealtimeEvent[] = [];
  let liveOrderflow: OrderflowSnapshot | null = null;
  let liveOrderBook: OrderBookSnapshot | null = null;
  let orderBookError = '';
  let unlistenRealtime: (() => void) | undefined;
  let demoMode = false;
  let sectorDimension: SectorDimension = 'industry';
  let sectorData: SectorFlowResponse | null = null;
  let sectorSeries: SectorFlowSeriesResponse | null = null;
  let sectorDetail: SectorFlowDetail | null = null;
  let selectedSectorCode = '';
  let sectorSearch = '';
  let sectorLoading = false;
  let sectorDetailLoading = false;
  let sectorError = '';
  let sectorListRequest = 0;
  let sectorDetailRequest = 0;
  let sectorSeriesRequest = 0;
  let sectorSeriesError = '';
  let sectorSortAscending = false;
  let filteredSectors: SectorFlowItem[] = [];
  let visibleSectors: SectorFlowItem[] = [];
  let selectedSector: SectorFlowItem | null = null;
  let sectorPositiveCount = 0;
  let sectorNegativeCount = 0;
  let sectorNetTotal = 0;
  let strongestSector: SectorFlowItem | null = null;
  let weakestSector: SectorFlowItem | null = null;
  let sectorAutoTimer: number | undefined;
  let selectedIntradayPeriod: IntradayPeriod = '5m';
  let intradayCandles: Record<IntradayPeriod, Candle[]> = emptyIntradayCandles();
  let activeIntradayCandles: Candle[] = [];
  let intradayLoading = false;
  let intradayLoadError = '';
  let intradayCountdown = '--';
  let intradayRequest = 0;
  let intradayAttempts: Partial<Record<IntradayPeriod, number>> = {};
  let intradayLoaded: Partial<Record<IntradayPeriod, boolean>> = {};
  let lastAutoRefreshEnd = 0;
  let nextAutoRefreshAt = 0;
  let nowMs = Date.now();
  let clockTimer: number | undefined;
  let overlayToggles: Record<string, boolean> = {
    '5m:vwap': false,
    '5m:ma': false,
    '5m:range': false,
    '5m:triangle': true,
    '5m:channel': true,
    '5m:fibonacci': true,
    '5m:pa': true,
    '5m:session-open': true,
    '5m:prev-close': true,
    'd:ma': false,
    'd:bollinger': false,
    'd:donchian': false,
    'd:triangle': true,
    'd:channel': true,
    'd:fibonacci': true,
    'd:pa': true,
    'm:ma': false,
    'm:support': false,
    'm:triangle': true,
    'm:channel': true,
    'm:fibonacci': true,
    'm:pa': true
  };
  let minuteChartOverlays: ChartOverlayBundle = { lines: [], markers: [] };
  let dailyChartOverlays: ChartOverlayBundle = { lines: [], markers: [] };
  let monthlyChartOverlays: ChartOverlayBundle = { lines: [], markers: [] };

  onMount(async () => {
    await refreshAuth();
    realtimeRunning = Boolean(await realtimeStatus().catch(() => null));
    unlistenRealtime = await onRealtimeEvent(handleRealtimeEvent);
    demoMode = new URLSearchParams(window.location.search).has('demo');
    if (demoMode) {
      loadDemo();
    } else {
      void loadSectorFlows();
      void loadSectorFlowSeriesData();
    }
    sectorAutoTimer = window.setInterval(() => {
      if (!demoMode && !sectorLoading && !document.hidden) {
        void loadSectorFlows();
        void loadSectorFlowSeriesData();
      }
    }, 60_000);
    clockTimer = window.setInterval(() => {
      nowMs = Date.now();
      maybeAutoRefreshIntraday();
    }, 1_000);
  });

  onDestroy(() => {
    unlistenRealtime?.();
    if (sectorAutoTimer !== undefined) window.clearInterval(sectorAutoTimer);
    if (clockTimer !== undefined) window.clearInterval(clockTimer);
  });

  async function refreshAuth() {
    auth = await getAuthStatus().catch(() => null);
  }

  async function normalizeInput() {
    if (!symbol.trim()) return;
    normalizedSymbol = await normalizeSecuritySymbol(symbol).catch(() => symbol.trim().toUpperCase());
  }

  async function authorize() {
    authorizing = true;
    errorMessage = '';
    noticeMessage = '浏览器已打开富途授权页，请完成授权；页面会自动返回。';
    try {
      auth = await beginOauth();
      noticeMessage = '授权成功，可以加载行情。';
    } catch (error) {
      errorMessage = String(error);
      noticeMessage = '';
    } finally {
      authorizing = false;
    }
  }

  async function useManualToken() {
    if (!manualToken.trim()) return;
    errorMessage = '';
    try {
      auth = await setManualToken(manualToken);
      manualToken = '';
      showManualToken = false;
      noticeMessage = '手动 Token 已生效。';
    } catch (error) {
      errorMessage = String(error);
    }
  }

  async function logout() {
    auth = await clearAuth().catch(() => null);
    realtimeRunning = false;
    noticeMessage = '已清除本地授权。';
  }

  async function loadAnalysis() {
    loading = true;
    errorMessage = '';
    noticeMessage = '';
    await normalizeInput();
    try {
      analysis = await loadSymbolAnalysis(symbol);
      normalizedSymbol = analysis.symbol;
      selectedIntradayPeriod = '5m';
      intradayCandles = { ...emptyIntradayCandles(), '5m': analysis.minute_candles };
      intradayAttempts = {};
      intradayLoaded = { '5m': true };
      lastAutoRefreshEnd = 0;
      nextAutoRefreshAt = 0;
      intradayLoadError = '';
      void refreshOrderBookSnapshot();
      void ensureRealtimeAutoStart();
    } catch (error) {
      errorMessage = String(error);
    } finally {
      loading = false;
    }
  }

  function loadDemo() {
    demoMode = true;
    analysis = createDemoAnalysis();
    normalizedSymbol = analysis.symbol;
    selectedIntradayPeriod = '5m';
    intradayCandles = {
      '1m': createDemoIntradayCandles('1m'),
      '5m': analysis.minute_candles,
      '15m': createDemoIntradayCandles('15m')
    };
    intradayAttempts = {};
    intradayLoaded = { '1m': true, '5m': true, '15m': true };
    intradayLoadError = '';
    liveOrderBook = createDemoOrderBook(analysis.minute_candles.at(-1)?.close ?? 1);
    orderBookError = '';
    noticeMessage = '当前展示的是本地演示数据，用于验证界面。';
    errorMessage = '';
    void loadSectorFlows(true);
    void loadSectorFlowSeriesData();
  }

  async function loadSectorFlows(force = false) {
    const request = ++sectorListRequest;
    sectorLoading = true;
    sectorError = '';
    try {
      const response = demoMode
        ? createDemoSectorFlows(sectorDimension)
        : await fetchSectorFlows(sectorDimension, force);
      if (request !== sectorListRequest) return;
      sectorData = response;
      const current = response.sectors.find((item) => item.code === selectedSectorCode);
      const nextCode = current?.code ?? response.sectors[0]?.code ?? '';
      selectedSectorCode = nextCode;
      if (nextCode) {
        await selectSector(nextCode, force);
      } else {
        sectorDetail = null;
      }
    } catch (error) {
      if (request === sectorListRequest) {
        sectorError = String(error);
      }
    } finally {
      if (request === sectorListRequest) {
        sectorLoading = false;
      }
    }
  }

  async function loadSectorFlowSeriesData() {
    const dimension = sectorDimension;
    const request = ++sectorSeriesRequest;
    try {
      const response = demoMode
        ? createDemoSectorFlowSeries(dimension)
        : await fetchSectorFlowSeries(dimension);
      if (request !== sectorSeriesRequest || dimension !== sectorDimension) return;
      sectorSeries = response;
      sectorSeriesError = '';
    } catch (error) {
      if (request === sectorSeriesRequest && dimension === sectorDimension) {
        sectorSeriesError = String(error);
      }
    }
  }

  async function selectSector(code: string, force = false) {
    if (!code) return;
    selectedSectorCode = code;
    const request = ++sectorDetailRequest;
    sectorDetailLoading = true;
    try {
      const detail = demoMode
        ? createDemoSectorDetail(code)
        : await fetchSectorFlowDetail(code, force);
      if (request === sectorDetailRequest) {
        sectorDetail = detail;
      }
    } catch (error) {
      if (request === sectorDetailRequest) {
        sectorError = String(error);
      }
    } finally {
      if (request === sectorDetailRequest) {
        sectorDetailLoading = false;
      }
    }
  }

  function switchSectorDimension(dimension: SectorDimension) {
    if (dimension === sectorDimension) return;
    sectorDimension = dimension;
    selectedSectorCode = '';
    sectorData = null;
    sectorSeries = null;
    sectorSeriesError = '';
    sectorDetail = null;
    sectorDetailRequest += 1;
    sectorDetailLoading = false;
    void loadSectorFlows();
    void loadSectorFlowSeriesData();
  }

  $: filteredSectors = (sectorData?.sectors ?? []).filter((item) => {
    const query = sectorSearch.trim().toLowerCase();
    if (!query) return true;
    return [item.name, item.code, item.leader_name ?? '', item.leader_symbol ?? '']
      .join(' ')
      .toLowerCase()
      .includes(query);
  });
  $: visibleSectors = filteredSectors.slice().sort((left, right) =>
    sectorSortAscending ? left.net_inflow - right.net_inflow : right.net_inflow - left.net_inflow
  );
  $: selectedSector = sectorData?.sectors.find((item) => item.code === selectedSectorCode) ?? null;
  $: sectorPositiveCount = (sectorData?.sectors ?? []).filter((item) => item.net_inflow > 0).length;
  $: sectorNegativeCount = (sectorData?.sectors ?? []).filter((item) => item.net_inflow < 0).length;
  $: sectorNetTotal = (sectorData?.sectors ?? []).reduce((sum, item) => sum + item.net_inflow, 0);
  $: strongestSector = (sectorData?.sectors ?? []).reduce<SectorFlowItem | null>(
    (best, item) => (!best || item.net_inflow > best.net_inflow ? item : best),
    null
  );
  $: weakestSector = (sectorData?.sectors ?? []).reduce<SectorFlowItem | null>(
    (worst, item) => (!worst || item.net_inflow < worst.net_inflow ? item : worst),
    null
  );
  $: activeIntradayCandles = intradayCandles[selectedIntradayPeriod] ?? [];
  $: minuteChartOverlays = buildMinuteOverlays(activeIntradayCandles, overlayToggles);
  $: intradayCountdown = formatIntradayCountdown(activeIntradayCandles, selectedIntradayPeriod, nowMs);
  $: activeSessionStats = sessionOpenStats(activeIntradayCandles);
  $: dailyChartOverlays = analysis
    ? buildDailyOverlays(completedDailyCandles(analysis), overlayToggles)
    : { lines: [], markers: [] };
  $: monthlyChartOverlays = analysis
    ? buildMonthlyOverlays(
        analysis.monthly_candles,
        overlayToggles,
        analysis.monthly.support,
        analysis.monthly.resistance
      )
    : { lines: [], markers: [] };

  async function refreshOrderBookSnapshot() {
    if (demoMode || !analysis) return;
    try {
      liveOrderBook = await fetchOrderBook(normalizedSymbol);
      orderBookError = '';
    } catch (error) {
      orderBookError = `盘口快照获取失败：${String(error)}`;
    }
  }

  async function ensureRealtimeAutoStart() {
    if (demoMode || !analysis || !auth?.authenticated) return;
    try {
      const running = await realtimeStatus().catch(() => null);
      if (running === normalizedSymbol) {
        realtimeRunning = true;
        return;
      }
      await startRealtime(normalizedSymbol);
      realtimeRunning = true;
    } catch (error) {
      realtimeRunning = false;
      noticeMessage = `实时自动刷新启动失败，可手动重试：${String(error)}`;
    }
  }

  function selectIntradayPeriod(period: IntradayPeriod) {
    selectedIntradayPeriod = period;
    nextAutoRefreshAt = 0;
    if (!intradayLoaded[period]) {
      void refreshIntradayCandles(period);
    }
  }

  async function refreshIntradayCandles(period: IntradayPeriod = selectedIntradayPeriod, silent = false) {
    if (demoMode || !analysis) return;
    const config = intradayPeriodConfigs[period];
    intradayAttempts = { ...intradayAttempts, [period]: Date.now() };
    const request = ++intradayRequest;
    intradayLoading = true;
    if (!silent) intradayLoadError = '';
    try {
      const candles = await loadIntradayCandles(normalizedSymbol, config.ktype, 370);
      if (request !== intradayRequest) return;
      intradayCandles = { ...intradayCandles, [period]: candles.slice(-370) };
      if (period === '5m') {
        analysis = { ...analysis, minute_candles: candles.slice(-370) };
      }
      intradayLoaded = { ...intradayLoaded, [period]: true };
      intradayLoadError = '';
    } catch (error) {
      if (request === intradayRequest) {
        intradayLoadError = `${config.label} K 线刷新失败：${String(error)}`;
      }
    } finally {
      if (request === intradayRequest) {
        intradayLoading = false;
      }
    }
  }

  function maybeAutoRefreshIntraday() {
    if (!analysis || demoMode || intradayLoading) return;
    const latest = activeIntradayCandles.at(-1);
    if (!latest) return;
    const end = latest.time_key + intradayPeriodConfigs[selectedIntradayPeriod].durationMs;
    if (nowMs <= end + 800) return;
    if (lastAutoRefreshEnd !== end) {
      lastAutoRefreshEnd = end;
      nextAutoRefreshAt = nextIntradayCandleStart(end, selectedIntradayPeriod, normalizedSymbol);
      void refreshIntradayCandles(selectedIntradayPeriod, true);
      return;
    }
    if (!nextAutoRefreshAt) {
      nextAutoRefreshAt = nextIntradayCandleStart(end, selectedIntradayPeriod, normalizedSymbol);
    }
    if (nextAutoRefreshAt && nowMs >= nextAutoRefreshAt) {
      nextAutoRefreshAt = nextIntradayCandleStart(nowMs, selectedIntradayPeriod, normalizedSymbol);
      void refreshIntradayCandles(selectedIntradayPeriod, true);
    }
  }

  function sessionOpenStats(items: Candle[]): { close: number; open: number; pct: number } | null {
    const latest = items.at(-1);
    if (!latest) return null;
    const dateKey = candleDateKey(latest);
    const first = items.find((item) => candleDateKey(item) === dateKey);
    if (!first || !(first.open > 0)) return null;
    return {
      close: latest.close,
      open: first.open,
      pct: ((latest.close - first.open) / first.open) * 100
    };
  }

  function candleDateKey(candle: Candle): number {
    if (candle.date > 0) return candle.date;
    const date = new Date(candle.time_key + 8 * 3600 * 1000);
    return Number(
      `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`
    );
  }

  function formatIntradayCountdown(items: Candle[], period: IntradayPeriod, now: number): string {
    const latest = items.at(-1);
    if (!latest) return '等待数据';
    const end = latest.time_key + intradayPeriodConfigs[period].durationMs;
    const remaining = end - now;
    if (remaining <= 0) {
      let next = nextIntradayCandleStart(end, period, normalizedSymbol);
      if (next <= now) {
        next = nextIntradayCandleStart(now, period, normalizedSymbol);
      }
      if (next > now && next - now <= 6 * 3600 * 1000) {
        return `休市 ${formatChinaClock(next)} 刷新`;
      }
      return '已收盘 / 等待新 K 线';
    }
    const totalSeconds = Math.max(0, Math.ceil(remaining / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `剩余 ${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  function formatChinaClock(timeMs: number): string {
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
  }

  function nextIntradayCandleStart(afterMs: number, period: IntradayPeriod, securitySymbol: string): number {
    const durationMs = intradayPeriodConfigs[period].durationMs;
    const durationMinutes = Math.max(1, Math.round(durationMs / 60_000));
    if (!/^(SH|SZ|BJ)\./.test(securitySymbol)) {
      return afterMs + durationMs;
    }

    const shifted = new Date(afterMs + 8 * 3600 * 1000);
    const chinaDateUtcMidnight = Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate()
    );
    const sessions: Array<[number, number]> = [
      [9 * 60 + 30, 11 * 60 + 30],
      [13 * 60, 15 * 60]
    ];
    for (let dayOffset = 0; dayOffset < 10; dayOffset += 1) {
      const utcDateMidnight = chinaDateUtcMidnight + dayOffset * 24 * 3600 * 1000;
      const chinaWeekday = new Date(utcDateMidnight).getUTCDay();
      if (chinaWeekday === 0 || chinaWeekday === 6) continue;
      const chinaMidnightMs = utcDateMidnight - 8 * 3600 * 1000;
      for (const [sessionStart, sessionEnd] of sessions) {
        for (let minute = sessionStart; minute < sessionEnd; minute += durationMinutes) {
          const candidate = chinaMidnightMs + minute * 60_000;
          if (candidate > afterMs + 1_000) return candidate;
        }
      }
    }
    return afterMs + durationMs;
  }

  async function toggleRealtime() {
    errorMessage = '';
    try {
      if (realtimeRunning) {
        await stopRealtime();
        realtimeRunning = false;
      } else {
        await normalizeInput();
        await startRealtime(symbol);
        realtimeRunning = true;
      }
    } catch (error) {
      errorMessage = String(error);
    }
  }

  function handleRealtimeEvent(event: RealtimeEvent) {
    events = [event, ...events].slice(0, 10);
    if (event.orderflow) {
      liveOrderflow = event.orderflow;
    }
    if (event.kind === 'kline' && analysis) {
      updateMinuteCandles(event.payload);
    }
    if (event.kind === 'orderbook') {
      liveOrderBook = parseOrderBookPayload(event.payload) ?? liveOrderBook;
      if (liveOrderBook) orderBookError = '';
    }
    if (event.kind === 'intraday' && event.intraday && analysis) {
      const next = { ...analysis, intraday: event.intraday };
      analysis = { ...next, ...combineOverallScores(next) };
    }
    if (event.kind === 'status' && event.message.includes('已停止')) {
      realtimeRunning = false;
    }
  }

  function parseOrderBookPayload(payload: unknown): OrderBookSnapshot | null {
    const data = (payload as { data?: { data_time_ms?: number; ask_list?: unknown[]; bid_list?: unknown[] } } | null)?.data;
    if (!data) return null;
    const parseLevel = (raw: unknown): OrderBookLevel | null => {
      const item = raw as Record<string, number>;
      const price = item.price ?? 0;
      const volume = item.volume ?? 0;
      if (!(price > 0) || !(volume >= 0)) return null;
      return {
        price,
        volume,
        order_count: typeof item.order_count === 'number' && Number.isFinite(item.order_count) && item.order_count > 0 ? item.order_count : null
      };
    };
    const asks = (data.ask_list ?? []).map(parseLevel).filter((item): item is OrderBookLevel => Boolean(item));
    const bids = (data.bid_list ?? []).map(parseLevel).filter((item): item is OrderBookLevel => Boolean(item));
    if (!asks.length && !bids.length) return null;
    return {
      time_ms: data.data_time_ms ?? Date.now(),
      bids,
      asks
    };
  }

  function createDemoOrderBook(price: number): OrderBookSnapshot {
    const tick = Math.max(0.001, price * 0.001);
    const makeLevels = (direction: 1 | -1): OrderBookLevel[] => Array.from({ length: 8 }, (_, index) => ({
      price: price + direction * tick * (index + 1),
      volume: 12_000 + ((index * 37 + 11) % 9) * 8_000 + (direction > 0 ? 18_000 : 0),
      order_count: 2 + ((index * 5 + 3) % 12)
    }));
    return {
      time_ms: Date.now(),
      bids: makeLevels(-1),
      asks: makeLevels(1)
    };
  }

  function updateMinuteCandles(payload: unknown) {
    if (!analysis) return;
    const data = (payload as { data?: { period?: string; kl_list?: unknown[]; kline_list?: unknown[] } } | null)?.data;
    const list = data?.kl_list ?? data?.kline_list;
    if (!Array.isArray(list) || list.length === 0) return;
    const period: IntradayPeriod = data?.period === '1m' ? '1m' : data?.period === '15m' ? '15m' : '5m';
    const next = [...(intradayCandles[period] ?? [])];
    for (const raw of list) {
      const item = raw as Record<string, number>;
      const candle: Candle = {
        time_key: item.time_ms ?? item.time_key ?? 0,
        date: 0,
        open: item.open_price ?? item.open ?? 0,
        high: item.high_price ?? item.high ?? 0,
        low: item.low_price ?? item.low ?? 0,
        close: item.close_price ?? item.close ?? 0,
        volume: item.volume ?? 0,
        turnover: item.turnover ?? 0,
        last_close: null,
        change_rate: null,
        name: null
      };
      if (!candle.time_key || !candle.close) continue;
      const index = next.findIndex((x) => x.time_key === candle.time_key);
      if (index >= 0) next[index] = candle;
      else next.push(candle);
    }
    next.sort((a, b) => a.time_key - b.time_key);
    const trimmed = next.slice(-370);
    intradayCandles = { ...intradayCandles, [period]: trimmed };
    if (period === '5m') {
      analysis = { ...analysis, minute_candles: trimmed };
    }
  }

  function toggleOverlay(key: string) {
    overlayToggles = { ...overlayToggles, [key]: !overlayToggles[key] };
  }

  function scoreClass(score: number): string {
    if (score >= 20) return 'positive';
    if (score <= -20) return 'negative';
    return 'neutral';
  }

  function barWidth(buy: number | null, sell: number | null, isBuy: boolean): number {
    const buyValue = buy ?? 0;
    const sellValue = sell ?? 0;
    const total = Math.max(buyValue, sellValue, 1);
    return Math.round(((isBuy ? buyValue : sellValue) / total) * 100);
  }

  function sortedQuantFactors(payload: AnalysisPayload): QuantFactor[] {
    return [...payload.quant.factors].sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
  }

  function completedDailyCandles(payload: AnalysisPayload): Candle[] {
    const asOf = payload.quant.as_of;
    if (!asOf) return payload.daily_candles;
    return payload.daily_candles.filter((item) => item.date <= asOf);
  }

  function combineOverallScores(payload: AnalysisPayload): Pick<AnalysisPayload, 'overall_score' | 'overall_state' | 'summary'> {
    const score = Math.round((payload.monthly.score * 0.2 + payload.quant.direction_score * 0.3 + payload.intraday.score * 0.3 + payload.capital.score * 0.2) * 100) / 100;
    const state = score >= 30
      ? '多周期共振偏多'
      : score >= 12
        ? '谨慎偏多'
        : score <= -30
          ? '多周期共振偏空'
          : score <= -12
            ? '谨慎偏空'
            : '震荡 / 分歧';
    return {
      overall_score: score,
      overall_state: state,
      summary: [
        `月线结构贡献 ${(payload.monthly.score * 0.2).toFixed(1)} 分`,
        `日线量化贡献 ${(payload.quant.direction_score * 0.3).toFixed(1)} 分`,
        `分钟趋势贡献 ${(payload.intraday.score * 0.3).toFixed(1)} 分`,
        `资金确认贡献 ${(payload.capital.score * 0.2).toFixed(1)} 分`
      ]
    };
  }

  function directionClass(direction: string): string {
    if (direction === 'bullish' || direction === 'positive') return 'positive';
    if (direction === 'bearish' || direction === 'negative') return 'negative';
    return 'neutral';
  }

  function directionText(direction: string): string {
    if (direction === 'bullish' || direction === 'positive') return '偏多';
    if (direction === 'bearish' || direction === 'negative') return '偏空';
    return '中性';
  }
</script>

<main>
  <header class="topbar">
    <div>
      <div class="eyebrow">Price Action / Order Flow</div>
      <h1>HnStockView</h1>
    </div>
    <div class="auth-cluster">
      <span class:online={auth?.authenticated} class="auth-dot"></span>
      <span>{auth?.message ?? '读取授权状态失败'}</span>
      {#if auth?.authenticated}
        <button class="ghost" on:click={logout}>清除授权</button>
      {:else}
        <button class="primary" disabled={authorizing} on:click={authorize}>
          {authorizing ? '等待浏览器授权…' : '授权富途账号'}
        </button>
      {/if}
      <button class="ghost" on:click={() => (showManualToken = !showManualToken)}>手动 Token</button>
    </div>
  </header>

  {#if showManualToken && !auth?.authenticated}
    <section class="manual-token">
      <input bind:value={manualToken} placeholder="粘贴 access_token；仅保存在内存，不写入文件" type="password" />
      <button on:click={useManualToken}>使用 Token</button>
    </section>
  {/if}

  <section class="control-panel">
    <div class="symbol-box">
      <label for="symbol">标的代码</label>
      <div class="symbol-input-row">
        <input
          id="symbol"
          bind:value={symbol}
          on:blur={normalizeInput}
          placeholder="588170 或 SH.588170"
          spellcheck="false"
        />
        <div class="normalized">{normalizedSymbol}</div>
      </div>
      <div class="hint">参考标的：科创半导体华夏 ETF</div>
    </div>
    <div class="actions">
      <button class="primary large" disabled={loading} on:click={loadAnalysis}>
        {loading ? '加载分析中…' : '加载并分析'}
      </button>
      <button class="large" on:click={loadDemo}>演示数据</button>
      <button class="large realtime" class:stop={realtimeRunning} on:click={toggleRealtime}>
        {realtimeRunning ? '停止实时' : '启动实时'}
      </button>
    </div>
  </section>

  {#if errorMessage}
    <div class="message error">{errorMessage}</div>
  {/if}
  {#if noticeMessage}
    <div class="message notice">{noticeMessage}</div>
  {/if}

  {#if analysis}
    <section class="overall-panel">
      <div>
        <div class="eyebrow">综合判断</div>
        <h2>{analysis.display_name ?? analysis.symbol}</h2>
        <div class="subdued">{analysis.symbol} · {formatTime(analysis.generated_at)} 更新</div>
      </div>
      <div class="overall-score {scoreClass(analysis.overall_score)}">
        <div class="score-number">{analysis.overall_score.toFixed(1)}</div>
        <div class="score-label">{analysis.overall_state}</div>
      </div>
      <div class="summary-list">
        {#each analysis.summary as line}
          <div>{line}</div>
        {/each}
      </div>
    </section>

    <div class="dashboard-grid timeframe-grid">
      <section class="panel chart-panel wide">
        <div class="panel-header">
          <div>
            <div class="eyebrow">Intraday Price Action</div>
            <h3>{intradayPeriodConfigs[selectedIntradayPeriod].label}局部趋势</h3>
          </div>
          <div class="intraday-header-tools">
            <div class="period-switch" aria-label="分钟周期切换">
              {#each intradayPeriodOrder as period}
                <button type="button" class:active={selectedIntradayPeriod === period} on:click={() => selectIntradayPeriod(period)}>
                  {period}
                </button>
              {/each}
            </div>
            <button type="button" class="mini-action" disabled={intradayLoading || demoMode} on:click={() => { void refreshIntradayCandles(); void refreshOrderBookSnapshot(); }}>
              {intradayLoading ? '刷新中…' : '刷新'}
            </button>
            <div class="pill {scoreClass(analysis.intraday.score)}">{analysis.intraday.state} · {analysis.intraday.score}</div>
          </div>
        </div>
        <CandleChart
          candles={activeIntradayCandles}
          height={350}
          intraday={true}
          overlays={minuteChartOverlays.lines}
          markers={minuteChartOverlays.markers}
          visibleBars={intradayPeriodConfigs[selectedIntradayPeriod].visibleBars}
          resetKey={`${analysis.symbol}-${selectedIntradayPeriod}`}
          statusText={intradayCountdown}
          orderBook={liveOrderBook}
          multiDayVolume={true}
          showSessionOpenLine={overlayToggles['5m:session-open'] ?? false}
          showPreviousCloseLine={overlayToggles['5m:prev-close'] ?? false}
        />
        {#if orderBookError}
          <div class="inline-warning">{orderBookError}</div>
        {:else if !liveOrderBook}
          <div class="book-inline-status">等待买一 / 卖一盘口数据；获取成功后会直接叠加到 K 线右侧。</div>
        {/if}
        {#if intradayLoadError}
          <div class="inline-warning">{intradayLoadError}</div>
        {/if}
      </section>

      <aside class="panel analysis-panel">
        <div class="panel-header compact">
          <h3>分钟价格行为</h3>
          <span class="confidence">置信度 {analysis.intraday.confidence}</span>
        </div>
        <div class="metric-grid">
          <div><span>结构</span><strong>{analysis.intraday.structure}</strong></div>
          <div>
            <span>收盘 / 较开盘</span>
            <strong>
              {formatPrice(activeSessionStats?.close ?? analysis.intraday.close)}
              {#if activeSessionStats}
                <em class={signedClass(activeSessionStats.pct)}> / {activeSessionStats.pct >= 0 ? '+' : ''}{activeSessionStats.pct.toFixed(2)}%</em>
              {/if}
            </strong>
          </div>
          <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:vwap']} on:click={() => toggleOverlay('5m:vwap')}>
            <span>VWAP · 点击画线</span><strong>{formatPrice(analysis.intraday.vwap)}</strong>
          </button>
          <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:vwap']} on:click={() => toggleOverlay('5m:vwap')}>
            <span>偏离 VWAP · 点击画线</span><strong class={signedClass(analysis.intraday.vwap_distance_pct)}>{formatPercent(analysis.intraday.vwap_distance_pct)}</strong>
          </button>
          <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:ma']} on:click={() => toggleOverlay('5m:ma')}>
            <span>MA9 / MA21 · 点击画线</span><strong>{formatPrice(analysis.intraday.ma_fast)} / {formatPrice(analysis.intraday.ma_slow)}</strong>
          </button>
          <div><span>量能比</span><strong>{analysis.intraday.volume_ratio?.toFixed(2) ?? '--'}x</strong></div>
          <div><span>RSI14</span><strong>{analysis.intraday.rsi14?.toFixed(1) ?? '--'}</strong></div>
          <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:range']} on:click={() => toggleOverlay('5m:range')}>
            <span>20根高低点 · 点击画线</span><strong>{analysis.intraday.breakout ? '突破' : analysis.intraday.breakdown ? '跌破' : '无'}</strong>
          </button>
        </div>
        <div class="overlay-control-row">
          <span>自动标记</span>
          <button type="button" class:active={overlayToggles['5m:triangle']} on:click={() => toggleOverlay('5m:triangle')}>三角</button>
          <button type="button" class:active={overlayToggles['5m:channel']} on:click={() => toggleOverlay('5m:channel')}>通道</button>
          <button type="button" class:active={overlayToggles['5m:fibonacci']} on:click={() => toggleOverlay('5m:fibonacci')}>斐波那契</button>
          <button type="button" class:active={overlayToggles['5m:pa']} on:click={() => toggleOverlay('5m:pa')}>PA标注</button>
          <PriceActionHelp />
        </div>
        <div class="overlay-control-row">
          <span>参考线</span>
          <button type="button" class:active={overlayToggles['5m:session-open']} on:click={() => toggleOverlay('5m:session-open')}>开盘价</button>
          <button type="button" class:active={overlayToggles['5m:prev-close']} on:click={() => toggleOverlay('5m:prev-close')}>昨收价</button>
        </div>
        <h4>证据</h4>
        <ul>{#each analysis.intraday.evidence as item}<li>{item}</li>{/each}</ul>
        {#if analysis.intraday.risks.length}
          <h4>风险</h4>
          <ul class="risk">{#each analysis.intraday.risks as item}<li>{item}</li>{/each}</ul>
        {/if}
      </aside>
    </div>

    <section class="quant-grid">
      <div class="panel quant-chart-panel">
        <div class="panel-header">
          <div>
            <div class="eyebrow">Daily Quant</div>
            <h3>日线技术 / 量化分析</h3>
          </div>
          <div class="pill {scoreClass(analysis.quant.direction_score)}">
            {analysis.quant.regime} · 方向 {analysis.quant.direction_score}
          </div>
        </div>
        {#if analysis.quant.available && completedDailyCandles(analysis).length}
          <CandleChart
            candles={completedDailyCandles(analysis)}
            height={310}
            intraday={false}
            overlays={dailyChartOverlays.lines}
            markers={dailyChartOverlays.markers}
          />
        {:else}
          <div class="empty-state quant-empty">完整日线样本不足，量化面板暂不可用。</div>
        {/if}
        <div class="quant-note-grid">
          <div>
            <h4>量化证据</h4>
            <ul>{#each analysis.quant.evidence.slice(0, 5) as item}<li>{item}</li>{/each}</ul>
          </div>
          <div>
            <h4>风险与限制</h4>
            <ul class="risk">
              {#each [...analysis.quant.risks, ...analysis.quant.limitations].slice(0, 6) as item}<li>{item}</li>{/each}
            </ul>
          </div>
        </div>
      </div>

      <aside class="panel quant-side-panel">
        <div class="panel-header compact">
          <h3>因子与事件</h3>
          <span class="confidence">截至 {formatDateNumber(analysis.quant.as_of)}</span>
        </div>
        <div class="quant-score-box">
          <div class="quant-score-columns">
            <div>
              <span>趋势方向分</span>
              <strong class={scoreClass(analysis.quant.direction_score)}>{analysis.quant.direction_score.toFixed(1)}</strong>
            </div>
            <div>
              <span>质量 / 机会分</span>
              <strong class={scoreClass(analysis.quant.composite_score)}>{analysis.quant.composite_score.toFixed(1)}</strong>
            </div>
          </div>
          <em>置信度 {analysis.quant.confidence} · 有效因子 {analysis.quant.valid_factor_count}/{analysis.quant.factors.length}</em>
        </div>
        <div class="metric-grid single quant-meta">
          <div><span>完整日线</span><strong>{analysis.quant.completed_bars} 根</strong></div>
          <div><span>市场状态</span><strong>{analysis.quant.regime}</strong></div>
        </div>
        <div class="overlay-control-row daily-overlay-controls">
          <span>点击画线</span>
          <button type="button" class:active={overlayToggles['d:ma']} on:click={() => toggleOverlay('d:ma')}>MA20/60</button>
          <button type="button" class:active={overlayToggles['d:bollinger']} on:click={() => toggleOverlay('d:bollinger')}>布林</button>
          <button type="button" class:active={overlayToggles['d:donchian']} on:click={() => toggleOverlay('d:donchian')}>Donchian</button>
        </div>
        <div class="overlay-control-row">
          <span>自动标记</span>
          <button type="button" class:active={overlayToggles['d:triangle']} on:click={() => toggleOverlay('d:triangle')}>三角</button>
          <button type="button" class:active={overlayToggles['d:channel']} on:click={() => toggleOverlay('d:channel')}>通道</button>
          <button type="button" class:active={overlayToggles['d:fibonacci']} on:click={() => toggleOverlay('d:fibonacci')}>斐波那契</button>
          <button type="button" class:active={overlayToggles['d:pa']} on:click={() => toggleOverlay('d:pa')}>PA标注</button>
          <PriceActionHelp />
        </div>

        <h4>最新完整日事件</h4>
        <div class="event-chips">
          {#if analysis.quant.events.length === 0}
            <span class="event-chip neutral">无新增事件</span>
          {/if}
          {#each analysis.quant.events as event}
            <span class="event-chip {directionClass(event.direction)}" title={event.description}>
              {event.label} · {event.strength.toFixed(0)}
            </span>
          {/each}
        </div>

        <h4>因子贡献</h4>
        <div class="factor-table">
          <div class="factor-row factor-head">
            <span>因子</span><span>数值</span><span>标准化/评分</span><span>贡献</span>
          </div>
          {#each sortedQuantFactors(analysis) as factor}
            <div class="factor-row">
              <span class="factor-name">{factor.label}</span>
              <span>{formatFactorValue(factor.value, factor.unit)}</span>
              <span>{factor.z_score === null ? '--' : factor.z_score.toFixed(2)}</span>
              <strong class={directionClass(factor.direction)}>{factor.impact >= 0 ? '+' : ''}{factor.impact.toFixed(1)}</strong>
              <em>{factor.interpretation}</em>
            </div>
          {/each}
        </div>
      </aside>

    </section>

    <div class="dashboard-grid timeframe-grid monthly-grid">
      <section class="panel chart-panel wide">
        <div class="panel-header">
          <div>
            <div class="eyebrow">Monthly Structure</div>
            <h3>月线历史 K 线</h3>
          </div>
          <div class="pill {scoreClass(analysis.monthly.score)}">{analysis.monthly.trend} · {analysis.monthly.score}</div>
        </div>
        <CandleChart
          candles={analysis.monthly_candles}
          height={350}
          intraday={false}
          overlays={monthlyChartOverlays.lines}
          markers={monthlyChartOverlays.markers}
        />
      </section>

      <aside class="panel analysis-panel">
        <div class="panel-header compact">
          <h3>月线涨跌分析</h3>
          <span class="confidence">置信度 {analysis.monthly.confidence}</span>
        </div>
        <div class="metric-grid">
          <div><span>样本</span><strong>{analysis.monthly.bars} 月</strong></div>
          <div><span>涨 / 跌</span><strong>{analysis.monthly.up_months} / {analysis.monthly.down_months}</strong></div>
          <div><span>累计涨跌</span><strong class={signedClass(analysis.monthly.total_return_pct)}>{formatPercent(analysis.monthly.total_return_pct)}</strong></div>
          <div><span>月均涨跌</span><strong class={signedClass(analysis.monthly.avg_monthly_return_pct)}>{formatPercent(analysis.monthly.avg_monthly_return_pct)}</strong></div>
          <div><span>最大回撤</span><strong class="negative">{formatPercent(analysis.monthly.max_drawdown_pct)}</strong></div>
          <div><span>区间位置</span><strong>{formatPercent(analysis.monthly.position_in_range_pct, 0)}</strong></div>
          <button type="button" class="metric-card clickable" class:active={overlayToggles['m:ma']} on:click={() => toggleOverlay('m:ma')}>
            <span>MA3 / MA6 · 点击画线</span><strong>{formatPrice(analysis.monthly.ma3)} / {formatPrice(analysis.monthly.ma6)}</strong>
          </button>
          <button type="button" class="metric-card clickable" class:active={overlayToggles['m:support']} on:click={() => toggleOverlay('m:support')}>
            <span>支撑 / 压力 · 点击画线</span><strong>{formatPrice(analysis.monthly.support)} / {formatPrice(analysis.monthly.resistance)}</strong>
          </button>
        </div>
        <div class="overlay-control-row">
          <span>自动标记</span>
          <button type="button" class:active={overlayToggles['m:triangle']} on:click={() => toggleOverlay('m:triangle')}>三角</button>
          <button type="button" class:active={overlayToggles['m:channel']} on:click={() => toggleOverlay('m:channel')}>通道</button>
          <button type="button" class:active={overlayToggles['m:fibonacci']} on:click={() => toggleOverlay('m:fibonacci')}>斐波那契</button>
          <button type="button" class:active={overlayToggles['m:pa']} on:click={() => toggleOverlay('m:pa')}>PA标注</button>
          <PriceActionHelp />
        </div>
        <h4>证据</h4>
        <ul>{#each analysis.monthly.evidence as item}<li>{item}</li>{/each}</ul>
        {#if analysis.monthly.risks.length}
          <h4>风险</h4>
          <ul class="risk">{#each analysis.monthly.risks as item}<li>{item}</li>{/each}</ul>
        {/if}
      </aside>

    </div>

    <section class="quant-strategy-section">
      <div class="quant-strategies">
        {#each analysis.quant.strategies as strategy}
          <article class="panel strategy-card">
            <div class="strategy-head">
              <div>
                <h4>{strategy.label}</h4>
                <p>{strategy.summary}</p>
              </div>
              <strong class="strategy-state {directionClass(strategy.direction)}">{strategy.state}</strong>
            </div>
            <div class="strategy-meta">
              <span>{directionText(strategy.direction)}</span>
              <span>强度 {strategy.strength.toFixed(0)}</span>
              <span>{strategy.backtest ? '含简化回测' : '未回测'}</span>
            </div>
            <ul>
              {#each strategy.evidence.slice(0, 3) as item}<li>{item}</li>{/each}
            </ul>
            {#if strategy.backtest}
              <div class="backtest-grid">
                <div><span>策略收益</span><strong class={signedClass(strategy.backtest.total_return_pct)}>{formatPercent(strategy.backtest.total_return_pct)}</strong></div>
                <div><span>买入持有</span><strong class={signedClass(strategy.backtest.buy_hold_return_pct)}>{formatPercent(strategy.backtest.buy_hold_return_pct)}</strong></div>
                <div><span>交易 / 胜率</span><strong>{strategy.backtest.trades} / {formatPercent(strategy.backtest.win_rate_pct, 1)}</strong></div>
                <div><span>最大回撤</span><strong class="negative">{formatPercent(strategy.backtest.max_drawdown_pct)}</strong></div>
                <div><span>持仓占比</span><strong>{formatPercent(strategy.backtest.exposure_pct, 0)}</strong></div>
                <div><span>盈亏比</span><strong>{strategy.backtest.profit_factor?.toFixed(2) ?? '--'}</strong></div>
              </div>
              <details class="backtest-assumptions">
                <summary>回测假设</summary>
                {#each strategy.backtest.assumptions as item}<p>{item}</p>{/each}
              </details>
            {/if}
            {#if strategy.risks.length}
              <div class="strategy-risk">{strategy.risks[0]}</div>
            {/if}
          </article>
        {/each}
      </div>
    </section>

    <section class="capital-grid">
      <div class="panel capital-panel">
        <div class="panel-header">
          <div>
            <div class="eyebrow">Capital Flow</div>
            <h3>买卖资金来源代理分析</h3>
          </div>
          <div class="pill {scoreClass(analysis.capital.score)}">{analysis.capital.state} · {analysis.capital.score}</div>
        </div>
        <div class="capital-metrics">
          <div><span>总净流入</span><strong class={signedClass(analysis.capital.latest_total_net_inflow)}>{formatAmount(analysis.capital.latest_total_net_inflow)}</strong></div>
          <div><span>主力净流入</span><strong class={signedClass(analysis.capital.latest_main_net_inflow)}>{formatAmount(analysis.capital.latest_main_net_inflow)}</strong></div>
          <div><span>超大单</span><strong class={signedClass(analysis.capital.super_large_net_inflow)}>{formatAmount(analysis.capital.super_large_net_inflow)}</strong></div>
          <div><span>大单</span><strong class={signedClass(analysis.capital.large_net_inflow)}>{formatAmount(analysis.capital.large_net_inflow)}</strong></div>
          <div><span>中单</span><strong class={signedClass(analysis.capital.medium_net_inflow)}>{formatAmount(analysis.capital.medium_net_inflow)}</strong></div>
          <div><span>小单</span><strong class={signedClass(analysis.capital.small_net_inflow)}>{formatAmount(analysis.capital.small_net_inflow)}</strong></div>
          <div><span>15m 主力变化</span><strong class={signedClass(analysis.capital.main_net_change_15m)}>{formatAmount(analysis.capital.main_net_change_15m)}</strong></div>
          <div><span>主动买入占比</span><strong>{formatPercent(analysis.capital.active_buy_ratio, 1)}</strong></div>
        </div>
        <div class="flow-bars">
          <div class="flow-row"><span>主动买</span><div class="bar"><i class="buy" style={`width:${barWidth(analysis.capital.active_buy_amount, analysis.capital.active_sell_amount, true)}%`}></i></div><strong>{formatAmount(analysis.capital.active_buy_amount)}</strong></div>
          <div class="flow-row"><span>主动卖</span><div class="bar"><i class="sell" style={`width:${barWidth(analysis.capital.active_buy_amount, analysis.capital.active_sell_amount, false)}%`}></i></div><strong>{formatAmount(analysis.capital.active_sell_amount)}</strong></div>
        </div>
        <h4>资金证据</h4>
        <ul>{#each analysis.capital.evidence as item}<li>{item}</li>{/each}</ul>
        {#if analysis.capital.risks.length}
          <h4>资金风险 / 接口提示</h4>
          <ul class="risk">{#each analysis.capital.risks as item}<li>{item}</li>{/each}</ul>
        {/if}
        {#if analysis.capital.errors.length}
          <details class="errors"><summary>接口错误详情</summary>{#each analysis.capital.errors as item}<p>{item}</p>{/each}</details>
        {/if}
      </div>

      <div class="panel realtime-panel">
        <div class="panel-header compact">
          <h3>实时订单流</h3>
          <span class:online={realtimeRunning} class="realtime-dot">{realtimeRunning ? '运行中' : '未运行'}</span>
        </div>
        {#if liveOrderflow}
          <div class="live-price">{formatPrice(liveOrderflow.last_price)}</div>
          <div class="metric-grid single">
            <div><span>Tick 数</span><strong>{liveOrderflow.tick_count}</strong></div>
            <div><span>主动买占比</span><strong>{formatPercent(liveOrderflow.active_buy_ratio, 1)}</strong></div>
            <div><span>主动买额</span><strong class="positive">{formatAmount(liveOrderflow.buy_amount)}</strong></div>
            <div><span>主动卖额</span><strong class="negative">{formatAmount(liveOrderflow.sell_amount)}</strong></div>
            <div><span>净主动额</span><strong class={signedClass(liveOrderflow.net_amount)}>{formatAmount(liveOrderflow.net_amount)}</strong></div>
            <div><span>更新时间</span><strong>{formatTime(liveOrderflow.updated_at)}</strong></div>
          </div>
        {:else}
          <div class="empty-state">启动实时后，这里显示 WebSocket 逐笔主动买卖统计。</div>
        {/if}
        <h4>连接日志</h4>
        <div class="event-log">
          {#if events.length === 0}
            <div class="subdued">暂无实时事件</div>
          {/if}
          {#each events as event}
            <div class="event-row">
              <span>{formatTime(event.received_at)}</span>
              <strong>{event.kind}</strong>
              <em>{event.message}</em>
            </div>
          {/each}
        </div>
      </div>
    </section>
  {:else if !loading}
    <section class="welcome panel">
      <h2>从 588170 开始验证</h2>
      <p>先授权富途账号，然后点击“加载并分析”。如果暂时没有 Token，也可以点击“演示数据”查看界面布局。</p>
    </section>
  {/if}

  <section class="panel sector-flow-panel">
    <div class="panel-header">
      <div>
        <div class="eyebrow">A-share Sector Flow</div>
        <h3>板块资金流向</h3>
        <div class="subdued">最近业务日开盘至接口更新时的累计资金净额</div>
      </div>
      <div class="sector-header-actions">
        <div class="segmented">
          <button type="button" class:active={sectorDimension === 'industry'} on:click={() => switchSectorDimension('industry')}>行业</button>
          <button type="button" class:active={sectorDimension === 'concept'} on:click={() => switchSectorDimension('concept')}>概念</button>
        </div>
        <button type="button" disabled={sectorLoading} on:click={() => { void loadSectorFlows(true); void loadSectorFlowSeriesData(); }}>
          {sectorLoading ? '刷新中…' : '刷新'}
        </button>
      </div>
    </div>

    <div class="sector-toolbar">
      <input bind:value={sectorSearch} placeholder="搜索板块 / 代码 / 领涨股" spellcheck="false" />
      <div class="sector-toolbar-side">
        <button type="button" class="sort-toggle" on:click={() => (sectorSortAscending = !sectorSortAscending)}>
          净额 {sectorSortAscending ? '↑' : '↓'}
        </button>
        <span class="subdued">{sectorData ? `${visibleSectors.length}/${sectorData.count} 个板块` : '等待数据'}</span>
      </div>
    </div>

    {#if sectorError}
      <div class="message error sector-message">{sectorError}</div>
    {/if}

    {#if sectorData}
      <div class="sector-summary">
        <div><span>净流入 / 净流出</span><strong><span class="positive">{sectorPositiveCount}</span> / <span class="negative">{sectorNegativeCount}</span></strong></div>
        <div><span>榜单净额合计</span><strong class={signedClass(sectorNetTotal)}>{formatAmount(sectorNetTotal)}</strong></div>
        <div><span>最强板块</span><strong>{strongestSector ? `${strongestSector.name} ${formatAmount(strongestSector.net_inflow)}` : '--'}</strong></div>
        <div><span>最弱板块</span><strong>{weakestSector ? `${weakestSector.name} ${formatAmount(weakestSector.net_inflow)}` : '--'}</strong></div>
        <div><span>抓取时间</span><strong>{formatTime(sectorData.generated_at)}</strong></div>
      </div>

      <div class="sector-series-block">
        <div class="sector-series-head">
          <div>
            <h4>全板块分钟净额走势</h4>
            <span>开盘后每 1 分钟采样，仅展示净流入 / 净流出数值</span>
          </div>
          {#if sectorSeries}<em>{formatTime(sectorSeries.last_time_ms)} 更新</em>{/if}
        </div>
        {#if sectorSeries}
          <SectorFlowLines data={sectorSeries} />
          <div class="sector-notes series-notes">
            {#each sectorSeries.notes as note}<p>{note}</p>{/each}
          </div>
        {:else if sectorSeriesError}
          <div class="empty-state sector-empty">{sectorSeriesError}</div>
        {:else}
          <div class="empty-state sector-empty">正在读取板块分钟资金序列…</div>
        {/if}
      </div>

      <div class="sector-layout">
        <div class="sector-table-wrap">
          <div class="sector-row sector-head">
            <span>板块</span>
            <span>均涨跌幅</span>
            <span>资金净额</span>
            <span>净占比</span>
            <span>领涨股</span>
          </div>
          <div class="sector-table">
            {#if visibleSectors.length === 0}
              <div class="empty-state sector-empty">没有匹配的板块</div>
            {/if}
            {#each visibleSectors as item (item.code)}
              <button
                type="button"
                class="sector-row sector-select-row"
                class:selected={item.code === selectedSectorCode}
                on:click={() => void selectSector(item.code)}
              >
                <span class="sector-name"><strong>{item.name}</strong><em>{item.code}</em></span>
                <span class={signedClass(item.avg_change_pct)}>{formatPercent(item.avg_change_pct)}</span>
                <strong class={signedClass(item.net_inflow)}>{formatAmount(item.net_inflow)}</strong>
                <span class={signedClass(item.net_inflow_ratio_pct)}>{formatPercent(item.net_inflow_ratio_pct, 1)}</span>
                <span class="sector-leader">
                  {#if item.leader_name}
                    {item.leader_name}<em class={signedClass(item.leader_change_pct)}>{formatPercent(item.leader_change_pct, 1)}</em>
                  {:else}
                    --
                  {/if}
                </span>
              </button>
            {/each}
          </div>
        </div>

        <aside class="sector-detail">
          <div class="sector-detail-head">
            <div>
              <div class="eyebrow">Selected Sector</div>
              <h3>{selectedSector?.name ?? '未选择板块'}</h3>
              <div class="subdued">{selectedSector?.code ?? selectedSectorCode}</div>
            </div>
            {#if selectedSector}
              <strong class={signedClass(selectedSector.net_inflow)}>{formatAmount(selectedSector.net_inflow)}</strong>
            {/if}
          </div>

          {#if sectorDetailLoading}
            <div class="empty-state sector-detail-empty">正在加载成分股 Top5…</div>
          {:else if sectorDetail}
            <div class="top-flow-grid">
              <div class="top-flow-group">
                <h4>买方净流入 Top5</h4>
                {#if sectorDetail.top_inflow.length === 0}
                  <div class="subdued">暂无数据</div>
                {/if}
                {#each sectorDetail.top_inflow as stock (stock.symbol)}
                  <div class="stock-flow-row">
                    <div class="stock-flow-title"><strong>{stock.name}</strong><span>{stock.symbol}</span></div>
                    <div class="stock-flow-main">
                      <strong class={signedClass(stock.net_inflow)}>{formatAmount(stock.net_inflow)}</strong>
                      <span>{stock.price?.toFixed(2) ?? '--'} · <em class={signedClass(stock.change_pct)}>{formatPercent(stock.change_pct, 1)}</em></span>
                    </div>
                    <div class="stock-flow-meta">
                      <span>净占比 {formatPercent(stock.net_inflow_ratio_pct, 1)}</span>
                      <span>特大 {formatAmount(stock.extra_large_net_inflow)}</span>
                    </div>
                    <div class="stock-flow-meta">
                      <span>入 {formatAmount(stock.inflow_amount)}</span>
                      <span>出 {formatAmount(stock.outflow_amount)}</span>
                    </div>
                  </div>
                {/each}
              </div>

              <div class="top-flow-group">
                <h4>卖方净流出 Top5</h4>
                {#if sectorDetail.top_outflow.length === 0}
                  <div class="subdued">暂无数据</div>
                {/if}
                {#each sectorDetail.top_outflow as stock (stock.symbol)}
                  <div class="stock-flow-row">
                    <div class="stock-flow-title"><strong>{stock.name}</strong><span>{stock.symbol}</span></div>
                    <div class="stock-flow-main">
                      <strong class={signedClass(stock.net_inflow)}>{formatAmount(stock.net_inflow)}</strong>
                      <span>{stock.price?.toFixed(2) ?? '--'} · <em class={signedClass(stock.change_pct)}>{formatPercent(stock.change_pct, 1)}</em></span>
                    </div>
                    <div class="stock-flow-meta">
                      <span>净占比 {formatPercent(stock.net_inflow_ratio_pct, 1)}</span>
                      <span>特大 {formatAmount(stock.extra_large_net_inflow)}</span>
                    </div>
                    <div class="stock-flow-meta">
                      <span>入 {formatAmount(stock.inflow_amount)}</span>
                      <span>出 {formatAmount(stock.outflow_amount)}</span>
                    </div>
                  </div>
                {/each}
              </div>
            </div>
            <div class="sector-notes">
              {#each sectorDetail.notes as note}<p>{note}</p>{/each}
            </div>
          {:else}
            <div class="empty-state sector-detail-empty">选择一个板块后显示买卖两侧 Top5。</div>
          {/if}
        </aside>
      </div>

      <div class="sector-notes panel-notes">
        {#each sectorData.notes as note}<p>{note}</p>{/each}
        <p>数据源：{sectorData.source}；面板约每 2 分钟自动刷新，也可手动强制刷新。新浪与富途的“主力”划分口径可能不同。</p>
      </div>
    {:else if sectorLoading}
      <div class="empty-state sector-empty">正在加载板块资金流向…</div>
    {:else}
      <div class="empty-state sector-empty">板块资金流向暂不可用。</div>
    {/if}
  </section>
</main>
