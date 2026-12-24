import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AnalysisPayload, AuthStatus, Candle, MarketIndicesResponse, OrderBookSnapshot, RealtimeEvent, SectorDimension, SectorFlowDetail, SectorFlowResponse, SectorFlowSeriesResponse } from './types';

function inTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function requireTauri(): void {
  if (!inTauriRuntime()) {
    throw new Error('当前是浏览器预览模式，富途接口只能在 Tauri 桌面应用中调用');
  }
}

export function normalizeSecuritySymbol(input: string): Promise<string> {
  if (!inTauriRuntime()) return Promise.resolve(input.trim().toUpperCase());
  return invoke<string>('normalize_security_symbol', { input });
}

export function getAuthStatus(): Promise<AuthStatus> {
  if (!inTauriRuntime()) {
    return Promise.resolve({
      authenticated: false,
      has_refresh_token: false,
      scope: null,
      expires_at: null,
      message: '浏览器预览模式'
    });
  }
  return invoke<AuthStatus>('get_auth_status');
}

export function beginOauth(): Promise<AuthStatus> {
  requireTauri();
  return invoke<AuthStatus>('begin_oauth');
}

export function setManualToken(token: string): Promise<AuthStatus> {
  requireTauri();
  return invoke<AuthStatus>('set_manual_token', { token });
}

export function clearAuth(): Promise<AuthStatus> {
  requireTauri();
  return invoke<AuthStatus>('clear_auth');
}

export function loadSymbolAnalysis(inputSymbol: string): Promise<AnalysisPayload> {
  requireTauri();
  return invoke<AnalysisPayload>('load_symbol_analysis', { inputSymbol });
}

export function loadKlineCandles(inputSymbol: string, ktype: number, num = 370): Promise<Candle[]> {
  requireTauri();
  return invoke<Candle[]>('load_kline_candles', { inputSymbol, ktype, num });
}

export function loadCachedKlineCandles(inputSymbol: string, ktype: number, num = 370): Promise<Candle[]> {
  requireTauri();
  return invoke<Candle[]>('load_cached_kline_candles', { inputSymbol, ktype, num });
}

export function loadCandleHistoryPage(inputSymbol: string, ktype: number, beforeTimeKey: number): Promise<Candle[]> {
  requireTauri();
  return invoke<Candle[]>('load_candle_history_page', { inputSymbol, ktype, beforeTimeKey });
}

export function analyzeTimeframeCandles(candles: Candle[], timeframe: import('./types').Timeframe): Promise<import('./types').IntradayAnalysis> {
  requireTauri();
  return invoke<import('./types').IntradayAnalysis>('analyze_timeframe_candles', { candles, timeframe });
}

export function loadOrderBook(inputSymbol: string): Promise<OrderBookSnapshot> {
  requireTauri();
  return invoke<OrderBookSnapshot>('load_order_book', { inputSymbol });
}

export function fetchRtTicks(inputSymbol: string): Promise<import('./types').RtTick[]> {
  requireTauri();
  return invoke<import('./types').RtTick[]>('load_rt_ticks', { inputSymbol });
}

export function loadSectorFlows(dimension: SectorDimension, force = false): Promise<SectorFlowResponse> {
  requireTauri();
  return invoke<SectorFlowResponse>('load_sector_flows', { dimension, force });
}

export function loadMarketIndices(force = false): Promise<MarketIndicesResponse> {
  requireTauri();
  return invoke<MarketIndicesResponse>('load_market_indices', { force });
}

export function loadSectorFlowDetail(code: string, force = false): Promise<SectorFlowDetail> {
  requireTauri();
  return invoke<SectorFlowDetail>('load_sector_flow_detail', { code, force });
}

export function loadSectorFlowSeries(dimension: SectorDimension): Promise<SectorFlowSeriesResponse> {
  requireTauri();
  return invoke<SectorFlowSeriesResponse>('load_sector_flow_series', { dimension });
}

export function startRealtime(inputSymbol: string): Promise<void> {
  requireTauri();
  return invoke<void>('start_realtime', { inputSymbol });
}

export function stopRealtime(): Promise<void> {
  requireTauri();
  return invoke<void>('stop_realtime');
}

export function realtimeStatus(): Promise<string | null> {
  if (!inTauriRuntime()) return Promise.resolve(null);
  return invoke<string | null>('realtime_status');
}

export function onRealtimeEvent(handler: (event: RealtimeEvent) => void): () => void {
  if (!inTauriRuntime()) return () => undefined;
  let unlisten: (() => void) | undefined;
  let disposed = false;
  void listen<RealtimeEvent>('realtime-event', (event) => handler(event.payload)).then((release) => {
    if (disposed) release();
    else unlisten = release;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}
