import { style } from "./style";

export type ReactorState = "idle" | "thinking" | "tool" | "waiting" | "error" | "offline";

const CORE_FRAMES = ["●", "◉", "○", "◉"] as const;

export const ARC_WORDMARK = "O P E N A R C";
export const ARC_TAGLINE = "local-first intelligence";

function coreFor(state: ReactorState, frame: number): string {
  if (state === "error") return "×";
  if (state === "offline") return "·";
  if (state === "tool") return "◆";
  if (state === "waiting") return "◌";
  return CORE_FRAMES[Math.abs(frame) % CORE_FRAMES.length] ?? "●";
}

/** Three-line reactor used in the TUI header. */
export function reactorLines(state: ReactorState, frame = 0): string[] {
  const core = coreFor(state, frame);
  return [
    "   ╭─────────╮",
    `  ╱   ◉ ${core} ◉   ╲`,
    "  ╰─────────╯",
  ];
}

/** Larger mark for `openarc logo` and first-run screens. */
export function reactorArt(state: ReactorState = "idle", frame = 0): string[] {
  const core = coreFor(state, frame);
  return [
    "      ╭─────────────╮",
    "   ╭──┤   ◉  ◉  ◉   ├──╮",
    `  ╱   ╰───── ${core} ─────╯   ╲`,
    " │   ◉               ◉   │",
    "  ╲                     ╱",
    "   ╰───────────────────╯",
  ];
}

export function reactorGlyph(state: ReactorState): string {
  if (state === "error") return "×";
  if (state === "offline") return "·";
  if (state === "tool") return "◆";
  if (state === "waiting") return "◌";
  if (state === "thinking") return "◉";
  return "●";
}

export function reactorStateLabel(state: ReactorState): string {
  switch (state) {
    case "thinking":
      return "thinking";
    case "tool":
      return "working";
    case "waiting":
      return "waiting";
    case "error":
      return "error";
    case "offline":
      return "offline";
    default:
      return "ready";
  }
}

export function printLogo(): void {
  const lines = reactorArt("idle", 1);
  console.log(
    [
      "",
      ...lines.map((line) => style.cyan(line)),
      "",
      `  ${style.bold(ARC_WORDMARK)}`,
      `  ${style.dim(ARC_TAGLINE)}`,
      "",
    ].join("\n"),
  );
}
