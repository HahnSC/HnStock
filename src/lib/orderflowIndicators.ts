import type { Candle } from './types';

export type RightOverlayMode = 'volume-profile' | 'orderbook' | 'off';

export const DEFAULT_RIGHT_OVERLAY_MODE: RightOverlayMode = 'volume-profile';
export const RIGHT_OVERLAY_STORAGE_KEY = 'hnstockview.rightOverlayMode';
export const SHOW_CVD_STORAGE_KEY = 'hnstockview.showCvd';

export const RIGHT_OVERLAY_OPTIONS: ReadonlyArray<{
  id: RightOverlayMode;
  name: string;
  desc: string;
}> = [
  { id: 'volume-profile', name: '筹码分布 VP', desc: '可见区间分价成交量与 POC' },
  { id: 'orderbook', name: '5档盘口', desc: '实时买5/卖5挂单柱' },
  { id: 'off', name: '关闭', desc: '隐藏右侧盘口叠加' }
];

export function isRightOverlayMode(value: string): value is RightOverlayMode {
  return value === 'volume-profile' || value === 'orderbook' || value === 'off';
}

export interface VolumeProfileBucket {
  index: number;
  priceLow: number;
  priceHigh: number;
  priceMid: number;
  upVolume: number;
  downVolume: number;
  totalVolume: number;
  isPoc: boolean;
  inValueArea: boolean;
}

export interface VolumeProfileResult {
  buckets: VolumeProfileBucket[];
  maxBucketVolume: number;
  totalVolume: number;
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
}

/**
 * Computes a price-bucketed Volume Profile over the provided visible candles.
 * Each candle's volume is distributed across the price buckets its [low, high]
 * spans, split into up/down volume by bar direction (close >= open).
 */
export function buildVolumeProfile(
  visibleCandles: Candle[],
  bucketCount = 24
): VolumeProfileResult | null {
  if (!visibleCandles.length || bucketCount < 4) return null;

  let minPrice = Number.POSITIVE_INFINITY;
  let maxPrice = Number.NEGATIVE_INFINITY;
  let totalVolume = 0;

  for (const candle of visibleCandles) {
    if (!(candle.volume > 0)) continue;
    if (candle.low > 0 && candle.low < minPrice) minPrice = candle.low;
    if (candle.high > 0 && candle.high > maxPrice) maxPrice = candle.high;
    totalVolume += candle.volume;
  }

  if (!(totalVolume > 0) || !Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) {
    return null;
  }

  const priceSpan = maxPrice - minPrice;
  if (!(priceSpan > 0)) {
    return {
      buckets: [
        {
          index: 0,
          priceLow: minPrice,
          priceHigh: maxPrice,
          priceMid: minPrice,
          upVolume: totalVolume,
          downVolume: 0,
          totalVolume,
          isPoc: true,
          inValueArea: true
        }
      ],
      maxBucketVolume: totalVolume,
      totalVolume,
      pocPrice: minPrice,
      vahPrice: maxPrice,
      valPrice: minPrice
    };
  }

  const step = priceSpan / bucketCount;
  const upVolumes = new Float64Array(bucketCount);
  const downVolumes = new Float64Array(bucketCount);

  for (const candle of visibleCandles) {
    if (!(candle.volume > 0)) continue;
    const low = Math.max(minPrice, Math.min(candle.low, candle.high));
    const high = Math.min(maxPrice, Math.max(candle.low, candle.high));
    const startBucket = Math.min(bucketCount - 1, Math.max(0, Math.floor((low - minPrice) / step)));
    const endBucket = Math.min(bucketCount - 1, Math.max(startBucket, Math.floor((high - minPrice) / step)));
    const spanCount = endBucket - startBucket + 1;
    const perBucket = candle.volume / spanCount;
    const isUp = candle.close >= candle.open;
    for (let idx = startBucket; idx <= endBucket; idx += 1) {
      if (isUp) {
        upVolumes[idx] = (upVolumes[idx] ?? 0) + perBucket;
      } else {
        downVolumes[idx] = (downVolumes[idx] ?? 0) + perBucket;
      }
    }
  }

  let pocIndex = 0;
  let maxBucketVolume = 0;
  const totals = new Float64Array(bucketCount);
  for (let idx = 0; idx < bucketCount; idx += 1) {
    const sum = upVolumes[idx]! + downVolumes[idx]!;
    totals[idx] = sum;
    if (sum > maxBucketVolume) {
      maxBucketVolume = sum;
      pocIndex = idx;
    }
  }

  if (!(maxBucketVolume > 0)) return null;

  // 70% Value Area expansion starting from POC.
  const valueAreaMask = new Uint8Array(bucketCount);
  valueAreaMask[pocIndex] = 1;
  let accumulated = totals[pocIndex]!;
  const target = totalVolume * 0.7;
  let lowIdx = pocIndex;
  let highIdx = pocIndex;

  while (accumulated < target && (lowIdx > 0 || highIdx < bucketCount - 1)) {
    const nextLow = lowIdx > 0 ? totals[lowIdx - 1]! : -1;
    const nextHigh = highIdx < bucketCount - 1 ? totals[highIdx + 1]! : -1;
    if (nextHigh >= nextLow && highIdx < bucketCount - 1) {
      highIdx += 1;
      valueAreaMask[highIdx] = 1;
      accumulated += totals[highIdx]!;
    } else if (lowIdx > 0) {
      lowIdx -= 1;
      valueAreaMask[lowIdx] = 1;
      accumulated += totals[lowIdx]!;
    } else {
      break;
    }
  }

  const buckets: VolumeProfileBucket[] = [];
  for (let idx = 0; idx < bucketCount; idx += 1) {
    const priceLow = minPrice + idx * step;
    const priceHigh = priceLow + step;
    buckets.push({
      index: idx,
      priceLow,
      priceHigh,
      priceMid: (priceLow + priceHigh) / 2,
      upVolume: upVolumes[idx]!,
      downVolume: downVolumes[idx]!,
      totalVolume: totals[idx]!,
      isPoc: idx === pocIndex,
      inValueArea: valueAreaMask[idx] === 1
    });
  }

  return {
    buckets,
    maxBucketVolume,
    totalVolume,
    pocPrice: buckets[pocIndex]!.priceMid,
    vahPrice: buckets[highIdx]!.priceHigh,
    valPrice: buckets[lowIdx]!.priceLow
  };
}

