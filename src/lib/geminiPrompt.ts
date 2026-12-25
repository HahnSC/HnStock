import type { StrategySignalTone } from './chartAnalysis';
import type {
  AnalysisPayload,
  Candle,
  ChartOverlayLine,
  IntradayAnalysis,
  MarketIndicesResponse,
  OrderBookSnapshot,
  OrderflowSnapshot,
  SectorFlowResponse,
  Timeframe
} from './types';

export interface SessionStatsSnapshot {
  close: number;
  open: number;
  previousClose: number | null;
  openPct: number;
  previousClosePct: number | null;
}

export interface PreviousAgyContext {
  computedAtMs: number;
  timeframe?: Timeframe | undefined;
  refPrice?: number | null | undefined;
  plan: AgyStructuredPlan;
}

export interface GeminiPromptInput {
  symbol: string;
  selectedTimeframe: Timeframe;
  livePrice: number | null;
  priceDigits: number;
  analysis: AnalysisPayload;
  timeframeAnalysis: IntradayAnalysis | null;
  sessionStats: SessionStatsSnapshot | null;
  orderBook: OrderBookSnapshot | null;
  orderflow: OrderflowSnapshot | null;
  previousAgy?: PreviousAgyContext | null;
  activeCandles: Candle[];
  candles5m: Candle[];
  candles15m: Candle[];
  candles60m: Candle[];
  dailyCandles: Candle[];
  marketIndices: MarketIndicesResponse | null;
  industryFlows: SectorFlowResponse | null;
  conceptFlows: SectorFlowResponse | null;
}

export interface AgySignalItem {
  label: string;
  value: string;
  tone: StrategySignalTone;
}

export type AgyLevelKind = 'resistance' | 'support' | 'trigger' | 'stop';

export interface AgyKeyLevel {
  label: string;
  kind: AgyLevelKind;
  low: number;
  high: number;
  reason: string;
}

export interface AgyScenario {
  title: string;
  tone: StrategySignalTone;
  trigger: string;
  action: string;
}

export interface AgyStructuredPlan {
  stance: 'bull' | 'bear' | 'neutral';
  stanceLabel: string;
  headline: string;
  tone: StrategySignalTone;
  confidence: string;
  observations: AgySignalItem[];
  levels: AgyKeyLevel[];
  scenarios: AgyScenario[];
  riskNote: string;
}

function fmtBarTime(ms: number, includeTime: boolean): string {
  const date = new Date(ms + 8 * 3600 * 1000);
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  if (!includeTime) return `${date.getUTCFullYear()}-${mm}-${dd}`;
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatCandleTable(candles: Candle[], maxBars: number, digits: number, includeTime: boolean): string {
  if (!candles.length) return '无数据';
  const slice = candles.slice(-maxBars);
  const hasVolume = slice.some((c) => c.volume > 0);
  const lines = [hasVolume ? '时间,开,高,低,收,量' : '时间,开,高,低,收'];
  for (const c of slice) {
    const base = `${fmtBarTime(c.time_key, includeTime)},${c.open.toFixed(digits)},${c.high.toFixed(digits)},${c.low.toFixed(digits)},${c.close.toFixed(digits)}`;
    lines.push(hasVolume ? `${base},${Math.round(c.volume)}` : base);
  }
  return lines.join('\n');
}

function formatAmountYi(value: number): string {
  return `${(value / 1e8).toFixed(2)}亿`;
}

function formatAmountCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(value / 1e4).toFixed(1)}万`;
  return `${Math.round(value)}`;
}

function timeframeRank(tf: Timeframe): number {
  const order: Timeframe[] = [
    '1s', '5s', '10s', '15s', '30s', '45s',
    '1m', '3m', '5m', '10m', '15m', '30m',
    '60m', '120m', '180m', '240m',
    '1D', '1W', '1M', '1Q', '1Y'
  ];
  return order.indexOf(tf);
}

function isSubdailyTimeframe(tf: Timeframe): boolean {
  return timeframeRank(tf) < timeframeRank('1D');
}

export function buildGeminiAnalysisPrompt(input: GeminiPromptInput): string {
  const d = input.priceDigits;
  const fp = (v: number | null | undefined) => (v !== null && v !== undefined && Number.isFinite(v) ? v.toFixed(d) : '--');
  const latestDaily = input.dailyCandles.at(-1);
  const prevDaily = input.dailyCandles.length >= 2 ? input.dailyCandles[input.dailyCandles.length - 2] : undefined;
  const refPrice = input.livePrice ?? input.sessionStats?.close ?? input.activeCandles.at(-1)?.close ?? latestDaily?.close ?? null;
  const sections: string[] = [];

  sections.push(
`你是独立的价格行为与盘口交易员。直接基于下面的局部 K 线、量价、盘口与资金原始数据进行独立研判，不要套用固定模版，只根据当前最有效的局部盘面特征给出结论、关键价位和条件应对剧本。

