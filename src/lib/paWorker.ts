import { buildTimeframeOverlays } from './chartAnalysis';
import type { Candle, ChartOverlayLine, ChartMarker, Timeframe } from './types';

interface PaRequest {
  id: number;
  candles: Candle[];
  enabled: Record<string, boolean>;
  priceActionCandles: Candle[];
  timeframe: Timeframe;
}

interface PaResponse {
  id: number;
  result?: { lines: ChartOverlayLine[]; markers: ChartMarker[] };
  error?: string;
}

self.onmessage = (event: MessageEvent<PaRequest>) => {
  const request = event.data;
  try {
    const result = buildTimeframeOverlays(
      request.candles,
      request.enabled,
      request.priceActionCandles,
      request.timeframe
    );
    (self as unknown as Worker).postMessage({ id: request.id, result } satisfies PaResponse);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id: request.id, error: String(error) } satisfies PaResponse);
  }
};

export {};
