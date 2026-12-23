<script lang="ts">
  const items = [
    ['自上而下锚定（结构源）', '细周期默认不在几十分钟碎波上硬算大结构，而是自动从 30m / 1H / 4H / 日线提取 Fib 波段、通道与关键高低点；也可手动锁定结构源。'],
    ['高周期 Fib 与 ★共振', '基于 ATR-ZigZag 显著已收盘推动浪计算回撤（及突破后的 127.2% 扩展），水平投影至最新 K 线；多个周期关键回撤重叠时标 ★共振。'],
    ['1H / 4H / 日线通道', '在细节 K 线上叠加更高周期摆动点通道（1H 青色、4H 橙色、日线绿色），按高周期时间坐标对齐，不产生额外空白轴槽位。'],
    ['关键高低点（昨高/昨低/前波段）', '日内优先标注昨日最高/最低（PDH/PDL）与锚定高周期确认前高/前低，替代短周期无意义的 20 根极值。'],
    ['支撑企稳 / 阻力拒绝', 'K 线刺入高周期关键位（Fib、通道轨、昨高低）后留长影线并反向收回，提示关键位流动性测试后的拒绝信号。'],
    ['看涨 / 看跌吞没 & 双K反转', '已增加位置与区间过滤：仅在触及结构关键位或偏离 EMA20 过远的高潮衰竭区触发，窄幅横盘中轴静默。'],
    ['双顶 / 双底 / 头肩结构', '基于交替摆动点识别经典反转形态：双顶双底要求两峰/两谷价位相近且中段回撤足够深；头肩要求头显著超出双肩。颈线以虚线投影并在右缘标注，突破极端价位即失效。'],
    ['未回补缺口 / 失衡区', '同时考虑品种最小跳动点与 ATR，识别跳空缺口及三 K 趋势失衡缺口；一旦后续 K 线完全回补即自动清除。'],
    ['收敛三角 / 三推楔形', '要求双侧摆动点真实收敛与近期有效性；三推楔形需对侧轨同步收敛且第三推出现受阻信号。'],
    ['强突破 / MM目标', '突破结构高点/低点且实体与量能配合时触发；Measured Move 目标在已达标或突破起点失守后自动清理。']
  ] as const;
</script>

<span class="pa-help">
  <button type="button" aria-label="查看价格行为标注说明" title="查看价格行为标注说明">?</button>
  <span class="pa-popover" role="tooltip">
    <strong>价格行为标注说明</strong>
    {#each items as item}
      <span class="pa-help-row"><b>{item[0]}</b><em>{item[1]}</em></span>
    {/each}
    <small>当前周期 PA / 三角 / 通道形态只使用已收盘 K 线确认；当前未收盘的实时 K 不参与形态确认，收盘后会立即重新计算。这些标注由规则启发式自动生成，用于提示候选结构；边界情形可能误标或漏标。</small>
  </span>
</span>

<style>
  .pa-help {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .pa-help > button {
    display: inline-grid;
    width: 19px;
    height: 19px;
    padding: 0 !important;
    place-items: center;
    border-radius: 50%;
    color: #7dd3fc;
    font-size: 11px !important;
    font-weight: 800;
  }

  .pa-popover {
    position: absolute;
    z-index: 80;
    top: 24px;
    right: 0;
    display: none;
    width: 286px;
    max-height: 330px;
    overflow: auto;
    padding: 10px;
    border: 1px solid rgba(125, 211, 252, 0.24);
    border-radius: 11px;
    background: rgba(5, 10, 16, 0.97);
    box-shadow: 0 16px 42px rgba(0, 0, 0, 0.46);
    color: #93a5b5;
    font-size: 10px;
    line-height: 1.45;
    text-align: left;
  }

  .pa-help:hover .pa-popover,
  .pa-help:focus-within .pa-popover {
    display: block;
  }

  .pa-popover > strong {
    display: block;
    margin-bottom: 7px;
    color: #7dd3fc;
    font-size: 11px;
  }

  .pa-help-row {
    display: block;
    padding: 5px 0;
    border-top: 1px solid rgba(148, 163, 184, 0.08);
  }

  .pa-help-row b {
    display: block;
    margin-bottom: 2px;
    color: #d7e4ee;
    font-size: 10px;
  }

  .pa-help-row em {
    display: block;
    font-style: normal;
  }

  .pa-popover small {
    display: block;
    margin-top: 7px;
    padding-top: 7px;
    border-top: 1px solid rgba(148, 163, 184, 0.12);
    color: #687989;
  }
</style>
