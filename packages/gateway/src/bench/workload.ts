/**
 * The default benchmark workload.
 *
 * Each pair is a question and a reworded version of the same question, which is
 * what a real user does: ask, then ask again slightly differently. Two prompts
 * carry PII so the redaction path is exercised too.
 *
 * No prompt contains a volatile cue ("latest", "now", a year), because those are
 * deliberately never cached.
 */
export interface WorkloadPrompt {
  id: string;
  prompt: string;
  /** Set when this is a rewording of another entry. */
  variantOf?: string;
  containsPii?: boolean;
  /**
   * Sent only in the semantic phase, after the seed has been cached. It is never
   * sent in the direct, cold, or warm phases, so a hit can only come from the
   * similarity search rather than an exact repeat.
   */
  probe?: boolean;
}

export const DEFAULT_WORKLOAD: WorkloadPrompt[] = [
  {
    id: "tcp-udp",
    prompt: "Explain the difference between TCP and UDP in two sentences.",
  },
  {
    id: "tcp-udp-b",
    prompt: "In two sentences, how do TCP and UDP differ?",
    variantOf: "tcp-udp",
  },
  {
    id: "sql-second",
    prompt: "Write a SQL query that finds the second highest salary per department. SQL only.",
  },
  {
    id: "sql-second-b",
    prompt: "Give me SQL for the second highest salary in each department. SQL only.",
    variantOf: "sql-second",
  },
  {
    id: "cap",
    prompt: "Summarise the CAP theorem for a backend engineer in two sentences.",
  },
  {
    id: "cap-b",
    prompt: "Explain the CAP theorem briefly for a backend developer, in two sentences.",
    variantOf: "cap",
  },
  {
    id: "binary-search",
    prompt: "What is the time complexity of binary search, and why? One sentence.",
  },
  {
    id: "binary-search-b",
    prompt: "Why is binary search O(log n)? One sentence.",
    variantOf: "binary-search",
  },
  {
    id: "pii-note",
    prompt: "Draft a one-line note to raunak@example.com saying the 192.168.1.42 server is patched.",
    containsPii: true,
  },
  {
    id: "pii-contact",
    prompt: "Format this contact for a ticket in one line: phone +91 98765 43210, card 4111 1111 1111 1111.",
    containsPii: true,
  },
  // Never sent before the semantic phase. Each is a rewording of a seed above
  // that clears the 0.93 threshold; a miss here is reported as a miss.
  {
    id: "tcp-udp-probe",
    prompt: "TCP vs UDP: explain the difference briefly.",
    variantOf: "tcp-udp",
    probe: true,
  },
  {
    id: "sql-second-probe",
    prompt: "SQL only: how do I select the second highest salary per department?",
    variantOf: "sql-second",
    probe: true,
  },
  {
    id: "cap-probe",
    prompt: "Explain the CAP theorem to a backend developer in two sentences.",
    variantOf: "cap",
    probe: true,
  },
  {
    id: "binary-search-probe",
    prompt: "State binary search's time complexity and the reason, in one sentence.",
    variantOf: "binary-search",
    probe: true,
  },
];

export function parseWorkload(raw: string): WorkloadPrompt[] {
  const parsed = JSON.parse(raw) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed as { prompts?: unknown }).prompts;
  if (!Array.isArray(list)) {
    throw new Error("Workload file must be a JSON array of prompts, or { prompts: [...] }.");
  }
  return list.map((item, index) => {
    if (typeof item === "string") return { id: `p${index + 1}`, prompt: item };
    const entry = item as Partial<WorkloadPrompt>;
    if (typeof entry.prompt !== "string" || !entry.prompt.trim()) {
      throw new Error(`Workload entry ${index + 1} needs a non-empty "prompt".`);
    }
    return {
      id: entry.id ?? `p${index + 1}`,
      prompt: entry.prompt,
      ...(entry.variantOf ? { variantOf: entry.variantOf } : {}),
      ...(entry.containsPii ? { containsPii: true } : {}),
      ...(entry.probe ? { probe: true } : {}),
    };
  });
}
