<script lang="ts">
  const items = [
    ['宽 / 窄多空通道', '最近一段价格按方向持续推进；窄通道通常更稳，宽通道波动更大。'],
    ['震荡区间', '多空力量暂时均衡，价格更多在区间内往返，突破前不宜按单边趋势解读。'],
    ['多 / 空趋势K', '实体较大且收盘靠近极端价，表示该方向推动较强。红色偏多、绿色偏空。'],
    ['意外K', '波动幅度显著大于近期常态，常代表突发 urgency；也可能是高潮或突破起点。'],
    ['TR', '区间中的小实体K线，表示犹豫、平衡或等待方向选择。'],
    ['看涨 / 看跌吞没', '当前K线实体吞没前一根相反方向实体，代表短线力量反转。'],
    ['双K反转', '经过一段推动后，两根反向K线连续收复前一根关键价位。'],
    ['向上 / 向下缺口', '相邻K线高低点之间没有成交重叠；缺口上下沿会同时画出。'],
    ['强突破 / 强跌破', '收盘突破最近20根K线高低点，并要求实体与成交量配合。'],
    ['H1 / H2 / L1 / L2', '趋势中的回调或反弹计数；H2/L2常表示第二次入场尝试，但不是单独交易指令。'],
    ['收敛三角 / 楔形', '高低点趋势线逐步收敛，代表波动率收缩和突破模式；形态本身中性，方向要等突破确认。'],
    ['三角突破 / 跌破', '收盘价越过收敛边界后触发，表示收缩后的方向选择；仍可能出现假突破。'],
    ['三推楔形', '三次推动且高低点逐步收敛，常提示动能衰减与潜在反转。'],
    ['MM目标', '突破后按前一段高度做 Measured Move 投影，只是参考目标，不是必然到达。']
  ] as const;
</script>

<span class="pa-help">
  <button type="button" aria-label="查看价格行为标注说明" title="查看价格行为标注说明">?</button>
  <span class="pa-popover" role="tooltip">
    <strong>价格行为标注说明</strong>
    {#each items as item}
      <span class="pa-help-row"><b>{item[0]}</b><em>{item[1]}</em></span>
    {/each}
    <small>当前周期 PA / 三角形态只使用已收盘 K 线确认；当前未收盘的实时 K 不参与形态确认，收盘后会立即重新计算。这些标注由规则启发式自动生成，用于提示候选结构；边界情形可能误标或漏标。</small>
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
