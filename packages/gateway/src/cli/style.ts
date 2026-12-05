const ESC = "\u001b[";

const wrap = (code: string) => (text: string) => `${ESC}${code}m${text}${ESC}0m`;

export const style = {
  bold: wrap("1"),
  dim: wrap("2"),
  red: wrap("31"),
  green: wrap("32"),
  yellow: wrap("33"),
  cyan: wrap("36"),
};

export function heading(text: string): string {
  return style.bold(text);
}

export function row(label: string, value: string, width = 22): string {
  return `  ${style.dim(label.padEnd(width))} ${value}`;
}

export function table(rows: string[][], header?: string[]): string {
  const all = header ? [header, ...rows] : rows;
  const widths = all[0]?.map((_, column) =>
    Math.max(...all.map((line) => (line[column] ?? "").length)),
  ) ?? [];
  const format = (line: string[]) =>
    line.map((cell, column) => (cell ?? "").padEnd(widths[column] ?? 0)).join("  ").trimEnd();
  const lines = header ? [style.dim(format(header)), ...rows.map(format)] : rows.map(format);
  return lines.map((line) => `  ${line}`).join("\n");
}

export function printError(message: string, hint?: string): void {
  console.error(style.red("error ") + message);
  if (hint) console.error(style.dim(`hint  ${hint}`));
}
