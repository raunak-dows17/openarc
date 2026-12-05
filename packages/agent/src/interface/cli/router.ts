export type ViewId =
  | "chat"
  | "sessions"
  | "memory"
  | "jobs"
  | "capabilities"
  | "studio"
  | "stats";

export interface ViewSpec {
  id: ViewId;
  label: string;
  glyph: string;
  hint: string;
}

export const VIEWS: ViewSpec[] = [
  { id: "chat", label: "Chat", glyph: "◆", hint: "conversation and evidence" },
  { id: "sessions", label: "Sessions", glyph: "▤", hint: "browse and resume" },
  { id: "memory", label: "Memory", glyph: "◈", hint: "recall and knowledge" },
  { id: "jobs", label: "Jobs", glyph: "◷", hint: "schedules and runs" },
  { id: "capabilities", label: "Skills", glyph: "◇", hint: "skills and authored tools" },
  { id: "studio", label: "Studio", glyph: "▣", hint: "creator profiles" },
  { id: "stats", label: "Stats", glyph: "▥", hint: "learning and telemetry" },
];

export type FocusTarget = "composer" | "content" | "sidebar";

export interface UiState {
  view: ViewId;
  focus: FocusTarget;
  sidebarIndex: number;
  toasts: Toast[];
}

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "success" | "warning" | "danger";
}

export type UiAction =
  | { type: "view"; view: ViewId }
  | { type: "focus"; focus: FocusTarget }
  | { type: "cycle-focus"; backwards?: boolean }
  | { type: "sidebar"; index: number }
  | { type: "sidebar-move"; delta: number }
  | { type: "toast"; toast: Toast }
  | { type: "dismiss-toast"; id: number };

export const FOCUS_ORDER: FocusTarget[] = ["composer", "content", "sidebar"];

export function initialUi(): UiState {
  return { view: "chat", focus: "composer", sidebarIndex: 0, toasts: [] };
}

export function uiReducer(state: UiState, action: UiAction): UiState {
  switch (action.type) {
    case "view":
      return {
        ...state,
        view: action.view,
        sidebarIndex: Math.max(0, VIEWS.findIndex((entry) => entry.id === action.view)),
      };
    case "focus":
      return { ...state, focus: action.focus };
    case "cycle-focus": {
      const index = FOCUS_ORDER.indexOf(state.focus);
      const delta = action.backwards ? -1 : 1;
      const next = FOCUS_ORDER[(index + delta + FOCUS_ORDER.length) % FOCUS_ORDER.length];
      return { ...state, focus: next ?? "composer" };
    }
    case "sidebar":
      return { ...state, sidebarIndex: Math.max(0, Math.min(VIEWS.length - 1, action.index)) };
    case "sidebar-move":
      return {
        ...state,
        sidebarIndex: Math.max(0, Math.min(VIEWS.length - 1, state.sidebarIndex + action.delta)),
      };
    case "toast":
      return { ...state, toasts: [...state.toasts, action.toast].slice(-3) };
    case "dismiss-toast":
      return { ...state, toasts: state.toasts.filter((toast) => toast.id !== action.id) };
    default:
      return state;
  }
}