export interface CvdPoint {
  timeKey: number;
  delta: number;
  cvd: number;
}

export type CvdTrendState = 'bullish' | 'bearish' | 'bull-div' | 'bear-div' | 'neutral';

export interface CvdSummary {
  points: CvdPoint[];
  latestCvd: number;
  recentDelta: number;
  state: CvdTrendState;
  label: string;
}

/**
 * Estimates per-bar volume delta using Close Location Value (CLV) and accumulates
 * into a Cumulative Volume Delta (CVD) curve. Resets each trading session on
 * intraday charts so daily order-flow shifts stay readable.
 */
export function buildCvdSeries(
  candles: Candle[],
  intraday: boolean,
  dayKeyOf: (candle: Candle) => number
): CvdSummary | null {
  if (candles.length < 3) return null;

  let hasVolume = false;
  for (const item of candles) {
    if (item.volume > 0) {
      hasVolume = true;
      break;
    }
  }
  if (!hasVolume) return null;

  const points: CvdPoint[] = [];
  let running = 0;
  let activeDay: number | null = null;

  for (const item of candles) {
    if (intraday) {
      const day = dayKeyOf(item);
      if (activeDay !== null && day !== activeDay) {
        running = 0;
      }
      activeDay = day;
    }
    const range = item.high - item.low;
    const clv = range > 0
      ? ((item.close - item.low) - (item.high - item.close)) / range
      : item.close > item.open
        ? 1
        : item.close < item.open
          ? -1
          : 0;
    const delta = Math.max(0, item.volume) * clv;
    running += delta;
    points.push({
      timeKey: item.time_key,
      delta,
      cvd: running
    });
  }

  const lookback = Math.min(12, points.length - 1);
  const startIdx = points.length - 1 - lookback;
  const priceStart = candles[startIdx]!.close;
  const priceEnd = candles[candles.length - 1]!.close;
  const cvdStart = points[startIdx]!.cvd;
  const cvdEnd = points[points.length - 1]!.cvd;

  const priceMove = priceStart > 0 ? (priceEnd - priceStart) / priceStart : 0;
  const recentDelta = cvdEnd - cvdStart;

  let windowAbsDelta = 0;
  for (let idx = startIdx + 1; idx < points.length; idx += 1) {
    windowAbsDelta += Math.abs(points[idx]!.delta);
  }
  const cvdRatio = windowAbsDelta > 0 ? recentDelta / windowAbsDelta : 0;

  let state: CvdTrendState = 'neutral';
  let label = '量价均衡';
  if (priceMove > 0.0015 && cvdRatio < -0.18) {
    state = 'bear-div';
    label = '顶背离';
  } else if (priceMove < -0.0015 && cvdRatio > 0.18) {
    state = 'bull-div';
    label = '底背离';
  } else if (cvdRatio > 0.22) {
    state = 'bullish';
    label = '主动推进';
  } else if (cvdRatio < -0.22) {
    state = 'bearish';
    label = '主动抛压';
  }

  return {
    points,
    latestCvd: cvdEnd,
    recentDelta,
    state,
    label
  };
}