只输出一个合法 JSON 对象，不要输出任何 Markdown 标题或额外说明。所有价格为保留 ${d} 位小数的数字：
{
  "stance": "bull | bear | neutral",
  "stanceLabel": "2~6字定性，如 缩量回踩 / 破位承压 / 箱体蓄势",
  "headline": "一句话点出当前局部盘面最核心的多空博弈与位置（不超过36字）",
  "tone": "bull | bear | warn | neutral",
  "confidence": "高 | 中高 | 中 | 低",
  "observations": [
    {"label": "2~5字维度", "value": "具体局部盘面事实（含关键价/量/形态）", "tone": "bull | bear | warn | neutral"}
  ],
  "levels": [
    {"label": "2~5字名称", "kind": "resistance | support | trigger | stop", "low": 1.234, "high": 1.240, "reason": "12字内客观依据"}
  ],
  "scenarios": [
    {"title": "2~6字剧本名", "tone": "bull | bear | warn | neutral", "trigger": "具体价位与量价触发条件", "action": "具体应对动作与目标/风控"}
  ],
  "riskNote": "一句话说明当前最需要防备的假动作或失效条件（不超过40字）"
}

要求：
1. 聚焦当前观察周期 (${input.selectedTimeframe}) 的局部结构（K线实体/影线、放缩量、均线/VWAP斜率、盘口压托单、资金流向），上级周期仅作背景约束。
2. observations 给 3~5 条，只写对当前交易真正有用的局部盘面线索，避免空话。
3. levels 给 2~5 个你认为真正重要的价位或区间（单点价位 low 与 high 填相同值），不要强行凑数，所有价格必须来自提供的数据或合理推算。
4. scenarios 给 2~3 条互斥的条件剧本（如突破/受阻/跌破），每条必须含具体触发价与明确动作。
5. 若五档盘口、成交量或资金流为空，说明该品种无此维度，禁止编造。
6. 若提供了上次 AI 分析记录，请对照最新盘面检验原判断与关键位是否兑现、延续或失效，在 observations 或 headline 中体现演变，已失效的观点必须直接修正，不要盲目复述。`
  );

  // 1. Local session snapshot & objective indicators
  const snapshotLines: string[] = [
    `# 盘面快照`,
    `- 标的: ${input.symbol}${input.analysis.display_name ? ` (${input.analysis.display_name})` : ''}`,
    `- 当前观察周期: ${input.selectedTimeframe}`,
    `- 最新价: ${fp(refPrice)}`
  ];

  if (input.sessionStats) {
    const s = input.sessionStats;
    const chgParts: string[] = [];
    if (s.previousClosePct !== null) {
      chgParts.push(`较昨收 ${s.previousClosePct >= 0 ? '+' : ''}${s.previousClosePct.toFixed(2)}%`);
    }
    chgParts.push(`较今开 ${s.openPct >= 0 ? '+' : ''}${s.openPct.toFixed(2)}%`);
    snapshotLines.push(`- 今日开盘 / 昨收: ${fp(s.open)} / ${fp(s.previousClose)} (${chgParts.join('，')})`);
  }

  // Compute today's intraday high/low/position from activeCandles if subdaily
  if (isSubdailyTimeframe(input.selectedTimeframe) && input.activeCandles.length > 0) {
    const latestBar = input.activeCandles[input.activeCandles.length - 1]!;
    const todayBars = input.activeCandles.filter((c) => c.date === latestBar.date);
    if (todayBars.length > 0) {
      const dayHigh = Math.max(...todayBars.map((c) => c.high));
      const dayLow = Math.min(...todayBars.map((c) => c.low));
      const posPct = dayHigh > dayLow && refPrice !== null
        ? Math.round(((refPrice - dayLow) / (dayHigh - dayLow)) * 100)
        : null;
      snapshotLines.push(
        `- 日内高 / 低: ${fp(dayHigh)} / ${fp(dayLow)}${posPct !== null ? `（当前处于日内振幅 ${posPct}% 位置）` : ''}`
      );
    }
  }

  if (prevDaily) {
    snapshotLines.push(`- 昨日高 / 低 / 收 (PDH/PDL/PDC): ${fp(prevDaily.high)} / ${fp(prevDaily.low)} / ${fp(prevDaily.close)}`);
  }

  if (input.timeframeAnalysis) {
    const a = input.timeframeAnalysis;
    const indParts: string[] = [];
    if (a.ma_fast !== null || a.ma_slow !== null) {
      indParts.push(`EMA20=${fp(a.ma_fast)} EMA50=${fp(a.ma_slow)}`);
    }
    if (a.vwap !== null) {
      const dist = a.vwap_distance_pct !== null ? ` (${a.vwap_distance_pct >= 0 ? '+' : ''}${a.vwap_distance_pct.toFixed(2)}%)` : '';
      indParts.push(`VWAP=${fp(a.vwap)}${dist}`);
    }
    if (a.atr_pct !== null) indParts.push(`ATR%=${a.atr_pct.toFixed(2)}%`);
    if (a.rsi14 !== null) indParts.push(`RSI14=${a.rsi14.toFixed(1)}`);
    if (a.volume_ratio !== null) indParts.push(`量比=${a.volume_ratio.toFixed(2)}x`);
    if (indParts.length) {
      snapshotLines.push(`- ${input.selectedTimeframe} 客观指标: ${indParts.join(' | ')}`);
    }
  }
  sections.push(snapshotLines.join('\n'));

  // 2. Live 5-level Order Book (only if real volumes exist)
  if (input.orderBook && (input.orderBook.bids.length || input.orderBook.asks.length)) {
    const bids = input.orderBook.bids.slice(0, 5);
    const asks = input.orderBook.asks.slice(0, 5);
    const totalBidVol = bids.reduce((sum, lv) => sum + (lv.volume > 0 ? lv.volume : 0), 0);
    const totalAskVol = asks.reduce((sum, lv) => sum + (lv.volume > 0 ? lv.volume : 0), 0);
    if (totalBidVol > 0 || totalAskVol > 0) {
      const ratio = totalAskVol > 0 ? (totalBidVol / totalAskVol).toFixed(2) : '--';
      const fmtLevels = (items: typeof bids) =>
        items.map((lv, idx) => `${idx + 1}:${lv.price.toFixed(d)}×${Math.round(lv.volume)}`).join(' | ');
      const topBid = bids.reduce((best, lv) => (lv.volume > best.volume ? lv : best), bids[0]!);
      const topAsk = asks.reduce((best, lv) => (lv.volume > best.volume ? lv : best), asks[0]!);
      sections.push(
`# 五档盘口
- 卖1~5: ${fmtLevels(asks)}
- 买1~5: ${fmtLevels(bids)}
- 委买/委卖总量: ${Math.round(totalBidVol)} / ${Math.round(totalAskVol)} (买卖比 ${ratio})
- 最大托单: ${topBid.price.toFixed(d)} (${Math.round(topBid.volume)}) | 最大压单: ${topAsk.price.toFixed(d)} (${Math.round(topAsk.volume)})`
      );
    }
  }

  // 3. Live Orderflow & Individual Capital Flow
  const flowLines: string[] = [];
  if (input.orderflow && input.orderflow.tick_count > 0) {
    const of = input.orderflow;
    const ratio = of.active_buy_ratio !== null ? `${(of.active_buy_ratio * 100).toFixed(1)}%` : '--';
    flowLines.push(
      `- 实时逐笔成交 (${of.tick_count}笔): 主动买入占比 ${ratio} | 主动净额 ${formatAmountCompact(of.net_amount)} (买 ${formatAmountCompact(of.buy_amount)} / 卖 ${formatAmountCompact(of.sell_amount)})`
    );
  }
  if (input.analysis.capital?.available) {
    const cap = input.analysis.capital;
    const capParts: string[] = [];
    if (cap.latest_main_net_inflow !== null) capParts.push(`主力净额 ${formatAmountCompact(cap.latest_main_net_inflow)}`);
    if (cap.super_large_net_inflow !== null) capParts.push(`超大单 ${formatAmountCompact(cap.super_large_net_inflow)}`);
    if (cap.large_net_inflow !== null) capParts.push(`大单 ${formatAmountCompact(cap.large_net_inflow)}`);
    if (cap.main_net_change_15m !== null) capParts.push(`近15m主力变化 ${formatAmountCompact(cap.main_net_change_15m)}`);
    if (cap.active_buy_ratio !== null) capParts.push(`主动买比 ${(cap.active_buy_ratio * 100).toFixed(1)}%`);
    if (capParts.length) {
      flowLines.push(`- 个股资金流: ${capParts.join(' | ')}`);
    }
    const tierPairs: string[] = [];
    if (cap.super_large_inflow !== null && cap.super_large_outflow !== null) {
      tierPairs.push(`超大单 买${formatAmountCompact(cap.super_large_inflow)}/卖${formatAmountCompact(cap.super_large_outflow)}`);
    }
    if (cap.large_inflow !== null && cap.large_outflow !== null) {
      tierPairs.push(`大单 买${formatAmountCompact(cap.large_inflow)}/卖${formatAmountCompact(cap.large_outflow)}`);
    }
    if (cap.medium_inflow !== null && cap.medium_outflow !== null) {
      tierPairs.push(`中单 买${formatAmountCompact(cap.medium_inflow)}/卖${formatAmountCompact(cap.medium_outflow)}`);
    }
    if (cap.small_inflow !== null && cap.small_outflow !== null) {
      tierPairs.push(`小单 买${formatAmountCompact(cap.small_inflow)}/卖${formatAmountCompact(cap.small_outflow)}`);
    }
    if (tierPairs.length) {
      flowLines.push(`- 买卖分档: ${tierPairs.join(' | ')}`);
    }
  }
  if (flowLines.length) {
    sections.push(`# 实时盘口成交与个股资金\n${flowLines.join('\n')}`);
  }

  // 4. Market & Sector Context (compact)
  const macroLines: string[] = [];
  if (input.marketIndices?.indices?.length) {
    const idxText = input.marketIndices.indices
      .map((i) => `${i.name} ${i.change_pct >= 0 ? '+' : ''}${i.change_pct.toFixed(2)}%`)
      .join(' | ');
    macroLines.push(`- 指数: ${idxText}`);
  }
  if (input.industryFlows?.sectors?.length) {
    const sorted = [...input.industryFlows.sectors].sort((a, b) => b.net_inflow - a.net_inflow);
    const topIn = sorted.slice(0, 3).map((s) => `${s.name}(${formatAmountYi(s.net_inflow)})`).join('、');
    const topOut = sorted.slice(-3).reverse().map((s) => `${s.name}(${formatAmountYi(s.net_inflow)})`).join('、');
    macroLines.push(`- 行业资金: 流入 ${topIn} | 流出 ${topOut}`);
  }
  if (input.conceptFlows?.sectors?.length) {
    const sorted = [...input.conceptFlows.sectors].sort((a, b) => b.net_inflow - a.net_inflow);
    const topIn = sorted.slice(0, 3).map((s) => `${s.name}(${formatAmountYi(s.net_inflow)})`).join('、');
    const topOut = sorted.slice(-3).reverse().map((s) => `${s.name}(${formatAmountYi(s.net_inflow)})`).join('、');
    macroLines.push(`- 概念资金: 流入 ${topIn} | 流出 ${topOut}`);
  }
  if (macroLines.length) {
    sections.push(`# 大盘与板块背景\n${macroLines.join('\n')}`);
  }

  // 4.5 Previous AI Analysis Context (for continuity & verification)
  if (input.previousAgy?.plan) {
    const prev = input.previousAgy;
    const p = prev.plan;
    const prevLines: string[] = [];
    const elapsedMin = Math.max(0, Math.round((Date.now() - prev.computedAtMs) / 60000));
    const timeText = `${fmtBarTime(prev.computedAtMs, true)}（约${elapsedMin}分钟前）`;
    const priceCompare =
      prev.refPrice !== null && prev.refPrice !== undefined && Number.isFinite(prev.refPrice)
        ? ` | 当时价 ${fp(prev.refPrice)}${refPrice !== null ? ` → 现价 ${fp(refPrice)} (${(((refPrice - prev.refPrice) / prev.refPrice) * 100 >= 0 ? '+' : '') + (((refPrice - prev.refPrice) / prev.refPrice) * 100).toFixed(2)}%)` : ''}`
        : '';
    prevLines.push(`- 时间: ${timeText}${prev.timeframe ? ` | 周期 ${prev.timeframe}` : ''}${priceCompare}`);
    prevLines.push(`- 原定性: ${p.stanceLabel} | 原结论: ${p.headline}`);
    if (p.levels.length) {
      const lvText = p.levels
        .map((lv) => {
          const range = Math.abs(lv.high - lv.low) > 1e-9 ? `${fp(lv.low)}~${fp(lv.high)}` : fp(lv.low);
          return `${lv.label}:${range}`;
        })
        .join(' | ');
      prevLines.push(`- 原关键位: ${lvText}`);
    }
    if (p.scenarios.length) {
      const scText = p.scenarios
        .map((sc) => `${sc.title}(${sc.trigger || sc.action})`)
        .join('；');
      prevLines.push(`- 原剧本: ${scText}`);
    }
    if (p.riskNote) {
      prevLines.push(`- 原风控: ${p.riskNote}`);
    }
    sections.push(`# 上次 AI 分析记录（对照最新盘面验证延续或推翻）\n${prevLines.join('\n')}`);
  }

  // 5. Local K-lines centered on the user's current viewing timeframe + minimal higher-TF context
  const selTf = input.selectedTimeframe;
  const selRank = timeframeRank(selTf);
  const selIncludeTime = isSubdailyTimeframe(selTf);

  if (input.activeCandles.length) {
    sections.push(
      `# 当前周期 ${selTf} 近36根K线（末根可能仍在形成中）\n${formatCandleTable(input.activeCandles, 36, d, selIncludeTime)}`
    );
  }

  const contextFrames: Array<{ tf: Timeframe; candles: Candle[]; maxBars: number; includeTime: boolean }> = [];
  if (selRank < timeframeRank('5m') && input.candles5m.length) {
    contextFrames.push({ tf: '5m', candles: input.candles5m, maxBars: 20, includeTime: true });
  }
  if (selRank < timeframeRank('15m') && input.candles15m.length) {
    contextFrames.push({ tf: '15m', candles: input.candles15m, maxBars: 20, includeTime: true });
  }
  if (selRank < timeframeRank('60m') && input.candles60m.length) {
    contextFrames.push({ tf: '60m', candles: input.candles60m, maxBars: 18, includeTime: true });
  }
  if (selRank < timeframeRank('1D') && input.dailyCandles.length) {
    contextFrames.push({ tf: '1D', candles: input.dailyCandles, maxBars: 15, includeTime: false });
  } else if (selRank >= timeframeRank('1D') && !input.activeCandles.length && input.dailyCandles.length) {
    contextFrames.push({ tf: '1D', candles: input.dailyCandles, maxBars: 28, includeTime: false });
  }

  for (const ctx of contextFrames) {
    sections.push(
      `# 上级参考 ${ctx.tf} 近${Math.min(ctx.maxBars, ctx.candles.length)}根\n${formatCandleTable(ctx.candles, ctx.maxBars, d, ctx.includeTime)}`
    );
  }

  return sections.join('\n\n');
}

function asNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string') {
    const parsed = Number(v.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function asTone(v: unknown): StrategySignalTone {
  return v === 'bull' || v === 'bear' || v === 'warn' || v === 'neutral' ? v : 'neutral';
}

function asStance(v: unknown): 'bull' | 'bear' | 'neutral' {
  return v === 'bull' || v === 'bear' || v === 'neutral' ? v : 'neutral';
}

function asLevelKind(v: unknown): AgyLevelKind {
  return v === 'resistance' || v === 'support' || v === 'trigger' || v === 'stop' ? v : 'trigger';
}

function parseSignalsList(raw: unknown): AgySignalItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const s = item as Record<string, unknown>;
      const label = typeof s['label'] === 'string' ? s['label'].trim() : '';
      const value = typeof s['value'] === 'string' ? s['value'].trim() : '';
      if (!label || !value) return null;
      return { label, value, tone: asTone(s['tone']) };
    })
    .filter((x): x is AgySignalItem => x !== null)
    .slice(0, 6);
}

function parseLevelsList(raw: unknown): AgyKeyLevel[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const o = item as Record<string, unknown>;
      const low = asNum(o['low']) ?? asNum(o['price']);
      const high = asNum(o['high']) ?? low;
      if (low === null || high === null) return null;
      const kind = asLevelKind(o['kind']);
      const fallbackLabel =
        kind === 'resistance' ? '阻力位' : kind === 'support' ? '支撑位' : kind === 'stop' ? '防守位' : '触发位';
      const label = typeof o['label'] === 'string' && o['label'].trim() ? o['label'].trim() : fallbackLabel;
      const reason = typeof o['reason'] === 'string' ? o['reason'].trim() : '';
      return {
        label,
        kind,
        low: Math.min(low, high),
        high: Math.max(low, high),
        reason
      };
    })
    .filter((x): x is AgyKeyLevel => x !== null)
    .slice(0, 6);
}

