<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { formatAmount, formatTime } from '../format';
  import type { SectorFlowSeriesLine, SectorFlowSeriesResponse } from '../types';

  export let data: SectorFlowSeriesResponse | null = null;

  const HEIGHT = 260;
  const PAD = { left: 58, right: 14, top: 14, bottom: 30 };

  interface HoverItem {
    name: string;
    value: number;
    color: string;
  }

  let wrapper: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let resizeObserver: ResizeObserver | undefined;
  let hoverItems: HoverItem[] = [];
  let hoverLabel = '';
  let tooltipX = 0;
  let tooltipY = 0;
  let hoverOrdinal: number | null = null;

  $: lines = (data?.sectors ?? []).filter((item) => item.points.length);
  $: coloredLines = lines.map((item, index) => ({ ...item, color: colorFor(item.code, index) }));
  $: positiveLeaders = coloredLines
    .map((item) => ({ ...item, latest: latestValue(item) }))
    .filter((item) => item.latest > 0)
    .sort((a, b) => b.latest - a.latest)
    .slice(0, 3);
  $: negativeLeaders = coloredLines
    .map((item) => ({ ...item, latest: latestValue(item) }))
    .filter((item) => item.latest < 0)
    .sort((a, b) => a.latest - b.latest)
    .slice(0, 3);
  $: highlightCodes = new Set([...positiveLeaders, ...negativeLeaders].map((item) => item.code));
  $: if (canvas) drawChart();

  onMount(() => {
    resizeObserver = new ResizeObserver(() => drawChart());
    if (wrapper) resizeObserver.observe(wrapper);
    drawChart();
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
  });

  function drawChart() {
    if (!canvas || !wrapper) return;
    const width = Math.max(320, wrapper.clientWidth);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${HEIGHT}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, HEIGHT);
    ctx.fillStyle = '#101418';
    ctx.fillRect(0, 0, width, HEIGHT);
    if (!coloredLines.length) {
      ctx.fillStyle = '#687989';
      ctx.font = '12px sans-serif';
      ctx.fillText('暂无分钟采集序列', PAD.left, 52);
      return;
    }

    const xMax = computeXMax(coloredLines);
    const [yMin, yMax] = computeYBounds(coloredLines);
    const plotWidth = width - PAD.left - PAD.right;
    const plotHeight = HEIGHT - PAD.top - PAD.bottom;
    const x = (ordinal: number) => PAD.left + (ordinal / xMax) * plotWidth;
    const y = (value: number) => PAD.top + ((yMax - value) / (yMax - yMin)) * plotHeight;

    drawAxes(ctx, width, xMax, yMin, yMax, x, y, plotWidth, plotHeight);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const line of coloredLines) {
      drawSeries(ctx, line, x, y, {
        color: line.color,
        alpha: coloredLines.length > 80 ? 0.34 : 0.48,
        width: coloredLines.length > 80 ? 0.75 : 0.95
      });
    }
    for (const line of coloredLines.filter((item) => highlightCodes.has(item.code))) {
      drawSeries(ctx, line, x, y, { color: line.color, alpha: 0.96, width: 1.8 });
    }

    if (hoverOrdinal !== null) {
      const hx = x(hoverOrdinal);
      ctx.save();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, PAD.top);
      ctx.lineTo(hx, HEIGHT - PAD.bottom);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawAxes(
    ctx: CanvasRenderingContext2D,
    width: number,
    xMax: number,
    yMin: number,
    yMax: number,
    x: (ordinal: number) => number,
    y: (value: number) => number,
    plotWidth: number,
    plotHeight: number
  ) {
    ctx.save();
    ctx.font = '10px sans-serif';
    ctx.textBaseline = 'middle';
    for (let index = 0; index <= 4; index += 1) {
      const value = yMin + ((yMax - yMin) * index) / 4;
      const yy = y(value);
      ctx.strokeStyle = Math.abs(value) < (yMax - yMin) * 0.001 ? 'rgba(226, 232, 240, 0.28)' : 'rgba(148, 163, 184, 0.09)';
      ctx.beginPath();
      ctx.moveTo(PAD.left, yy);
      ctx.lineTo(width - PAD.right, yy);
      ctx.stroke();
      ctx.fillStyle = '#687989';
      ctx.textAlign = 'right';
      ctx.fillText(compactAxisAmount(value), PAD.left - 7, yy);
    }

    const ticks = [
      { minute: 0, label: '09:30' },
      { minute: 30, label: '10:00' },
      { minute: 60, label: '10:30' },
      { minute: 90, label: '11:00' },
      { minute: 123, label: '13:00' },
      { minute: 153, label: '13:30' },
      { minute: 183, label: '14:00' },
      { minute: 213, label: '14:30' },
      { minute: 243, label: '15:00' }
    ].filter((item) => item.minute <= xMax);
    if (!ticks.some((item) => item.minute === Math.round(xMax)) && xMax > 8) {
      ticks.push({ minute: Math.round(xMax), label: sessionOrdinalLabel(xMax) });
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tick of ticks) {
      const xx = x(tick.minute);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.beginPath();
      ctx.moveTo(xx, PAD.top);
      ctx.lineTo(xx, PAD.top + plotHeight);
      ctx.stroke();
      ctx.fillStyle = '#687989';
      ctx.fillText(tick.label, xx, PAD.top + plotHeight + 9);
    }

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.strokeRect(PAD.left, PAD.top, plotWidth, plotHeight);
    ctx.restore();
  }

  function drawSeries(
    ctx: CanvasRenderingContext2D,
    line: SectorFlowSeriesLine & { color: string },
    x: (ordinal: number) => number,
    y: (value: number) => number,
    style: { color: string; alpha: number; width: number }
  ) {
    ctx.save();
    ctx.globalAlpha = style.alpha;
    ctx.strokeStyle = style.color;
    ctx.lineWidth = style.width;
    ctx.beginPath();
    let started = false;
    let previousTime = 0;
    for (const point of line.points) {
      const ordinal = sessionMinuteOrdinal(point.time_ms);
      const xx = x(ordinal);
      const yy = y(point.net_inflow);
      if (!started || crossesLunchBreak(previousTime, point.time_ms)) {
        ctx.moveTo(xx, yy);
        started = true;
      } else {
        ctx.lineTo(xx, yy);
      }
      previousTime = point.time_ms;
    }
    ctx.stroke();
    ctx.restore();
  }

  function handleMouseMove(event: MouseEvent) {
    if (!canvas || !coloredLines.length) return;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const plotWidth = width - PAD.left - PAD.right;
    const xMax = computeXMax(coloredLines);
    const raw = ((event.clientX - rect.left - PAD.left) / plotWidth) * xMax;
    const ordinal = Math.max(0, Math.min(xMax, raw));
    hoverOrdinal = ordinal;
    tooltipX = Math.min(width - 190, Math.max(8, event.clientX - rect.left + 12));
    tooltipY = Math.max(8, event.clientY - rect.top - 12);
    hoverLabel = sessionOrdinalLabel(ordinal);
    const target = Math.round(ordinal);
    hoverItems = coloredLines
      .map((line) => {
        let best: { distance: number; value: number } | null = null;
        for (const point of line.points) {
          const distance = Math.abs(sessionMinuteOrdinal(point.time_ms) - target);
          if (!best || distance < best.distance) best = { distance, value: point.net_inflow };
        }
        return best && best.distance <= 1 ? { name: line.name, value: best.value, color: line.color } : null;
      })
      .filter((item): item is HoverItem => Boolean(item))
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
      .slice(0, 7);
    drawChart();
  }

  function clearHover() {
    hoverOrdinal = null;
    hoverItems = [];
    drawChart();
  }

  function computeXMax(items: Array<SectorFlowSeriesLine & { color: string }>): number {
    const max = Math.max(0, ...items.flatMap((line) => line.points.map((point) => sessionMinuteOrdinal(point.time_ms))));
    return Math.max(30, Math.ceil(max));
  }

  function computeYBounds(items: Array<SectorFlowSeriesLine & { color: string }>): [number, number] {
    const values = items.flatMap((line) => line.points.map((point) => point.net_inflow));
    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);
    const span = max - min;
    const padding = span > 0 ? span * 0.09 : Math.max(Math.abs(max), Math.abs(min), 1) * 0.1;
    min -= padding;
    max += padding;
    return [min, max];
  }

  function latestValue(line: SectorFlowSeriesLine): number {
    return line.points.at(-1)?.net_inflow ?? 0;
  }

  function colorFor(code: string, index: number): string {
    let hash = 0;
    for (const char of code) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    const hue = (hash * 47 + index * 29) % 360;
    return `hsl(${hue}, 78%, 62%)`;
  }

  function sessionMinuteOrdinal(timeMs: number): number {
    const minute = chinaClockMinutes(timeMs);
    if (minute <= 570) return 0;
    if (minute <= 690) return minute - 570;
    if (minute < 780) return 121;
    return Math.min(243, 123 + minute - 780);
  }

  function clockMinutes(timeMs: number): number {
    return chinaClockMinutes(timeMs);
  }

  function chinaClockMinutes(timeMs: number): number {
    const shifted = new Date(timeMs + 8 * 3600 * 1000);
    return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  }

  function crossesLunchBreak(previousTime: number, currentTime: number): boolean {
    if (!previousTime) return false;
    return clockMinutes(previousTime) <= 690 && clockMinutes(currentTime) >= 780;
  }

  function sessionOrdinalLabel(ordinal: number): string {
    const rounded = Math.max(0, Math.round(ordinal));
    const minuteOfDay = rounded <= 120 ? 570 + rounded : 780 + Math.max(0, rounded - 123);
    const hour = Math.floor(minuteOfDay / 60);
    const minute = minuteOfDay % 60;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }

  function compactAxisAmount(value: number): string {
    const abs = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(0)}亿`;
    if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(0)}万`;
    return `${sign}${abs.toFixed(0)}`;
  }

  function signedAmount(value: number): string {
    const formatted = formatAmount(Math.abs(value));
    return `${value >= 0 ? '+' : '-'}${formatted}`;
  }
