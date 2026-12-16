# HnStockView Project Notes

## Stack

- Tauri 2 desktop shell; macOS and Windows x64 are supported by CI.
- Rust core in `src-tauri`: Futu OAuth, REST, WebSocket, SQLite storage, analysis.
- Svelte + TypeScript UI in `src`.
- lightweight-charts v5 API (`chart.addSeries(CandlestickSeries, ...)`).
- SQLite database is created under the Tauri app data directory as `hnstockview.db`.

## Common commands

```bash
npm install
npm run check        # Svelte/TypeScript diagnostics
npm run build        # frontend production build
cd src-tauri && cargo check
cd src-tauri && cargo test
cd src-tauri && cargo clippy --all-targets -- -D warnings
npm run dev:tauri    # run desktop app in dev mode
npm run build:tauri  # package desktop app
npm run install:app   # install newest DMG to /Applications and launch it
npm run install:app:build  # rebuild, install, and launch
npm run open:app      # launch the installed app
npm run version:check -- 0.1.7  # verify versions across npm/Rust/Tauri files
npm run version:set -- 0.1.8    # sync versions before creating a release
```

## Implementation cautions

- Do not upgrade TypeScript beyond what `svelte-check` supports without checking peer compatibility.
- Futu REST base is `https://webapi.futunn.com`; quote WebSocket is `wss://webapi-quote.futunn.com/ws`.
- OAuth uses dynamic public-client registration, PKCE, and loopback callback `http://127.0.0.1:60355/callback`.
- OAuth client configuration is stored in the identifier-independent shared config directory `HnStockView` next to the platform app-data directories; legacy `com.hnstockview.app` / `com.hnstockview.desktop` configs are migrated automatically.
- Tokens belong in the OS keychain or memory only; never log or commit them.
- macOS release builds should use `npm run build:tauri`, which auto-selects the first valid local codesigning identity through `scripts/build-tauri.sh`. Stable signing is required for keychain “Always Allow” to survive rebuilds; ad-hoc signed dev builds may still prompt.
- `scripts/install-macos.sh` installs the newest architecture-matching DMG to `/Applications/HnStockView.app`, gracefully stops only the installed `/Applications` binary if it is running, moves replaced bundles into the user Trash as timestamped backups, strips quarantine attributes, verifies codesigning, launches the app by default, waits long enough to catch delayed macOS window-restoration exits, and can fall back to directly launching the bundled binary. Use `--no-launch` or `--open-only` when needed.
- Futu historical K-line `time_key` is Unix milliseconds. `history-kline` uses `open/high/low/close`; `cur-kline` uses `open_price/high_price/low_price/close_price`.
- Push ticker fields use `direction`, while REST `rt-ticker` fields use `ticker_direction`.
- WebSocket subscribe fields are top-level `quote`, `ticker`, `order_book`, `kline`; authentication/refresh use nested `data`.
- Do not send custom JSON heartbeat frames to the quote WebSocket. Use protocol-level ping/pong and send channel refresh about every 5 minutes.
- Minute-bar `end` in historical K-line excludes that calendar day; use the following date when querying through today.
- Run `cargo fmt --manifest-path src-tauri/Cargo.toml` after Rust edits; the Rust codebase is rustfmt-formatted.
- Daily quant analysis must use completed daily bars only. It currently assumes A-share market time and treats the current day as complete only after 15:20 China time; cross-market symbols need market-specific calendars.
- Quant `direction_score` is for trend/momentum direction only. `composite_score` is a quality/opportunity/risk mix and must not be interpreted as a pure long-short direction score.
- Strategy backtests are intentionally simplified: long-only, full-position, next-open execution, 0.05% one-way cost, no optimization or walk-forward validation.
- Strategy set is Donchian, Boll+RSI, SuperTrend, Dual Thrust, and volume-contraction pullback. Pullback uses an ETF-adapted 8%~25% close drawdown threshold and a simplified 20-bar holding exit.
- Futu intraday capital-flow points are minute interval net amounts; sum them for intraday totals and sum the last 15 points for the 15-minute change. Prefer the cumulative `capital-distribution` snapshot for current totals.
- Realtime subscribes to 1m/5m/15m KLINE plus ORDER_BOOK. KLINE subscriptions use `forward_exclude_dividend` to match REST `autype=1`. Rust maintains a 370-bar live 5m cache for throttled `intraday` analysis events; pushed candles for all three periods are persisted under their own ktypes, and the frontend hydrates a period with REST once before trusting incremental pushes.
- REST order-book snapshots are POST `/api/v1.0/quote/order-book`; their level volumes must be divided by `10^order_volume_precision`, while ORDER_BOOK push volumes are documented as direct quantities. Zero `order_count` means unavailable, not necessarily an empty price level.
- The detailed five-level order-book table was intentionally replaced by a compact best-bid/best-ask overlay inside `CandleChart.svelte`. The overlay is fixed at the right edge of the plot area while its vertical position follows the best bid/ask prices; order-book updates only move the DOM overlay and must not reset K-line series data or force the visible range to refresh. Do not reintroduce the large table unless requested.
- Price-action marker meanings live in `src/lib/components/PriceActionHelp.svelte`; the question-mark tooltip is reused by minute, daily, and monthly PA controls. lightweight-charts markers themselves are canvas-rendered and do not support native HTML tooltips.
- Pushed K-line items do not carry a trading-date field, so realtime code derives `date` from `time_ms` using a simple market-offset map before persistence and intraday analysis.
- Minute candles are fetched/capped at 370 bars end-to-end so intraday volume comparison can cover several prior trading sessions; do not lower the backend, realtime, or frontend caps independently. Multi-day volume comparison is embedded directly in `CandleChart.svelte`: historical days use lower-alpha volume bars and the latest day gets a blue dotted prior-days-same-minute average line. Fibonacci levels are finite start-to-end segments rather than full-width rays: do not extend them beyond the detected swing end, and keep percentage labels at the segment right endpoint. The old expanded VolumeCompare summary panel was intentionally removed. The best bid/ask overlay uses variable-width horizontal volume bars (linearly scaled against the larger of bid/ask volume) and must stay inside the plot area rather than the right price axis.
- Chart overlays are frontend-generated in `src/lib/chartAnalysis.ts`; automatic triangle/channel/Fibonacci/price-action markings default on and metric overlays are controlled from the right-side analysis panels. lightweight-charts intraday tick labels need the custom local-time `tickMarkFormatter` in `CandleChart.svelte`. Intraday charts use bounded default visible bar counts and only keep following the latest bar while the user remains near the right edge; do not reintroduce unconditional `fitContent()` on every realtime update.
- Sector fund flow uses Sina `MoneyFlow.ssl_bkzj_bk` / `ssl_bkzj_ssggzj` because Futu has no direct plate-level capital-flow endpoint and per-constituent aggregation is rate-limited. `fenlei=0` is the new Sina industry set and `fenlei=1` is concepts; `fenlei=2` is known to have inconsistent constituent semantics in reference projects, so do not use it. In Sina rows, `netamount` is total active-net amount, `r0_net` is extra-large-order net amount, and `r1_net` is large-order net amount; do not relabel `netamount` as main-capital flow.
- Sector-detail queries intentionally fetch 30 ranked candidates on each side, then filter positive/negative and truncate to Top5; requesting only 5 can miss valid opposite-side stocks in strongly one-sided sectors. Frontend auto-refreshes sector data about every 60 seconds, while Rust caches rankings/details for 20/15 seconds unless `force` is true.
- A background Rust task samples both industry and concept sector rankings once per minute during weekday A-share sessions, stores rows in `sector_flow_samples`, and prunes samples older than 7 calendar days. It does not backfill time when the app was not running and does not know exchange holidays.
- GitHub release automation lives in `.github/workflows/build-windows.yml`, `build-macos-intel.yml`, and `build-macos-arm64.yml`. Owner/member/collaborator comments of the exact form `/build windows vX.Y.Z`, `/build macos-intel vX.Y.Z`, `/build macos-arm64 vX.Y.Z`, or `/build all vX.Y.Z` trigger builds; workflows validate that source versions match, build, then create/reuse the tag and Release. Do not weaken this version consistency check or allow overwriting tags that point at different commits.
- Shell scripts that print Chinese text must brace-delimit shell variables (`${var}`) when non-ASCII punctuation follows the expansion. macOS runners may use bash 3.2 in a non-UTF-8 locale, which can otherwise parse UTF-8 bytes as part of the variable name and fail under `set -u`.
- `gh api` can print an error JSON body to stdout while exiting non-zero. Release scripts must honor the exit status before using command-substitution output; otherwise a missing tag can be mistaken for a SHA.
- macOS OAuth persistence intentionally uses `/usr/bin/security` in compatibility mode rather than direct keyring APIs. Direct file-keychain ACLs bind ad-hoc development builds to changing cdhashes and cause repeated prompts. The compatibility item is `HnStockViewOAuth` / `futu-oauth-token-v2`, stores base64-encoded JSON, and never passes secrets as process arguments. The old `HnStockView` / `futu-oauth-token` item is legacy and unused.
