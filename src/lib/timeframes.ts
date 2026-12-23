import type { Timeframe } from './types';

export interface TimeframeConfig {
  key: Timeframe;
  label: string;
  shortLabel: string;
  group: '秒' | '分钟' | '小时' | '日+';
  ktype: number;
  durationMs: number;
  visibleBars: number;
  pushPeriod: string | null;
  subdaily: boolean;
  calendar: boolean;
}

function config(
  key: Timeframe,
  label: string,
  shortLabel: string,
  group: TimeframeConfig['group'],
  ktype: number,
  durationMs: number,
  visibleBars: number,
  pushPeriod: string | null,
  subdaily = true,
  calendar = false
): TimeframeConfig {
  return { key, label, shortLabel, group, ktype, durationMs, visibleBars, pushPeriod, subdaily, calendar };
}

export const timeframeConfigs: Record<Timeframe, TimeframeConfig> = {
  '1s': config('1s', '1 秒', '1s', '秒', 101, 1_000, 180, null),
  '5s': config('5s', '5 秒', '5s', '秒', 105, 5_000, 160, null),
  '10s': config('10s', '10 秒', '10s', '秒', 110, 10_000, 150, null),
  '15s': config('15s', '15 秒', '15s', '秒', 115, 15_000, 140, null),
  '30s': config('30s', '30 秒', '30s', '秒', 130, 30_000, 130, null),
  '45s': config('45s', '45 秒', '45s', '秒', 145, 45_000, 120, null),
  '1m': config('1m', '1 分钟', '1m', '分钟', 1, 60_000, 120, '1m'),
  '3m': config('3m', '3 分钟', '3m', '分钟', 10, 3 * 60_000, 100, '3m'),
  '5m': config('5m', '5 分钟', '5m', '分钟', 6, 5 * 60_000, 72, '5m'),
  '10m': config('10m', '10 分钟', '10m', '分钟', 26, 10 * 60_000, 60, '10m'),
  '15m': config('15m', '15 分钟', '15m', '分钟', 7, 15 * 60_000, 48, '15m'),
  '30m': config('30m', '30 分钟', '30m', '分钟', 8, 30 * 60_000, 48, '30m'),
  '60m': config('60m', '1 小时', '1h', '小时', 9, 60 * 60_000, 48, '60m'),
  '120m': config('120m', '2 小时', '2h', '小时', 14, 2 * 60 * 60_000, 42, '120m'),
  '180m': config('180m', '3 小时', '3h', '小时', 29, 3 * 60 * 60_000, 38, '180m'),
  '240m': config('240m', '4 小时', '4h', '小时', 15, 4 * 60 * 60_000, 34, '240m'),
  '1D': config('1D', '日线', 'D', '日+', 2, 24 * 60 * 60_000, 160, '1D', false, true),
  '1W': config('1W', '周线', 'W', '日+', 3, 7 * 24 * 60 * 60_000, 140, '1W', false, true),
  '1M': config('1M', '月线', 'M', '日+', 4, 30 * 24 * 60 * 60_000, 120, '1M', false, true),
  '1Q': config('1Q', '季线', 'Q', '日+', 11, 91 * 24 * 60 * 60_000, 90, '1Q', false, true),
  '1Y': config('1Y', '年线', 'Y', '日+', 5, 365 * 24 * 60 * 60_000, 70, '1Y', false, true)
};

export const timeframeOrder = Object.values(timeframeConfigs).map((item) => item.key) as Timeframe[];

export const timeframeGroups: Array<{ label: TimeframeConfig['group']; items: TimeframeConfig[] }> = [
  { label: '秒', items: Object.values(timeframeConfigs).filter((item) => item.group === '秒') },
  { label: '分钟', items: Object.values(timeframeConfigs).filter((item) => item.group === '分钟') },
  { label: '小时', items: Object.values(timeframeConfigs).filter((item) => item.group === '小时') },
  { label: '日+', items: Object.values(timeframeConfigs).filter((item) => item.group === '日+') }
];

export function isTimeframe(value: string): value is Timeframe {
  return Object.prototype.hasOwnProperty.call(timeframeConfigs, value);
}

export function isSubminuteTimeframe(period: Timeframe): boolean {
  return timeframeConfigs[period].group === '秒';
}

export function isDailyPlusTimeframe(period: Timeframe): boolean {
  return timeframeConfigs[period].calendar;
}

export function minAutoRefreshMs(period: Timeframe): number {
  const duration = timeframeConfigs[period].durationMs;
  if (!isSubminuteTimeframe(period)) return duration;
  // Second-level periods are REST-only: refresh well inside one bar so the chart and
  // the price-action panel track the forming bar instead of updating once per bar.
  return Math.max(duration, 3_000);
}