</script>

<div class="sector-flow-lines">
  <div class="line-chart-wrap" bind:this={wrapper}>
    <canvas
      bind:this={canvas}
      on:mousemove={handleMouseMove}
      on:mouseleave={clearHover}
      aria-label="全板块资金净额分钟折线图"
    ></canvas>
    {#if hoverItems.length}
      <div class="chart-tooltip" style={`left:${tooltipX}px;top:${tooltipY}px`}>
        <strong>{hoverLabel}</strong>
        {#each hoverItems as item}
          <div><i style={`background:${item.color}`}></i><span>{item.name}</span><b class:positive={item.value >= 0} class:negative={item.value < 0}>{signedAmount(item.value)}</b></div>
        {/each}
      </div>
    {/if}
  </div>

  {#if data}
    <div class="series-meta">
      <span>采集 {data.sample_count} 分钟</span>
      <span>板块 {data.sector_count} 个</span>
      <span>{formatTime(data.first_time_ms)} - {formatTime(data.last_time_ms)}</span>
    </div>
    <div class="leader-chips">
      {#each positiveLeaders as item}
        <span class="chip positive"><i style={`background:${item.color}`}></i>{item.name} {signedAmount(item.latest)}</span>
      {/each}
      {#each negativeLeaders as item}
        <span class="chip negative"><i style={`background:${item.color}`}></i>{item.name} {signedAmount(item.latest)}</span>
      {/each}
    </div>
  {/if}
</div>

<style>
  .sector-flow-lines {
    min-width: 0;
  }

  .line-chart-wrap {
    position: relative;
    width: 100%;
    overflow: hidden;
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 12px;
    background: #101418;
  }

  canvas {
    display: block;
    cursor: crosshair;
  }

  .chart-tooltip {
    position: absolute;
    z-index: 4;
    min-width: 170px;
    padding: 8px 9px;
    border: 1px solid rgba(125, 211, 252, 0.22);
    border-radius: 9px;
    background: rgba(5, 10, 16, 0.92);
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
    pointer-events: none;
  }

  .chart-tooltip strong {
    display: block;
    margin-bottom: 5px;
    color: #7dd3fc;
    font-size: 10px;
  }

  .chart-tooltip div {
    display: grid;
    grid-template-columns: 8px minmax(0, 1fr) auto;
    gap: 6px;
    align-items: center;
    min-height: 17px;
    color: #9fb0be;
    font-size: 10px;
  }

  .chart-tooltip i,
  .chip i {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }

  .chart-tooltip span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chart-tooltip b {
    font-weight: 650;
    font-variant-numeric: tabular-nums;
  }

  .series-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 7px;
    color: #687989;
    font-size: 10px;
  }

  .leader-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }

  .chip {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    padding: 4px 7px;
    border: 1px solid rgba(148, 163, 184, 0.11);
    border-radius: 999px;
    background: rgba(15, 23, 32, 0.55);
    font-size: 10px;
  }
</style>
