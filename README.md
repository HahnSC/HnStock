# HnStockView

HnStockView 是一个本地桌面股票分析应用，基于 **Tauri 2 + Rust + Svelte + TypeScript**。它以多周期 K 线、价格行为、盘口、资金流和日线量化因子为核心，目标是提供一个轻量、透明、可验证的盘面分析工具。

> 本项目用于技术研究和个人分析辅助，不构成投资建议。策略回测是简化规则验证，不包含真实撮合、滑点、流动性、分红复权完整性和参数泛化验证。

## 主要功能

### 多周期 K 线与实时行情

- 秒、分钟、小时、日 / 周 / 月 / 季 / 年 K 线统一一览：1s–45s、1m–30m、1h–4h、D / W / M / Q / Y
- 周期按需懒加载；先读取 SQLite 缓存，再进行一次性 REST 补水，同标的同周期会合并重复请求。分钟级及以上周期向左滚动到序列边缘会自动向前分页加载更早历史（每次最多 370 根，深度上限约 1400 根），翻页时可视窗口保持稳定不跳动；秒级周期无服务端历史，不参与回溯
- WebSocket 自动订阅并合并 1m–4h、日 / 周 / 月 / 季 / 年实时 K 线；推送按周期实测到达与否自适应——订阅被拒或推送缺失时（如 A 股账号仅延时行情权限）自动降级为会话内 REST 轮询（1m–5m 约 10 秒、更大推送周期约 20 秒、非推送周期约 60 秒），盘口快照推送失效时约 4 秒轮询补齐；REST 只返回已收盘 K 线，推送失效时另用 rt-ticker 逐笔在本地合成形成中 bar 并驱动实时价格读数（≤30m 的日内周期），服务端数据会在下一轮 REST 合并时覆盖校准，休市 / 收盘后不会持续轮询
- 秒级 K 线不走 WebSocket 全量订阅，只在选中后按低频节流刷新，并在休市 / 收盘后停止持续轮询，避免秒级周期造成 API 请求放大
- 当前 K 线倒计时显示在右侧最新价标签下方；A 股区分换线 / 数据延迟 / 午休 / 收盘，FX 按美东 rollover、每日维护和周末休市计算
- 最新价同时显示相对当日开盘价与相对昨收价百分比；右侧价格刻度保留相对开盘口径
- 右侧价格刻度以 `价格/相对开盘%` 紧凑格式显示
- 开盘价、昨日收盘价可用横线标注，默认开启且可手动关闭；昨收优先使用富途 `last_close_price`，缺失时才回退到上一交易日最后一根缓存 K 线
- 用户回看历史时不会被实时推送强制拉回最新位置
- 关键水平线（昨高 / 昨低 / 高周期前高前低 / Fib 层级等）在图表右缘带实心含义标签，吸管头式指向对应线条，密集时自动纵向错开
- 默认聚焦更近的 K 线范围，并为最后一根 K 线旁的盘口预留少量空白
- K 线图内提供 `Scale` 视图比例：`x0.5` 会同时减半默认横向 K 线数量和纵向价格范围，`x1` 为默认；比例按标的和图表周期持久化
- 已授权用户重新打开应用时，会自动恢复上次标的和上次选择的 K 线周期并开始分析

### 图表自动标注与多周期价格行为（PA）

- **自上而下多周期结构锚定**：细周期（秒级、1m–30m）默认不在局部碎波上硬算大结构，而是自动从 `30m / 1H / 4H / 日线` 提取已收盘主推动浪、通道与关键支撑阻力；也支持手动锁定 `结构源`（`自动高周期 / 30m / 1H / 4H / 日线 / 本周期`）并持久化
- **右侧三层共振评估面板**：同时输出「高周期背景 + 关键位置 + 本级执行」，大小周期同向共振才给高置信度，逆大周期反弹或回调会显式降级置信度并提示冲突风险
- **高周期 Fibonacci 回撤与共振带**：
  - 基于 ATR-ZigZag 显著已收盘推动浪识别有效回撤腿（跌破 100% 起点自动失效切换，突破 0% 显示 127.2% 扩展目标）
  - 水平投影对齐到当前细节 K 线可见范围与最新 K 线右端，避免撑坏低周期时间轴
  - 多周期关键回撤位重叠时自动加粗并标注 `★共振`
- **关键结构位与高周期通道**：
  - 日内自动提取昨高 / 昨低（PDH / PDL）及锚定高周期确认前高 / 前低，替代无意义的短周期 20 根极值
  - 细节 K 线叠加青色 `1H`、橙色 `4H`、绿色 `1D` 摆动点通道，按高周期时间坐标分段映射，不产生空白轴槽位