function parseScenariosList(raw: unknown): AgyScenario[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const o = item as Record<string, unknown>;
      const title = typeof o['title'] === 'string' ? o['title'].trim() : '';
      const trigger = typeof o['trigger'] === 'string' ? o['trigger'].trim() : '';
      const action = typeof o['action'] === 'string' ? o['action'].trim() : '';
      if (!trigger && !action) return null;
      return {
        title: title || '应对方案',
        tone: asTone(o['tone']),
        trigger,
        action
      };
    })
    .filter((x): x is AgyScenario => x !== null)
    .slice(0, 4);
}

function parseLegacyPlan(obj: Record<string, unknown>): AgyStructuredPlan | null {
  const stance = asStance(obj['bias']);
  const stanceLabel = typeof obj['biasLabel'] === 'string' && obj['biasLabel'].trim()
    ? obj['biasLabel'].trim()
    : (stance === 'bear' ? '偏空' : stance === 'bull' ? '偏多' : '震荡');
  const headline = typeof obj['actionBadge'] === 'string' && obj['actionBadge'].trim()
    ? obj['actionBadge'].trim()
    : stanceLabel;
  const tone = asTone(obj['actionTone']);
  const confidence = typeof obj['confidence'] === 'string' ? obj['confidence'].trim() : '';
  const observations = parseSignalsList(obj['signals']);

  const levels: AgyKeyLevel[] = [];
  const pushLegacyZone = (raw: unknown, fallbackLabel: string, kind: AgyLevelKind) => {
    if (!raw || typeof raw !== 'object') return;
    const z = raw as Record<string, unknown>;
    const low = asNum(z['low']);
    const high = asNum(z['high']) ?? low;
    if (low === null || high === null) return;
    const sources = Array.isArray(z['sources'])
      ? z['sources'].map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 3)
      : [];
    const label = typeof z['label'] === 'string' && z['label'].trim() ? z['label'].trim() : fallbackLabel;
    levels.push({
      label,
      kind,
      low: Math.min(low, high),
      high: Math.max(low, high),
      reason: sources.join(' · ')
    });
  };
  pushLegacyZone(obj['sellZone'], '阻力减仓区', 'resistance');
  pushLegacyZone(obj['buyZone1'], '第一支撑区', 'support');
  pushLegacyZone(obj['buyZone2'], '第二支撑区', 'support');
  const confirmAdd = asNum(obj['confirmAddPrice']);
  if (confirmAdd !== null) {
    levels.push({ label: '转强加仓', kind: 'trigger', low: confirmAdd, high: confirmAdd, reason: '站稳转强' });
  }
  const invPrice = asNum(obj['invalidationPrice']);
  if (invPrice !== null) {
    levels.push({
      label: '失效防守',
      kind: 'stop',
      low: invPrice,
      high: invPrice,
      reason: typeof obj['invalidationCondition'] === 'string' ? obj['invalidationCondition'].trim() : ''
    });
  }

  const rules = Array.isArray(obj['rules'])
    ? obj['rules'].map((r) => String(r ?? '').trim()).filter(Boolean).slice(0, 4)
    : [];
  const scenarios: AgyScenario[] = rules.map((r, idx) => ({
    title: `规则${idx + 1}`,
    tone: 'neutral',
    trigger: '',
    action: r
  }));

  const riskNote = typeof obj['correction'] === 'string' && obj['correction'].trim()
    ? obj['correction'].trim()
    : (typeof obj['invalidationCondition'] === 'string' ? obj['invalidationCondition'].trim() : '');

  if (!levels.length && !scenarios.length && !observations.length) return null;

  return {
    stance,
    stanceLabel,
    headline,
    tone,
    confidence,
    observations,
    levels,
    scenarios,
    riskNote
  };
}

