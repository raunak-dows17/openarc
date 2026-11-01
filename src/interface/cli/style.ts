const enabled = process.env["NO_COLOR"] === undefined && process.stdout.isTTY !== false;

function wrap(open: string, close: string) {
  return (text: string): string => (enabled ? `${open}${text}${close}` : text);
}

export const style = {
  bold: wrap("\u001b[1m", "\u001b[22m"),
  dim: wrap("\u001b[2m", "\u001b[22m"),
  red: wrap("\u001b[31m", "\u001b[39m"),
  green: wrap("\u001b[32m", "\u001b[39m"),
  yellow: wrap("\u001b[33m", "\u001b[39m"),
  cyan: wrap("\u001b[36m", "\u001b[39m"),
  magenta: wrap("\u001b[35m", "\u001b[39m"),
};

export function row(label: string, value: string): string {
  return `${style.dim(label.padEnd(16))}${value}`;
}

export function heading(text: string): string {
  return `\n${style.bold(text)}\n${style.dim("─".repeat(Math.min(60, text.length + 8)))}`;
}

export function bytes(value: number): string {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(0)} MB`;
  return `${(value / 1024).toFixed(0)} KB`;
}
