<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import CandleChart from './lib/components/CandleChart.svelte';
  import PriceActionHelp from './lib/components/PriceActionHelp.svelte';
  import SectorFlowLines from './lib/components/SectorFlowLines.svelte';
  import {
    CANDLE_COLOR_SCHEMES,
    CANDLE_SCHEME_STORAGE_KEY,
    DEFAULT_CANDLE_SCHEME_ID,
    isCandleColorSchemeId,
    type CandleColorSchemeId
  } from './lib/candleThemes';
  import {
    DEFAULT_RIGHT_OVERLAY_MODE,
    isRightOverlayMode,
    RIGHT_OVERLAY_OPTIONS,
    RIGHT_OVERLAY_STORAGE_KEY,
    SHOW_CVD_STORAGE_KEY,
    type RightOverlayMode
  } from './lib/orderflowIndicators';
  import {
    beginOauth,
    checkAgyCli,
    clearAuth,
    getAuthStatus,
    listAgyModels,
    loadCandleHistoryPage,
    loadCachedKlineCandles,
    loadKlineCandles,
    loadSectorFlowDetail as fetchSectorFlowDetail,
    loadMarketIndices as fetchMarketIndices,
    loadSectorFlows as fetchSectorFlows,
    loadSectorFlowSeries as fetchSectorFlowSeries,
    fetchRtTicks,
    loadOrderBook as fetchOrderBook,
    loadSymbolAnalysis,
    normalizeSecuritySymbol,
    setActiveSymbol,
    setActiveContext,
    loadTradeMarks,
    addTradeMark,
    deleteTradeMark,
    clearTradeMarks,
    onRealtimeEvent,
    realtimeStatus,
    runAgyAnalysis,
    setManualToken,
    startRealtime,
    stopRealtime,
    type AgyCliStatus,
    type AgyModelOption
  } from './lib/api';
  import {
    buildAgyOverlayLines,
    buildGeminiAnalysisPrompt,
    parseAgyStrategyPlan,
    type AgyStructuredPlan
  } from './lib/geminiPrompt';
  import {
    anchorTimeframesForSelection,
    buildDailyOverlays,
    buildMonthlyOverlays,
    buildMultiTimeframeActionPlan,
    buildTargetPriceOverlays,
    completedPriceActionCandles,
    evaluateMultiTimeframePriceAction,
    evaluateTargetPriceStatus,
    supportsIntradaySessionVwap,
    type AnchorTimeframeInput,
    type ChartOverlayBundle,
    type HigherTimeframeChannelInput,
    type MultiTimeframeActionPlan,
    type MultiTimeframePaOptions
  } from './lib/chartAnalysis';
  import { createDemoAnalysis, createDemoFxAnalysis, createDemoFxTimeframeCandles, createDemoHistoryPage, createDemoMarketIndices, createDemoSectorDetail, createDemoSectorFlows, createDemoSectorFlowSeries, createDemoTimeframeCandles } from './lib/demo';
  import { formatAmount, formatDateNumber, formatFactorValue, formatPercent, formatPrice, formatTime, signedClass } from './lib/format';
  import { hasUsableVolume, isForexActiveAt, isForexSymbol, isForexWeekendClosedAt, nextForexCandleEnd, nextForexSessionOpen, periodCandleComplete, priceDigitsForSymbol, supportsCapitalFlow, supportsOrderBook, tradingDateKey } from './lib/market';
  import { isDailyPlusTimeframe, isSubminuteTimeframe, isTimeframe, minAutoRefreshMs, timeframeConfigs, timeframeGroups } from './lib/timeframes';
  import type { AnalysisPayload, AuthStatus, Candle, ChartMarker, IntradayAnalysis, MarketIndicesResponse, OrderBookLevel, OrderBookSnapshot, OrderflowSnapshot, PaAnchorMode, QuantFactor, RealtimeEvent, SectorDimension, SectorFlowDetail, SectorFlowItem, SectorFlowResponse, SectorFlowSeriesResponse, Timeframe, TradeMark, TradeMarkSide } from './lib/types';

  const SYMBOL_STORAGE_KEY = 'hnstockview.symbol';
  const RECENT_SYMBOLS_STORAGE_KEY = 'hnstockview.recentSymbols';
  const TIMEFRAME_STORAGE_KEY = 'hnstockview.timeframe';
  const PA_ANCHOR_STORAGE_KEY = 'hnstockview.paAnchorMode';
  const LONGTERM_VIEW_STORAGE_KEY = 'hnstockview.longTermChartView';

  type MainTab = 'multi-k' | 'long-term' | 'orderflow' | 'sector';
  const mainTabs: Array<{ id: MainTab; label: string }> = [
    { id: 'multi-k', label: '多 K' },
    { id: 'long-term', label: '日线/月线' },
    { id: 'orderflow', label: '买卖盘' },
    { id: 'sector', label: '板块分析' }
  ];
  let activeTab: MainTab = 'multi-k';

  function selectMainTab(tab: MainTab): void {
    activeTab = tab;
  }

  const paAnchorOptions: Array<{ value: PaAnchorMode; label: string; hint: string }> = [
    { value: 'auto', label: '自动高周期', hint: '按当前周期自动匹配更高级别波段（如 1m→1H/4H/30m）计算 Fib、关键位与趋势偏置' },
    { value: '30m', label: '30m', hint: '优先采用 30 分钟已收盘波段计算 Fib 与关键高低点' },
    { value: '60m', label: '1H', hint: '优先采用 1 小时已收盘波段计算 Fib 与关键高低点' },
    { value: '240m', label: '4H', hint: '优先采用 4 小时已收盘波段计算 Fib 与关键高低点' },
    { value: '1D', label: '日线', hint: '优先采用日线已收盘波段计算 Fib 与关键高低点' },
    { value: 'local', label: '本周期', hint: '仅使用当前查看周期自身波段计算' }
  ];

  function isPaAnchorMode(value: string): value is PaAnchorMode {
    return paAnchorOptions.some((item) => item.value === value);
  }

  function readStorage(key: string): string {
    try {
      return window.localStorage.getItem(key) ?? '';
    } catch {
      return '';
    }
  }

  function writeStorage(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
    }
  }

  const storedTimeframe = readStorage(TIMEFRAME_STORAGE_KEY);
  const initialTimeframe: Timeframe = isTimeframe(storedTimeframe) ? storedTimeframe : '5m';
  const storedPaAnchor = readStorage(PA_ANCHOR_STORAGE_KEY);
  let paAnchorMode: PaAnchorMode = isPaAnchorMode(storedPaAnchor) ? storedPaAnchor : 'auto';
  const storedCandleScheme = readStorage(CANDLE_SCHEME_STORAGE_KEY);
  let candleColorScheme: CandleColorSchemeId = isCandleColorSchemeId(storedCandleScheme)
    ? storedCandleScheme
    : DEFAULT_CANDLE_SCHEME_ID;
  const storedRightOverlay = readStorage(RIGHT_OVERLAY_STORAGE_KEY);
  let rightOverlayMode: RightOverlayMode = isRightOverlayMode(storedRightOverlay)
    ? storedRightOverlay
    : DEFAULT_RIGHT_OVERLAY_MODE;
  const storedShowCvd = readStorage(SHOW_CVD_STORAGE_KEY);
  let showCvd = storedShowCvd === '' ? true : storedShowCvd === '1';
  const SHOW_TARGET_PRICES_STORAGE_KEY = 'hnstockview.showTargetPrices';
  const TARGET_PRICE_CACHE_STORAGE_KEY = 'hnstockview.targetPriceCache.v3';
  const storedShowTargetPrices = readStorage(SHOW_TARGET_PRICES_STORAGE_KEY);
  let showTargetPrices = storedShowTargetPrices === '' ? true : storedShowTargetPrices === '1';

  interface CachedTargetPriceEntry {
    computedAtMs: number;
    plan: ReturnType<typeof buildTargetPriceOverlays>;
  }

  function loadTargetPriceCache(): Record<string, CachedTargetPriceEntry> {
    try {
      const raw = readStorage(TARGET_PRICE_CACHE_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, CachedTargetPriceEntry>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  let targetPriceCache: Record<string, CachedTargetPriceEntry> = loadTargetPriceCache();

  function saveTargetPriceCache(next: Record<string, CachedTargetPriceEntry>): void {
    targetPriceCache = next;
    try {
      writeStorage(TARGET_PRICE_CACHE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }

  function computeAndCacheTargetPrice(
    cacheKey: string,
    candles: Candle[],
    dailyCandles: Candle[],
    directionBias: number,
    htfBias: number,
    vwap: number | null,
    keyPrefix: string,
    strategyPlan: MultiTimeframeActionPlan | null = null
  ): CachedTargetPriceEntry | null {
    const completed = completedPriceActionCandles(candles, nowMs);
    if (completed.length < 12) return null;
    const plan = buildTargetPriceOverlays(completed, dailyCandles, {
      directionBias,
      htfBias,
      vwap,
      keyPrefix,
      strategyPlan
    });
    const entry: CachedTargetPriceEntry = { computedAtMs: Date.now(), plan };
    saveTargetPriceCache({ ...targetPriceCache, [cacheKey]: entry });
    return entry;
  }

  function formatStrategyZone(low: number, high: number): string {
    const tick = Math.pow(10, -Math.max(0, Math.min(8, priceDigits)));
    if (Math.abs(high - low) <= tick * 0.5) return formatPrice(low, priceDigits);
    return `${formatPrice(low, priceDigits)} ~ ${formatPrice(high, priceDigits)}`;
  }

  function targetStatusLabel(status: ReturnType<typeof evaluateTargetPriceStatus>): string {
    if (status === 'invalidated') return '已失效';
    if (status === 'reached-t2') return 'TP2达标';
    if (status === 'reached-t1') return 'TP1达标';
    return '有效';
  }

  function projectCachedTargetLines(
    entry: CachedTargetPriceEntry | null | undefined,
    candles: Candle[]
  ) {
    if (!entry || !entry.plan.lines.length || !candles.length) return [];
    const latest = candles[candles.length - 1]!;
    return entry.plan.lines.map((line) => {
      if (line.points.length < 2) return line;
      const start = line.points[0]!;
      const end = line.points[1]!;
      if (latest.time_key <= end.time_key) return line;
      return {
        ...line,
        points: [start, { ...end, time_key: latest.time_key, date: latest.date }]
      };
    });
  }

  function refreshActiveTargetPrices(): void {
    if (!analysis || activeTimeframeCandles.length < 12) return;
    const cacheKey = `${analysis.symbol}:${selectedTimeframe}`;
    computeAndCacheTargetPrice(
      cacheKey,
      activeTimeframeCandles,
      completedDailyCandles(analysis),
      timeframeAnalysis?.score ?? 0,
      analysis.quant.direction_score,
      timeframeAnalysis?.vwap ?? null,
      `tp-${selectedTimeframe}`,
      isDailyPlusTimeframe(selectedTimeframe) ? null : strategyActionPlan
    );
  }

  const AGY_CLI_PATH_STORAGE_KEY = 'hnstockview.agyCliPath';
  const AGY_MODEL_STORAGE_KEY = 'hnstockview.agyModel';
  const AGY_CACHE_STORAGE_KEY = 'hnstockview.agyAnalysisCache.v1';
  const ANALYSIS_PANEL_TAB_STORAGE_KEY = 'hnstockview.analysisPanelTab';

  type AnalysisPanelTab = 'strategy' | 'metrics' | 'layers';
  const storedPanelTab = readStorage(ANALYSIS_PANEL_TAB_STORAGE_KEY);
  let analysisPanelTab: AnalysisPanelTab =
    storedPanelTab === 'metrics' || storedPanelTab === 'layers' ? storedPanelTab : 'strategy';

  function selectAnalysisPanelTab(tab: AnalysisPanelTab): void {
    analysisPanelTab = tab;
    writeStorage(ANALYSIS_PANEL_TAB_STORAGE_KEY, tab);
  }

  interface CachedAgyEntry {
    symbol: string;
    computedAtMs: number;
    durationMs: number;
    model: string | null;
    cliPath: string;
    timeframe?: Timeframe;
    refPrice?: number | null;
    output: string;
    parsed?: AgyStructuredPlan | null;
  }

  const MAX_AGY_HISTORY_PER_SYMBOL = 5;

  function loadAgyCache(): Record<string, CachedAgyEntry[]> {
    try {
      const raw = readStorage(AGY_CACHE_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, CachedAgyEntry | CachedAgyEntry[]>;
      if (!parsed || typeof parsed !== 'object') return {};
      const normalized: Record<string, CachedAgyEntry[]> = {};
      for (const [sym, val] of Object.entries(parsed)) {
        if (Array.isArray(val)) {
          const valid = val.filter((item): item is CachedAgyEntry => Boolean(item && typeof item === 'object' && typeof item.output === 'string'));
          if (valid.length) normalized[sym] = valid.slice(0, MAX_AGY_HISTORY_PER_SYMBOL);
        } else if (val && typeof val === 'object' && typeof val.output === 'string') {
          normalized[sym] = [val];
        }
      }
      return normalized;
    } catch {
      return {};
    }
  }

  let agyCliPath = readStorage(AGY_CLI_PATH_STORAGE_KEY);
  let agyModel = readStorage(AGY_MODEL_STORAGE_KEY);
  let agyModels: AgyModelOption[] = [];
  let agyModelsLoading = false;
  let agyModelsError = '';
  let agyCache: Record<string, CachedAgyEntry[]> = loadAgyCache();
  let agyViewIndex = 0;
  let lastAgyViewSymbol = '';
  let agyStatus: AgyCliStatus | null = null;
  let agyRunning = false;
  let agyStartedAtMs = 0;
  let agyElapsedSecs = 0;
  let agyElapsedTimer: number | undefined;
  let agyError = '';
  let showAgyModal = false;
  let showAgyConfig = false;
  let agyCopied = '';
  let agyCopiedTimer: number | undefined;
  let strategyCardView: 'enhanced' | 'builtin' = 'enhanced';

  function formatAgyModelLabel(modelId: string, models: AgyModelOption[]): string {
    const trimmed = modelId.trim();
    if (!trimmed) return '默认模型';
    const matched = models.find((m) => m.id === trimmed);
    const raw = matched ? matched.label : trimmed;
    return raw.replace(/^Gemini\s+/i, '').replace(/^Claude\s+/i, '');
  }

  $: agyButtonLabel = agyRunning
    ? '分析中…'
    : formatAgyModelLabel(agyModel, agyModels);

  function saveAgySettings(): void {
    writeStorage(AGY_CLI_PATH_STORAGE_KEY, agyCliPath.trim());
    writeStorage(AGY_MODEL_STORAGE_KEY, agyModel.trim());
  }

  async function probeAgyCli(): Promise<AgyCliStatus> {
    saveAgySettings();
    const status = await checkAgyCli(agyCliPath);
    agyStatus = status;
    return status;
  }

  async function refreshAgyModels(): Promise<void> {
    if (agyModelsLoading) return;
    agyModelsLoading = true;
    agyModelsError = '';
    try {
      const list = await listAgyModels(agyCliPath);
      agyModels = list;
    } catch (error) {
      agyModelsError = error instanceof Error ? error.message : String(error);
    } finally {
      agyModelsLoading = false;
    }
  }

  async function openAgyModal(): Promise<void> {
    if (!analysis) return;
    showAgyModal = true;
    agyError = '';
    const status = await probeAgyCli();
    if (!status.available) {
      agyError = status.error ?? '未检测到本地 agy CLI';
      showAgyConfig = true;
      return;
    }
    if (agyModels.length === 0) {
      void refreshAgyModels();
    }
  }

  function composeCurrentAgyPrompt(): string | null {
    if (!analysis) return null;
    const prevEntry = agyCache[analysis.symbol]?.[0] ?? null;
    const prevPlan = prevEntry
      ? (prevEntry.parsed && Array.isArray(prevEntry.parsed.levels)
        ? prevEntry.parsed
        : parseAgyStrategyPlan(prevEntry.output))
      : null;
    return buildGeminiAnalysisPrompt({
      symbol: analysis.symbol,
      selectedTimeframe,
      livePrice: liveQuotePrice ?? activeSessionStats?.close ?? activeTimeframeCandles.at(-1)?.close ?? null,
      priceDigits,
      analysis,
      timeframeAnalysis,
      sessionStats: activeSessionStats,
      orderBook: liveOrderBook,
      orderflow: liveOrderflow,
      previousAgy: prevEntry && prevPlan
        ? {
            computedAtMs: prevEntry.computedAtMs,
            timeframe: prevEntry.timeframe,
            refPrice: prevEntry.refPrice,
            plan: prevPlan
          }
        : null,
      activeCandles: activeTimeframeCandles,
      candles5m: completedPriceActionCandles(timeframeCandles['5m'] ?? [], nowMs),
      candles15m: completedPriceActionCandles(timeframeCandles['15m'] ?? [], nowMs),
      candles60m: completedPriceActionCandles(timeframeCandles['60m'] ?? [], nowMs),
      dailyCandles: completedDailyCandles(analysis),
      marketIndices,
      industryFlows: sectorDimension === 'industry' ? sectorData : null,
      conceptFlows: sectorDimension === 'concept' ? sectorData : null
    });
  }

  async function runAgyEnhance(): Promise<void> {
    if (!analysis || agyRunning) return;
    agyError = '';
    saveAgySettings();
    analysisPanelTab = 'strategy';

    const prompt = composeCurrentAgyPrompt();
    if (!prompt) {
      agyError = '当前标的缺少有效分析数据';
      return;
    }

    const status = await probeAgyCli();
    if (!status.available) {
      agyError = status.error ?? '未检测到本地 agy CLI';
      showAgyConfig = true;
      showAgyModal = true;
      return;
    }

    const runTimeframe = selectedTimeframe;
    const runRefPrice = liveQuotePrice ?? activeSessionStats?.close ?? activeTimeframeCandles.at(-1)?.close ?? null;
    agyRunning = true;
    agyStartedAtMs = Date.now();
    agyElapsedSecs = 0;
    if (agyElapsedTimer !== undefined) window.clearInterval(agyElapsedTimer);
    agyElapsedTimer = window.setInterval(() => {
      agyElapsedSecs = Math.max(0, Math.floor((Date.now() - agyStartedAtMs) / 1000));
    }, 1000);
    try {
      const result = await runAgyAnalysis(prompt, agyCliPath, agyModel);
      if (result.ok && result.output.trim()) {
        const parsed = parseAgyStrategyPlan(result.output);
        const entry: CachedAgyEntry = {
          symbol: analysis.symbol,
          computedAtMs: Date.now(),
          durationMs: result.duration_ms,
          model: result.model,
          cliPath: result.cli_path,
          timeframe: runTimeframe,
          refPrice: runRefPrice,
          output: result.output,
          parsed
        };
        const existingList = agyCache[analysis.symbol] ?? [];
        const nextList = [entry, ...existingList].slice(0, MAX_AGY_HISTORY_PER_SYMBOL);
        const next = { ...agyCache, [analysis.symbol]: nextList };
        agyCache = next;
        agyViewIndex = 0;
        strategyCardView = 'enhanced';
        showAgyModal = false;
        try {
          writeStorage(AGY_CACHE_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
      } else {
        agyError = result.error ?? 'agy CLI 未返回有效结果';
      }
    } catch (error) {
      agyError = error instanceof Error ? error.message : String(error);
    } finally {
      agyRunning = false;
      if (agyElapsedTimer !== undefined) {
        window.clearInterval(agyElapsedTimer);
        agyElapsedTimer = undefined;
      }
    }
  }

  async function copyAgyText(kind: 'prompt' | 'result'): Promise<void> {
    const text = kind === 'prompt'
      ? (composeCurrentAgyPrompt() ?? '')
      : (activeAgyEntry?.output ?? '');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      agyCopied = kind;
      if (agyCopiedTimer !== undefined) window.clearTimeout(agyCopiedTimer);
      agyCopiedTimer = window.setTimeout(() => {
        agyCopied = '';
      }, 1800);
    } catch {
      agyError = '剪贴板写入失败';
    }
  }

  $: if ((analysis?.symbol ?? '') !== lastAgyViewSymbol) {
    lastAgyViewSymbol = analysis?.symbol ?? '';
    agyViewIndex = 0;
  }

  $: activeAgyHistory = analysis ? (agyCache[analysis.symbol] ?? []) : [];
  $: clampedAgyViewIndex = activeAgyHistory.length
    ? Math.min(Math.max(0, agyViewIndex), activeAgyHistory.length - 1)
    : 0;
  $: activeAgyEntry = activeAgyHistory[clampedAgyViewIndex] ?? null;
  $: activeAgyPlan = activeAgyEntry
    ? (activeAgyEntry.parsed && Array.isArray(activeAgyEntry.parsed.levels)
      ? activeAgyEntry.parsed
      : parseAgyStrategyPlan(activeAgyEntry.output))
    : null;
  $: activeAgyOverlayLines = showTargetPrices && strategyCardView === 'enhanced' && activeAgyPlan
    ? buildAgyOverlayLines(activeAgyPlan, activeTimeframeCandles, `agy-${selectedTimeframe}`)
    : [];

  let showSettingsMenu = false;
  let copiedSnippet: 'mcp' | 'skill' | '' = '';
  let copiedSnippetTimer: number | undefined;

  const MCP_CONFIG_SNIPPET = JSON.stringify(
    {
      mcpServers: {
        hnstockview: {
          command: 'python3',
          args: ['<REPO_DIR>/scripts/hnstockview_mcp.py']
        }
      }
    },
    null,
    2
  );

  const SKILL_INSTALL_SNIPPET = [
    '# 本地只读高速接口（应用运行时可用）',
    'http://127.0.0.1:60356',
    '',
    '# 项目级 Skill 路径',
    '<REPO_DIR>/.agents/skills/hnstockview-data/SKILL.md',
    '',
    '# 全局安装 Skill（可选）',
    'ln -sfn <REPO_DIR>/.agents/skills/hnstockview-data ~/.agents/skills/hnstockview-data'
  ].join('\n');

  async function copySnippet(kind: 'mcp' | 'skill', text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    copiedSnippet = kind;
    if (copiedSnippetTimer !== undefined) window.clearTimeout(copiedSnippetTimer);
    copiedSnippetTimer = window.setTimeout(() => {
      copiedSnippet = '';
    }, 1800);
  }

  function selectCandleColorScheme(id: CandleColorSchemeId): void {
    candleColorScheme = id;
    writeStorage(CANDLE_SCHEME_STORAGE_KEY, id);
  }

  function selectRightOverlayMode(mode: RightOverlayMode): void {
    rightOverlayMode = mode;
    writeStorage(RIGHT_OVERLAY_STORAGE_KEY, mode);
  }

  function toggleShowCvd(): void {
    showCvd = !showCvd;
    writeStorage(SHOW_CVD_STORAGE_KEY, showCvd ? '1' : '0');
  }

  function toggleShowTargetPrices(): void {
    showTargetPrices = !showTargetPrices;
    writeStorage(SHOW_TARGET_PRICES_STORAGE_KEY, showTargetPrices ? '1' : '0');
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && showSettingsMenu) {
      showSettingsMenu = false;
    }
  }
  let longTermChartView: 'daily' | 'monthly' = readStorage(LONGTERM_VIEW_STORAGE_KEY) === 'monthly' ? 'monthly' : 'daily';
  let vwapSupportedForSelected = true;
  let symbol = readStorage(SYMBOL_STORAGE_KEY) || '588170';
  let normalizedSymbol = symbol.trim().toUpperCase();
  let recentSymbols: string[] = loadRecentSymbols();

  function loadRecentSymbols(): string[] {
    try {
      const parsed = JSON.parse(readStorage(RECENT_SYMBOLS_STORAGE_KEY) || '[]');
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 4);
      }
    } catch {
    }
    return ['588170', 'XAUUSD'];
  }

  function recordRecentSymbol(raw: string): void {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    const next = [clean, ...recentSymbols.filter((item) => item.toUpperCase() !== clean)].slice(0, 4);
    recentSymbols = next;
    writeStorage(RECENT_SYMBOLS_STORAGE_KEY, JSON.stringify(next));
  }

  function quickSwitchSymbol(target: string): void {
    if (loading) return;
    symbol = target;
    if (demoMode) {
      demoMarket = /^[A-Z]{6}$/.test(target.replace(/[^A-Z]/g, '')) || target.toUpperCase().startsWith('FX.') ? 'fx' : 'stock';
      loadDemo();
    } else {
      void loadAnalysis();
    }
  }

  $: alternateRecentSymbols = recentSymbols
    .filter((item) => {
      const upper = item.toUpperCase();
      return upper !== symbol.trim().toUpperCase() && upper !== normalizedSymbol.toUpperCase();
    })
    .slice(0, 2);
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
  let liveQuotePrice: number | null = null;
  // Push-arrival evidence per period/channel: subscriptions can be accepted while the
  // market's pushes are actually permission-denied (confirmed live for A-shares), so
  // refresh decisions must key off observed pushes rather than the connection state.
  let lastKlinePushAt: Partial<Record<Timeframe, number>> = {};
  let lastOrderBookPushAt = 0;
  let lastQuotePushAt = 0;
  let lastTickerPollAt = 0;
  let lastTickSequence = 0;
  let tickerPollInflight = false;
  let orderBookError = '';
  let unlistenRealtime: (() => void) | undefined;
  let demoMode = false;
  let demoMarket: 'stock' | 'fx' = 'stock';
  let sectorDimension: SectorDimension = 'industry';
  let sectorData: SectorFlowResponse | null = null;
  let marketIndices: MarketIndicesResponse | null = null;
  let marketIndicesError = '';
  let marketIndicesRequest = 0;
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
  let selectedTimeframe: Timeframe = initialTimeframe;
  let timeframeCandles: Partial<Record<Timeframe, Candle[]>> = {};
  let activeTimeframeCandles: Candle[] = [];
  let timeframeLoading: Partial<Record<Timeframe, boolean>> = {};
  let timeframeErrors: Partial<Record<Timeframe, string>> = {};
  let timeframeNetworkLoaded: Partial<Record<Timeframe, boolean>> = {};
  let timeframeAttempts: Partial<Record<Timeframe, number>> = {};
  let timeframeCountdown = '--';
  let timeframePaInput: Candle[] = [];
  let timeframePaInputKey = '';
  let timeframeAnalysis: IntradayAnalysis | null = null;
  let timeframeAnalysisPending = false;
  let timeframeOverlayPending = false;
  let tradeMarks: TradeMark[] = [];
  let tradeMarkMode: 'off' | TradeMarkSide = 'off';

  let timeframeChartOverlays: ChartOverlayBundle = { lines: [], markers: [] };
  let higherTimeframeRefreshState: Partial<Record<'15m' | '30m' | '60m' | '240m', { end: number; attemptedAt: number }>> = {};
  let lastAutoRefreshEnd = 0;
  let nowMs = Date.now();
  let clockTimer: number | undefined;
  let paWorker: Worker | undefined;
  let lastOverlayTask: {
    candles: Candle[];
    enabled: Record<string, boolean>;
    paItems: Candle[];
    period: Timeframe;
    options: MultiTimeframePaOptions;
  } | null = null;
  let overlayThrottleTimer: number | undefined;
  let timeframeSelectTimer: number | undefined;
  let overlayRequestId = 0;
  let overlayRequestedKey = '';
  const timeframeInflight = new Map<string, Promise<Candle[]>>();
  let overlayToggles: Record<string, boolean> = {
    '5m:vwap': false,
    '5m:ma': false,
    '5m:range': false,
    '5m:triangle': true,
    '5m:channel': true,
    '5m:fibonacci': true,
    '5m:pa': true,
    '5m:compact-labels': true,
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
  let dailyChartOverlays: ChartOverlayBundle = { lines: [], markers: [] };
  let monthlyChartOverlays: ChartOverlayBundle = { lines: [], markers: [] };

  onMount(async () => {
    if (typeof Worker !== 'undefined') {
      try {
        paWorker = new Worker(new URL('./lib/paWorker.ts', import.meta.url), { type: 'module' });
        paWorker.onmessage = handlePaWorkerMessage;
        paWorker.onerror = () => {
          const task = lastOverlayTask;
          paWorker?.terminate();
          paWorker = undefined;
          overlayRequestedKey = '';
          if (task) {
            window.setTimeout(() => {
              const evaluation = evaluateMultiTimeframePriceAction(
                task.candles,
                task.enabled,
                task.paItems,
                task.period,
                task.options
              );
              timeframeChartOverlays = evaluation.overlays;
              timeframeAnalysis = evaluation.analysis;
              timeframeOverlayPending = false;
              timeframeAnalysisPending = false;
            }, 0);
          } else {
            timeframeOverlayPending = false;
            timeframeAnalysisPending = false;
          }
        };
      } catch {
        paWorker = undefined;
      }
    }
    await refreshAuth();
    realtimeRunning = Boolean(await realtimeStatus().catch(() => null));
    unlistenRealtime = await onRealtimeEvent(handleRealtimeEvent);
    const demoParam = new URLSearchParams(window.location.search).get('demo');
    demoMode = new URLSearchParams(window.location.search).has('demo');
    demoMarket = demoParam === 'fx' ? 'fx' : 'stock';
    if (demoMode) {
      loadDemo();
    } else {
      void loadSectorFlows();
      void loadSectorFlowSeriesData();
      void loadMarketIndicesData();
      if (auth?.authenticated && !analysis && !loading) {
        noticeMessage = '检测到已授权账号，正在自动加载上次标的…';
        void loadAnalysis();
      }
    }
    sectorAutoTimer = window.setInterval(() => {
      if (!demoMode && !sectorLoading && !document.hidden) {
        void loadSectorFlows();
        void loadSectorFlowSeriesData();
        void loadMarketIndicesData();
      }
    }, 60_000);
    clockTimer = window.setInterval(() => {
      nowMs = Date.now();
      maybeAutoRefreshTimeframe();
      maybeAutoRefreshHigherTimeframeChannels();
      maybeAutoRefreshOrderBook();
      maybeAutoRefreshLiveTicker();
    }, 1_000);
  });

  onDestroy(() => {
    unlistenRealtime?.();
    paWorker?.terminate();
    if (overlayThrottleTimer !== undefined) window.clearTimeout(overlayThrottleTimer);
    if (timeframeSelectTimer !== undefined) window.clearTimeout(timeframeSelectTimer);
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
    if (!window.confirm('确定要清除本地富途授权吗？清除后需要重新授权才能拉取实时行情。')) {
      return;
    }
    auth = await clearAuth().catch(() => null);
    realtimeRunning = false;
    noticeMessage = '已清除本地授权。';
  }

  function invalidatePendingTimeframeWork() {
    overlayRequestId += 1;
    if (overlayThrottleTimer !== undefined) {
      window.clearTimeout(overlayThrottleTimer);
      overlayThrottleTimer = undefined;
    }
    if (timeframeSelectTimer !== undefined) {
      window.clearTimeout(timeframeSelectTimer);
      timeframeSelectTimer = undefined;
    }
    lastOverlayTask = null;
  }

  function resetTimeframeState(payload: AnalysisPayload, seeded: Partial<Record<Timeframe, Candle[]>>, networkSeeded: Timeframe[]) {
    timeframeCandles = seeded;
    timeframeLoading = {};
    timeframeErrors = {};
    timeframeAttempts = {};
    timeframeNetworkLoaded = Object.fromEntries(networkSeeded.map((period) => [period, true]));
    timeframeInflight.clear();
    historyInflight.clear();
    historyExhausted.clear();
    timeframePaInput = [];
    timeframePaInputKey = '';
    timeframeAnalysis = selectedTimeframe === '5m' ? payload.intraday : null;
    timeframeAnalysisPending = false;
    timeframeOverlayPending = false;
    timeframeChartOverlays = { lines: [], markers: [] };
    overlayRequestedKey = '';
    liveQuotePrice = null;
    lastKlinePushAt = {};
    lastOrderBookPushAt = 0;
    lastQuotePushAt = 0;
    lastTickSequence = 0;
    invalidatePendingTimeframeWork();
    higherTimeframeRefreshState = {};
    lastAutoRefreshEnd = 0;
  }

  async function refreshTradeMarks(targetSymbol: string) {
    if (!targetSymbol || demoMode) {
      tradeMarks = [];
      return;
    }
    try {
      tradeMarks = await loadTradeMarks(targetSymbol);
    } catch {
      tradeMarks = [];
    }
  }

  function toggleTradeMarkMode(side: TradeMarkSide) {
    tradeMarkMode = tradeMarkMode === side ? 'off' : side;
  }

  async function handleCandleMarkClick(payload: { candle: Candle; price: number }) {
    if (tradeMarkMode === 'off' || !analysis) return;
    const { candle, price } = payload;
    const existing = tradeMarks.find(
      (item) => item.side === tradeMarkMode && item.time_key === candle.time_key
    );
    if (demoMode) {
      if (existing) {
        tradeMarks = tradeMarks.filter((item) => item.id !== existing.id);
      } else {
        tradeMarks = [
          ...tradeMarks,
          {
            id: Date.now() + Math.floor(Math.random() * 1000),
            symbol: analysis.symbol,
            side: tradeMarkMode,
            time_key: candle.time_key,
            date: candle.date,
            price,
            note: null,
            created_at: Date.now()
          }
        ];
      }
      return;
    }
    try {
      if (existing) {
        await deleteTradeMark(existing.id);
        tradeMarks = tradeMarks.filter((item) => item.id !== existing.id);
      } else {
        const created = await addTradeMark(
          analysis.symbol,
          tradeMarkMode,
          candle.time_key,
          candle.date,
          price
        );
        tradeMarks = [...tradeMarks, created].sort((a, b) => a.time_key - b.time_key || a.id - b.id);
      }
    } catch (error) {
      errorMessage = String(error);
    }
  }

  async function handleClearTradeMarks() {
    if (!analysis || !tradeMarks.length) return;
    if (demoMode) {
      tradeMarks = [];
      return;
    }
    try {
      await clearTradeMarks(analysis.symbol);
      tradeMarks = [];
    } catch (error) {
      errorMessage = String(error);
    }
  }

  function toTradeChartMarkers(
    marks: TradeMark[],
    targetCandles: Candle[],
    intradayChart: boolean
  ): ChartMarker[] {
    if (!marks.length || !targetCandles.length) return [];
    const byTime = new Map<number, Candle>();
    const byDate = new Map<number, Candle>();
    for (const c of targetCandles) {
      byTime.set(c.time_key, c);
      if (c.date > 0) byDate.set(c.date, c);
    }
    const result: ChartMarker[] = [];
    for (const mark of marks) {
      const matched = intradayChart
        ? byTime.get(mark.time_key) ??
          targetCandles.find((c) => c.date === mark.date && c.time_key >= mark.time_key)
        : byDate.get(mark.date);
      if (!matched) continue;
      const isBuy = mark.side === 'buy';
      result.push({
        time_key: matched.time_key,
        date: matched.date,
        position: isBuy ? 'belowBar' : 'aboveBar',
        shape: isBuy ? 'arrowUp' : 'arrowDown',
        color: isBuy ? '#16a34a' : '#dc2626',
        text: mark.note ? `${isBuy ? 'BUY' : 'SELL'} ${mark.note}` : isBuy ? 'BUY' : 'SELL',
        size: 1.4
      });
    }
    return result;
  }

  $: timeframeDisplayMarkers = [
    ...timeframeChartOverlays.markers,
    ...toTradeChartMarkers(tradeMarks, activeTimeframeCandles, activeTimeframeConfig.subdaily)
  ];

  let lastStrategyPlanKey = '';
  let cachedStrategyPlan: ReturnType<typeof buildMultiTimeframeActionPlan> | null = null;

  function computeMemoizedStrategyPlan(
    sym: string,
    c5: Candle[],
    c15: Candle[],
    c60: Candle[],
    cD: Candle[],
    active: Candle[],
    digits: number,
    volSupported: boolean,
    dirScore: number
  ) {
    const key = `${sym}|${digits}|${volSupported ? 1 : 0}|${dirScore.toFixed(2)}|5:${candleFingerprint(c5)}|15:${candleFingerprint(c15)}|60:${candleFingerprint(c60)}|D:${candleFingerprint(cD)}`;
    if (key === lastStrategyPlanKey && cachedStrategyPlan) return cachedStrategyPlan;
    lastStrategyPlanKey = key;
    const plan = buildMultiTimeframeActionPlan({
      candles5m: c5,
      candles15m: c15,
      candles60m: c60,
      dailyCandles: cD,
      activeCandles: active,
      livePrice: c5.at(-1)?.close ?? c15.at(-1)?.close ?? c60.at(-1)?.close ?? cD.at(-1)?.close ?? null,
      symbol: sym,
      priceDigits: digits,
      volumeSupported: volSupported,
      dailyDirectionScore: dirScore
    });
    cachedStrategyPlan = plan;
    return plan;
  }

  $: strategyActionPlan = analysis
    ? computeMemoizedStrategyPlan(
        normalizedSymbol,
        completedPriceActionCandles(timeframeCandles['5m'] ?? [], nowMs),
        completedPriceActionCandles(timeframeCandles['15m'] ?? [], nowMs),
        completedPriceActionCandles(timeframeCandles['60m'] ?? [], nowMs),
        completedDailyCandles(analysis),
        activeTimeframeCandles,
        priceDigits,
        volumeSupported,
        analysis.quant.direction_score
      )
    : null;

  $: targetPriceCacheKey = analysis ? `${analysis.symbol}:${selectedTimeframe}` : '';
  $: if (
    showTargetPrices
    && analysis
    && targetPriceCacheKey
    && activeTimeframeCandles.length >= 12
    && (!targetPriceCache[targetPriceCacheKey]
      || (!isDailyPlusTimeframe(selectedTimeframe)
        && strategyActionPlan?.ready
        && !targetPriceCache[targetPriceCacheKey]?.plan.modeLabel.startsWith('策略')))
  ) {
    computeAndCacheTargetPrice(
      targetPriceCacheKey,
      activeTimeframeCandles,
      completedDailyCandles(analysis),
      timeframeAnalysis?.score ?? 0,
      analysis.quant.direction_score,
      timeframeAnalysis?.vwap ?? null,
      `tp-${selectedTimeframe}`,
      isDailyPlusTimeframe(selectedTimeframe) ? null : strategyActionPlan
    );
  }
  $: cachedTargetPriceEntry = showTargetPrices && targetPriceCacheKey ? targetPriceCache[targetPriceCacheKey] ?? null : null;
  $: cachedTargetPriceStatus = cachedTargetPriceEntry
    ? evaluateTargetPriceStatus(cachedTargetPriceEntry.plan, activeTimeframeCandles)
    : 'active';
  $: targetPriceLines = cachedTargetPriceEntry ? projectCachedTargetLines(cachedTargetPriceEntry, activeTimeframeCandles) : [];
  $: displayTargetLines = activeAgyOverlayLines.length ? activeAgyOverlayLines : targetPriceLines;
  $: timeframeDisplayLines = displayTargetLines.length
    ? [...timeframeChartOverlays.lines, ...displayTargetLines]
    : timeframeChartOverlays.lines;

  $: dailyTargetPriceCacheKey = analysis ? `${analysis.symbol}:1D` : '';
  $: if (showTargetPrices && analysis && dailyTargetPriceCacheKey && completedDailyCandles(analysis).length >= 12 && !targetPriceCache[dailyTargetPriceCacheKey]) {
    computeAndCacheTargetPrice(
      dailyTargetPriceCacheKey,
      completedDailyCandles(analysis),
      completedDailyCandles(analysis),
      analysis.quant.direction_score,
      analysis.monthly.score,
      null,
      'tp-daily'
    );
  }
  $: dailyCachedTargetPriceEntry = showTargetPrices && dailyTargetPriceCacheKey ? targetPriceCache[dailyTargetPriceCacheKey] ?? null : null;
  $: dailyTargetPriceLines = analysis && dailyCachedTargetPriceEntry
    ? projectCachedTargetLines(dailyCachedTargetPriceEntry, completedDailyCandles(analysis))
    : [];
  $: dailyDisplayLines = dailyTargetPriceLines.length
    ? [...dailyChartOverlays.lines, ...dailyTargetPriceLines]
    : dailyChartOverlays.lines;

  $: dailyDisplayMarkers = analysis
    ? [
        ...dailyChartOverlays.markers,
        ...toTradeChartMarkers(tradeMarks, completedDailyCandles(analysis), false)
      ]
    : dailyChartOverlays.markers;

  async function loadAnalysis() {
    if (loading) return;
    loading = true;
    errorMessage = '';
    noticeMessage = '';
    await normalizeInput();
    try {
      analysis = await loadSymbolAnalysis(symbol);
      normalizedSymbol = analysis.symbol;
      writeStorage(SYMBOL_STORAGE_KEY, symbol.trim());
      recordRecentSymbol(symbol.trim());
      writeStorage(TIMEFRAME_STORAGE_KEY, selectedTimeframe);
      resetTimeframeState(
        analysis,
        {
          '5m': analysis.minute_candles.slice(-370),
          '1D': analysis.daily_candles.slice(-370),
          '1M': analysis.monthly_candles.slice(-370)
        },
        ['5m', '1D', '1M']
      );
      liveOrderBook = null;
      liveOrderflow = null;
      orderBookError = '';
      events = [];
      void ensureTimeframeData(selectedTimeframe);
      ensureHigherTimeframeChannelData(selectedTimeframe);
      void refreshOrderBookSnapshot();
      void refreshTradeMarks(analysis.symbol);
      void ensureRealtimeAutoStart();
    } catch (error) {
      errorMessage = String(error);
    } finally {
      loading = false;
    }
  }

  function loadDemo() {
    demoMode = true;
    void setActiveSymbol(null);
    tradeMarks = [];
    const compactInput = symbol.trim().toUpperCase().replace(/[^A-Z]/g, '');
    const wantsFxDemo = demoMarket === 'fx' || normalizedSymbol.startsWith('FX.') || /^[A-Z]{6}$/.test(compactInput);
    demoMarket = wantsFxDemo ? 'fx' : 'stock';
    analysis = wantsFxDemo ? createDemoFxAnalysis() : createDemoAnalysis();
    symbol = analysis.input_symbol;
    normalizedSymbol = analysis.symbol;
    const minuteSeed = wantsFxDemo
      ? {
          '1m': createDemoFxTimeframeCandles('1m'),
          '5m': analysis.minute_candles,
          '15m': createDemoFxTimeframeCandles('15m')
        }
      : {
          '1m': createDemoTimeframeCandles('1m'),
          '5m': analysis.minute_candles,
          '15m': createDemoTimeframeCandles('15m')
        };
    resetTimeframeState(
      analysis,
      {
        ...minuteSeed,
        '1D': analysis.daily_candles,
        '1M': analysis.monthly_candles
      },
      ['1m', '5m', '15m', '1D', '1M']
    );
    liveOrderBook = wantsFxDemo ? null : createDemoOrderBook(analysis.minute_candles.at(-1)?.close ?? 1);
    orderBookError = '';
    noticeMessage = wantsFxDemo
      ? '当前展示的是 XAUUSD 本地演示数据，用于验证外汇贵金属界面。'
      : '当前展示的是本地演示数据，用于验证界面。';
    errorMessage = '';
    void ensureTimeframeData(selectedTimeframe);
    ensureHigherTimeframeChannelData(selectedTimeframe);
    void loadSectorFlows(true);
    void loadSectorFlowSeriesData();
    void loadMarketIndicesData(true);
  }

  async function loadMarketIndicesData(force = false) {
    const request = ++marketIndicesRequest;
    try {
      const response = demoMode
        ? createDemoMarketIndices()
        : await fetchMarketIndices(force);
      if (request !== marketIndicesRequest) return;
      marketIndices = response;
      marketIndicesError = '';
    } catch (error) {
      if (request === marketIndicesRequest) {
        marketIndicesError = String(error);
      }
    }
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
  $: forexMode = isForexSymbol(normalizedSymbol);
  $: orderBookSupported = supportsOrderBook(normalizedSymbol);
  $: capitalSupported = supportsCapitalFlow(normalizedSymbol);
  $: volumeSupported = hasUsableVolume(normalizedSymbol);
  $: priceDigits = priceDigitsForSymbol(normalizedSymbol);
  $: vwapSupportedForSelected = supportsIntradaySessionVwap(selectedTimeframe, volumeSupported);
  $: activeTimeframeCandles = timeframeCandles[selectedTimeframe] ?? [];
  $: activeTimeframeConfig = timeframeConfigs[selectedTimeframe];
  $: if (analysis && !demoMode) {
    void setActiveContext({
      symbol: analysis.symbol,
      timeframe: selectedTimeframe,
      ktype: activeTimeframeConfig.ktype,
      anchorMode: paAnchorMode
    });
  }
  $: syncTimeframePriceActionInput(activeTimeframeCandles, selectedTimeframe, nowMs);
  $: scheduleTimeframeOverlayCalculation(
    activeTimeframeCandles,
    overlayToggles,
    timeframePaInput,
    selectedTimeframe,
    paAnchorMode,
    timeframeCandles,
    priceDigits,
    volumeSupported,
    nowMs
  );
  $: timeframeCountdown = formatTimeframeCountdown(activeTimeframeCandles, selectedTimeframe, nowMs);
  $: capitalTierRows = analysis?.capital
    ? [
        { label: '超大单', buy: analysis.capital.super_large_inflow, sell: analysis.capital.super_large_outflow, net: analysis.capital.super_large_net_inflow },
        { label: '大单', buy: analysis.capital.large_inflow, sell: analysis.capital.large_outflow, net: analysis.capital.large_net_inflow },
        { label: '中单', buy: analysis.capital.medium_inflow, sell: analysis.capital.medium_outflow, net: analysis.capital.medium_net_inflow },
        { label: '小单', buy: analysis.capital.small_inflow, sell: analysis.capital.small_outflow, net: analysis.capital.small_net_inflow }
      ].filter((row) => row.buy !== null || row.sell !== null)
    : [];

  function tierBuyPct(buy: number | null, sell: number | null): number {
    const b = Math.max(0, buy ?? 0);
    const s = Math.max(0, sell ?? 0);
    const total = b + s;
    if (total <= 0) return 50;
    return Math.max(4, Math.min(96, (b / total) * 100));
  }

  $: activeSessionStats = sessionOpenStats(activeTimeframeCandles);
  $: globalQuoteStats = (() => {
    if (!analysis) return null;
    const base = activeTimeframeConfig.subdaily && activeTimeframeCandles.length
      ? activeTimeframeCandles
      : timeframeCandles['1m']?.length
        ? timeframeCandles['1m']
        : timeframeCandles['5m']?.length
          ? timeframeCandles['5m']
          : analysis.minute_candles;
    const ref = sessionOpenStats(base);
    const price = (liveQuotePrice && liveQuotePrice > 0 ? liveQuotePrice : null)
      ?? (liveOrderflow?.last_price && liveOrderflow.last_price > 0 ? liveOrderflow.last_price : null)
      ?? ref?.close
      ?? analysis.daily_candles.at(-1)?.close
      ?? null;
    if (price === null || !(price > 0)) return null;
    const openPct = ref && ref.open > 0 ? ((price - ref.open) / ref.open) * 100 : null;
    const previousClosePct = ref && ref.previousClose && ref.previousClose > 0
      ? ((price - ref.previousClose) / ref.previousClose) * 100
      : null;
    return {
      price,
      open: ref?.open ?? null,
      previousClose: ref?.previousClose ?? null,
      openPct,
      previousClosePct
    };
  })();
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

  let orderBookRestAttemptAt = 0;
  let orderBookRestInflight = false;
  function maybeAutoRefreshOrderBook() {
    if (demoMode || !analysis || document.hidden || orderBookRestInflight) return;
    if (!activeTimeframeConfig.subdaily || !supportsOrderBook(normalizedSymbol)) return;
    if (!isIntradaySessionTime(nowMs, normalizedSymbol)) return;
    if (nowMs - lastOrderBookPushAt < 8_000) return;
    if (nowMs - orderBookRestAttemptAt < 4_000) return;
    orderBookRestAttemptAt = nowMs;
    orderBookRestInflight = true;
    void refreshOrderBookSnapshot().finally(() => {
      orderBookRestInflight = false;
    });
  }

  // REST cur-kline only returns completed bars (live-verified), so when realtime
  // pushes are permission-denied the forming bar never appears. Poll rt-ticker
  // (realtime even on delayed-quote accounts) to synthesize the forming bar and
  // drive the live price readouts; server truth overwrites the synthesis on the
  // next REST merge.
  function maybeAutoRefreshLiveTicker() {
    if (demoMode || !analysis || document.hidden || tickerPollInflight) return;
    if (!activeTimeframeConfig.subdaily) return;
    if (!isIntradaySessionTime(nowMs, normalizedSymbol)) return;
    // Channel permissions can be granular or intermittent: when KLINE pushes for the
    // active period are already delivering forming bars, tick synthesis would
    // double-count volume on top of them, so stand down entirely.
    const lastKline = lastKlinePushAt[selectedTimeframe] ?? 0;
    const klineWindow = Math.max(activeTimeframeConfig.durationMs * 2.5, 90_000);
    if (nowMs - lastKline < klineWindow) return;
    if (nowMs - lastTickerPollAt < 3_000) return;
    lastTickerPollAt = nowMs;
    tickerPollInflight = true;
    const requestSymbol = normalizedSymbol;
    fetchRtTicks(requestSymbol)
      .then((ticks) => {
        if (requestSymbol !== normalizedSymbol) return;
        applyLiveTicks(ticks ?? []);
      })
      .catch(() => undefined)
      .finally(() => {
        tickerPollInflight = false;
      });
  }

  function applyLiveTicks(ticks: import('./lib/types').RtTick[]) {
    if (!ticks.length) return;
    const fresh = ticks.filter((tick) => tick.time_ms > 0 && nowMs - tick.time_ms < 120_000);
    if (!fresh.length) return;
    const latest = fresh.at(-1);
    if (latest) liveQuotePrice = latest.price;
    const period = selectedTimeframe;
    const config = timeframeConfigs[period];
    // Epoch-grid alignment is exact for A-share/FX bars up to 30m; longer minute
    // periods have lunch-shifted grids, so their forming bars are left to REST.
    if (!config.subdaily || config.durationMs > 30 * 60_000) return;
    const series = timeframeCandles[period];
    if (!series?.length) return;
    const duration = config.durationMs;
    let next = series.slice();
    let mutated = false;
    for (const tick of fresh) {
      if (tick.sequence !== 0 && tick.sequence <= lastTickSequence) continue;
      const barEnd = Math.floor(tick.time_ms / duration) * duration + duration;
      // Only touch bars still forming (end-time convention): completed bars already
      // carry server-truth OHLCV and must not be inflated by late-arriving ticks.
      if (barEnd <= tick.time_ms || barEnd <= nowMs) continue;
      const last = next.at(-1);
      if (!last) break;
      if (last.time_key === barEnd) {
        const updated = {
          ...last,
          high: Math.max(last.high, tick.price),
          low: Math.min(last.low, tick.price),
          close: tick.price,
          volume: last.volume + Math.max(tick.volume, 0)
        };
        next = [...next.slice(0, -1), updated];
        mutated = true;
        // Append only when contiguous within one missing bar: wider gaps mean lunch /
        // overnight boundaries or a stale series, which REST truth must fill first.
      } else if (last.time_key < barEnd && barEnd - last.time_key <= 2 * duration) {
        next = [
          ...next,
          {
            time_key: barEnd,
            date: last.date,
            open: tick.price,
            high: tick.price,
            low: tick.price,
            close: tick.price,
            volume: Math.max(tick.volume, 0),
            turnover: 0,
            change_rate: last.change_rate ?? null,
            last_close: last.last_close ?? null,
            name: last.name ?? null
          }
        ].slice(-1500);
        mutated = true;
      }
    }
    const maxSeq = Math.max(...fresh.map((tick) => tick.sequence), lastTickSequence);
    if (maxSeq > 0) lastTickSequence = maxSeq;
    if (mutated) {
      timeframeCandles = { ...timeframeCandles, [period]: next };
    }
  }

  async function refreshOrderBookSnapshot() {
    if (demoMode || !analysis) return;
    if (!supportsOrderBook(normalizedSymbol)) {
      liveOrderBook = null;
      orderBookError = '';
      return;
    }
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

  function timeframeCacheKey(securitySymbol: string, period: Timeframe): string {
    return `${securitySymbol}|${period}`;
  }

  function timeframeRetryCooldownMs(period: Timeframe): number {
    if (isSubminuteTimeframe(period)) return 30_000;
    if (isDailyPlusTimeframe(period)) return 10 * 60_000;
    return 60_000;
  }

  function mergeCandleMetadata(candle: Candle, existing: Candle): Candle {
    const lastClose = candle.last_close ?? existing.last_close;
    return {
      ...candle,
      last_close: lastClose,
      change_rate: candle.change_rate ?? (lastClose && lastClose > 0 ? ((candle.close - lastClose) / lastClose) * 100 : null),
      name: candle.name ?? existing.name
    };
  }

  function mergeCandlesByTime(base: Candle[], incoming: Candle[], maxLength = 1500): Candle[] {
    const merged = new Map<number, Candle>();
    for (const candle of base) {
      if (candle.time_key > 0) merged.set(candle.time_key, candle);
    }
    for (const candle of incoming) {
      if (candle.time_key <= 0) continue;
      const existing = merged.get(candle.time_key);
      merged.set(candle.time_key, existing ? mergeCandleMetadata(candle, existing) : candle);
    }
    return [...merged.values()].sort((left, right) => left.time_key - right.time_key).slice(-maxLength);
  }

  async function ensureTimeframeData(period: Timeframe, force = false): Promise<void> {
    if (!analysis) return;
    if (demoMode) {
      if (force || !timeframeCandles[period]?.length) {
        const candles = demoMarket === 'fx' ? createDemoFxTimeframeCandles(period) : createDemoTimeframeCandles(period);
        timeframeCandles = { ...timeframeCandles, [period]: candles };
        timeframeNetworkLoaded = { ...timeframeNetworkLoaded, [period]: true };
      }
      return;
    }

    const requestSymbol = normalizedSymbol;
    const config = timeframeConfigs[period];
    const existing = timeframeCandles[period] ?? [];
    const now = Date.now();
    const alreadyLoaded = timeframeNetworkLoaded[period] === true;
    if (!force && alreadyLoaded && existing.length) return;
    const lastAttempt = timeframeAttempts[period] ?? 0;
    if (!force && lastAttempt > 0 && now - lastAttempt < timeframeRetryCooldownMs(period)) return;
    if (!force && isSubminuteTimeframe(period) && now - lastAttempt < minAutoRefreshMs(period)) return;

    const key = timeframeCacheKey(requestSymbol, period);
    let promise = timeframeInflight.get(key);
    if (!promise) {
      timeframeAttempts = { ...timeframeAttempts, [period]: now };
      timeframeLoading = { ...timeframeLoading, [period]: true };
      promise = (async () => {
        try {
          if (!alreadyLoaded) {
            const cached = await loadCachedKlineCandles(requestSymbol, config.ktype, 370).catch(() => []);
            if (cached.length && normalizedSymbol === requestSymbol && timeframeNetworkLoaded[period] !== true) {
              const liveSeeded = timeframeCandles[period] ?? [];
              timeframeCandles = { ...timeframeCandles, [period]: mergeCandlesByTime(cached, liveSeeded) };
            }
          }
          const candles = await loadKlineCandles(requestSymbol, config.ktype, 370);
          if (normalizedSymbol !== requestSymbol) return candles;
          const latestNetworkTime = candles.at(-1)?.time_key ?? 0;
          const newerPushed = (timeframeCandles[period] ?? []).filter((item) => item.time_key > latestNetworkTime);
          const fresh = mergeCandlesByTime(candles, newerPushed);
          const merged = mergeCandlesByTime(timeframeCandles[period] ?? [], fresh);
          timeframeCandles = { ...timeframeCandles, [period]: merged };
          timeframeNetworkLoaded = { ...timeframeNetworkLoaded, [period]: true };
          timeframeErrors = { ...timeframeErrors, [period]: '' };
          if ((period === '30m' || period === '60m' || period === '240m') && merged.length) {
            const loadedEnd = merged.at(-1)?.time_key ?? 0;
            if (loadedEnd > 0 && loadedEnd <= Date.now()) {
              higherTimeframeRefreshState = {
                ...higherTimeframeRefreshState,
                [period]: { end: loadedEnd, attemptedAt: Date.now() }
              };
            }
          }
          if (period === selectedTimeframe && merged.length) {
            lastAutoRefreshEnd = merged.at(-1)?.time_key ?? lastAutoRefreshEnd;
          }
          if (period === '5m' && analysis?.symbol === requestSymbol) {
            analysis = { ...analysis, minute_candles: merged };
          }
          if (period === '1D' && analysis?.symbol === requestSymbol && merged.length) {
            analysis = { ...analysis, daily_candles: merged };
          }
          if (period === '1M' && analysis?.symbol === requestSymbol && merged.length) {
            analysis = { ...analysis, monthly_candles: merged };
          }
          return merged;
        } catch (error) {
          if (normalizedSymbol === requestSymbol) {
            timeframeErrors = { ...timeframeErrors, [period]: `${config.label} K 线刷新失败：${String(error)}` };
          }
          return timeframeCandles[period] ?? [];
        } finally {
          if (normalizedSymbol === requestSymbol) {
            timeframeLoading = { ...timeframeLoading, [period]: false };
          }
        }
      })();
      timeframeInflight.set(key, promise);
    }
    try {
      await promise;
    } finally {
      if (timeframeInflight.get(key) === promise) timeframeInflight.delete(key);
    }
  }

  const historyInflight = new Set<string>();
  const historyExhausted = new Set<string>();
  const maxHistoryDepth = 1400;

  // Left-edge paging: walk the Futu 370-bar history cap backwards one page at a time.
  // Pages merge into the SQLite cache backend-side, so re-entry is cheap; exhaustion is
  // detected when the series head stops moving backwards (no older data available).
  async function loadEarlierTimeframeHistory(): Promise<void> {
    if (!analysis) return;
    const period = selectedTimeframe;
    if (isSubminuteTimeframe(period)) return;
    const config = timeframeConfigs[period];
    const existing = timeframeCandles[period] ?? [];
    if (existing.length < 60) return;
    const beforeTimeKey = existing[0]?.time_key ?? 0;
    if (!beforeTimeKey) return;
    const requestSymbol = normalizedSymbol;
    const key = timeframeCacheKey(requestSymbol, period);
    if (historyInflight.has(key) || historyExhausted.has(key)) return;
    if (existing.length >= maxHistoryDepth) {
      historyExhausted.add(key);
      return;
    }
    historyInflight.add(key);
    try {
      const page = demoMode
        ? createDemoHistoryPage(existing)
        : await loadCandleHistoryPage(requestSymbol, config.ktype, beforeTimeKey);
      if (normalizedSymbol !== requestSymbol || selectedTimeframe !== period) return;
      const older = page.filter((item) => item.time_key > 0 && item.time_key < beforeTimeKey);
      if (!older.length) {
        historyExhausted.add(key);
        return;
      }
      const merged = mergeCandlesByTime(timeframeCandles[period] ?? [], older);
      if ((merged[0]?.time_key ?? 0) >= beforeTimeKey) {
        historyExhausted.add(key);
        return;
      }
      timeframeCandles = { ...timeframeCandles, [period]: merged };
      if (merged.length >= maxHistoryDepth) historyExhausted.add(key);
      if (period === '5m' && analysis?.symbol === requestSymbol) {
        analysis = { ...analysis, minute_candles: merged };
      }
      if (period === '1D' && analysis?.symbol === requestSymbol) {
        analysis = { ...analysis, daily_candles: merged };
      }
      if (period === '1M' && analysis?.symbol === requestSymbol) {
        analysis = { ...analysis, monthly_candles: merged };
      }
    } catch {
      // Paging is best-effort: a failed page simply retried on the next edge approach.
    } finally {
      historyInflight.delete(key);
    }
  }

  if (import.meta.env.DEV) {
    (window as unknown as { __hnDebug?: unknown }).__hnDebug = {
      candleCount: (period: string) => (timeframeCandles[period as Timeframe] ?? []).length,
      headDate: (period: string) => {
        const head = (timeframeCandles[period as Timeframe] ?? [])[0];
        return head ? new Date(head.time_key).toISOString() : null;
      },
      exhausted: () => [...historyExhausted],
      inflight: () => [...historyInflight]
    };
  }

  function refreshSelectedTimeframe() {
    void ensureTimeframeData(selectedTimeframe, true);
    ensureHigherTimeframeChannelData(selectedTimeframe);
    if (!isDailyPlusTimeframe(selectedTimeframe)) void refreshOrderBookSnapshot();
  }

  function selectTimeframe(period: Timeframe) {
    if (period === selectedTimeframe) {
      void ensureTimeframeData(period);
      ensureHigherTimeframeChannelData(period);
      return;
    }
    selectedTimeframe = period;
    writeStorage(TIMEFRAME_STORAGE_KEY, period);
    lastAutoRefreshEnd = 0;
    timeframeAnalysis = null;
    timeframeAnalysisPending = false;
    timeframeChartOverlays = { lines: [], markers: [] };
    timeframePaInputKey = '';
    overlayRequestedKey = '';
    invalidatePendingTimeframeWork();
    if (demoMode) {
      const close = timeframeCandles[period]?.at(-1)?.close;
      if (close && orderBookSupported) liveOrderBook = createDemoOrderBook(close);
    }
    if (timeframeSelectTimer !== undefined) window.clearTimeout(timeframeSelectTimer);
    timeframeSelectTimer = window.setTimeout(() => {
      timeframeSelectTimer = undefined;
      void ensureTimeframeData(period);
      ensureHigherTimeframeChannelData(period);
    }, 140);
  }

  function setLongTermChartView(view: 'daily' | 'monthly') {
    if (longTermChartView === view) return;
    longTermChartView = view;
    writeStorage(LONGTERM_VIEW_STORAGE_KEY, view);
  }

  function setPaAnchorMode(mode: PaAnchorMode) {
    if (paAnchorMode === mode) return;
    paAnchorMode = mode;
    writeStorage(PA_ANCHOR_STORAGE_KEY, mode);
    overlayRequestedKey = '';
    ensureHigherTimeframeChannelData(selectedTimeframe, mode);
  }

  function usesRealtimeKlinePush(period: Timeframe): boolean {
    if (!timeframeConfigs[period].pushPeriod) return false;
    return period !== '10m' && period !== '120m' && period !== '180m' && period !== '240m';
  }

  function higherTimeframesForDetail(period: Timeframe): Array<'60m' | '240m' | '1D'> {
    if (isDailyPlusTimeframe(period)) return [];
    const duration = timeframeConfigs[period].durationMs;
    if (duration < 60 * 60_000) return ['60m', '240m'];
    if (duration < 240 * 60_000) return ['240m', '1D'];
    return ['1D'];
  }

  function requiredAnchorTimeframes(period: Timeframe, mode: PaAnchorMode = paAnchorMode): Timeframe[] {
    const set = new Set<Timeframe>(anchorTimeframesForSelection(period, mode));
    if (!isDailyPlusTimeframe(period)) {
      set.add('5m');
      set.add('15m');
      set.add('60m');
    }
    if (overlayToggles['5m:channel'] && mode !== 'local') {
      for (const chTf of higherTimeframesForDetail(period)) {
        set.add(chTf);
      }
    }
    return [...set];
  }

  function completedCandlesForPeriod(items: Candle[], period: Timeframe, now: number): Candle[] {
    if (isDailyPlusTimeframe(period)) {
      return items.filter((item) => {
        const date = item.date > 0 ? item.date : tradingDateKey(normalizedSymbol, item.time_key);
        return periodCandleComplete(normalizedSymbol, period as '1D' | '1W' | '1M' | '1Q' | '1Y', date, now);
      });
    }
    return completedPriceActionCandles(items, now);
  }

  function anchorDisplayLabel(period: Timeframe): string {
    if (period === '60m') return '1H';
    if (period === '240m') return '4H';
    if (period === '120m') return '2H';
    if (period === '180m') return '3H';
    return period;
  }

  function collectAnchorSeries(
    period: Timeframe,
    mode: PaAnchorMode,
    allCandles: Partial<Record<Timeframe, Candle[]>>,
    now: number
  ): AnchorTimeframeInput[] {
    const targets = requiredAnchorTimeframes(period, mode);
    return targets
      .map((tf) => {
        const raw = allCandles[tf] ?? (tf === '1D' ? analysis?.daily_candles ?? [] : tf === '1M' ? analysis?.monthly_candles ?? [] : []);
        const completed = completedCandlesForPeriod(raw, tf, now);
        return {
          timeframe: tf,
          label: anchorDisplayLabel(tf),
          durationMs: timeframeConfigs[tf].durationMs,
          candles: completed
        };
      })
      .filter((item) => item.candles.length >= 12);
  }

  function collectHigherTimeframeChannels(
    period: Timeframe,
    mode: PaAnchorMode,
    allCandles: Partial<Record<Timeframe, Candle[]>>,
    now: number
  ): HigherTimeframeChannelInput[] {
    if (mode === 'local') return [];
    return higherTimeframesForDetail(period)
      .map((timeframe) => {
        const raw = allCandles[timeframe] ?? (timeframe === '1D' ? analysis?.daily_candles ?? [] : []);
        return {
          timeframe,
          durationMs: timeframeConfigs[timeframe].durationMs,
          candles: completedCandlesForPeriod(raw, timeframe, now)
        };
      })
      .filter((item) => item.candles.length >= 18);
  }

  function ensureHigherTimeframeChannelData(period: Timeframe, mode: PaAnchorMode = paAnchorMode): void {
    if (!analysis) return;
    for (const target of requiredAnchorTimeframes(period, mode)) {
      if (!timeframeNetworkLoaded[target] && !timeframeLoading[target]) {
        void ensureTimeframeData(target);
        continue;
      }
      if (target === '15m' || target === '30m' || target === '60m' || target === '240m') {
        const latestEnd = (timeframeCandles[target] ?? []).at(-1)?.time_key ?? 0;
        const staleCompletedEnd = latestEnd > 0
          && nowMs > latestEnd + 5_000
          && higherTimeframeRefreshState[target]?.end !== latestEnd;
        if (staleCompletedEnd && !timeframeLoading[target]) {
          higherTimeframeRefreshState = {
            ...higherTimeframeRefreshState,
            [target]: { end: latestEnd, attemptedAt: nowMs }
          };
          void ensureTimeframeData(target, true);
        }
      }
    }
  }

  function maybeAutoRefreshHigherTimeframeChannels(): void {
    if (!analysis || demoMode) return;
    for (const target of requiredAnchorTimeframes(selectedTimeframe, paAnchorMode)) {
      if (target !== '15m' && target !== '30m' && target !== '60m' && target !== '240m') continue;
      const latest = (timeframeCandles[target] ?? []).at(-1);
      if (!latest || nowMs <= latest.time_key + 5_000) continue;
      const refreshState = higherTimeframeRefreshState[target];
      const sessionActive = isIntradaySessionTime(nowMs, normalizedSymbol);
      const inPostEndGrace = nowMs - latest.time_key < 10 * 60_000;
      const retryAllowed = sessionActive || inPostEndGrace;
      if (refreshState?.end === latest.time_key) {
        if (!retryAllowed || nowMs - refreshState.attemptedAt < 2 * 60_000) continue;
      }
      higherTimeframeRefreshState = {
        ...higherTimeframeRefreshState,
        [target]: { end: latest.time_key, attemptedAt: nowMs }
      };
      void ensureTimeframeData(target, true);
    }
  }

  function maybeAutoRefreshTimeframe() {
    if (!analysis || demoMode || timeframeLoading[selectedTimeframe]) return;
    if (isDailyPlusTimeframe(selectedTimeframe)) return;
    const latest = activeTimeframeCandles.at(-1);
    if (!latest) {
      if ((timeframeAttempts[selectedTimeframe] ?? 0) > 0 && !isIntradaySessionTime(nowMs, normalizedSymbol)) return;
      void ensureTimeframeData(selectedTimeframe);
      return;
    }
    const end = latest.time_key;
    if (!isIntradaySessionTime(nowMs, normalizedSymbol)) {
      // Outside sessions there is no new data to poll: one catch-up refresh whenever
      // the series end moves is enough (boundary completion / reopen hydration).
      if (lastAutoRefreshEnd !== end) {
        lastAutoRefreshEnd = end;
        void ensureTimeframeData(selectedTimeframe, true);
      }
      return;
    }
    if (isSubminuteTimeframe(selectedTimeframe)) {
      // Second-level periods are REST-only: poll inside the forming bar so the chart
      // and the price-action panel track live prices instead of updating once per bar.
      if (nowMs - (timeframeAttempts[selectedTimeframe] ?? 0) >= minAutoRefreshMs(selectedTimeframe)) {
        void ensureTimeframeData(selectedTimeframe, true);
      }
      return;
    }
    // Minute-and-above during session: trust pushes only while they actually arrive.
    // A permission-denied market accepts the subscription but never pushes (confirmed
    // live for A-shares), which would otherwise freeze the chart after hydration.
    const pushable = usesRealtimeKlinePush(selectedTimeframe);
    if (realtimeRunning && pushable) {
      const lastPush = lastKlinePushAt[selectedTimeframe] ?? 0;
      const pushWindow = Math.max(timeframeConfigs[selectedTimeframe].durationMs * 2.5, 90_000);
      if (nowMs - lastPush < pushWindow) return;
    }
    const durationMs = timeframeConfigs[selectedTimeframe].durationMs;
    const cadence = !pushable ? 60_000 : durationMs <= 5 * 60_000 ? 10_000 : 20_000;
    if (nowMs - (timeframeAttempts[selectedTimeframe] ?? 0) >= cadence) {
      void ensureTimeframeData(selectedTimeframe, true);
    }
  }

  function candleFingerprint(items: Candle[]): string {
    const first = items[0]?.time_key ?? 0;
    const tail = items
      .slice(-3)
      .map((item) => `${item.time_key}:${item.open}:${item.high}:${item.low}:${item.close}:${item.volume}`)
      .join('|');
    return `${items.length}|${first}|${tail}`;
  }

  function syncTimeframePriceActionInput(items: Candle[], period: Timeframe, now: number) {
    const completed = completedCandlesForPeriod(items, period, now);
    const key = `${normalizedSymbol}|${period}|${candleFingerprint(completed)}`;
    if (key === timeframePaInputKey) return;
    timeframePaInputKey = key;
    timeframePaInput = completed;
  }

  function scheduleTimeframeOverlayCalculation(
    items: Candle[],
    enabled: Record<string, boolean>,
    paItems: Candle[],
    period: Timeframe,
    mode: PaAnchorMode,
    allCandles: Partial<Record<Timeframe, Candle[]>>,
    digits: number,
    volSupported: boolean,
    now: number
  ) {
    if (!items.length) {
      timeframeChartOverlays = { lines: [], markers: [] };
      timeframeAnalysis = null;
      timeframeOverlayPending = false;
      timeframeAnalysisPending = false;
      overlayRequestedKey = '';
      return;
    }
    const anchorSeries = collectAnchorSeries(period, mode, allCandles, now);
    const higherTimeframeChannels = collectHigherTimeframeChannels(period, mode, allCandles, now);
    const dailyRef = completedCandlesForPeriod(
      allCandles['1D'] ?? analysis?.daily_candles ?? [],
      '1D',
      now
    );
    const anchorKey = anchorSeries
      .map((item) => `${item.timeframe}:${candleFingerprint(item.candles)}`)
      .join('|');
    const channelKey = higherTimeframeChannels
      .map((item) => `${item.timeframe}:${candleFingerprint(item.candles)}`)
      .join('|');
    const key = `${normalizedSymbol}|${period}|${mode}|${digits}|${volSupported ? 1 : 0}|${candleFingerprint(items)}|${candleFingerprint(paItems)}|${anchorKey}|${channelKey}|${candleFingerprint(dailyRef)}|${JSON.stringify(enabled)}`;
    if (key === overlayRequestedKey) return;
    overlayRequestedKey = key;
    overlayRequestId += 1;
    lastOverlayTask = {
      candles: items,
      enabled,
      paItems,
      period,
      options: {
        anchorMode: mode,
        anchorSeries,
        higherTimeframeChannels,
        dailyCandles: dailyRef,
        symbol: normalizedSymbol,
        priceDigits: digits,
        volumeSupported: volSupported
      }
    };
    timeframeOverlayPending = true;
    timeframeAnalysisPending = true;
    if (overlayThrottleTimer !== undefined) return;
    overlayThrottleTimer = window.setTimeout(dispatchOverlayTask, isSubminuteTimeframe(period) ? 200 : 100);
  }

  function dispatchOverlayTask() {
    overlayThrottleTimer = undefined;
    const task = lastOverlayTask;
    if (!task) {
      timeframeOverlayPending = false;
      timeframeAnalysisPending = false;
      return;
    }
    const requestId = overlayRequestId;
    if (paWorker) {
      paWorker.postMessage({
        id: requestId,
        candles: task.candles,
        enabled: task.enabled,
        priceActionCandles: task.paItems,
        timeframe: task.period,
        options: task.options
      });
      return;
    }
    const evaluation = evaluateMultiTimeframePriceAction(
      task.candles,
      task.enabled,
      task.paItems,
      task.period,
      task.options
    );
    timeframeChartOverlays = evaluation.overlays;
    timeframeAnalysis = evaluation.analysis;
    timeframeOverlayPending = false;
    timeframeAnalysisPending = false;
  }

  function handlePaWorkerMessage(
    event: MessageEvent<{ id: number; result?: ChartOverlayBundle; analysis?: IntradayAnalysis; error?: string }>
  ) {
    const response = event.data;
    if (response.id !== overlayRequestId) return;
    if (response.error && lastOverlayTask) {
      const evaluation = evaluateMultiTimeframePriceAction(
        lastOverlayTask.candles,
        lastOverlayTask.enabled,
        lastOverlayTask.paItems,
        lastOverlayTask.period,
        lastOverlayTask.options
      );
      timeframeChartOverlays = evaluation.overlays;
      timeframeAnalysis = evaluation.analysis;
    } else {
      timeframeChartOverlays = response.result ?? { lines: [], markers: [] };
      if (response.analysis) timeframeAnalysis = response.analysis;
    }
    timeframeOverlayPending = false;
    timeframeAnalysisPending = false;
  }

  function sessionOpenStats(items: Candle[]): {
    close: number;
    open: number;
    previousClose: number | null;
    openPct: number;
    previousClosePct: number | null;
  } | null {
    const latest = items.at(-1);
    if (!latest) return null;
    const dateKey = candleDateKey(latest);
    const firstIndex = items.findIndex((item) => candleDateKey(item) === dateKey);
    const first = firstIndex >= 0 ? items[firstIndex] : undefined;
    if (!first || !(first.open > 0)) return null;
    const prior = firstIndex > 0 ? items[firstIndex - 1] : undefined;
    const previousClose = first.last_close && first.last_close > 0
      ? first.last_close
      : prior && prior.close > 0
        ? prior.close
        : null;
    return {
      close: latest.close,
      open: first.open,
      previousClose,
      openPct: ((latest.close - first.open) / first.open) * 100,
      previousClosePct: previousClose !== null ? ((latest.close - previousClose) / previousClose) * 100 : null
    };
  }

  function candleDateKey(candle: Candle): number {
    if (!isForexSymbol(normalizedSymbol) && candle.date > 0) return candle.date;
    return tradingDateKey(normalizedSymbol, candle.time_key);
  }

  function formatTimeframeCountdown(items: Candle[], period: Timeframe, now: number): string {
    if (isDailyPlusTimeframe(period)) return '';
    const latest = items.at(-1);
    if (!latest) return '等待数据';
    const end = latest.time_key;
    const remaining = end - now;
    if (remaining <= 0) {
      if (isIntradaySessionTime(now, normalizedSymbol)) {
        const overdueSeconds = Math.floor((now - end) / 1000);
        if (overdueSeconds < 3) return '换线中';
        if (overdueSeconds < 60) return `延迟 ${overdueSeconds}s`;
        return `延迟 ${Math.floor(overdueSeconds / 60)}m${overdueSeconds % 60}s`;
      }
      if (isForexSymbol(normalizedSymbol)) {
        const nextOpen = nextForexSessionOpen(normalizedSymbol, now);
        const prefix = isForexWeekendClosedAt(normalizedSymbol, now) ? '周末休市' : '休市';
        const clock = chinaDateKey(now) === chinaDateKey(nextOpen)
          ? formatChinaClock(nextOpen)
          : formatChinaDayClock(nextOpen);
        return `${prefix} ${clock}`;
      }
      const next = nextTimeframeCandleEnd(now, period, normalizedSymbol);
      if (next > now && next - now <= 6 * 3600 * 1000) {
        return `休市 ${formatChinaClock(next)}`;
      }
      return '已收盘';
    }
    const totalSeconds = Math.max(0, Math.ceil(remaining / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  function formatChinaClock(timeMs: number): string {
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
  }

  function chinaDateKey(timeMs: number): number {
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    return shifted.getUTCFullYear() * 10_000 + (shifted.getUTCMonth() + 1) * 100 + shifted.getUTCDate();
  }

  function formatChinaDayClock(timeMs: number): string {
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return `${weekdays[shifted.getUTCDay()]} ${formatChinaClock(timeMs)}`;
  }

  function isIntradaySessionTime(timeMs: number, securitySymbol: string): boolean {
    if (isForexSymbol(securitySymbol)) return isForexActiveAt(securitySymbol, timeMs);
    if (!/^(SH|SZ|BJ)\./.test(securitySymbol)) return true;
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    const weekday = shifted.getUTCDay();
    if (weekday === 0 || weekday === 6) return false;
    const minute = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
    return (minute >= 9 * 60 + 30 && minute < 11 * 60 + 30) || (minute >= 13 * 60 && minute < 15 * 60);
  }

  function nextTimeframeCandleEnd(afterMs: number, period: Timeframe, securitySymbol: string): number {
    const durationMs = timeframeConfigs[period].durationMs;
    if (isForexSymbol(securitySymbol)) {
      return nextForexCandleEnd(securitySymbol, afterMs, durationMs);
    }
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
      for (const [sessionStartMinute, sessionEndMinute] of sessions) {
        const sessionStart = chinaMidnightMs + sessionStartMinute * 60_000;
        const sessionEnd = chinaMidnightMs + sessionEndMinute * 60_000;
        if (afterMs >= sessionEnd) continue;
        if (durationMs >= 2 * 60 * 60_000 && afterMs < sessionEnd) {
          if (sessionEnd > afterMs + 200) return sessionEnd;
          continue;
        }
        const base = Math.max(afterMs, sessionStart);
        const elapsed = Math.max(0, base - sessionStart);
        const steps = Math.floor(elapsed / durationMs) + 1;
        const candidate = sessionStart + steps * durationMs;
        if (candidate > afterMs + 200 && candidate <= sessionEnd) return candidate;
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

  function parseQuotePrice(payload: unknown): number | null {
    const root = payload as { data?: unknown } | null;
    const candidates: unknown[] = [root?.data ?? payload, payload];
    const keys = ['last_price', 'cur_price', 'latest_price', 'price', 'last'];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue;
      const record = candidate as Record<string, unknown>;
      for (const key of keys) {
        const value = record[key];
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
      }
      for (const nestedKey of ['quote', 'snapshot', 'basic']) {
        const nested = record[nestedKey];
        if (!nested || typeof nested !== 'object') continue;
        for (const key of keys) {
          const value = (nested as Record<string, unknown>)[key];
          if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
        }
      }
    }
    return null;
  }

  function handleRealtimeEvent(event: RealtimeEvent) {
    // Drop pushes from a previously subscribed symbol: after switching symbols the old
    // connection still delivers events during teardown/restart, and merging those bars
    // into the new symbol's series corrupts the chart with foreign price levels.
    if (normalizedSymbol && event.symbol && event.symbol !== normalizedSymbol) return;
    const klinePeriod = event.kind === 'kline' ? pushedTimeframe(event.payload) : null;
    if (event.kind !== 'kline' || klinePeriod === selectedTimeframe) {
      events = [event, ...events].slice(0, 10);
    }
    if (event.orderflow) {
      liveOrderflow = event.orderflow;
    }
    if (event.kind === 'quote') {
      lastQuotePushAt = Date.now();
      const price = parseQuotePrice(event.payload);
      if (price !== null) liveQuotePrice = price;
    }
    if (event.kind === 'kline' && analysis) {
      if (klinePeriod) lastKlinePushAt = { ...lastKlinePushAt, [klinePeriod]: Date.now() };
      updateTimeframeCandles(event.payload);
    }
    if (event.kind === 'orderbook') {
      lastOrderBookPushAt = Date.now();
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

  function pushedTimeframe(payload: unknown): Timeframe | null {
    const value = (payload as { data?: { period?: unknown } } | null)?.data?.period;
    return typeof value === 'string' && isTimeframe(value) ? value : null;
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

  function updateTimeframeCandles(payload: unknown) {
    if (!analysis) return;
    const data = (payload as { data?: { period?: string; kl_list?: unknown[]; kline_list?: unknown[] } } | null)?.data;
    const list = data?.kl_list ?? data?.kline_list;
    if (!Array.isArray(list) || list.length === 0) return;
    const periodValue = data?.period;
    if (typeof periodValue !== 'string' || !isTimeframe(periodValue)) return;
    const period = periodValue;
    const next = [...(timeframeCandles[period] ?? [])];
    for (const raw of list) {
      const item = raw as Record<string, number>;
      const timeKey = item.time_ms ?? item.time_key ?? 0;
      const candle: Candle = {
        time_key: timeKey,
        date: tradingDateKey(normalizedSymbol, timeKey),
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
      if (index >= 0) {
        const existing = next[index]!;
        next[index] = mergeCandleMetadata(candle, existing);
      } else {
        next.push(candle);
      }
    }
    next.sort((a, b) => a.time_key - b.time_key);
    // Keep paged history: trimming to the API page size here would discard all
    // backwards-paged candles on every realtime push.
    const trimmed = next.slice(-1500);
    timeframeCandles = { ...timeframeCandles, [period]: trimmed };
    if (timeframeErrors[period]) timeframeErrors = { ...timeframeErrors, [period]: '' };
    if (period === '5m') {
      analysis = { ...analysis, minute_candles: trimmed };
    } else if (period === '1D') {
      analysis = { ...analysis, daily_candles: trimmed };
    } else if (period === '1M') {
      analysis = { ...analysis, monthly_candles: trimmed };
    }
  }

  function toggleOverlay(key: string) {
    overlayToggles = { ...overlayToggles, [key]: !overlayToggles[key] };
    if ((key === '5m:channel' || key === '5m:fibonacci' || key === '5m:range') && overlayToggles[key]) {
      ensureHigherTimeframeChannelData(selectedTimeframe);
    }
  }

  function displayPrice(value: number | null | undefined): string {
    return formatPrice(value, priceDigits);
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
    const includeCapital = supportsCapitalFlow(payload.symbol);
    const weights = includeCapital
      ? { monthly: 0.2, quant: 0.3, intraday: 0.3, capital: 0.2 }
      : { monthly: 0.25, quant: 0.375, intraday: 0.375, capital: 0 };
    const score = Math.round((payload.monthly.score * weights.monthly + payload.quant.direction_score * weights.quant + payload.intraday.score * weights.intraday + payload.capital.score * weights.capital) * 100) / 100;
    const state = score >= 30
      ? '多周期共振偏多'
      : score >= 12
        ? '谨慎偏多'
        : score <= -30
          ? '多周期共振偏空'
          : score <= -12
            ? '谨慎偏空'
            : '震荡 / 分歧';
    const summary = [
      `月线结构贡献 ${(payload.monthly.score * weights.monthly).toFixed(1)} 分`,
      `日线量化贡献 ${(payload.quant.direction_score * weights.quant).toFixed(1)} 分`,
      `5分钟基准趋势贡献 ${(payload.intraday.score * weights.intraday).toFixed(1)} 分`
    ];
    if (includeCapital) {
      summary.push(`资金确认贡献 ${(payload.capital.score * weights.capital).toFixed(1)} 分`);
    } else {
      summary.push('资金数据不适用，权重已分配给价格行为');
    }
    return {
      overall_score: score,
      overall_state: state,
      summary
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

<svelte:window on:keydown={handleWindowKeydown} />

<main class="app-shell">
  <header class="topbar">
    <div class="brand-cluster">
      <div class="eyebrow">PA / Order Flow</div>
      <h1>HnStock</h1>
    </div>
    <div class="main-tabs" role="tablist" aria-label="主功能页签">
      {#each mainTabs as tab (tab.id)}
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          class:active={activeTab === tab.id}
          on:click={() => selectMainTab(tab.id)}
        >
          {tab.label}
        </button>
      {/each}
    </div>
    <div class="auth-cluster">
      <span class:online={auth?.authenticated} class="auth-dot" title={auth?.message ?? '读取授权状态失败'}></span>
      <span class="auth-text">{auth?.authenticated ? '已授权' : '未授权'}</span>
      {#if auth?.authenticated}
        <button class="ghost compact-btn" on:click={logout}>清除授权</button>
      {:else}
        <button class="primary compact-btn" disabled={authorizing} on:click={authorize}>
          {authorizing ? '授权中…' : '授权富途'}
        </button>
      {/if}
      <button class="ghost compact-btn" on:click={() => (showManualToken = !showManualToken)}>Token</button>
      <div class="settings-anchor">
        <button
          class="ghost settings-trigger"
          class:active={showSettingsMenu}
          aria-expanded={showSettingsMenu}
          aria-haspopup="dialog"
          on:click={() => (showSettingsMenu = !showSettingsMenu)}
        >
          设置
        </button>
        {#if showSettingsMenu}
          <button
            type="button"
            class="settings-backdrop"
            aria-label="关闭设置菜单"
            on:click={() => (showSettingsMenu = false)}
          ></button>
          <div class="settings-popover" role="dialog" aria-label="设置">
            <div class="settings-popover-header">
              <strong>设置</strong>
              <button
                type="button"
                class="ghost settings-close"
                aria-label="关闭"
                on:click={() => (showSettingsMenu = false)}
              >
                ×
              </button>
            </div>
            <div class="settings-section">
              <div class="settings-section-title">K 线颜色标识</div>
              <div class="candle-scheme-grid" role="radiogroup" aria-label="K 线颜色标识">
                {#each CANDLE_COLOR_SCHEMES as scheme (scheme.id)}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={candleColorScheme === scheme.id}
                    class="candle-scheme-card"
                    class:selected={candleColorScheme === scheme.id}
                    on:click={() => selectCandleColorScheme(scheme.id)}
                  >
                    <span class="candle-preview" aria-hidden="true">
                      <span class="mini-candle">
                        <i class="mini-wick" style={`background:${scheme.wickUp}`}></i>
                        <b class="mini-body" style={`background:${scheme.up};border-color:${scheme.borderUp}`}></b>
                      </span>
                      <span class="mini-candle down">
                        <i class="mini-wick" style={`background:${scheme.wickDown}`}></i>
                        <b class="mini-body" style={`background:${scheme.down};border-color:${scheme.borderDown}`}></b>
                      </span>
                    </span>
                    <span class="candle-scheme-meta">
                      <strong>{scheme.name}</strong>
                      <em>{scheme.tag}</em>
                    </span>
                  </button>
                {/each}
              </div>
            </div>
            <div class="settings-section">
              <div class="settings-section-title">右侧盘口 / 筹码叠加</div>
              <div class="settings-mode-list" role="radiogroup" aria-label="右侧盘口 / 筹码叠加">
                {#each RIGHT_OVERLAY_OPTIONS as option (option.id)}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={rightOverlayMode === option.id}
                    class="settings-mode-item"
                    class:selected={rightOverlayMode === option.id}
                    on:click={() => selectRightOverlayMode(option.id)}
                  >
                    <strong>{option.name}</strong>
                    <span>{option.desc}</span>
                  </button>
                {/each}
              </div>
            </div>
            <div class="settings-section">
              <div class="settings-toggle-row">
                <div>
                  <strong>CVD 累计量价净差</strong>
                  <span>在成交量区叠加趋势折线与背离提示</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showCvd}
                  class="settings-switch"
                  class:on={showCvd}
                  on:click={toggleShowCvd}
                >
                  {showCvd ? '已开启' : '已关闭'}
                </button>
              </div>
            </div>
            <div class="settings-section">
              <div class="settings-section-title">Harness 接入（MCP / Skill）</div>
              <div class="settings-snippet">
                <div class="settings-snippet-head">
                  <span>MCP 配置</span>
                  <button
                    type="button"
                    class="settings-copy-btn"
                    on:click={() => void copySnippet('mcp', MCP_CONFIG_SNIPPET)}
                  >
                    {copiedSnippet === 'mcp' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre class="settings-snippet-code">{MCP_CONFIG_SNIPPET}</pre>
              </div>
              <div class="settings-snippet">
                <div class="settings-snippet-head">
                  <span>Skill / 本地接口</span>
                  <button
                    type="button"
                    class="settings-copy-btn"
                    on:click={() => void copySnippet('skill', SKILL_INSTALL_SNIPPET)}
                  >
                    {copiedSnippet === 'skill' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre class="settings-snippet-code">{SKILL_INSTALL_SNIPPET}</pre>
              </div>
            </div>
          </div>
        {/if}
      </div>
    </div>
  </header>

  {#if showManualToken && !auth?.authenticated}
    <section class="manual-token">
      <input bind:value={manualToken} placeholder="粘贴 access_token；仅保存在内存，不写入文件" type="password" />
      <button on:click={useManualToken}>使用 Token</button>
    </section>
  {/if}

  <section class="control-strip">
    <div class="symbol-box">
      <div class="symbol-input-row">
        <input
          id="symbol"
          bind:value={symbol}
          on:blur={normalizeInput}
          on:keydown={(e) => {
            if (e.key === 'Enter') void loadAnalysis();
          }}
          placeholder="588170、SH.588170 或 XAUUSD"
          spellcheck="false"
        />
        <div class="normalized" title="支持 A 股 / ETF 与 FX 外汇贵金属">{normalizedSymbol}</div>
      </div>
    </div>
    <div class="actions">
      <button class="primary compact-action" disabled={loading} on:click={loadAnalysis}>
        {loading ? '加载中…' : '加载并分析'}
      </button>
      <button class="compact-action" on:click={loadDemo}>演示数据</button>
      <button class="compact-action realtime" class:stop={realtimeRunning} on:click={toggleRealtime}>
        {realtimeRunning ? '停止实时' : '启动实时'}
      </button>
      {#if alternateRecentSymbols.length}
        <div class="recent-symbols" aria-label="历史标的">
          {#each alternateRecentSymbols as item (item)}
            <button
              type="button"
              class="recent-symbol-chip"
              disabled={loading}
              title={`快速切换到 ${item}`}
              on:click={() => quickSwitchSymbol(item)}
            >
              {item}
            </button>
          {/each}
        </div>
      {/if}
    </div>
    {#if analysis}
      <div class="overall-inline" title={analysis.summary.join('\n')}>
        {#if globalQuoteStats}
          <div class="global-quote-box" title={globalQuoteStats.previousClose ? `昨收 ${displayPrice(globalQuoteStats.previousClose)}` : '暂无昨收基准'}>
            <strong class="global-quote-price {signedClass(globalQuoteStats.previousClosePct)}">
              {displayPrice(globalQuoteStats.price)}
            </strong>
            <div class="global-quote-deltas">
              {#if globalQuoteStats.previousClosePct !== null}
                <em class={signedClass(globalQuoteStats.previousClosePct)}>昨 {globalQuoteStats.previousClosePct >= 0 ? '+' : ''}{globalQuoteStats.previousClosePct.toFixed(2)}%</em>
              {/if}
            </div>
          </div>
        {/if}
        <div class="overall-inline-meta">
          <strong>{analysis.display_name ?? analysis.symbol}</strong>
          <span>{analysis.symbol} · {formatTime(analysis.generated_at)}{forexMode ? ' · FX模式' : ''}</span>
        </div>
        <div class="overall-inline-score {scoreClass(analysis.overall_score)}">
          <b>{analysis.overall_score.toFixed(1)}</b>
          <em>{analysis.overall_state}</em>
        </div>
      </div>
    {:else}
      <div class="overall-inline empty">
        <span class="subdued">输入代码加载行情，或切换演示数据 / 板块分析</span>
      </div>
    {/if}
  </section>

  {#if errorMessage}
    <div class="message error compact-message">
      <span>{errorMessage}</span>
      <button type="button" class="msg-close" aria-label="关闭" on:click={() => (errorMessage = '')}>×</button>
    </div>
  {/if}
  {#if noticeMessage}
    <div class="message notice compact-message">
      <span>{noticeMessage}</span>
      <button type="button" class="msg-close" aria-label="关闭" on:click={() => (noticeMessage = '')}>×</button>
    </div>
  {/if}

  <div class="tab-workspace">
    {#if activeTab === 'sector'}
      <section class="panel sector-flow-panel tab-pane">
        <div class="sector-top-bar">
          <div class="sector-title-group">
            <h3>板块资金流向</h3>
            <div class="segmented">
              <button type="button" class:active={sectorDimension === 'industry'} on:click={() => switchSectorDimension('industry')}>行业</button>
              <button type="button" class:active={sectorDimension === 'concept'} on:click={() => switchSectorDimension('concept')}>概念</button>
            </div>
            <button type="button" class="mini-action" disabled={sectorLoading} on:click={() => { void loadSectorFlows(true); void loadSectorFlowSeriesData(); void loadMarketIndicesData(true); }}>
              {sectorLoading ? '刷新中…' : '刷新'}
            </button>
          </div>
          <div class="sector-toolbar-inline">
            <input bind:value={sectorSearch} placeholder="搜索板块 / 代码 / 领涨股" spellcheck="false" />
            <button type="button" class="sort-toggle" on:click={() => (sectorSortAscending = !sectorSortAscending)}>
              净额 {sectorSortAscending ? '↑' : '↓'}
            </button>
            <span class="subdued">{sectorData ? `${visibleSectors.length}/${sectorData.count}` : '--'}</span>
          </div>
        </div>

        {#if marketIndices?.indices.length}
          <div class="market-indices-strip" aria-label="主要指数行情">
            <div class="index-group">
              <span class="index-group-label">A股</span>
              {#each marketIndices.indices.filter((idx) => idx.group === 'cn') as idx (idx.code)}
                <div class="index-chip" title={`${idx.name} (${idx.code})`}>
                  <span class="index-name">{idx.name}</span>
                  <strong>{idx.price.toFixed(2)}</strong>
                  <em class={signedClass(idx.change_pct)}>{idx.change_pct >= 0 ? '+' : ''}{idx.change_pct.toFixed(2)}%</em>
                </div>
              {/each}
            </div>
            <div class="index-group">
              <span class="index-group-label">日韩</span>
              {#each marketIndices.indices.filter((idx) => idx.group === 'jk') as idx (idx.code)}
                <div class="index-chip" title={`${idx.name} (${idx.code})${idx.updated_at_text ? ` · ${idx.updated_at_text}` : ''}`}>
                  <span class="index-name">{idx.name}</span>
                  <strong>{idx.price.toFixed(2)}</strong>
                  <em class={signedClass(idx.change_pct)}>{idx.change_pct >= 0 ? '+' : ''}{idx.change_pct.toFixed(2)}%</em>
                </div>
              {/each}
            </div>
          </div>
        {:else if marketIndicesError}
          <div class="subdued">指数行情暂不可用：{marketIndicesError}</div>
        {/if}

        {#if sectorError}
          <div class="message error sector-message compact-message"><span>{sectorError}</span></div>
        {/if}

        {#if sectorData}
          <div class="sector-summary">
            <div><span>净流入 / 净流出</span><strong><span class="positive">{sectorPositiveCount}</span> / <span class="negative">{sectorNegativeCount}</span></strong></div>
            <div><span>榜单净额合计</span><strong class={signedClass(sectorNetTotal)}>{formatAmount(sectorNetTotal)}</strong></div>
            <div><span>最强板块</span><strong>{strongestSector ? `${strongestSector.name} ${formatAmount(strongestSector.net_inflow)}` : '--'}</strong></div>
            <div><span>最弱板块</span><strong>{weakestSector ? `${weakestSector.name} ${formatAmount(weakestSector.net_inflow)}` : '--'}</strong></div>
            <div><span>抓取时间</span><strong>{formatTime(sectorData.generated_at)}</strong></div>
          </div>

          <div class="sector-layout-3col">
            <div id="sector-series" class="sector-series-block">
              <div class="sector-series-head">
                <div>
                  <h4>全板块分钟净额走势</h4>
                  <span>每 1m 采样 · 极端值对数压缩</span>
                </div>
                {#if sectorSeries}<em>{formatTime(sectorSeries.last_time_ms)}</em>{/if}
              </div>
              {#if sectorSeries}
                <SectorFlowLines data={sectorSeries} compact={true} />
              {:else if sectorSeriesError}
                <div class="empty-state sector-empty">{sectorSeriesError}</div>
              {:else}
                <div class="empty-state sector-empty">正在读取板块分钟资金序列…</div>
              {/if}
            </div>

            <div class="sector-table-wrap">
              <div class="sector-row sector-head">
                <span>板块</span>
                <span>均涨跌</span>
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
              {:else}
                <div class="empty-state sector-detail-empty">选择一个板块后显示买卖两侧 Top5。</div>
              {/if}
            </aside>
          </div>
          <div class="sector-footer-note">
            数据源：{sectorData.source} · 约每 60 秒自动刷新 · 新浪与富途的“主力”划分口径可能不同
          </div>
        {:else if sectorLoading}
          <div class="empty-state sector-empty">正在加载板块资金流向…</div>
        {:else}
          <div class="empty-state sector-empty">板块资金流向暂不可用。</div>
        {/if}
      </section>
    {:else if !analysis}
      <section class="welcome panel tab-pane">
        <h2>从 588170 或 XAUUSD 开始验证</h2>
        <p>先授权富途账号，输入 A 股 / ETF 代码或 XAUUSD 等外汇贵金属代码，然后点击“加载并分析”。也可以点击“演示数据”或切换到“板块分析”。</p>
      </section>
    {:else if activeTab === 'multi-k'}
      <div class="dashboard-grid timeframe-grid tab-pane">
        <section class="panel chart-panel wide" id="intraday-section">
          <div class="panel-header compact-header">
            <div class="panel-title-inline">
              <h3>{activeTimeframeConfig.label} K 线</h3>
              <span class="subdued">Multi-timeframe PA</span>
            </div>
            <div class="intraday-header-tools">
              <button type="button" class="mini-action" disabled={timeframeLoading[selectedTimeframe] || demoMode} on:click={refreshSelectedTimeframe}>
                {timeframeLoading[selectedTimeframe] ? '刷新中…' : '刷新'}
              </button>
              {#if timeframeAnalysis}
                <div class="pill {scoreClass(timeframeAnalysis.score)}">{timeframeAnalysis.state} · {timeframeAnalysis.score}</div>
              {:else}
                <div class="pill neutral">{timeframeAnalysisPending ? 'PA 分析中…' : '等待数据'}</div>
              {/if}
            </div>
          </div>
          <div class="timeframe-strip" aria-label="K 线周期一览">
            {#each timeframeGroups as group}
              <div class="timeframe-group">
                <span>{group.label}</span>
                {#each group.items as item}
                  <button
                    type="button"
                    class:active={selectedTimeframe === item.key}
                    class:loading={timeframeLoading[item.key]}
                    title={`${item.label} K 线；${item.pushPeriod ? '已接入实时推送，首次选择才请求 REST' : '秒级按需低频刷新，避免频繁调用 API'}`}
                    on:click={() => selectTimeframe(item.key)}
                  >
                    {item.shortLabel}
                    {#if timeframeNetworkLoaded[item.key]}<i></i>{/if}
                  </button>
                {/each}
              </div>
            {/each}
          </div>
          {#key analysis.symbol}
          <CandleChart
            candles={activeTimeframeCandles}
            height={260}
            fillHeight={true}
            intraday={activeTimeframeConfig.subdaily}
            overlays={timeframeDisplayLines}
            markers={timeframeDisplayMarkers}
            visibleBars={activeTimeframeConfig.visibleBars}
            resetKey={`${analysis.symbol}-${selectedTimeframe}`}
            countdownText={activeTimeframeConfig.subdaily ? timeframeCountdown : ''}
            orderBook={activeTimeframeConfig.subdaily && orderBookSupported ? liveOrderBook : null}
            multiDayVolume={volumeSupported && activeTimeframeConfig.subdaily}
            showVolume={volumeSupported}
            priceDigits={priceDigits}
            symbol={analysis.symbol}
            reserveOrderBookSpace={activeTimeframeConfig.subdaily && orderBookSupported}
            showSessionOpenLine={activeTimeframeConfig.subdaily && (overlayToggles['5m:session-open'] ?? false)}
            showPreviousCloseLine={activeTimeframeConfig.subdaily && (overlayToggles['5m:prev-close'] ?? false)}
            secondsVisible={isSubminuteTimeframe(selectedTimeframe)}
            viewScaleKey={`${analysis.symbol}-${selectedTimeframe}`}
            livePrice={liveQuotePrice}
            colorScheme={candleColorScheme}
            rightOverlayMode={rightOverlayMode}
            showCvd={showCvd}
            orderflow={liveOrderflow}
            onNearLeftEdge={() => void loadEarlierTimeframeHistory()}
            onCandleClick={tradeMarkMode !== 'off' ? (payload) => void handleCandleMarkClick(payload) : undefined}
          />
          {/key}
          {#if activeTimeframeConfig.subdaily && rightOverlayMode === 'orderbook'}
            {#if !orderBookSupported}
              <div class="book-inline-status">该市场不提供盘口 / 逐笔委托数据；K 线仍通过 WebSocket 实时更新。</div>
            {:else if orderBookError}
              <div class="inline-warning">{orderBookError}</div>
            {:else if !liveOrderBook}
              <div class="book-inline-status">等待买一 / 卖一盘口数据；获取成功后会直接叠加到 K 线右侧。</div>
            {/if}
          {/if}
          {#if timeframeErrors[selectedTimeframe]}
            <div class="inline-warning">{timeframeErrors[selectedTimeframe]}</div>
          {:else if !timeframeLoading[selectedTimeframe] && activeTimeframeCandles.length === 0}
            <div class="book-inline-status">该周期暂无数据；秒级 K 线取决于市场、品类和行情权限。已加载周期只缓存当前标的，切换时不会重复请求。</div>
          {/if}
          {#if timeframeAnalysis}
            <div class="pa-dynamic-zone">
              <div class="pa-dynamic-col">
                <h4>证据</h4>
                <ul>{#each timeframeAnalysis.evidence as item}<li>{item}</li>{/each}</ul>
              </div>
              {#if timeframeAnalysis.risks.length}
                <div class="pa-dynamic-col">
                  <h4>风险</h4>
                  <ul class="risk">{#each timeframeAnalysis.risks as item}<li>{item}</li>{/each}</ul>
                </div>
              {/if}
            </div>
          {/if}
        </section>

        <aside class="panel analysis-panel">
          <div class="panel-header compact analysis-top-bar">
            <div class="analysis-title-group">
              <h3>{activeTimeframeConfig.shortLabel} PA</h3>
              <span class="confidence stable-confidence" class:syncing={timeframeOverlayPending || timeframeAnalysisPending}>
                置信度 {timeframeAnalysis?.confidence ?? '--'}
                <i class="sync-dot" aria-hidden="true"></i>
              </span>
            </div>
            <div class="agy-cta-group">
              <button
                type="button"
                class="gemini-cta-btn"
                disabled={agyRunning}
                title="使用当前选定模型独立分析局部盘面、五档盘口与量价资金"
                on:click={() => void runAgyEnhance()}
              >
                {agyButtonLabel}
              </button>
              <button
                type="button"
                class="agy-settings-icon-btn"
                title="切换模型或配置本地 agy CLI"
                on:click={() => void openAgyModal()}
              >
                ▾
              </button>
            </div>
          </div>

          <div class="analysis-subtabs" role="tablist" aria-label="右侧分析视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={analysisPanelTab === 'strategy'}
              class:active={analysisPanelTab === 'strategy'}
              on:click={() => selectAnalysisPanelTab('strategy')}
            >
              策略
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analysisPanelTab === 'metrics'}
              class:active={analysisPanelTab === 'metrics'}
              on:click={() => selectAnalysisPanelTab('metrics')}
            >
              指标
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analysisPanelTab === 'layers'}
              class:active={analysisPanelTab === 'layers'}
              on:click={() => selectAnalysisPanelTab('layers')}
            >
              图层
            </button>
          </div>

          {#if analysisPanelTab === 'strategy'}
            {#if agyRunning}
              <div class="inline-agy-status">
                正在使用 {formatAgyModelLabel(agyModel, agyModels)} 分析中 · {agyElapsedSecs}s（High/XHigh 模型通常耗时 40-120s）
              </div>
            {/if}
            {#if agyError && !showAgyModal}
              <div class="inline-agy-error">
                <span>{agyError}</span>
                <button type="button" on:click={() => void openAgyModal()}>设置</button>
              </div>
            {/if}
            {#if activeAgyEntry}
              <div class="strategy-view-switch">
                <button
                  type="button"
                  class:active={strategyCardView === 'enhanced'}
                  on:click={() => { strategyCardView = 'enhanced'; }}
                >
                  {formatAgyModelLabel(activeAgyEntry.model ?? '', agyModels)} 报告
                </button>
                <button
                  type="button"
                  class:active={strategyCardView === 'builtin'}
                  on:click={() => { strategyCardView = 'builtin'; }}
                >
                  内置策略
                </button>
              </div>
            {/if}

            {#if activeAgyEntry && strategyCardView === 'enhanced'}
              {#if activeAgyPlan}
                <div class="strategy-action-card agy-enhanced-card">
                  <div class="strategy-action-header">
                    <div class="agy-header-left">
                      <span class="strategy-title">
                        {formatAgyModelLabel(activeAgyEntry.model ?? '', agyModels)} · {(activeAgyEntry.durationMs / 1000).toFixed(0)}s
                      </span>
                      {#if activeAgyHistory.length > 1}
                        <div class="agy-history-nav" aria-label="切换本次与历史 AI 分析">
                          <button
                            type="button"
                            class="agy-nav-btn"
                            disabled={clampedAgyViewIndex >= activeAgyHistory.length - 1}
                            title="查看上一次分析"
                            on:click={() => { agyViewIndex = Math.min(activeAgyHistory.length - 1, clampedAgyViewIndex + 1); }}
                          >
                            ‹
                          </button>
                          <span class="agy-nav-label">
                            {clampedAgyViewIndex === 0 ? '本次' : clampedAgyViewIndex === 1 ? '上次' : `前${clampedAgyViewIndex}次`}
                          </span>
                          <button
                            type="button"
                            class="agy-nav-btn"
                            disabled={clampedAgyViewIndex <= 0}
                            title="查看更新一次分析"
                            on:click={() => { agyViewIndex = Math.max(0, clampedAgyViewIndex - 1); }}
                          >
                            ›
                          </button>
                        </div>
                      {/if}
                    </div>
                    <em class={`strategy-badge tone-${activeAgyPlan.tone}`}>{activeAgyPlan.stanceLabel}</em>
                  </div>
                  {#if activeAgyPlan.headline}
                    <div class="agy-headline">{activeAgyPlan.headline}</div>
                  {/if}
                  {#if activeAgyPlan.observations.length}
                    <div class="strategy-signals">
                      {#each activeAgyPlan.observations as obs}
                        <span class={`strategy-chip tone-${obs.tone}`}>
                          <i>{obs.label}</i><b>{obs.value}</b>
                        </span>
                      {/each}
                    </div>
                  {/if}
                  {#if activeAgyPlan.levels.length}
                    <div class="strategy-zones">
                      {#each activeAgyPlan.levels as lv}
                        <div class={`strategy-zone-item ${lv.kind === 'resistance' ? 'sell' : lv.kind === 'support' ? 'buy' : lv.kind === 'stop' ? 'stop' : 'trigger'}`}>
                          <span>{lv.label}</span>
                          <strong>{formatStrategyZone(lv.low, lv.high)}</strong>
                          {#if lv.reason}
                            <small title={lv.reason}>{lv.reason}</small>
                          {/if}
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if activeAgyPlan.scenarios.length}
                    <div class="agy-scenarios">
                      {#each activeAgyPlan.scenarios as sc}
                        <div class={`agy-scenario-item tone-${sc.tone}`}>
                          <div class="agy-scenario-head">
                            <em>{sc.title}</em>
                            {#if sc.trigger}
                              <span>{sc.trigger}</span>
                            {/if}
                          </div>
                          {#if sc.action}
                            <div class="agy-scenario-action">{sc.action}</div>
                          {/if}
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if activeAgyPlan.riskNote}
                    <div class="agy-correction-note">风控：{activeAgyPlan.riskNote}</div>
                  {/if}
                  <div class="inline-enhanced-meta embedded">
                    <span>{formatTime(activeAgyEntry.computedAtMs)}{activeAgyPlan.confidence ? ` · 置信度 ${activeAgyPlan.confidence}` : ''}{activeAgyPlan.levels.length ? ' · 关键位已画线' : ''}</span>
                    <div class="inline-enhanced-actions">
                      <button type="button" on:click={() => void copyAgyText('result')}>{agyCopied === 'result' ? '已复制' : 'JSON'}</button>
                      <button type="button" on:click={() => { showAgyModal = true; }}>详情</button>
                    </div>
                  </div>
                </div>
              {:else}
                <div class="inline-enhanced-report">
                  <div class="inline-enhanced-meta">
                    <div class="agy-header-left">
                      <span>{formatTime(activeAgyEntry.computedAtMs)} · {(activeAgyEntry.durationMs / 1000).toFixed(1)}s</span>
                      {#if activeAgyHistory.length > 1}
                        <div class="agy-history-nav" aria-label="切换本次与历史 AI 分析">
                          <button
                            type="button"
                            class="agy-nav-btn"
                            disabled={clampedAgyViewIndex >= activeAgyHistory.length - 1}
                            title="查看上一次分析"
                            on:click={() => { agyViewIndex = Math.min(activeAgyHistory.length - 1, clampedAgyViewIndex + 1); }}
                          >
                            ‹
                          </button>
                          <span class="agy-nav-label">
                            {clampedAgyViewIndex === 0 ? '本次' : clampedAgyViewIndex === 1 ? '上次' : `前${clampedAgyViewIndex}次`}
                          </span>
                          <button
                            type="button"
                            class="agy-nav-btn"
                            disabled={clampedAgyViewIndex <= 0}
                            title="查看更新一次分析"
                            on:click={() => { agyViewIndex = Math.max(0, clampedAgyViewIndex - 1); }}
                          >
                            ›
                          </button>
                        </div>
                      {/if}
                    </div>
                    <div class="inline-enhanced-actions">
                      <button type="button" on:click={() => void copyAgyText('result')}>{agyCopied === 'result' ? '已复制' : '复制'}</button>
                      <button type="button" on:click={() => { showAgyModal = true; }}>放大</button>
                    </div>
                  </div>
                  <pre class="inline-enhanced-body">{activeAgyEntry.output}</pre>
                </div>
              {/if}
            {:else if strategyActionPlan?.ready}
              <div class="strategy-action-card">
                <div class="strategy-action-header">
                  <span class="strategy-title">1D → 60m/15m → 5m</span>
                  <em class={`strategy-badge tone-${strategyActionPlan.actionTone}`}>{strategyActionPlan.actionBadge}</em>
                </div>
                {#if strategyActionPlan.signals.length}
                  <div class="strategy-signals">
                    {#each strategyActionPlan.signals as sig}
                      <span class={`strategy-chip tone-${sig.tone}`}>
                        <i>{sig.label}</i><b>{sig.value}</b>
                      </span>
                    {/each}
                  </div>
                {/if}
                <div class="strategy-zones">
                  {#if strategyActionPlan.sellZone}
                    <div class="strategy-zone-item sell">
                      <span>{strategyActionPlan.sellZone.label}</span>
                      <strong>{formatStrategyZone(strategyActionPlan.sellZone.low, strategyActionPlan.sellZone.high)}</strong>
                      <small>{strategyActionPlan.sellZone.sources.join(' · ')}</small>
                    </div>
                  {/if}
                  {#if strategyActionPlan.buyZone1}
                    <div class="strategy-zone-item buy">
                      <span>{strategyActionPlan.buyZone1.label}</span>
                      <strong>{formatStrategyZone(strategyActionPlan.buyZone1.low, strategyActionPlan.buyZone1.high)}</strong>
                      <small>{strategyActionPlan.buyZone1.sources.join(' · ')}</small>
                    </div>
                  {/if}
                  {#if strategyActionPlan.buyZone2}
                    <div class="strategy-zone-item buy">
                      <span>{strategyActionPlan.buyZone2.label}</span>
                      <strong>{formatStrategyZone(strategyActionPlan.buyZone2.low, strategyActionPlan.buyZone2.high)}</strong>
                      <small>{strategyActionPlan.buyZone2.sources.join(' · ')}</small>
                    </div>
                  {/if}
                  {#if strategyActionPlan.confirmAddPrice !== null || strategyActionPlan.invalidationPrice !== null}
                    <div class="strategy-zone-item trigger">
                      <span>转强加仓 / 失效位</span>
                      <strong>
                        {strategyActionPlan.confirmAddPrice !== null ? formatPrice(strategyActionPlan.confirmAddPrice, priceDigits) : '--'}
                        /
                        {strategyActionPlan.invalidationPrice !== null ? formatPrice(strategyActionPlan.invalidationPrice, priceDigits) : '--'}
                      </strong>
                      <small>{strategyActionPlan.invalidationCondition}</small>
                    </div>
                  {/if}
                </div>
                <ul class="strategy-rules">
                  {#each strategyActionPlan.rules as rule}
                    <li>{rule}</li>
                  {/each}
                </ul>
              </div>
            {:else}
              <div class="empty-state pa-loading">
                正在补齐 1D / 60m / 15m / 5m 周期数据以生成定量策略…
              </div>
            {/if}

            <div class="strategy-quick-bar">
              <span>图上目标价</span>
              <div class="strategy-quick-actions">
                <button type="button" class:active={showTargetPrices} on:click={toggleShowTargetPrices}>
                  {showTargetPrices ? '显示中' : '关闭'}
                </button>
                <button type="button" disabled={!showTargetPrices || activeTimeframeCandles.length < 6} on:click={refreshActiveTargetPrices}>
                  重算
                </button>
              </div>
            </div>
          {:else if analysisPanelTab === 'metrics'}
            {#if timeframeAnalysis}
              <div class="pa-mtf-summary">
                <div class="pa-mtf-row">
                  <span>高周期背景</span>
                  <strong>
                    {timeframeAnalysis.htf_context ?? '当前周期独立评估'}
                    {#if timeframeAnalysis.alignment === 'aligned'}
                      <em class="pa-align-badge aligned">共振</em>
                    {:else if timeframeAnalysis.alignment === 'counter'}
                      <em class="pa-align-badge counter">冲突</em>
                    {/if}
                  </strong>
                </div>
                {#if timeframeAnalysis.key_location}
                  <div class="pa-mtf-row">
                    <span>关键位置</span>
                    <strong>{timeframeAnalysis.key_location}</strong>
                  </div>
                {/if}
                {#if timeframeAnalysis.ltf_trigger}
                  <div class="pa-mtf-row">
                    <span>本级执行</span>
                    <strong>{timeframeAnalysis.ltf_trigger}</strong>
                  </div>
                {/if}
              </div>
              <div class="metric-grid">
                <div><span>本级结构</span><strong>{timeframeAnalysis.structure}</strong></div>
                <div>
                  <span>收盘 / 较昨收</span>
                  <strong class="session-price-metric">
                    <span>{displayPrice(activeSessionStats?.close ?? timeframeAnalysis.close)}</span>
                    {#if activeSessionStats && activeTimeframeConfig.subdaily && activeSessionStats.previousClosePct !== null}
                      <em class={signedClass(activeSessionStats.previousClosePct)}>昨 {activeSessionStats.previousClosePct >= 0 ? '+' : ''}{activeSessionStats.previousClosePct.toFixed(2)}%</em>
                    {/if}
                  </strong>
                </div>
                {#if vwapSupportedForSelected}
                  <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:vwap']} on:click={() => toggleOverlay('5m:vwap')}>
                    <span>日内 VWAP · 画线</span><strong>{displayPrice(timeframeAnalysis.vwap)}</strong>
                  </button>
                  <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:vwap']} on:click={() => toggleOverlay('5m:vwap')}>
                    <span>偏离 VWAP · 画线</span><strong class={signedClass(timeframeAnalysis.vwap_distance_pct)}>{formatPercent(timeframeAnalysis.vwap_distance_pct)}</strong>
                  </button>
                {:else if activeTimeframeConfig.subdaily && !volumeSupported}
                  <div><span>VWAP / 量能</span><strong>不适用</strong></div>
                {/if}
                <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:fibonacci']} on:click={() => toggleOverlay('5m:fibonacci')}>
                  <span>Fib 波段 · 画线</span><strong>{timeframeAnalysis.active_fib_summary ?? '无显著波段'}</strong>
                </button>
                <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:ma']} on:click={() => toggleOverlay('5m:ma')}>
                  <span>EMA20 / EMA50 · 画线</span><strong>{displayPrice(timeframeAnalysis.ma_fast)} / {displayPrice(timeframeAnalysis.ma_slow)}</strong>
                </button>
                {#if volumeSupported}
                  <div><span>量能比</span><strong>{timeframeAnalysis.volume_ratio?.toFixed(2) ?? '--'}x</strong></div>
                {/if}
                <div>
                  <span>RSI14 / ATR</span>
                  <strong>{timeframeAnalysis.rsi14?.toFixed(1) ?? '--'}{timeframeAnalysis.atr_pct ? ` · ${timeframeAnalysis.atr_pct.toFixed(2)}%` : ''}</strong>
                </div>
                <button type="button" class="metric-card clickable" class:active={overlayToggles['5m:range']} on:click={() => toggleOverlay('5m:range')}>
                  <span>关键高低点 · 画线</span>
                  <strong>{timeframeAnalysis.key_level_status ?? (timeframeAnalysis.breakout ? '突破' : timeframeAnalysis.breakdown ? '跌破' : '区间内')}</strong>
                </button>
              </div>
            {:else}
              <div class="empty-state pa-loading">
                {activeTimeframeCandles.length ? '正在异步计算多周期 PA 结构…' : '等待当前周期 K 线数据…'}
              </div>
            {/if}
          {:else}
            <div class="layers-group">
              <div class="overlay-control-row">
                <span>结构源</span>
                {#each paAnchorOptions as option}
                  <button
                    type="button"
                    class:active={paAnchorMode === option.value}
                    title={option.hint}
                    on:click={() => setPaAnchorMode(option.value)}
                  >
                    {option.label}
                  </button>
                {/each}
              </div>
              <div class="overlay-control-row">
                <span>自动标记</span>
                <button type="button" class:active={overlayToggles['5m:triangle']} on:click={() => toggleOverlay('5m:triangle')}>三角</button>
                <button type="button" class:active={overlayToggles['5m:channel']} on:click={() => toggleOverlay('5m:channel')}>通道</button>
                <button type="button" class:active={overlayToggles['5m:fibonacci']} on:click={() => toggleOverlay('5m:fibonacci')}>斐波那契</button>
                <button type="button" class:active={overlayToggles['5m:pa']} on:click={() => toggleOverlay('5m:pa')}>PA标注</button>
                <button type="button" class:active={overlayToggles['5m:compact-labels']} on:click={() => toggleOverlay('5m:compact-labels')} title="保留关键标记，隐藏重复或低优先级文字">简洁</button>
                <PriceActionHelp />
              </div>
              <div class="overlay-control-row">
                <span>目标价</span>
                <button
                  type="button"
                  class:active={showTargetPrices}
                  title="开启后使用缓存的目标价与失效位，仅在点击重算时更新"
                  on:click={toggleShowTargetPrices}
                >
                  {showTargetPrices ? '显示中' : '关闭'}
                </button>
                <button
                  type="button"
                  disabled={!showTargetPrices || activeTimeframeCandles.length < 6}
                  title="按当前最新 K 线重新计算并覆盖缓存目标价"
                  on:click={refreshActiveTargetPrices}
                >
                  重算
                </button>
                {#if cachedTargetPriceEntry}
                  <small class="target-cache-meta">
                    {cachedTargetPriceEntry.plan.modeLabel} · {targetStatusLabel(cachedTargetPriceStatus)}
                    {#if cachedTargetPriceEntry.plan.lowRrWarning}
                      · RR不足
                    {:else if cachedTargetPriceEntry.plan.rr2 !== null}
                      · RR {cachedTargetPriceEntry.plan.rr2.toFixed(1)}
                    {/if}
                  </small>
                {/if}
              </div>
              <div class="overlay-control-row">
                <span>参考线</span>
                <button type="button" class:active={overlayToggles['5m:session-open']} on:click={() => toggleOverlay('5m:session-open')}>开盘价</button>
                <button type="button" class:active={overlayToggles['5m:prev-close']} on:click={() => toggleOverlay('5m:prev-close')}>昨收价</button>
              </div>
              <div class="overlay-control-row">
                <span>筹码/量流</span>
                {#each RIGHT_OVERLAY_OPTIONS as option (option.id)}
                  <button
                    type="button"
                    class:active={rightOverlayMode === option.id}
                    title={option.desc}
                    on:click={() => selectRightOverlayMode(option.id)}
                  >
                    {option.name}
                  </button>
                {/each}
                <button
                  type="button"
                  class:active={showCvd}
                  title="在成交量区叠加累计量价净差 CVD 曲线"
                  on:click={toggleShowCvd}
                >
                  CVD
                </button>
              </div>
            </div>
          {/if}
          <div class="subdued overlay-pending stable-pending" class:overlay-pending-hidden={!timeframeOverlayPending}>PA 标注异步更新中…</div>
        </aside>
      </div>
    {:else if activeTab === 'long-term'}
      <div class="longterm-tab-pane tab-pane">
        <section class="quant-grid">
          <div class="panel quant-chart-panel">
            <div class="panel-header compact-header">
              <div class="panel-title-inline">
                <h3>{longTermChartView === 'daily' ? '日线技术 / 量化分析' : '月线历史 K 线'}</h3>
                <span class="subdued">Long-term Structure</span>
              </div>
              <div class="longterm-view-tools">
                <div class="longterm-view-switch" role="tablist" aria-label="中长线图表周期">
                  <button type="button" class:active={longTermChartView === 'daily'} on:click={() => setLongTermChartView('daily')}>日线</button>
                  <button type="button" class:active={longTermChartView === 'monthly'} on:click={() => setLongTermChartView('monthly')}>月线</button>
                </div>
                {#if longTermChartView === 'daily'}
                  <div class="pill {scoreClass(analysis.quant.direction_score)}">
                    {analysis.quant.regime} · 方向 {analysis.quant.direction_score}
                  </div>
                {:else}
                  <div class="pill {scoreClass(analysis.monthly.score)}">{analysis.monthly.trend} · {analysis.monthly.score}</div>
                {/if}
              </div>
            </div>
            {#if longTermChartView === 'daily'}
              {#if analysis.quant.available && completedDailyCandles(analysis).length}
                {#key `daily-${analysis.symbol}`}
                  <CandleChart
                    candles={completedDailyCandles(analysis)}
                    height={220}
                    fillHeight={true}
                    intraday={false}
                    overlays={dailyDisplayLines}
                    markers={dailyDisplayMarkers}
                    showVolume={volumeSupported}
                    priceDigits={priceDigits}
                    symbol={analysis.symbol}
                    viewScaleKey={`${analysis.symbol}-quant-daily`}
                    colorScheme={candleColorScheme}
                    rightOverlayMode={rightOverlayMode === 'orderbook' ? 'off' : rightOverlayMode}
                    showCvd={showCvd}
                  />
                {/key}
              {:else}
                <div class="empty-state quant-empty">完整日线样本不足，量化面板暂不可用。</div>
              {/if}
              <div class="pa-dynamic-zone compact-notes">
                <div class="pa-dynamic-col">
                  <h4>量化证据</h4>
                  <ul>{#each analysis.quant.evidence.slice(0, 5) as item}<li>{item}</li>{/each}</ul>
                </div>
                <div class="pa-dynamic-col">
                  <h4>风险与限制</h4>
                  <ul class="risk">
                    {#each [...analysis.quant.risks, ...analysis.quant.limitations].slice(0, 6) as item}<li>{item}</li>{/each}
                  </ul>
                </div>
              </div>
            {:else}
              {#key `monthly-${analysis.symbol}`}
                <CandleChart
                  candles={analysis.monthly_candles}
                  height={220}
                  fillHeight={true}
                  intraday={false}
                  overlays={monthlyChartOverlays.lines}
                  markers={monthlyChartOverlays.markers}
                  showVolume={volumeSupported}
                  priceDigits={priceDigits}
                  symbol={analysis.symbol}
                  viewScaleKey={`${analysis.symbol}-monthly-panel`}
                  colorScheme={candleColorScheme}
                  rightOverlayMode={rightOverlayMode === 'orderbook' ? 'off' : rightOverlayMode}
                  showCvd={showCvd}
                />
              {/key}
              <div class="pa-dynamic-zone compact-notes">
                <div class="pa-dynamic-col">
                  <h4>月线证据</h4>
                  <ul>{#each analysis.monthly.evidence as item}<li>{item}</li>{/each}</ul>
                </div>
                {#if analysis.monthly.risks.length}
                  <div class="pa-dynamic-col">
                    <h4>月线风险</h4>
                    <ul class="risk">{#each analysis.monthly.risks as item}<li>{item}</li>{/each}</ul>
                  </div>
                {/if}
              </div>
            {/if}
          </div>

          <aside class="panel quant-side-panel">
            {#if longTermChartView === 'daily'}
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
                <em>置信度 {analysis.quant.confidence} · 有效因子 {analysis.quant.valid_factor_count}/{analysis.quant.factors.length} · 完整日线 {analysis.quant.completed_bars} 根</em>
              </div>
              <div class="overlay-control-row">
                <span>画线</span>
                <button type="button" class:active={overlayToggles['d:ma']} on:click={() => toggleOverlay('d:ma')}>MA20/60</button>
                <button type="button" class:active={overlayToggles['d:bollinger']} on:click={() => toggleOverlay('d:bollinger')}>布林</button>
                <button type="button" class:active={overlayToggles['d:donchian']} on:click={() => toggleOverlay('d:donchian')}>Donchian</button>
              </div>
              <div class="overlay-control-row">
                <span>标注</span>
                <button type="button" class:active={overlayToggles['d:triangle']} on:click={() => toggleOverlay('d:triangle')}>三角</button>
                <button type="button" class:active={overlayToggles['d:channel']} on:click={() => toggleOverlay('d:channel')}>通道</button>
                <button type="button" class:active={overlayToggles['d:fibonacci']} on:click={() => toggleOverlay('d:fibonacci')}>斐波那契</button>
                <button type="button" class:active={overlayToggles['d:pa']} on:click={() => toggleOverlay('d:pa')}>PA</button>
                <button
                  type="button"
                  class:active={rightOverlayMode === 'volume-profile'}
                  title="可见区间分价成交量分布与 POC"
                  on:click={() => selectRightOverlayMode(rightOverlayMode === 'volume-profile' ? 'off' : 'volume-profile')}
                >
                  VP
                </button>
                <button
                  type="button"
                  class:active={showCvd}
                  title="在成交量区叠加累计量价净差 CVD 曲线"
                  on:click={toggleShowCvd}
                >
                  CVD
                </button>
                <PriceActionHelp />
              </div>

              <div class="event-chips compact-chips">
                {#if analysis.quant.events.length === 0}
                  <span class="event-chip neutral">无新增事件</span>
                {/if}
                {#each analysis.quant.events as event}
                  <span class="event-chip {directionClass(event.direction)}" title={event.description}>
                    {event.label} · {event.strength.toFixed(0)}
                  </span>
                {/each}
              </div>

              <div class="factor-table">
                <div class="factor-row factor-head">
                  <span>因子</span><span>数值</span><span>评分</span><span>贡献</span>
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
            {:else}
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
                  <span>MA3 / MA6 · 点击画线</span><strong>{displayPrice(analysis.monthly.ma3)} / {displayPrice(analysis.monthly.ma6)}</strong>
                </button>
                <button type="button" class="metric-card clickable" class:active={overlayToggles['m:support']} on:click={() => toggleOverlay('m:support')}>
                  <span>支撑 / 压力 · 点击画线</span><strong>{displayPrice(analysis.monthly.support)} / {displayPrice(analysis.monthly.resistance)}</strong>
                </button>
              </div>
              <div class="overlay-control-row">
                <span>自动标记</span>
                <button type="button" class:active={overlayToggles['m:triangle']} on:click={() => toggleOverlay('m:triangle')}>三角</button>
                <button type="button" class:active={overlayToggles['m:channel']} on:click={() => toggleOverlay('m:channel')}>通道</button>
                <button type="button" class:active={overlayToggles['m:fibonacci']} on:click={() => toggleOverlay('m:fibonacci')}>斐波那契</button>
                <button type="button" class:active={overlayToggles['m:pa']} on:click={() => toggleOverlay('m:pa')}>PA</button>
                <button
                  type="button"
                  class:active={rightOverlayMode === 'volume-profile'}
                  title="可见区间分价成交量分布与 POC"
                  on:click={() => selectRightOverlayMode(rightOverlayMode === 'volume-profile' ? 'off' : 'volume-profile')}
                >
                  VP
                </button>
                <button
                  type="button"
                  class:active={showCvd}
                  title="在成交量区叠加累计量价净差 CVD 曲线"
                  on:click={toggleShowCvd}
                >
                  CVD
                </button>
                <PriceActionHelp />
              </div>
            {/if}
          </aside>
        </section>

        <section class="quant-strategy-section">
          <div class="quant-strategies">
            {#each analysis.quant.strategies as strategy}
              <article class="panel strategy-card" title={[strategy.summary, ...strategy.evidence, ...strategy.risks].join('\n')}>
                <div class="strategy-head">
                  <h4>{strategy.label}</h4>
                  <strong class="strategy-state {directionClass(strategy.direction)}">{strategy.state}</strong>
                </div>
                <div class="strategy-meta">
                  <span>{directionText(strategy.direction)}</span>
                  <span>强度 {strategy.strength.toFixed(0)}</span>
                </div>
                {#if strategy.backtest}
                  <div class="backtest-grid">
                    <div><span>策略收益</span><strong class={signedClass(strategy.backtest.total_return_pct)}>{formatPercent(strategy.backtest.total_return_pct)}</strong></div>
                    <div><span>买入持有</span><strong class={signedClass(strategy.backtest.buy_hold_return_pct)}>{formatPercent(strategy.backtest.buy_hold_return_pct)}</strong></div>
                    <div><span>交易/胜率</span><strong>{strategy.backtest.trades}/{formatPercent(strategy.backtest.win_rate_pct, 0)}</strong></div>
                    <div><span>最大回撤</span><strong class="negative">{formatPercent(strategy.backtest.max_drawdown_pct)}</strong></div>
                    <div><span>持仓占比</span><strong>{formatPercent(strategy.backtest.exposure_pct, 0)}</strong></div>
                    <div><span>盈亏比</span><strong>{strategy.backtest.profit_factor?.toFixed(2) ?? '--'}</strong></div>
                  </div>
                {:else}
                  <p class="strategy-summary-compact">{strategy.summary}</p>
                {/if}
              </article>
            {/each}
          </div>
        </section>
      </div>
    {:else if activeTab === 'orderflow'}
      <section class="capital-grid tab-pane" class:single-column={!capitalSupported}>
        {#if capitalSupported}
          <div class="panel capital-panel">
            <div class="panel-header compact-header">
              <div class="panel-title-inline">
                <h3>买卖资金来源代理分析</h3>
                <span class="subdued">Capital Flow</span>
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
            {#if capitalTierRows.length}
              <div class="tier-flow-box">
                <div class="tier-flow-head">
                  <span>买卖盘分档</span>
                  <span>买盘</span>
                  <span>买卖占比</span>
                  <span>卖盘</span>
                  <span>净额</span>
                </div>
                {#each capitalTierRows as row}
                  <div class="tier-flow-row">
                    <span class="tier-label">{row.label}</span>
                    <strong class="up">{formatAmount(row.buy)}</strong>
                    <div class="tier-split-bar" title={`买 ${tierBuyPct(row.buy, row.sell).toFixed(1)}% / 卖 ${(100 - tierBuyPct(row.buy, row.sell)).toFixed(1)}%`}>
                      <i class="buy" style={`width:${tierBuyPct(row.buy, row.sell)}%`}></i>
                      <i class="sell" style={`width:${100 - tierBuyPct(row.buy, row.sell)}%`}></i>
                    </div>
                    <strong class="down">{formatAmount(row.sell)}</strong>
                    <strong class={signedClass(row.net)}>{formatAmount(row.net)}</strong>
                  </div>
                {/each}
              </div>
            {/if}
            <div class="capital-notes-grid">
              <div class="scroll-col">
                <h4>资金证据</h4>
                <ul>{#each analysis.capital.evidence as item}<li>{item}</li>{/each}</ul>
              </div>
              <div class="scroll-col">
                {#if analysis.capital.risks.length}
                  <h4>资金风险 / 接口提示</h4>
                  <ul class="risk">{#each analysis.capital.risks as item}<li>{item}</li>{/each}</ul>
                {/if}
                {#if analysis.capital.errors.length}
                  <details class="errors"><summary>接口错误详情</summary>{#each analysis.capital.errors as item}<p>{item}</p>{/each}</details>
                {/if}
              </div>
            </div>
          </div>
        {/if}

        <div class="panel realtime-panel">
          <div class="panel-header compact">
            <h3>实时订单流</h3>
            <span class:online={realtimeRunning} class="realtime-dot">{realtimeRunning ? '运行中' : '未运行'}</span>
          </div>
          {#if liveOrderflow}
            <div class="live-price">{displayPrice(liveOrderflow.last_price)}</div>
            <div class="metric-grid single">
              <div><span>Tick 数</span><strong>{liveOrderflow.tick_count}</strong></div>
              <div><span>主动买占比</span><strong>{formatPercent(liveOrderflow.active_buy_ratio, 1)}</strong></div>
              <div><span>主动买额</span><strong class="positive">{formatAmount(liveOrderflow.buy_amount)}</strong></div>
              <div><span>主动卖额</span><strong class="negative">{formatAmount(liveOrderflow.sell_amount)}</strong></div>
              <div><span>净主动额</span><strong class={signedClass(liveOrderflow.net_amount)}>{formatAmount(liveOrderflow.net_amount)}</strong></div>
              <div><span>更新时间</span><strong>{formatTime(liveOrderflow.updated_at)}</strong></div>
            </div>
          {:else if capitalSupported}
            <div class="empty-state compact-empty">启动实时后，这里显示 WebSocket 逐笔主动买卖统计。</div>
          {:else}
            <div class="empty-state compact-empty">外汇 / 贵金属无逐笔成交与资金流权限；实时 K 线事件仍显示在下方日志。</div>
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
    {/if}
  </div>

  {#if showAgyModal && analysis}
    <div class="gemini-modal-backdrop" role="presentation" on:click|self={() => { showAgyModal = false; }}>
      <div class="gemini-modal" role="dialog" aria-modal="true" aria-label="AGY CLI 强化分析">
        <div class="gemini-modal-header">
          <div>
            <h3>AGY 强化分析 · {analysis.symbol}</h3>
            <small>
              {#if activeAgyEntry}
                上次完成 {formatTime(activeAgyEntry.computedAtMs)} · 耗时 {(activeAgyEntry.durationMs / 1000).toFixed(1)}s{activeAgyEntry.model ? ` · ${activeAgyEntry.model}` : ''}
              {:else}
                使用本地 agy 登录态，独立分析当前周期局部 K 线、五档盘口与实时资金流
              {/if}
            </small>
          </div>
          <div class="gemini-modal-actions">
            <select
              class="agy-model-select"
              bind:value={agyModel}
              on:change={saveAgySettings}
              disabled={agyRunning}
              aria-label="选择 AGY 模型"
            >
              <option value="">默认模型</option>
              {#each agyModels as opt (opt.id)}
                <option value={opt.id}>{opt.label}</option>
              {/each}
              {#if agyModel && !agyModels.some((m) => m.id === agyModel)}
                <option value={agyModel}>{agyModel}</option>
              {/if}
            </select>
            <button type="button" disabled={agyModelsLoading || agyRunning} on:click={() => void refreshAgyModels()}>
              {agyModelsLoading ? '加载中…' : '刷新模型'}
            </button>
            <button type="button" class="primary" disabled={agyRunning} on:click={() => void runAgyEnhance()}>
              {agyRunning ? '分析中…' : activeAgyEntry ? '重新分析' : '开始分析'}
            </button>
            <button type="button" on:click={() => void copyAgyText('prompt')}>{agyCopied === 'prompt' ? '已复制数据' : '复制数据'}</button>
            {#if activeAgyEntry}
              <button type="button" on:click={() => void copyAgyText('result')}>{agyCopied === 'result' ? '已复制报告' : '复制报告'}</button>
            {/if}
            <button type="button" on:click={() => { showAgyConfig = !showAgyConfig; }}>设置</button>
            <button type="button" on:click={() => { showAgyModal = false; }}>关闭</button>
          </div>
        </div>

        {#if showAgyConfig}
          <div class="gemini-config-bar">
            <label>
              <span>agy 路径</span>
              <input type="text" bind:value={agyCliPath} placeholder="留空自动探测 ~/.local/bin/agy 与 PATH" />
            </label>
            <button type="button" on:click={() => void probeAgyCli()}>检测</button>
            {#if agyStatus}
              <small class={agyStatus.available ? 'ok' : 'err'}>
                {agyStatus.available
                  ? `已就绪 ${agyStatus.version ?? ''} (${agyStatus.path ?? ''})`
                  : (agyStatus.error ?? '未检测到')}
              </small>
            {/if}
            <small class="agy-auth-note">鉴权完全复用本机 agy 登录态，软件不存储任何密钥。</small>
          </div>
        {/if}

        <div class="gemini-modal-body">
          {#if agyModelsError}
            <div class="gemini-error">
              <div>模型列表读取失败：{agyModelsError}</div>
              <small>请在终端执行 <code>agy login</code> 完成本地登录后点击「刷新模型」。</small>
            </div>
          {/if}
          {#if agyRunning}
            <div class="gemini-loading">正在调用本地 agy CLI{agyModel ? ` (${agyModel})` : ''} 独立分析当前局部盘面与盘口…</div>
          {/if}
          {#if agyError}
            <div class="gemini-error">
              <div>{agyError}</div>
              <small>若未安装或未登录，可在终端运行 <code>curl -fsSL https://antigravity.google/cli/install.sh | bash</code> 与 <code>agy login</code>。</small>
            </div>
          {/if}
          {#if activeAgyEntry}
            <pre class="gemini-output">{activeAgyEntry.output}</pre>
          {:else if !agyRunning && !agyError}
            <div class="gemini-empty">在上方选择模型后点击「开始分析」，软件将打包当前周期局部 K 线、五档盘口、主动成交与资金流交由本地 agy CLI 独立研判。</div>
          {/if}
        </div>
      </div>
    </div>
  {/if}
</main>
