export function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

export function gauge(value: number, total: number, width = 10): string {
  const safeTotal = Math.max(1, total);
  const ratio = clamp(value / safeTotal);
  const filled = Math.round(ratio * width);
  return `${"▰".repeat(filled)}${"▱".repeat(Math.max(0, width - filled))}`;
}

export function bar(value: number, max = 1, width = 12): string {
  const ratio = max <= 0 ? 0 : clamp(value / max);
  const filled = ratio === 0 ? 0 : Math.max(1, Math.round(ratio * width));
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
}

const SPARK = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

export function sparkline(values: number[], width = 24): string {
  const slice = values.slice(-width);
  if (slice.length === 0) return "";
  const min = Math.min(...slice);
  const max = Math.max(...slice);
  const spread = max - min || 1;
  return slice
    .map((value) => SPARK[Math.min(SPARK.length - 1, Math.floor(((value - min) / spread) * SPARK.length))] ?? "▁")
    .join("");
}

export function percent(value: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((value / total) * 100)}%`;
}

export function age(from: Date, now = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}
