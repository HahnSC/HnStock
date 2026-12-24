---
name: hnstockview-data
description: Fast read-only access to live HnStockView SQLite market data, multi-timeframe PA analysis, sector flows, and A-share/Japan/Korea indices via localhost:60356 or scripts/hnstockview_mcp.py.
---

# HnStockView Local Data Access

## Endpoint

- Base URL: `http://127.0.0.1:60356` (available while HnStockView desktop app is running)
- MCP server: `python3 scripts/hnstockview_mcp.py` (zero dependencies, stdio JSON-RPC)

## Endpoints / MCP Tools

| HTTP Endpoint | MCP Tool | Purpose |
| --- | --- | --- |
| `GET /health` | — | Service status & endpoint list |
| `GET /api/symbols` | `hn_symbols` | Cached symbols, `ktype` counts, latest `time_key` |
| `GET /api/snapshot?symbol=588170` | `hn_snapshot` | Multi-timeframe (`1m/5m/15m/30m/60m/240m/1D/1M`) + daily quant summary |
| `GET /api/candles?symbol=588170&ktype=1&limit=120&since=0` | `hn_candles` | Raw candles with optional incremental `since=<time_key>` |
| `GET /api/analysis?symbol=588170&ktype=1` | `hn_analysis` | Single-period analysis + daily quant + monthly summary |
| `GET /api/indices` | `hn_indices` | SSE, STAR50, ChiNext, Nikkei225, TOPIX, KOSPI, KOSDAQ |
| `GET /api/sectors?dimension=industry\|concept` | `hn_sectors` | Sina A-share sector capital-flow rankings |
| `GET /api/sector-series?dimension=industry\|concept` | `hn_sector_series` | Persisted 1-minute sector net-inflow series |

## `ktype` Mapping

- Minutes/hours: `1=1m`, `10=3m`, `6=5m`, `26=10m`, `7=15m`, `8=30m`, `9=60m`, `14=120m`, `29=180m`, `15=240m`
- Calendar: `2=1D`, `3=1W`, `4=1M`, `11=1Q`, `5=1Y`

## PA Review Checklist

1. Call `hn_snapshot` first to compare HTF (`1H`/`4H`/`1D`) direction against LTF (`1m`/`5m`).
2. Call `hn_candles` with `since` for incremental bar updates instead of refetching full history.
3. Verify close relative to `VWAP`, `EMA20`, `EMA50`, session `open`, and prior swing `high`/`low` retracement depth.
4. Cross-check A-share/ETF moves against `hn_indices` and `hn_sectors`.
