export function formatAmount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(2)}万`;
  return `${sign}${abs.toFixed(0)}`;
}

export function formatPercent(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return `${value.toFixed(digits)}%`;
}

export function formatPrice(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  return value.toFixed(digits);
}

export function formatTime(ms: number | null | undefined): string {
  if (!ms) return '--';
  return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
}

export function signedClass(value: number | null | undefined): string {
  if (value === null || value === undefined || value === 0) return 'neutral';
  return value > 0 ? 'positive' : 'negative';
}

export function formatDateNumber(value: number | null | undefined): string {
  if (!value) return '--';
  const text = String(Math.trunc(value)).padStart(8, '0');
  if (text.length < 8) return String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

export function formatFactorValue(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  if (unit === '%') return `${value.toFixed(2)}%`;
  if (unit === 'x') return `${value.toFixed(2)}x`;
  if (unit === 'score') return `${value.toFixed(2)}/1`;
  if (unit === 'corr') return value.toFixed(2);
  return value.toFixed(3);
}