export function parseAgyStrategyPlan(rawOutput: string): AgyStructuredPlan | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch?.[1]?.trim() ?? trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }

  // New independent schema
  const hasNewFields =
    'observations' in obj || 'levels' in obj || 'scenarios' in obj || 'headline' in obj || 'stance' in obj;
  if (hasNewFields) {
    const stance = asStance(obj['stance']);
    const stanceLabel = typeof obj['stanceLabel'] === 'string' && obj['stanceLabel'].trim()
      ? obj['stanceLabel'].trim()
      : (stance === 'bear' ? '偏空' : stance === 'bull' ? '偏多' : '震荡');
    const headline = typeof obj['headline'] === 'string' && obj['headline'].trim()
      ? obj['headline'].trim()
      : stanceLabel;
    const tone = asTone(obj['tone']);
    const confidence = typeof obj['confidence'] === 'string' ? obj['confidence'].trim() : '';
    const observations = parseSignalsList(obj['observations']);
    const levels = parseLevelsList(obj['levels']);
    const scenarios = parseScenariosList(obj['scenarios']);
    const riskNote = typeof obj['riskNote'] === 'string' ? obj['riskNote'].trim() : '';

    if (!levels.length && !scenarios.length && !observations.length) return null;

    return {
      stance,
      stanceLabel,
      headline,
      tone,
      confidence,
      observations,
      levels,
      scenarios,
      riskNote
    };
  }

  return parseLegacyPlan(obj);
}

