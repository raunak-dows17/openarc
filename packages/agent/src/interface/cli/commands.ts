export type CommandCategory =
  | "Conversation"
  | "Model"
  | "Memory"
  | "Identity"
  | "Automation"
  | "Capabilities"
  | "Studio"
  | "Interface";

export interface CommandSpec {
  name: string;
  aliases: string[];
  category: CommandCategory;
  summary: string;
  usage: string;
  examples: string[];
  keywords: string[];
}

export const COMMANDS: CommandSpec[] = [
  {
    name: "help",
    aliases: [],
    category: "Interface",
    summary: "Show commands, keys, and examples",
    usage: "/help [command]",
    examples: ["/help", "/help job"],
    keywords: ["commands", "keys", "shortcuts", "usage"],
  },
  {
    name: "new",
    aliases: [],
    category: "Conversation",
    summary: "Start a fresh session",
    usage: "/new",
    examples: ["/new"],
    keywords: ["session", "reset", "clear"],
  },
  {
    name: "clear",
    aliases: [],
    category: "Interface",
    summary: "Clear the visible transcript",
    usage: "/clear",
    examples: ["/clear"],
    keywords: ["screen", "transcript", "clean"],
  },
  {
    name: "logo",
    aliases: [],
    category: "Interface",
    summary: "Show the OpenArc reactor mark",
    usage: "/logo",
    examples: ["/logo"],
    keywords: ["brand", "reactor", "art"],
  },
  {
    name: "good",
    aliases: [],
    category: "Conversation",
    summary: "Rate the last answer as helpful",
    usage: "/good [note]",
    examples: ["/good", "/good the sources were useful"],
    keywords: ["feedback", "rating", "reinforce"],
  },
  {
    name: "bad",
    aliases: [],
    category: "Conversation",
    summary: "Rate the last answer as wrong",
    usage: "/bad [note]",
    examples: ["/bad it ignored the source", "/bad"],
    keywords: ["feedback", "rating", "wrong", "decay"],
  },
  {
    name: "stats",
    aliases: [],
    category: "Conversation",
    summary: "Show feedback, memory, and model stats",
    usage: "/stats",
    examples: ["/stats"],
    keywords: ["learning", "models", "memory", "feedback"],
  },
  {
    name: "model",
    aliases: [],
    category: "Model",
    summary: "Switch the active model",
    usage: "/model [name]",
    examples: ["/model", "/model qwen3:8b"],
    keywords: ["ollama", "cloud", "provider", "switch"],
  },
  {
    name: "models",
    aliases: [],
    category: "Model",
    summary: "List installed local models",
    usage: "/models",
    examples: ["/models"],
    keywords: ["ollama", "catalog", "pull"],
  },
  {
    name: "memory",
    aliases: [],
    category: "Memory",
    summary: "Show memory and knowledge counts",
    usage: "/memory",
    examples: ["/memory"],
    keywords: ["recall", "knowledge", "stats"],
  },
  {
    name: "sources",
    aliases: [],
    category: "Memory",
    summary: "Show citations from the last turn",
    usage: "/sources",
    examples: ["/sources"],
    keywords: ["citations", "evidence", "links", "grounding"],
  },
  {
    name: "context",
    aliases: [],
    category: "Memory",
    summary: "Show the last context report",
    usage: "/context",
    examples: ["/context"],
    keywords: ["tokens", "budget", "window"],
  },
  {
    name: "profile",
    aliases: [],
    category: "Identity",
    summary: "Show the agent, user, and active persona",
    usage: "/profile",
    examples: ["/profile"],
    keywords: ["identity", "who", "persona"],
  },
  {
    name: "name",
    aliases: [],
    category: "Identity",
    summary: "Rename the agent",
    usage: "/name <text>",
    examples: ["/name Arc", "/name Nova"],
    keywords: ["agent", "identity", "rename"],
  },
  {
    name: "callme",
    aliases: [],
    category: "Identity",
    summary: "Set or clear the user's name",
    usage: "/callme <text|clear>",
    examples: ["/callme Raunak", "/callme clear"],
    keywords: ["user", "identity", "rename"],
  },
  {
    name: "personas",
    aliases: [],
    category: "Identity",
    summary: "List personas",
    usage: "/personas",
    examples: ["/personas"],
    keywords: ["persona", "identity", "list"],
  },
  {
    name: "persona",
    aliases: [],
    category: "Identity",
    summary: "Show, add, edit, use, or remove a persona",
    usage: "/persona [use <name> | add <name> :: <prompt> | edit <name> :: <prompt> | rm <name>]",
    examples: [
      "/persona",
      "/persona use reviewer",
      "/persona add reviewer :: review code for correctness",
    ],
    keywords: ["persona", "identity", "prompt", "switch"],
  },
  {
    name: "instructions",
    aliases: [],
    category: "Identity",
    summary: "List persistent instructions",
    usage: "/instructions",
    examples: ["/instructions"],
    keywords: ["instructions", "rules", "settings"],
  },
  {
    name: "instruction",
    aliases: [],
    category: "Identity",
    summary: "Add, enable, disable, or remove an instruction",
    usage: "/instruction add <global|agent|session> <name> :: <content>",
    examples: [
      "/instruction add agent style :: Be concise and cite sources.",
      "/instruction off <ref>",
      "/instruction rm <ref>",
    ],
    keywords: ["instructions", "rules", "prompt"],
  },
  {
    name: "studio",
    aliases: [],
    category: "Studio",
    summary: "Set up or inspect the creator profile used by Studio",
    usage: "/studio [setup | list | use <name> | set <field> <value> | rm <name>]",
    examples: [
      "/studio",
      "/studio setup",
      "/studio list",
      "/studio use Science shorts",
      "/studio set niche educational science explainers",
    ],
    keywords: ["creator", "niche", "studio", "profile", "platforms", "language"],
  },
  {
    name: "jobs",
    aliases: [],
    category: "Automation",
    summary: "List scheduled jobs",
    usage: "/jobs",
    examples: ["/jobs"],
    keywords: ["cron", "schedule", "daemon", "list"],
  },
  {
    name: "job",
    aliases: [],
    category: "Automation",
    summary: "Create or manage a scheduled job",
    usage: "/job add <name> :: <cron> :: <prompt>",
    examples: [
      "/job add morning :: 0 9 * * 1-5 :: summarize my feeds",
      "/job on morning",
      "/job runs morning",
    ],
    keywords: ["cron", "schedule", "daemon", "run"],
  },
  {
    name: "skills",
    aliases: [],
    category: "Capabilities",
    summary: "List approved and pending skills",
    usage: "/skills",
    examples: ["/skills"],
    keywords: ["capability", "drafts", "list"],
  },
  {
    name: "skill",
    aliases: [],
    category: "Capabilities",
    summary: "Approve, reject, enable, or remove a skill",
    usage: "/skill approve|reject|on|off|rm <name>",
    examples: ["/skill approve deploy-checklist", "/skill off deploy-checklist"],
    keywords: ["capability", "approve", "draft"],
  },
  {
    name: "tools",
    aliases: [],
    category: "Capabilities",
    summary: "List authored tools",
    usage: "/tools",
    examples: ["/tools"],
    keywords: ["capability", "authored", "list"],
  },
  {
    name: "tool",
    aliases: [],
    category: "Capabilities",
    summary: "Approve, reject, enable, or remove an authored tool",
    usage: "/tool approve|reject|on|off|rm <name>",
    examples: ["/tool approve release_notes", "/tool rm release_notes"],
    keywords: ["capability", "authored", "approve"],
  },
  {
    name: "author",
    aliases: [],
    category: "Capabilities",
    summary: "Draft a skill or tool now",
    usage: "/author",
    examples: ["/author"],
    keywords: ["capability", "draft", "create", "idle"],
  },
  {
    name: "view",
    aliases: ["go"],
    category: "Interface",
    summary: "Open a workspace view",
    usage: "/view [chat|sessions|memory|jobs|skills|studio|stats]",
    examples: ["/view memory", "/view jobs", "/view stats"],
    keywords: ["dashboard", "panel", "navigate", "workspace"],
  },
  {
    name: "theme",
    aliases: [],
    category: "Interface",
    summary: "Switch the colour theme",
    usage: "/theme [arc|contrast|mono]",
    examples: ["/theme", "/theme contrast"],
    keywords: ["colours", "colors", "appearance", "design"],
  },
  {
    name: "compact",
    aliases: [],
    category: "Interface",
    summary: "Toggle the compact inline layout",
    usage: "/compact",
    examples: ["/compact"],
    keywords: ["fullscreen", "layout", "small", "terminal"],
  },
  {
    name: "exit",
    aliases: ["quit"],
    category: "Interface",
    summary: "Leave the TUI",
    usage: "/exit",
    examples: ["/exit"],
    keywords: ["quit", "close"],
  },
];

