import type { AuthoredTool, Skill } from "../../../domain/entities";
import { PolicyError, ProviderError } from "../../../domain/errors";
import type { ChatModel } from "../../../domain/ports/chat";
import type { MemoryStore } from "../../../domain/ports/memory";
import type { Clock } from "../../../domain/ports/platform";

const MAX_RESPONSE_CHARS = 20_000;
const AUTHOR_TIMEOUT_MS = 180_000;

export type AuthoringOutcome =
  | { kind: "skill"; name: string }
  | { kind: "tool"; name: string }
  | { kind: "skipped"; reason: string };

export interface CapabilityDrafts {
  pendingCount(): Promise<number>;
  listSkills(): Promise<Skill[]>;
  listTools(): Promise<AuthoredTool[]>;
  proposeSkill(input: {
    name: string;
    description: string;
    content: string;
    source?: "agent" | "user";
  }): Promise<Skill>;
  proposeTool(input: {
    name: string;
    title: string;
    description: string;
    parameters: unknown;
    spec: unknown;
    source?: "agent" | "user";
  }): Promise<AuthoredTool>;
}

export interface AuthorCapabilityDeps {
  chatModel: ChatModel;
  /** Read live so `/model` changes apply to the next idle run. */
  getModel(): { name: string; numCtx: number };
  temperature: number;
  keepAlive: string;
  capabilities: CapabilityDrafts;
  memory: MemoryStore;
  clock: Clock;
  maxPending: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new ProviderError(
      "The model did not return a JSON proposal.",
      `Nothing was saved. Got: ${excerpt(text, 200)}`,
    );
  }
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new ProviderError(
      "The model returned malformed JSON.",
      `Nothing was saved. Got: ${excerpt(text, 200)}`,
    );
  }
}

function excerpt(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`;
}

const PLACEHOLDER_NAMES = new Set([
  "slug",
  "name",
  "example",
  "placeholder",
  "skill",
  "tool",
  "skill-name",
  "tool-name",
  "your-skill",
  "your-tool",
  "concrete-lowercase-slug",
]);

function isPlaceholderName(value: string): boolean {
  return PLACEHOLDER_NAMES.has(value.trim().toLowerCase());
}

/**
 * Asks the model for one reusable capability and stores it as a pending draft.
 * This never approves or activates anything; the user stays in control.
 */
export class AuthorCapability {
  constructor(private readonly deps: AuthorCapabilityDeps) {}

  async propose(signal?: AbortSignal): Promise<AuthoringOutcome> {
    const pending = await this.deps.capabilities.pendingCount();
    if (pending >= this.deps.maxPending) {
      return {
        kind: "skipped",
        reason: `${pending} proposals are already waiting for approval.`,
      };
    }

    const [skills, tools, memories] = await Promise.all([
      this.deps.capabilities.listSkills(),
      this.deps.capabilities.listTools(),
      this.deps.memory.searchByText("workflow procedure preference recurring task", 10).catch(() => []),
    ]);

    const memoryLines =
      memories.length === 0
        ? "- (no relevant memories yet)"
        : memories.map((memory) => `- (${memory.kind}) ${excerpt(memory.content, 300)}`).join("\n");

    const model = this.deps.getModel();
    const timeout = AbortSignal.timeout(AUTHOR_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const request = {
      model: model.name,
      tools: [],
      temperature: Math.min(this.deps.temperature, 0.4),
      numCtx: model.numCtx,
      keepAlive: this.deps.keepAlive,
      format: "json" as const,
      signal: requestSignal,
      messages: [
        {
          role: "system" as const,
          content: [
            "You extend a local-first AI agent by writing reusable capabilities.",
            "Return exactly one JSON object and nothing else. Choose one shape:",
            '{"skill":{"name":"<concrete-lowercase-slug>","description":"<when to use it>","content":"<markdown steps>"}}',
            '{"tool":{"name":"<concrete-lowercase-slug>","title":"<short title>","description":"<when to use it>","parameters":{"type":"object","properties":{},"required":[]},"spec":{"kind":"template","template":"<text>"}}}',
            '{"skip":"<why nothing is worth adding right now>"}',
            "",
            "Rules:",
            "- Replace every <angle-bracket> placeholder with real content. Never return the literal text.",
            "- The name must describe the specific task, for example `weekly-dependency-audit`.",
            "- Propose only something that will recur and save the user real work.",
            "- Never include secrets, API keys, personal data, or one-off details.",
            "- Skills are markdown procedures loaded on demand. Keep them under 8000 characters.",
            "- Tools are declarative and never execute code. spec.kind is http_get, workspace_read, or template.",
            "- http_get must be https and public. workspace_read must stay inside the workspace.",
            "- Placeholders use {{parameter_name}} and must be declared in parameters.",
            "- Prefer a skill over a tool unless the task clearly needs fresh data or a file read.",
            "",
            `Existing skills: ${skills.map((skill) => skill.name).join(", ") || "(none)"}`,
            `Existing tools: ${tools.map((tool) => tool.name).join(", ") || "(none)"}`,
          ].join("\n"),
        },
        {
          role: "user" as const,
          content: ["What this user has been working on:", memoryLines, "", "Write one proposal now."].join(
            "\n",
          ),
        },
      ],
    };

    let text = "";
    for await (const chunk of this.deps.chatModel.chat(request)) {
      if (chunk.type === "text") {
        text += chunk.text;
        if (text.length > MAX_RESPONSE_CHARS) {
          throw new ProviderError("The authoring response was too long; nothing was saved.");
        }
      }
    }

    if (signal?.aborted) return { kind: "skipped", reason: "cancelled" };
    if (requestSignal.aborted) {
      throw new ProviderError("The authoring request timed out; nothing was saved.");
    }

    const parsed = extractJson(text);
    if (!isObject(parsed)) {
      throw new PolicyError("The model returned a proposal that is not an object.");
    }

    const skip = parsed["skip"];
    if (typeof skip === "string" && skip.trim()) {
      return { kind: "skipped", reason: excerpt(skip, 300) };
    }

    const skill = parsed["skill"];
    if (isObject(skill)) {
      if (isPlaceholderName(String(skill["name"] ?? ""))) {
        return { kind: "skipped", reason: "the model repeated a placeholder name; nothing was saved" };
      }
      const created = await this.deps.capabilities.proposeSkill({
        name: String(skill["name"] ?? ""),
        description: String(skill["description"] ?? ""),
        content: String(skill["content"] ?? ""),
        source: "agent",
      });
      return { kind: "skill", name: created.name };
    }

    const tool = parsed["tool"];
    if (isObject(tool)) {
      if (isPlaceholderName(String(tool["name"] ?? ""))) {
        return { kind: "skipped", reason: "the model repeated a placeholder name; nothing was saved" };
      }
      const created = await this.deps.capabilities.proposeTool({
        name: String(tool["name"] ?? ""),
        title: String(tool["title"] ?? ""),
        description: String(tool["description"] ?? ""),
        parameters: tool["parameters"],
        spec: tool["spec"],
        source: "agent",
      });
      return { kind: "tool", name: created.name };
    }

    throw new PolicyError(
      "The model returned neither a skill, a tool, nor a skip reason.",
      "Nothing was saved.",
    );
  }
}
