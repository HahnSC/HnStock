<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { formatAmount, formatTime } from '../format';
  import type { SectorFlowSeriesLine, SectorFlowSeriesResponse } from '../types';

  export let data: SectorFlowSeriesResponse | null = null;

  const PAD = { left: 56, right: 10, top: 16, bottom: 32 };
  const END_LABEL_GAP = 18;

  interface HoverItem {
    name: string;
    value: number;
    color: string;
  }

  interface YScaleInfo {
    min: number;
    max: number;
    rawMin: number;
    rawMax: number;
    threshold: number;
  }

  type LeaderLine = SectorFlowSeriesLine & { color: string; latest: number };

  interface EndLabelItem {
    code: string;
    name: string;
    color: string;
    latest: number;
    y: number;
  }

  let wrapper: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let resizeObserver: ResizeObserver | undefined;
  let chartSize = 640;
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
  $: leaderLines = [...positiveLeaders, ...negativeLeaders];
  $: highlightCodes = new Set(leaderLines.map((item) => item.code));
  $: scaleInfo = computeYBounds(coloredLines);
  $: endLabels = layoutEndLabels(leaderLines, scaleInfo, chartSize);
  $: if (canvas) drawChart();

  onMount(() => {
    resizeObserver = new ResizeObserver(syncCanvasSize);
    if (wrapper) resizeObserver.observe(wrapper);
    syncCanvasSize();
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
  });

  function syncCanvasSize() {
    if (!wrapper) return;
    const nextSize = Math.max(320, Math.round(wrapper.clientWidth || 640));
    if (nextSize !== chartSize) chartSize = nextSize;
    drawChart();
  }

  function drawChart() {
    if (!canvas || !wrapper) return;
    const size = chartSize;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#101418';
    ctx.fillRect(0, 0, size, size);
    if (!coloredLines.length) {
      ctx.fillStyle = '#687989';
      ctx.font = '12px sans-serif';
      ctx.fillText('暂无分钟采集序列', PAD.left, 52);
      return;
    }

    const xMax = computeXMax(coloredLines);
    const yMin = scaleInfo.min;
    const yMax = scaleInfo.max;
    const plotWidth = size - PAD.left - PAD.right;
    const plotHeight = size - PAD.top - PAD.bottom;
    const x = (ordinal: number) => PAD.left + (ordinal / xMax) * plotWidth;
    const scaleSpan = Math.max(1e-9, yMax - yMin);
    const y = (value: number) => PAD.top + ((yMax - compressValue(value, scaleInfo.threshold)) / scaleSpan) * plotHeight;

    drawAxes(ctx, size, xMax, scaleInfo.rawMin, scaleInfo.rawMax, scaleInfo.threshold, x, y, plotWidth, plotHeight);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotWidth, plotHeight);
    ctx.clip();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const line of coloredLines) {
      drawSeries(ctx, line, x, y, {
        color: line.color,
        alpha: coloredLines.length > 80 ? 0.32 : 0.48,
        width: coloredLines.length > 80 ? 0.72 : 0.95
      });
    }
    for (const line of coloredLines.filter((item) => highlightCodes.has(item.code))) {
      drawSeries(ctx, line, x, y, { color: line.color, alpha: 0.97, width: 1.9 });
    }
    ctx.restore();

    drawEndpointMarkers(ctx, leaderLines, x, y, plotWidth, plotHeight);

    if (hoverOrdinal !== null) {
      const hx = x(hoverOrdinal);
      ctx.save();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, PAD.top);
      ctx.lineTo(hx, size - PAD.bottom);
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
    threshold: number,
    x: (ordinal: number) => number,
    y: (value: number) => number,
    plotWidth: number,
    plotHeight: number
  ) {
    ctx.save();
    ctx.font = '10px sans-serif';
    ctx.textBaseline = 'middle';
    for (const value of scaleTicks(yMin, yMax, threshold)) {
      const yy = y(value);
      ctx.strokeStyle = value === 0 ? 'rgba(226, 232, 240, 0.26)' : 'rgba(148, 163, 184, 0.09)';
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

  function drawEndpointMarkers(
    ctx: CanvasRenderingContext2D,
    items: LeaderLine[],
    x: (ordinal: number) => number,
    y: (value: number) => number,
    plotWidth: number,
    plotHeight: number
  ) {
    const plotRight = PAD.left + plotWidth;
    const plotBottom = PAD.top + plotHeight;
    for (const line of items) {
      const point = line.points.at(-1);
      if (!point) continue;
      const ex = Math.min(x(sessionMinuteOrdinal(point.time_ms)), plotRight - 2);
      const rawY = y(line.latest);
      const ey = Math.max(PAD.top + 2, Math.min(plotBottom - 2, rawY));
      ctx.save();
      ctx.fillStyle = line.color;
      ctx.strokeStyle = 'rgba(5, 10, 16, 0.86)';
      ctx.lineWidth = 1;
      if (rawY < PAD.top || rawY > plotBottom) {
        ctx.beginPath();
        if (rawY < PAD.top) {
          ctx.moveTo(ex, PAD.top + 1);
          ctx.lineTo(ex - 4, PAD.top + 8);
          ctx.lineTo(ex + 4, PAD.top + 8);
        } else {
          ctx.moveTo(ex, plotBottom - 1);
          ctx.lineTo(ex - 4, plotBottom - 8);
          ctx.lineTo(ex + 4, plotBottom - 8);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(ex, ey, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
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

  function computeYBounds(items: Array<SectorFlowSeriesLine & { color: string }>): YScaleInfo {
    const values: number[] = [];
    const absolutePeaks: number[] = [];
    for (const line of items) {
      let absolutePeak = 0;
      for (const point of line.points) {
        values.push(point.net_inflow);
        absolutePeak = Math.max(absolutePeak, Math.abs(point.net_inflow));
      }
      absolutePeaks.push(absolutePeak);
    }

    let rawMin = Math.min(0, ...values);
    let rawMax = Math.max(0, ...values);
    if (!values.length) {
      rawMin = -1;
      rawMax = 1;
    }
    const rawSpan = rawMax - rawMin || Math.max(Math.abs(rawMin), Math.abs(rawMax), 1);
    rawMin -= rawSpan * 0.04;
    rawMax += rawSpan * 0.04;

    const sortedPeaks = absolutePeaks.filter((value) => value > 0).sort((a, b) => a - b);
    const threshold = Math.max(quantile(sortedPeaks, 0.75), rawSpan * 0.02, 1);
    return {
      min: compressValue(rawMin, threshold),
      max: compressValue(rawMax, threshold),
      rawMin,
      rawMax,
      threshold
    };
  }

  function compressValue(value: number, threshold: number): number {
    const absolute = Math.abs(value);
    if (absolute <= threshold) return value;
    return Math.sign(value) * threshold * (1 + Math.log(absolute / threshold));
  }

  function scaleTicks(yMin: number, yMax: number, threshold: number): number[] {
    const ticks = new Set<number>([0]);
    for (const value of niceMagnitudes(Math.abs(yMin), threshold)) ticks.add(-value);
    for (const value of niceMagnitudes(yMax, threshold)) ticks.add(value);
    return [...ticks].sort((a, b) => a - b);
  }

  function niceMagnitudes(maxValue: number, threshold: number): number[] {
    if (maxValue <= 0) return [];
    const minimum = Math.max(1, threshold * 0.5);
    const startExponent = Math.floor(Math.log10(minimum));
    const endExponent = Math.ceil(Math.log10(maxValue));
    const values: number[] = [];
    for (let exponent = startExponent; exponent <= endExponent; exponent += 1) {
      for (const base of [1, 2, 5]) {
        const value = base * 10 ** exponent;
        if (value >= minimum && value <= maxValue) values.push(value);
      }
    }
    if (!values.length) values.push(maxValue);
    return [...new Set(values)].sort((a, b) => a - b);
  }

  function quantile(sortedValues: number[], ratio: number): number {
    if (!sortedValues.length) return 0;
    const index = (sortedValues.length - 1) * ratio;
    const lower = Math.floor(index);
    const upper = Math.min(sortedValues.length - 1, lower + 1);
    const fraction = index - lower;
    return sortedValues[lower]! * (1 - fraction) + sortedValues[upper]! * fraction;
  }

  function layoutEndLabels(items: LeaderLine[], scale: YScaleInfo, size: number): EndLabelItem[] {
    if (!items.length) return [];
    const plotHeight = size - PAD.top - PAD.bottom;
    const scaleSpan = Math.max(1e-9, scale.max - scale.min);
    const minCenter = PAD.top + 8;
    const maxCenter = size - PAD.bottom - 8;
    const sorted = items
      .map((item) => {
        const scaledValue = compressValue(item.latest, scale.threshold);
        const rawY = PAD.top + ((scale.max - scaledValue) / scaleSpan) * plotHeight;
        return {
          code: item.code,
          name: item.name,
          color: item.color,
          latest: item.latest,
          rawY: Math.max(minCenter, Math.min(maxCenter, rawY))
        };
      })
      .sort((a, b) => a.rawY - b.rawY);

    const positions = sorted.map((item) => item.rawY);
    for (let index = 1; index < positions.length; index += 1) {
      positions[index] = Math.max(positions[index]!, positions[index - 1]! + END_LABEL_GAP);
    }
    const overflow = positions[positions.length - 1]! - maxCenter;
    if (overflow > 0) {
      for (let index = 0; index < positions.length; index += 1) positions[index] = positions[index]! - overflow;
      for (let index = positions.length - 2; index >= 0; index -= 1) {
        positions[index] = Math.min(positions[index]!, positions[index + 1]! - END_LABEL_GAP);
      }
      const underflow = minCenter - positions[0]!;
      if (underflow > 0) {
        for (let index = 0; index < positions.length; index += 1) positions[index] = positions[index]! + underflow;
      }
    }

    return sorted.map((item, index) => ({
      code: item.code,
      name: item.name,
      color: item.color,
      latest: item.latest,
      y: positions[index]!
    }));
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
  <div class="flow-chart-layout">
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

    <div class="end-label-rail" style={`height:${chartSize + 2}px`}>
      {#each endLabels as item (item.code)}
        <div
          class="end-label"
          style={`top:${item.y + 1}px;--line-color:${item.color}`}
          title={`${item.name} 最新净额 ${signedAmount(item.latest)}；纵轴中心区为线性，极端值按对数压缩`}
        >
          <i></i><span>{item.name}</span><b class:positive={item.latest >= 0} class:negative={item.latest < 0}>{signedAmount(item.latest)}</b>
        </div>
      {/each}
    </div>
  </div>

  {#if data}
    <div class="series-meta">
      <span>采集 {data.sample_count} 分钟</span>
      <span>板块 {data.sector_count} 个</span>
      <span>{formatTime(data.first_time_ms)} - {formatTime(data.last_time_ms)}</span>
      <span>右端为净流入 / 净流出前三</span>
      <span>纵轴中心线性，极端值对数压缩</span>
    </div>
  {/if}
</div>

<style>
  .sector-flow-lines {
    min-width: 0;
  }

  .flow-chart-layout {
    display: grid;
    grid-template-columns: minmax(0, 640px) 142px;
    gap: 8px;
    justify-content: center;
    align-items: start;
    width: min(100%, 800px);
    margin: 0 auto;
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

  .end-label-rail {
    position: relative;
    width: 142px;
  }

  .end-label {
    position: absolute;
    left: 0;
    display: grid;
    grid-template-columns: 7px minmax(0, 1fr) auto;
    gap: 4px;
    align-items: center;
    width: 100%;
    padding-left: 10px;
    transform: translateY(-50%);
    color: #9fb0be;
    font-size: 10px;
    white-space: nowrap;
  }

  .end-label::before {
    position: absolute;
    top: 50%;
    left: 0;
    width: 8px;
    border-top: 1px solid var(--line-color);
    opacity: 0.72;
    content: '';
  }

  .end-label i,
  .chart-tooltip i {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }

  .end-label i {
    background: var(--line-color);
  }

  .end-label span {
    overflow: hidden;
    color: #c8d5df;
    text-overflow: ellipsis;
  }

  .end-label b {
    font-weight: 650;
    font-variant-numeric: tabular-nums;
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
    width: min(100%, 800px);
    margin: 7px auto 0;
    color: #687989;
    font-size: 10px;
  }
</style>
