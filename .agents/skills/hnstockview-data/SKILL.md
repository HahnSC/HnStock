---
name: hnstockview-data
description: Fast read-only access to live HnStockView SQLite market data, multi-timeframe PA analysis, sector flows, and A-share/Japan/Korea indices via localhost:60356 or scripts/hnstockview_mcp.py.
---

# HnStockView Local Data Access

## Endpoint

- Base URL: `http://127.0.0.1:60356` (available while HnStockView desktop app is running)
- MCP server: `python3 scripts/hnstockview_mcp.py` (zero dependencies, stdio JSON-RPC)

## Endpoints / MCP Tools

标的数据接口仅返回用户在 UI 当前查看的 `active_symbol`；未传 `symbol` 默认查询 `active_symbol`；传入非当前标的返回 `403`；UI 未加载标的或处于演示模式返回 `409`。

| HTTP Endpoint | MCP Tool | Purpose |
| --- | --- | --- |
| `GET /health` | — | Service status, `active_symbol`, `active_context`, endpoint list |
| `GET /api/symbols` | `hn_symbols` | Current `active_symbol`, `ktype` counts, latest `time_key` |
| `GET /api/report[?symbol=...]` | `hn_report` | Fast SQLite-only PA trading report (`markdown` + structured levels/triggers/warnings/marks) combining UI page context with larger K-line timeframes |
| `GET /api/snapshot[?symbol=...]` | `hn_snapshot` | Multi-timeframe (`1m/5m/15m/30m/60m/240m/1D/1M`) + daily quant summary for active symbol |
| `GET /api/candles?ktype=1&limit=120&since=0[&symbol=...]` | `hn_candles` | Raw candles for active symbol with optional incremental `since=<time_key>` |
| `GET /api/analysis?ktype=1[&symbol=...]` | `hn_analysis` | Single-period analysis + daily quant + monthly summary for active symbol |
| `GET /api/indices` | `hn_indices` | SSE, STAR50, ChiNext, Nikkei225, TOPIX, KOSPI, KOSDAQ |
| `GET /api/sectors?dimension=industry\|concept` | `hn_sectors` | Sina A-share sector capital-flow rankings |
| `GET /api/sector-series?dimension=industry\|concept` | `hn_sector_series` | Persisted 1-minute sector net-inflow series |

## `ktype` Mapping

- Minutes/hours: `1=1m`, `10=3m`, `6=5m`, `26=10m`, `7=15m`, `8=30m`, `9=60m`, `14=120m`, `29=180m`, `15=240m`
- Calendar: `2=1D`, `3=1W`, `4=1M`, `11=1Q`, `5=1Y`

## PA Review Checklist

1. Call `hn_symbols` or `hn_snapshot` first; confirm `active_symbol` matches the target. Do not query other symbols.
2. Call `hn_candles` with `since` for incremental bar updates instead of refetching full history.
3. Verify close relative to `VWAP`, `EMA20`, `EMA50`, session `open`, and prior swing `high`/`low` retracement depth.
4. Cross-check A-share/ETF moves against `hn_indices` and `hn_sectors`.
5. Keep `quant.direction_score` (trend/momentum direction only) separate from `quant.composite_score` (quality/opportunity/risk mix).

## Standard Analysis Report Format

```markdown
# <SYMBOL> 分析报告

- 时间: <YYYY-MM-DD HH:mm:ss>
- 当前标的: <active_symbol>
- 最新价: <close> | 涨跌: <change_pct>% | 数据截至: <latest_time_key>
- 数据完整性: <完整 / 缺失周期列表>

## 结论

- 方向状态: <偏多 / 偏空 / 震荡 / 观望>
- 强度/置信度: <high / medium / low>
- 核心依据: <1 句，引用已观测到的结构与量能>

## 多周期结构

| 周期 | 方向 | 收盘 vs EMA20/EMA50/VWAP | 关键结构/形态 | 量能 |
| --- | --- | --- | --- | --- |
| 1D | | | | |
| 240m | | | | |
| 60m | | | | |
| 30m | | | | |
| 15m | | | | |
| 5m | | | | |
| 1m | | | | |

## 关键价位

- 阻力位: <r1 / r2>
- 支撑位: <s1 / s2>
- 参考线: open=<open> | last_close=<last_close> | VWAP=<vwap>
- 失效位: <price>（<触发条件>）

## 量化摘要（已完成日线）

- regime: <regime>
- direction_score: <score>（仅方向）
- composite_score: <score>（质量/机会/风险混合，不作纯多空）
- confidence: <confidence> | completed_bars: <n>

## 市场与板块共振

- 指数: 上证 <pct>% | 科创50 <pct>% | 创业板 <pct>% | 日经225 <pct>% | KOSPI <pct>%
- 行业资金: 流入前二 <name(amount)> | 流出前二 <name(amount)>
- 概念资金: 流入前二 <name(amount)> | 流出前二 <name(amount)>

## 触发条件与风险

- 偏多确认: <条件>
- 偏空确认: <条件>
- 风险/局限: <数据缺失、权限延迟、非交易时段或震荡噪声>
```