- **严格过滤的本周期 PA 触发标注**：
  - 仅按已收盘 K 线在 Web Worker 中异步计算，盘中未收盘 K 线不重绘，切换周期不阻塞界面
  - `支撑企稳 / 阻力拒绝`、位置过滤后的 `吞没 / 双K反转`（窄幅震荡中轴静默）、真两腿 `H1 / H2 / L1 / L2`、最小跳动点感知的 `未回补缺口 / 三K失衡区`、双侧收敛确认的 `三推楔形`、自动失效清理的 `强突破 / MM目标`
- 点击右侧指标卡片可叠加 / 移除日内 VWAP（仅 `<=30m` 有量品种启用）、`EMA20 / EMA50`、关键高低点、布林、Donchian、月线支撑压力等线条
- PA 标注旁有 `?` 说明 tooltip；“简洁”模式减少次要文字，保留关键形态与共振标记

### 成交量与盘口

- 多日成交量直接编码在成交量柱中：今日高亮、历史交易日降亮
- 今日成交量区域叠加“前几日同时段均量”虚线
- 买一 / 卖一固定在最后一根分钟 K 线旁，不随盘口推送重置整图
- 买卖盘口量按前五档累计挂单计算，用两根纵向半透明柱显示：卖量向上、买量向下；柱高使用双边共享并缓慢衰减的量级，避免单档挂单抖动造成视觉暴涨暴跌
- 鼠标悬停可查看一档价格、前五档累计挂单量、订单数和更新时间

### 日线技术与量化分析

- 只使用已收盘完整日线，避免盘中未完成 K 线污染信号
- 20 / 60 日动量、均线排列、MACD、OBV、52 周高点距离
- 方向性量能、缩量程度、RSI、ATR、波动率、回撤和量价相关性
- 因子滚动 z-score 与贡献拆解
- MA / MACD 金叉死叉、布林突破、Donchian 突破、250 日新高、早晨之星、黄昏之星、吞没等事件
- Donchian、布林 + RSI、SuperTrend、Dual Thrust、缩量回踩等策略状态与简化 next-open 长仓回测

### XAUUSD 与外汇 / 贵金属

- 支持输入 `XAUUSD`、`xau/usd`、`EURUSD` 等代码并自动归一化为 `FX.*`
- REST K 线使用不复权口径，WebSocket K 线订阅使用 `adjust=none`，避免套用股票前复权参数
- XAUUSD 等现货贵金属按美东 17:00 确认日线收盘，17:00-18:00 为每日维护时段，周日 18:00 美东重新开盘
- EURUSD 等货币对工作日无每日维护时段，周日 17:00 美东重新开盘；两类 FX 都在周五 17:00 美东进入周末休市
- FX 无可靠成交量、逐笔成交、盘口和资金流数据：对应面板自动隐藏或降级，VWAP / 量能因子不参与评分，综合权重重新分配给月线、日线量化和分钟价格行为
- PA、三角收敛、通道、Fibonacci、MA、RSI、突破 / 跌破等纯价格行为分析仍可用于 XAUUSD
- 价格精度按品种调整：XAUUSD 默认两位小数，常见货币对默认五位小数，反向贵金属报价使用更高精度

### 板块资金流

- 行业 / 概念板块切换
- 开盘至当前接口更新时间的累计净额排行
- 所有板块分钟净额折线叠加显示；近正方形画布，右端直接标注净流入 / 净流出前三
- 资金额纵轴中心区保持线性，极端板块按对数压缩，避免单个超大流入 / 流出压扁其他板块
- 支持搜索板块、领涨股或代码
- 选中板块后展示买方 / 卖方 Top5 成分股
- 应用运行期间盘中约每分钟采样一次，并写入本地 SQLite

## 技术栈

- 桌面壳：Tauri 2
- 后端：Rust、Tokio、Reqwest、tokio-tungstenite、rusqlite
- 前端：Svelte 5、TypeScript、Vite、lightweight-charts
- 本地存储：SQLite
- 系统凭据存储：macOS Keychain / Windows Credential Manager（通过平台适配实现）

## 项目结构

```text
src/                     Svelte 前端
src/lib/components/      K 线、盘口、板块折线、PA 帮助等组件
src/lib/chartAnalysis.ts 三角形、通道、Fibonacci、PA 等前端图表分析
src/lib/timeframes.ts    秒到年 K 线周期、ktype、默认视野和推送能力配置
src/lib/paWorker.ts      PA / 图表标注 Web Worker
src/lib/market.ts        市场能力、FX 交易时段和价格精度规则
src-tauri/src/           Rust 后端、实时行情、鉴权、资金流、量化核心
src-tauri/capabilities/  Tauri 权限配置
scripts/                 本地构建、安装、版本和 Release 辅助脚本
.github/workflows/       Windows / macOS Intel / macOS Apple Silicon 自动构建
```

