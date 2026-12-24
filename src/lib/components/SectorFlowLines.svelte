<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { formatAmount, formatTime } from '../format';
  import type { SectorFlowSeriesLine, SectorFlowSeriesResponse } from '../types';

  export let data: SectorFlowSeriesResponse | null = null;
  export let compact = false;

  const PAD = { left: 48, right: 142, top: 14, bottom: 26 };
  const LABEL_GAP = 17;
  const PILL_HEIGHT = 14.5;
  const PILL_WIDTH = 128;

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

  type StyledLine = SectorFlowSeriesLine & { color: string; latest: number; rank: number };

  let root: HTMLDivElement;
  let wrapper: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let resizeObserver: ResizeObserver | undefined;
  let chartWidth = 640;
  let chartHeight = 460;
  let hoverItems: HoverItem[] = [];
  let hoverLabel = '';
  let tooltipX = 0;
  let tooltipY = 0;
  let hoverOrdinal: number | null = null;

  $: lines = (data?.sectors ?? []).filter((item) => item.points.length);
  $: rankedLines = buildRankedLines(lines);
  $: scaleInfo = computeYBounds(rankedLines);
  $: if (canvas) drawChart();

  onMount(() => {
    resizeObserver = new ResizeObserver(syncCanvasSize);
    if (wrapper) resizeObserver.observe(wrapper);
    if (root) resizeObserver.observe(root);
    syncCanvasSize();
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
  });

  function syncCanvasSize() {
    if (!wrapper) return;
    const nextW = Math.max(360, Math.round(wrapper.clientWidth || 640));
    let nextH = compact ? Math.round((root?.clientHeight || 460) - (data ? 26 : 4)) : Math.min(640, Math.max(420, Math.round(nextW * 0.78)));
    nextH = Math.max(240, nextH);
    if (nextW !== chartWidth || nextH !== chartHeight) {
      chartWidth = nextW;
      chartHeight = nextH;
    }
    drawChart();
  }

  function buildRankedLines(items: SectorFlowSeriesLine[]): StyledLine[] {
    const withLatest = items.map((item) => ({ ...item, latest: latestValue(item) }));
    const positives = withLatest.filter((i) => i.latest >= 0).sort((a, b) => b.latest - a.latest);
    const negatives = withLatest.filter((i) => i.latest < 0).sort((a, b) => a.latest - b.latest);

    const posColors = ['#f87171', '#fb7185', '#fb923c', '#f59e0b', '#facc15', '#ea580c', '#e11d48'];
    const negColors = ['#34d399', '#2dd4bf', '#10b981', '#22c55e', '#38bdf8', '#14b8a6', '#4ade80'];

    const result: StyledLine[] = [];
    positives.forEach((item, idx) => {
      result.push({
        ...item,
        rank: idx,
        color: idx < posColors.length ? posColors[idx]! : '#dc2626'
      });
    });
    negatives.forEach((item, idx) => {
      result.push({
        ...item,
        rank: idx,
        color: idx < negColors.length ? negColors[idx]! : '#16a34a'
      });
    });
    return result;
  }

  function pickLabelLines(items: StyledLine[], plotHeight: number): StyledLine[] {
    const maxCount = Math.max(6, Math.floor((plotHeight - 10) / LABEL_GAP));
    if (items.length <= maxCount) {
      return [...items].sort((a, b) => b.latest - a.latest);
    }
    const positives = items.filter((i) => i.latest >= 0).sort((a, b) => b.latest - a.latest);
    const negatives = items.filter((i) => i.latest < 0).sort((a, b) => a.latest - b.latest);

    const half = Math.floor(maxCount / 2);
    let takePos = Math.min(positives.length, Math.max(3, Math.round((positives.length / items.length) * maxCount)));
    let takeNeg = Math.min(negatives.length, maxCount - takePos);
    if (takePos + takeNeg < maxCount) {
      if (takePos < positives.length) takePos = Math.min(positives.length, maxCount - takeNeg);
      else if (takeNeg < negatives.length) takeNeg = Math.min(negatives.length, maxCount - takePos);
    }
    // Keep at least a balanced view if one side dominates
    if (positives.length >= 3 && takePos < Math.min(3, half)) {
      takePos = Math.min(positives.length, 3);
      takeNeg = Math.min(negatives.length, maxCount - takePos);
    }
    if (negatives.length >= 3 && takeNeg < Math.min(3, half)) {
      takeNeg = Math.min(negatives.length, 3);
      takePos = Math.min(positives.length, maxCount - takeNeg);
    }

    return [...positives.slice(0, takePos), ...negatives.slice(0, takeNeg)].sort((a, b) => b.latest - a.latest);
  }

  function drawChart() {
    if (!canvas || !wrapper) return;
    const width = chartWidth;
    const height = chartHeight;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#0f141a';
    ctx.fillRect(0, 0, width, height);

    const plotWidth = Math.max(120, width - PAD.left - PAD.right);
    const plotHeight = Math.max(100, height - PAD.top - PAD.bottom);
    const plotRight = PAD.left + plotWidth;
    const plotBottom = PAD.top + plotHeight;

    if (!rankedLines.length) {
      ctx.fillStyle = '#687989';
      ctx.font = '12px sans-serif';
      ctx.fillText('暂无分钟采集序列', PAD.left + 8, PAD.top + 36);
      return;
    }

    const xMax = computeXMax(rankedLines);
    const yMin = scaleInfo.min;
    const yMax = scaleInfo.max;
    const scaleSpan = Math.max(1e-9, yMax - yMin);
    const x = (ordinal: number) => PAD.left + (ordinal / xMax) * plotWidth;
    const y = (value: number) => PAD.top + ((yMax - compressValue(value, scaleInfo.threshold)) / scaleSpan) * plotHeight;
    const zeroY = Math.max(PAD.top, Math.min(plotBottom, y(0)));

    // Red/green shaded plot background split at zero line
    if (zeroY > PAD.top) {
      const topGrad = ctx.createLinearGradient(0, PAD.top, 0, zeroY);
      topGrad.addColorStop(0, 'rgba(239, 68, 68, 0.14)');
      topGrad.addColorStop(1, 'rgba(239, 68, 68, 0.025)');
      ctx.fillStyle = topGrad;
      ctx.fillRect(PAD.left, PAD.top, plotWidth, zeroY - PAD.top);
    }
    if (plotBottom > zeroY) {
      const botGrad = ctx.createLinearGradient(0, zeroY, 0, plotBottom);
      botGrad.addColorStop(0, 'rgba(16, 185, 129, 0.025)');
      botGrad.addColorStop(1, 'rgba(16, 185, 129, 0.14)');
      ctx.fillStyle = botGrad;
      ctx.fillRect(PAD.left, zeroY, plotWidth, plotBottom - zeroY);
    }

    drawAxes(ctx, xMax, scaleInfo.rawMin, scaleInfo.rawMax, scaleInfo.threshold, x, y, plotWidth, plotHeight, plotRight, plotBottom);

    // Choose highlighted lines for leader lines & pill badges
    const labeledLines = pickLabelLines(rankedLines, plotHeight);
    const labelSet = new Set(labeledLines.map((i) => i.code));

    // Draw background lines first
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotWidth, plotHeight);
    ctx.clip();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const line of rankedLines) {
      if (labelSet.has(line.code)) continue;
      drawSeries(ctx, line, x, y, {
        color: line.latest >= 0 ? '#ef4444' : '#10b981',
        alpha: 0.22,
        width: 0.85
      });
    }
    // Draw labeled lines on top, stronger stroke for leaders
    for (const line of labeledLines) {
      const isTop = line.rank < 3;
      drawSeries(ctx, line, x, y, {
        color: line.color,
        alpha: isTop ? 0.96 : 0.78,
        width: isTop ? 2.1 : 1.25
      });
    }
    ctx.restore();

    // Draw endpoint dots, angled leader lines, and right-side pill badges
    drawLeaderBadges(ctx, labeledLines, x, y, plotRight, plotBottom);

    // Top-left time badge inside plot area
    if (data?.last_time_ms) {
      const timeText = `时间: ${formatTime(data.last_time_ms).slice(0, 5)}`;
      ctx.save();
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(timeText).width;
      const bx = PAD.left + 8;
      const by = PAD.top + 6;
      drawRoundedRect(ctx, bx, by, tw + 12, 18, 5);
      ctx.fillStyle = 'rgba(15, 23, 32, 0.88)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.26)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(timeText, bx + 6, by + 9.5);
      ctx.restore();
    }

    // Hover vertical guide line
    if (hoverOrdinal !== null) {
      const hx = x(hoverOrdinal);
      if (hx >= PAD.left && hx <= plotRight) {
        ctx.save();
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.52)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hx, PAD.top);
        ctx.lineTo(hx, plotBottom);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawAxes(
    ctx: CanvasRenderingContext2D,
    xMax: number,
    yMin: number,
    yMax: number,
    threshold: number,
    x: (ordinal: number) => number,
    y: (value: number) => number,
    plotWidth: number,
    plotHeight: number,
    plotRight: number,
    plotBottom: number
  ) {
    ctx.save();
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    for (const value of scaleTicks(yMin, yMax, threshold)) {
      const yy = y(value);
      if (yy < PAD.top - 2 || yy > plotBottom + 2) continue;
      ctx.beginPath();
      if (value === 0) {
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.36)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
      } else {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
      }
      ctx.moveTo(PAD.left, yy);
      ctx.lineTo(plotRight, yy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = value === 0 ? '#cbd5e1' : '#7c8e9e';
      ctx.textAlign = 'right';
      ctx.fillText(compactAxisAmount(value), PAD.left - 6, yy);
    }

    // X-axis session ticks aligned with reference image
    const baseTicks = [
      { minute: 0, label: '09:30' },
      { minute: 60, label: '10:30' },
      { minute: 120, label: '11:30' },
      { minute: 183, label: '14:00' },
      { minute: 243, label: '15:00' }
    ];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tick of baseTicks) {
      if (tick.minute > xMax && tick.minute > 60) continue;
      const xx = x(tick.minute);
      if (xx > plotRight + 2) continue;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
      ctx.beginPath();
      ctx.moveTo(xx, PAD.top);
      ctx.lineTo(xx, plotBottom);
      ctx.stroke();
      ctx.fillStyle = '#7c8e9e';
      ctx.fillText(tick.label, xx, plotBottom + 7);
    }

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD.left, PAD.top, plotWidth, plotHeight);
    ctx.restore();
  }

  function drawSeries(
    ctx: CanvasRenderingContext2D,
    line: StyledLine,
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

  function drawLeaderBadges(
    ctx: CanvasRenderingContext2D,
    items: StyledLine[],
    x: (ordinal: number) => number,
    y: (value: number) => number,
    plotRight: number,
    plotBottom: number
  ) {
    if (!items.length) return;
    const count = items.length;
    const topY = PAD.top + PILL_HEIGHT / 2 + 2;
    const bottomY = plotBottom - PILL_HEIGHT / 2 - 2;
    const availH = Math.max(PILL_HEIGHT, bottomY - topY);
    const step = count > 1 ? Math.min(LABEL_GAP + 3, availH / (count - 1)) : 0;
    const startY = topY + Math.max(0, (availH - step * (count - 1)) / 2);
    const pillX = plotRight + 8;

    for (let i = 0; i < count; i += 1) {
      const line = items[i]!;
      const lastPt = line.points.at(-1);
      if (!lastPt) continue;
      const ex = Math.min(x(sessionMinuteOrdinal(lastPt.time_ms)), plotRight - 1);
      const ey = Math.max(PAD.top + 2, Math.min(plotBottom - 2, y(line.latest)));
      const labelY = count > 1 ? startY + i * step : (topY + bottomY) / 2;

      // Angled leader line from endpoint dot to pill left edge
      ctx.save();
      ctx.strokeStyle = line.color;
      ctx.globalAlpha = line.rank < 3 ? 0.65 : 0.34;
      ctx.lineWidth = line.rank < 3 ? 1 : 0.75;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(pillX, labelY);
      ctx.stroke();
      ctx.restore();

      // Endpoint dot
      ctx.save();
      ctx.fillStyle = line.color;
      ctx.strokeStyle = '#0f141a';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(ex, ey, line.rank < 3 ? 3 : 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Pill badge
      const yiValue = line.latest / 1e8;
      const valStr = `${yiValue >= 0 ? '+' : ''}${yiValue.toFixed(2)}`;
      const maxNameLen = 5;
      const shortName = line.name.length > maxNameLen ? line.name.slice(0, maxNameLen) : line.name;

      ctx.save();
      const py = labelY - PILL_HEIGHT / 2;
      drawRoundedRect(ctx, pillX, py, PILL_WIDTH, PILL_HEIGHT, 4);
      ctx.fillStyle = line.latest >= 0 ? 'rgba(69, 10, 10, 0.58)' : 'rgba(6, 78, 59, 0.52)';
      ctx.fill();
      ctx.strokeStyle = line.color;
      ctx.globalAlpha = line.rank < 3 ? 0.95 : 0.68;
      ctx.lineWidth = line.rank < 3 ? 1.15 : 0.85;
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.font = '600 9.5px "PingFang SC", -apple-system, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(shortName, pillX + 5, labelY + 0.5);

      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = line.latest >= 0 ? '#fca5a5' : '#6ee7b7';
      ctx.fillText(valStr, pillX + PILL_WIDTH - 5, labelY + 0.5);
      ctx.restore();
    }
  }

  function drawRoundedRect(ctx: CanvasRenderingContext2D, rx: number, ry: number, rw: number, rh: number, r: number) {
    ctx.beginPath();
    ctx.moveTo(rx + r, ry);
    ctx.lineTo(rx + rw - r, ry);
    ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + r);
    ctx.lineTo(rx + rw, ry + rh - r);
    ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - r, ry + rh);
    ctx.lineTo(rx + r, ry + rh);
    ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - r);
    ctx.lineTo(rx, ry + r);
    ctx.quadraticCurveTo(rx, ry, rx + r, ry);
    ctx.closePath();
  }

  function handleMouseMove(event: MouseEvent) {
    if (!canvas || !rankedLines.length) return;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const plotWidth = Math.max(120, width - PAD.left - PAD.right);
    const xMax = computeXMax(rankedLines);
    const raw = ((event.clientX - rect.left - PAD.left) / plotWidth) * xMax;
    const ordinal = Math.max(0, Math.min(xMax, raw));
    hoverOrdinal = ordinal;
    tooltipX = Math.min(width - 190, Math.max(8, event.clientX - rect.left + 12));
    tooltipY = Math.max(8, event.clientY - rect.top - 12);
    hoverLabel = sessionOrdinalLabel(ordinal);
    const target = Math.round(ordinal);
    hoverItems = rankedLines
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

  function computeXMax(items: StyledLine[]): number {
    const max = Math.max(0, ...items.flatMap((line) => line.points.map((point) => sessionMinuteOrdinal(point.time_ms))));
    // Keep x-axis spanning full trading day or slightly past current point so angled leader lines sit cleanly
    return Math.max(243, Math.ceil(max));
  }

  function computeYBounds(items: StyledLine[]): YScaleInfo {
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

  function latestValue(line: SectorFlowSeriesLine): number {
    return line.points.at(-1)?.net_inflow ?? 0;
  }

  function sessionMinuteOrdinal(timeMs: number): number {
    const minutes = clockMinutes(timeMs);
    if (minutes <= 690) return Math.max(0, minutes - 570);
    if (minutes >= 780) return 123 + Math.min(120, minutes - 780);
    return 120;
  }

  function clockMinutes(timeMs: number): number {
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

<div class="sector-flow-lines" class:compact bind:this={root}>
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
      <span>单位：亿元</span>
      <span>极端值对数压缩</span>
    </div>
  {/if}
</div>

<style>
  .sector-flow-lines {
    min-width: 0;
  }

  .sector-flow-lines.compact {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    height: 100%;
  }

  .line-chart-wrap {
    position: relative;
    flex: 1 1 0;
    min-height: 0;
    width: 100%;
    overflow: hidden;
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 12px;
    background: #0f141a;
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: crosshair;
  }

  .chart-tooltip {
    position: absolute;
    z-index: 4;
    min-width: 170px;
    padding: 8px 9px;
    border: 1px solid rgba(125, 211, 252, 0.22);
    border-radius: 9px;
    background: rgba(5, 10, 16, 0.94);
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
    flex: 0 0 auto;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin: 5px 0 0;
    color: #687989;
    font-size: 10px;
    justify-content: center;
  }
</style>