function normalized(token: string): string {
  return token.trim().replace(/^\//, "").toLowerCase();
}

export function findCommand(token: string): CommandSpec | undefined {
  const name = normalized(token);
  return COMMANDS.find(
    (command) => command.name === name || command.aliases.includes(name),
  );
}

export function suggestCommands(value: string, limit = 8): CommandSpec[] {
  const raw = value.trim();
  if (!raw.startsWith("/")) return [];
  const body = normalized(raw);
  if (body.includes(" ")) return [];

  const query = body;
  const matches = COMMANDS.filter((command) => {
    if (!query) return true;
    const names = [command.name, ...command.aliases];
    if (names.some((name) => name.startsWith(query))) return true;
    if (names.some((name) => name.includes(query))) return true;
    return command.keywords.some((keyword) => keyword.includes(query));
  });

  return matches
    .sort((left, right) => {
      const leftPrefix = left.name.startsWith(query) ? 0 : 1;
      const rightPrefix = right.name.startsWith(query) ? 0 : 1;
      return leftPrefix - rightPrefix || left.name.localeCompare(right.name);
    })
    .slice(0, limit);
}

export function commandHint(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/")) return undefined;
  if (!/\s/.test(value)) return undefined;
  const [head] = trimmed.split(/\s+/);
  const command = head ? findCommand(head) : undefined;
  if (!command) return undefined;
  return `usage: ${command.usage}`;
}

export function groupedCommands(filter = ""): Array<{ category: CommandCategory; commands: CommandSpec[] }> {
  const query = filter.trim().toLowerCase();
  const visible = COMMANDS.filter((command) => {
    if (!query) return true;
    return (
      command.name.includes(query) ||
      command.aliases.some((alias) => alias.includes(query)) ||
      command.summary.toLowerCase().includes(query) ||
      command.keywords.some((keyword) => keyword.includes(query))
    );
  });

  const order: CommandCategory[] = [
    "Conversation",
    "Model",
    "Memory",
    "Identity",
    "Automation",
    "Capabilities",
    "Studio",
    "Interface",
  ];

  return order
    .map((category) => ({
      category,
      commands: visible.filter((command) => command.category === category),
    }))
    .filter((group) => group.commands.length > 0);
}

export function commandDetail(command: CommandSpec): string {
  const lines = [
    `/${command.name} — ${command.summary}`,
    `usage: ${command.usage}`,
  ];
  if (command.aliases.length > 0) lines.push(`aliases: ${command.aliases.map((a) => `/${a}`).join(", ")}`);
  if (command.examples.length > 0) {
    lines.push("examples:");
    for (const example of command.examples) lines.push(`  ${example}`);
  }
  return lines.join("\n");
}
