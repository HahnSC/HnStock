import {
  evaluateMultiTimeframePriceAction,
  type MultiTimeframePaOptions
} from './chartAnalysis';
import type { Candle, ChartMarker, ChartOverlayLine, IntradayAnalysis, Timeframe } from './types';

interface PaRequest {
  id: number;
  candles: Candle[];
  enabled: Record<string, boolean>;
  priceActionCandles: Candle[];
  timeframe: Timeframe;
  options: MultiTimeframePaOptions;
}

interface PaResponse {
  id: number;
  result?: { lines: ChartOverlayLine[]; markers: ChartMarker[] };
  analysis?: IntradayAnalysis;
  error?: string;
}

self.onmessage = (event: MessageEvent<PaRequest>) => {
  const request = event.data;
  try {
    const evaluation = evaluateMultiTimeframePriceAction(
      request.candles,
      request.enabled,
      request.priceActionCandles,
      request.timeframe,
      request.options
    );
    (self as unknown as Worker).postMessage({
      id: request.id,
      result: evaluation.overlays,
      analysis: evaluation.analysis
    } satisfies PaResponse);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id: request.id, error: String(error) } satisfies PaResponse);
  }
};

export {};