## 本地开发

要求：

- Node.js 24 或兼容版本
- Rust stable，最低版本以 `src-tauri/Cargo.toml` 中 `rust-version` 为准
- macOS / Windows 桌面环境

安装依赖并启动开发模式：

```bash
npm ci
npm run dev:tauri
```

前端静态检查：

```bash
npm run check
```

Rust 检查：

```bash
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

## macOS 本地打包和一键安装

构建 DMG：

```bash
npm run build:tauri
```

使用最新 DMG 安装并启动：

```bash
npm run install:app
```

重新打包、安装并启动：

```bash
npm run install:app:build
```

只启动已安装版本：

```bash
npm run open:app
```

安装脚本会将旧版本移动到废纸篓备份，移除 quarantine 属性，并在启动后检查进程是否保持运行。

## 自动构建与 Release

仓库包含三个独立 GitHub Actions：

- `Build Windows x64`：Windows x64 MSI / NSIS 安装包
- `Build macOS Intel`：macOS Intel x86_64 DMG
- `Build macOS Apple Silicon`：macOS arm64 DMG

它们可以通过两种方式触发：

1. 在 issue 或 PR 中发表评论命令
2. 在 GitHub Actions 页面手动运行 workflow 并输入版本号

### 评论命令

构建全部三个平台：

```text
/build all v0.1.7
```

只构建单个平台：

```text
/build windows v0.1.7
/build macos-intel v0.1.7
/build macos-arm64 v0.1.7
```

说明：

- 只有仓库 `OWNER` / `MEMBER` / `COLLABORATOR` 的评论会触发构建
- 评论被接受后会标记 eyes reaction；成功为 rocket，失败为 confused
- workflow 始终构建默认分支当前提交，不会执行 PR 中未合并的代码
- 版本号必须与源码中的版本完全一致
- 如果 tag 不存在，workflow 会在构建成功后创建该 tag
- 如果 Release 不存在，workflow 会创建 Release 并上传对应平台产物
- 三个平台并发运行时，第一个完成的任务创建 tag / Release，其余任务复用同一个 Release
- 为保护已有发布，若同名 tag 已存在但指向其他提交，workflow 会失败，不会覆盖 tag

### 发布前同步版本号

Release 产物文件名和应用内版本来自源码，因此发布前需要先同步版本：

```bash
npm run version:set -- 0.1.8
npm run version:check -- 0.1.8
```

该命令会同步更新：

- `package.json`
- `package-lock.json`
- `src-tauri/Cargo.toml`
- `src-tauri/Cargo.lock`
- `src-tauri/tauri.conf.json`

然后提交并推送到默认分支，再发表评论命令，例如：

```text
/build all v0.1.8
```

也可以在 Actions 页面选择对应 workflow，手动输入 `v0.1.8` 运行。

### 签名说明

当前 CI 产物未配置商业代码签名：

- macOS DMG 未 notarize，首次打开如被 Gatekeeper 拦截，需要右键选择“打开”
- Windows 安装包未做代码签名，SmartScreen 可能提示未知发布者

私有仓库使用 macOS runner 会消耗 GitHub Actions 计费分钟数，且 macOS 分钟数倍率通常高于 Linux / Windows。

## 数据源与限制

- 实时行情、K 线、盘口和资金流主要依赖富途接口及账号行情权限
- FX 品种的盘口、逐笔成交和资金流接口不可用或为空；应用会将这些分析维度降级，而不是把空数据当作真实成交信号
- 板块资金流排行使用新浪财经公开资金流接口，仅适用于 A 股板块，不适用于 XAUUSD 等 FX 品种
- 新浪接口可能有分钟级延迟，非交易时段可能保留上一业务日数据
- 概念板块成分重叠，板块净额合计不能直接理解为全市场总资金流
- “主力 / 散户”和买方 / 卖方 Top5 是按订单规模或资金流方向划分的行为代理，不代表真实账户身份
- 自动 PA / 形态标注是启发式规则，可能误标或漏标

## 安全与隐私

- OAuth token 不写入明文文件
- macOS 使用钥匙串，Windows 使用系统凭据存储
- OAuth client 配置保存在本机应用配置目录
- 应用的数据采样和缓存保存在本机 SQLite，不会主动上传到第三方服务
