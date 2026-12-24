export type CandleColorSchemeId =
  | 'cn-red-green'
  | 'intl-green-red'
  | 'cb-blue-orange'
  | 'cb-teal-magenta'
  | 'classic-mono'
  | 'gold-violet'
  | 'coral-cyan';

export interface CandleColorScheme {
  id: CandleColorSchemeId;
  name: string;
  tag: string;
  up: string;
  down: string;
  borderUp: string;
  borderDown: string;
  wickUp: string;
  wickDown: string;
  upRgb: string;
  downRgb: string;
  textUp: string;
  textDown: string;
  badgeTextUp: string;
  badgeTextDown: string;
}

export const DEFAULT_CANDLE_SCHEME_ID: CandleColorSchemeId = 'cn-red-green';
export const CANDLE_SCHEME_STORAGE_KEY = 'hnstockview.candleColorScheme';

export const CANDLE_COLOR_SCHEMES: readonly CandleColorScheme[] = [
  {
    id: 'cn-red-green',
    name: '红涨绿跌',
    tag: '默认',
    up: '#ef4444',
    down: '#22c55e',
    borderUp: '#ef4444',
    borderDown: '#22c55e',
    wickUp: '#f87171',
    wickDown: '#4ade80',
    upRgb: '239, 68, 68',
    downRgb: '34, 197, 94',
    textUp: '#f87171',
    textDown: '#4ade80',
    badgeTextUp: '#ff8f8f',
    badgeTextDown: '#70e39b'
  },
  {
    id: 'intl-green-red',
    name: '绿涨红跌',
    tag: '国际',
    up: '#22c55e',
    down: '#ef4444',
    borderUp: '#22c55e',
    borderDown: '#ef4444',
    wickUp: '#4ade80',
    wickDown: '#f87171',
    upRgb: '34, 197, 94',
    downRgb: '239, 68, 68',
    textUp: '#4ade80',
    textDown: '#f87171',
    badgeTextUp: '#70e39b',
    badgeTextDown: '#ff8f8f'
  },
  {
    id: 'cb-blue-orange',
    name: '蓝涨橙跌',
    tag: '色盲友好',
    up: '#38bdf8',
    down: '#f97316',
    borderUp: '#38bdf8',
    borderDown: '#f97316',
    wickUp: '#7dd3fc',
    wickDown: '#fb923c',
    upRgb: '56, 189, 248',
    downRgb: '249, 115, 22',
    textUp: '#7dd3fc',
    textDown: '#fb923c',
    badgeTextUp: '#bae6fd',
    badgeTextDown: '#fdba74'
  },
  {
    id: 'cb-teal-magenta',
    name: '青涨洋红',
    tag: '色盲友好',
    up: '#14b8a6',
    down: '#ec4899',
    borderUp: '#14b8a6',
    borderDown: '#ec4899',
    wickUp: '#2dd4bf',
    wickDown: '#f472b6',
    upRgb: '20, 184, 166',
    downRgb: '236, 72, 153',
    textUp: '#2dd4bf',
    textDown: '#f472b6',
    badgeTextUp: '#5eead4',
    badgeTextDown: '#f9a8d4'
  },
  {
    id: 'classic-mono',
    name: '白涨灰跌',
    tag: '极简',
    up: '#e2e8f0',
    down: '#475569',
    borderUp: '#f1f5f9',
    borderDown: '#64748b',
    wickUp: '#cbd5e1',
    wickDown: '#64748b',
    upRgb: '226, 232, 240',
    downRgb: '100, 116, 139',
    textUp: '#e2e8f0',
    textDown: '#94a3b8',
    badgeTextUp: '#f8fafc',
    badgeTextDown: '#cbd5e1'
  },
  {
    id: 'gold-violet',
    name: '金涨紫跌',
    tag: '高对比',
    up: '#eab308',
    down: '#a855f7',
    borderUp: '#eab308',
    borderDown: '#a855f7',
    wickUp: '#facc15',
    wickDown: '#c084fc',
    upRgb: '234, 179, 8',
    downRgb: '168, 85, 247',
    textUp: '#facc15',
    textDown: '#c084fc',
    badgeTextUp: '#fde047',
    badgeTextDown: '#d8b4fe'
  },
  {
    id: 'coral-cyan',
    name: '珊瑚涨青',
    tag: '柔和',
    up: '#fb7185',
    down: '#06b6d4',
    borderUp: '#fb7185',
    borderDown: '#06b6d4',
    wickUp: '#fda4af',
    wickDown: '#22d3ee',
    upRgb: '251, 113, 133',
    downRgb: '6, 182, 212',
    textUp: '#fda4af',
    textDown: '#22d3ee',
    badgeTextUp: '#fecdd3',
    badgeTextDown: '#67e8f9'
  }
];

export function isCandleColorSchemeId(value: string): value is CandleColorSchemeId {
  return CANDLE_COLOR_SCHEMES.some((item) => item.id === value);
}

export function getCandleColorScheme(id: CandleColorSchemeId): CandleColorScheme {
  return CANDLE_COLOR_SCHEMES.find((item) => item.id === id) ?? CANDLE_COLOR_SCHEMES[0]!;
}