function compactTagLabel(label: string): string {
  const clean = label.replace(/\s+/g, '').trim();
  return clean.length > 5 ? clean.slice(0, 5) : clean;
}

export function buildAgyOverlayLines(
  plan: AgyStructuredPlan | null | undefined,
  candles: Candle[],
  keyPrefix = 'agy-plan'
): ChartOverlayLine[] {
  if (!plan || !Array.isArray(plan.levels) || candles.length < 2) return [];
  const start = candles[Math.max(0, candles.length - 24)]!;
  const latest = candles[candles.length - 1]!;
  const lines: ChartOverlayLine[] = [];

  const colorByKind: Record<AgyLevelKind, { color: string; style: 'dashed' | 'dotted' }> = {
    resistance: { color: '#f59e0b', style: 'dashed' },
    support: { color: '#22c55e', style: 'dashed' },
    trigger: { color: '#38bdf8', style: 'dotted' },
    stop: { color: '#f97316', style: 'dashed' }
  };

  plan.levels.forEach((lv, idx) => {
    const mid = (lv.low + lv.high) / 2;
    if (!Number.isFinite(mid) || mid <= 0) return;
    const cfg = colorByKind[lv.kind] ?? colorByKind.trigger;
    lines.push({
      key: `${keyPrefix}-${lv.kind}-${idx}`,
      label: `AI ${compactTagLabel(lv.label)}`,
      color: cfg.color,
      line_style: cfg.style,
      line_width: 1,
      points: [
        { time_key: start.time_key, date: start.date, value: mid },
        { time_key: latest.time_key, date: latest.date, value: mid }
      ]
    });
  });

  return lines;
}
