# HnStockView

HnStockView 是一个本地桌面股票分析应用，基于 **Tauri 2 + Rust + Svelte + TypeScript**。它以多周期 K 线、价格行为、盘口、资金流和日线量化因子为核心，目标是提供一个轻量、透明、可验证的盘面分析工具。

> 本项目用于技术研究和个人分析辅助，不构成投资建议。策略回测是简化规则验证，不包含真实撮合、滑点、流动性、分红复权完整性和参数泛化验证。

## 主要功能

### 多周期 K 线与实时行情

- 1m / 5m / 15m 分钟周期切换，分别懒加载，最多 370 根
- WebSocket 自动订阅并合并实时 K 线
- 当前 K 线倒计时，按 A 股交易时段计算下一刷新点
- 最新价与相对当日开盘价百分比
- 右侧价格刻度以 `价格/相对开盘%` 紧凑格式显示
- 开盘价、昨日收盘价可用横线标注，默认开启且可手动关闭
- 用户回看历史时不会被实时推送强制拉回最新位置

### 图表自动标注

- 价格行为 PA 标注：缺口、突破 / 跌破、吞没、双 K 反转、趋势 K、H/L 计数、楔形、测量移动等
- 自动三角形、回归通道、支撑压力
- Futu 风格多色 Fibonacci 回撤线
  - 起点到终点有限线段
  - 终点后不继续延长
  - 百分比标签集中在线段右端
- 点击右侧指标卡片，可叠加 / 移除 VWAP、MA、布林、Donchian、月线支撑压力等线条
- PA 标注旁有 `?` 说明 tooltip

### 成交量与盘口

- 多日成交量直接编码在成交量柱中：今日高亮、历史交易日降亮
- 今日成交量区域叠加“前几日同时段均量”虚线
- 买一 / 卖一固定在分钟 K 线绘图区最右侧，不随盘口推送重置整图
- 买卖盘口量用横向柱长度做线性比例显示
- 鼠标悬停可查看价格、挂单量、订单数和更新时间

### 日线技术与量化分析

- 只使用已收盘完整日线，避免盘中未完成 K 线污染信号
- 20 / 60 日动量、均线排列、MACD、OBV、52 周高点距离
- 方向性量能、缩量程度、RSI、ATR、波动率、回撤和量价相关性
- 因子滚动 z-score 与贡献拆解
- MA / MACD 金叉死叉、布林突破、Donchian 突破、250 日新高、早晨之星、黄昏之星、吞没等事件
- Donchian、布林 + RSI、SuperTrend、Dual Thrust、缩量回踩等策略状态与简化 next-open 长仓回测

### 板块资金流

- 行业 / 概念板块切换
- 开盘至当前接口更新时间的累计净额排行
- 所有板块分钟净额折线叠加显示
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
- 板块资金流排行使用新浪财经公开资金流接口
- 新浪接口可能有分钟级延迟，非交易时段可能保留上一业务日数据
- 概念板块成分重叠，板块净额合计不能直接理解为全市场总资金流
- “主力 / 散户”和买方 / 卖方 Top5 是按订单规模或资金流方向划分的行为代理，不代表真实账户身份
- 自动 PA / 形态标注是启发式规则，可能误标或漏标

## 安全与隐私

- OAuth token 不写入明文文件
- macOS 使用钥匙串，Windows 使用系统凭据存储
- OAuth client 配置保存在本机应用配置目录
- 应用的数据采样和缓存保存在本机 SQLite，不会主动上传到第三方服务
