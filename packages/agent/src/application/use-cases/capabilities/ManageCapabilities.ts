import type {
  AuthoredTool,
  AuthoredToolKind,
  AuthoredToolSpec,
  CapabilitySource,
  CapabilityStatus,
  Permission,
  Skill,
  SkillIndexEntry,
} from "../../../domain/entities";
import { PolicyError } from "../../../domain/errors";
import type { AuthoringStore, Clock, SkillCatalog } from "../../../domain/ports/platform";

const NAME = /^[a-z][a-z0-9_-]{1,39}$/;
const MAX_SKILL_DESCRIPTION = 300;
const MAX_SKILL_CONTENT = 8_000;
const MAX_TOOL_TITLE = 80;
const MAX_TOOL_DESCRIPTION = 600;
const MAX_PARAMETERS = 6_000;
const MAX_TEMPLATE = 4_000;
const MAX_URL = 2_000;
const MAX_PATH = 500;
const MIN_OUTPUT = 200;
const MAX_OUTPUT = 8_000;
const TOOL_KINDS = new Set<AuthoredToolKind>(["http_get", "workspace_read", "template"]);

/**
 * Built-in names can never be shadowed by an authored tool. The proposal and
 * read tools are included because they are registered at startup too.
 */
export const RESERVED_TOOL_NAMES = new Set([
  "web_search",
  "web_open",
  "fs_read",
  "fs_write",
  "fs_edit",
  "fs_glob",
  "fs_grep",
  "shell_run",
  "memory_remember",
  "memory_recall",
  "time_now",
  "skill_read",
  "skill_propose",
  "tool_propose",
]);

export interface CapabilityDeps {
  store: AuthoringStore;
  clock: Clock;
  maxPending: number;
}

export interface SkillProposal {
  name: string;
  description: string;
  content: string;
  source?: CapabilitySource;
}

export interface ToolProposal {
  name: string;
  title: string;
  description: string;
  parameters: unknown;
  spec: unknown;
  source?: CapabilitySource;
}

function cleanName(value: string, reserved?: Set<string>): string {
  const name = value.trim().toLowerCase();
  if (!NAME.test(name)) {
    throw new PolicyError(
      `"${value}" is not a valid name.`,
      "Use 2–40 lowercase letters, digits, underscores, or hyphens, starting with a letter.",
    );
  }
  if (reserved?.has(name)) {
    throw new PolicyError(`"${name}" is a built-in tool name.`, "Choose a different name.");
  }
  return name;
}

function singleLine(value: string, field: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) throw new PolicyError(`A ${field} is required.`);
  if (text.length > max) {
    throw new PolicyError(`${field[0]?.toUpperCase() ?? ""}${field.slice(1)} is limited to ${max} characters.`);
  }
  return text;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normaliseParameters(raw: unknown): Record<string, unknown> {
  if (!isObject(raw) || raw["type"] !== "object") {
    throw new PolicyError(
      "Tool parameters must be a JSON Schema object.",
      'Use {"type":"object","properties":{...}}.',
    );
  }
  const properties = raw["properties"] ?? {};
  if (!isObject(properties)) {
    throw new PolicyError("Tool parameters.properties must be an object.");
  }

  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
      throw new PolicyError(`Invalid parameter name "${key}".`);
    }
    if (!isObject(value)) {
      throw new PolicyError(`Parameter "${key}" must be a JSON Schema object.`);
    }
    const type = value["type"];
    const enumValues = value["enum"];
    if (type !== undefined && !["string", "number", "integer", "boolean"].includes(String(type))) {
      throw new PolicyError(
        `Parameter "${key}" has unsupported type "${String(type)}".`,
        "Use string, number, integer, or boolean.",
      );
    }
    if (type === undefined && !Array.isArray(enumValues)) {
      throw new PolicyError(`Parameter "${key}" needs a type or an enum.`);
    }
    cleaned[key] = { ...value };
  }

  const required = Array.isArray(raw["required"])
    ? raw["required"].filter((entry): entry is string => typeof entry === "string")
    : [];
  for (const key of required) {
    if (!cleaned[key]) {
      throw new PolicyError(`Required parameter "${key}" is not declared in properties.`);
    }
  }

  const schema = JSON.stringify(cleaned);
  if (schema.length > MAX_PARAMETERS) {
    throw new PolicyError(`Tool parameters are limited to ${MAX_PARAMETERS} characters.`);
  }

  return {
    type: "object",
    properties: cleaned,
    ...(required.length > 0 ? { required } : {}),
    ...(raw["additionalProperties"] === false ? { additionalProperties: false } : {}),
  };
}

function placeholders(template: string): string[] {
  const found: string[] = [];
  const pattern = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(template)) !== null) {
    const name = match[1];
    if (name) found.push(name);
  }
  const leftover = template.replace(pattern, "");
  if (leftover.includes("{{") || leftover.includes("}}")) {
    throw new PolicyError(
      "A template placeholder is malformed.",
      "Use {{parameter_name}} with a declared parameter.",
    );
  }
  return found;
}

function assertPlaceholders(template: string, parameters: Record<string, unknown>): void {
  const declared = new Set(
    Object.keys(isObject(parameters["properties"]) ? parameters["properties"] : {}),
  );
  for (const name of placeholders(template)) {
    if (!declared.has(name)) {
      throw new PolicyError(`Template uses undeclared parameter "${name}".`);
    }
  }
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  );
}

function normaliseSpec(
  raw: unknown,
  parameters: Record<string, unknown>,
): { spec: AuthoredToolSpec; permissions: Permission[] } {
  if (!isObject(raw)) {
    throw new PolicyError("A tool needs a spec.", 'Use {"kind":"template","template":"..."}.');
  }
  const kind = String(raw["kind"] ?? "");
  if (!TOOL_KINDS.has(kind as AuthoredToolKind)) {
    throw new PolicyError(
      `Unknown tool kind "${kind}".`,
      "Use http_get, workspace_read, or template. Authored tools never run generated code.",
    );
  }

  const maxChars = raw["maxChars"] === undefined ? undefined : Number(raw["maxChars"]);
  if (maxChars !== undefined && (!Number.isFinite(maxChars) || maxChars < MIN_OUTPUT || maxChars > MAX_OUTPUT)) {
    throw new PolicyError(
      `maxChars must be between ${MIN_OUTPUT} and ${MAX_OUTPUT}.`,
    );
  }
  const output: AuthoredToolSpec = {
    kind: kind as AuthoredToolKind,
    ...(maxChars !== undefined ? { maxChars: Math.round(maxChars) } : {}),
  };

  if (kind === "http_get") {
    const url = typeof raw["url"] === "string" ? raw["url"].trim() : "";
    if (!url) throw new PolicyError("An http_get tool needs a url.");
    if (url.length > MAX_URL) throw new PolicyError(`URLs are limited to ${MAX_URL} characters.`);
    if (!/^https:\/\//i.test(url)) {
      throw new PolicyError("Authored HTTP tools must use https.", "Plain http is not allowed.");
    }
    assertPlaceholders(url, parameters);
    const sample = url.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, "x");
    let parsed: URL;
    try {
      parsed = new URL(sample);
    } catch {
      throw new PolicyError("The http_get url is not valid.");
    }
    if (parsed.username || parsed.password) {
      throw new PolicyError("Authored URLs cannot contain credentials.");
    }
    if (isPrivateHost(parsed.hostname)) {
      throw new PolicyError("Authored HTTP tools cannot target private or loopback addresses.");
    }
    output.url = url;
    return { spec: output, permissions: ["network"] };
  }

  if (kind === "workspace_read") {
    const path = typeof raw["path"] === "string" ? raw["path"].trim() : "";
    if (!path) throw new PolicyError("A workspace_read tool needs a path.");
    if (path.length > MAX_PATH) throw new PolicyError(`Paths are limited to ${MAX_PATH} characters.`);
    if (path.startsWith("/") || path.includes("\0") || path.split(/[\\/]/).includes("..")) {
      throw new PolicyError("The path must stay inside the workspace.", "Use a relative path.");
    }
    assertPlaceholders(path, parameters);
    output.path = path;
    return { spec: output, permissions: ["read"] };
  }

  const template = typeof raw["template"] === "string" ? raw["template"] : "";
  if (!template.trim()) throw new PolicyError("A template tool needs a template.");
  if (template.length > MAX_TEMPLATE) {
    throw new PolicyError(`Templates are limited to ${MAX_TEMPLATE} characters.`);
  }
  assertPlaceholders(template, parameters);
  output.template = template;
  return { spec: output, permissions: [] };
}

/**
 * Drafts, approves, and lists agent-authored skills and declarative tools.
 * Nothing leaves `pending/` until `approve*` is called explicitly.
 */
export class ManageCapabilities implements SkillCatalog {
  constructor(private readonly deps: CapabilityDeps) {}

  async listSkills(status?: CapabilityStatus): Promise<Skill[]> {
    const skills = await this.deps.store.listSkills(status);
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listTools(status?: CapabilityStatus): Promise<AuthoredTool[]> {
    const tools = await this.deps.store.listTools(status);
    return tools.sort((a, b) => a.name.localeCompare(b.name));
  }

  async index(): Promise<SkillIndexEntry[]> {
    const skills = await this.deps.store.listSkills("active");
    return skills
      .filter((skill) => skill.enabled)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        path: `skill://${skill.name}`,
        enabled: true,
      }));
  }

  async activeTools(): Promise<AuthoredTool[]> {
    const tools = await this.deps.store.listTools("active");
    return tools.filter((tool) => tool.enabled).sort((a, b) => a.name.localeCompare(b.name));
  }

  async readActive(name: string): Promise<Skill | undefined> {
    const skill = await this.deps.store.readSkill(cleanName(name));
    return skill?.status === "active" && skill.enabled ? skill : undefined;
  }

  async pendingCount(): Promise<number> {
    const [skills, tools] = await Promise.all([
      this.deps.store.listSkills("pending"),
      this.deps.store.listTools("pending"),
    ]);
    return skills.length + tools.length;
  }

  async proposeSkill(input: SkillProposal): Promise<Skill> {
    await this.assertRoom();
    const name = cleanName(input.name);
    await this.assertNameFree(name);
    const description = singleLine(input.description, "description", MAX_SKILL_DESCRIPTION);
    const content = input.content.trim();
    if (!content) throw new PolicyError("A skill needs content.");
    if (content.length > MAX_SKILL_CONTENT) {
      throw new PolicyError(`Skills are limited to ${MAX_SKILL_CONTENT} characters.`);
    }

    const now = this.deps.clock.now();
    const skill: Skill = {
      id: name,
      name,
      description,
      content,
      enabled: true,
      status: "pending",
      source: input.source ?? "agent",
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.store.saveSkill(skill);
    return skill;
  }

  async proposeTool(input: ToolProposal): Promise<AuthoredTool> {
    await this.assertRoom();
    const name = cleanName(input.name, RESERVED_TOOL_NAMES);
    await this.assertNameFree(name);
    const title = singleLine(input.title, "title", MAX_TOOL_TITLE);
    const description = singleLine(input.description, "description", MAX_TOOL_DESCRIPTION);
    const parameters = normaliseParameters(input.parameters);
    const { spec, permissions } = normaliseSpec(input.spec, parameters);

    const now = this.deps.clock.now();
    const tool: AuthoredTool = {
      id: name,
      name,
      title,
      description,
      parameters,
      spec,
      permissions,
      enabled: true,
      status: "pending",
      source: input.source ?? "agent",
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.store.saveTool(tool);
    return tool;
  }

  async approveSkill(reference: string): Promise<Skill> {
    const skill = await this.requirePendingSkill(reference);
    const now = this.deps.clock.now();
    const approved: Skill = {
      ...skill,
      status: "active",
      enabled: true,
      approvedAt: now,
      updatedAt: now,
    };
    await this.deps.store.saveSkill(approved);
    return approved;
  }

  async approveTool(reference: string): Promise<AuthoredTool> {
    const tool = await this.requirePendingTool(reference);
    const now = this.deps.clock.now();
    const approved: AuthoredTool = {
      ...tool,
      status: "active",
      enabled: true,
      approvedAt: now,
      updatedAt: now,
    };
    await this.deps.store.saveTool(approved);
    return approved;
  }

  async rejectSkill(reference: string): Promise<Skill> {
    const skill = await this.requirePendingSkill(reference);
    await this.deps.store.deleteSkill(skill.name);
    return skill;
  }

  async rejectTool(reference: string): Promise<AuthoredTool> {
    const tool = await this.requirePendingTool(reference);
    await this.deps.store.deleteTool(tool.name);
    return tool;
  }

  async setSkillEnabled(reference: string, enabled: boolean): Promise<Skill> {
    const skill = await this.requireActiveSkill(reference);
    const now = this.deps.clock.now();
    const updated = { ...skill, enabled, updatedAt: now };
    await this.deps.store.saveSkill(updated);
    return updated;
  }

  async setToolEnabled(reference: string, enabled: boolean): Promise<AuthoredTool> {
    const tool = await this.requireActiveTool(reference);
    const now = this.deps.clock.now();
    const updated = { ...tool, enabled, updatedAt: now };
    await this.deps.store.saveTool(updated);
    return updated;
  }

  async removeSkill(reference: string): Promise<Skill> {
    const skill = await this.requireSkill(reference);
    await this.deps.store.deleteSkill(skill.name);
    return skill;
  }

  async removeTool(reference: string): Promise<AuthoredTool> {
    const tool = await this.requireTool(reference);
    await this.deps.store.deleteTool(tool.name);
    return tool;
  }

  private async assertRoom(): Promise<void> {
    const pending = await this.pendingCount();
    if (pending >= this.deps.maxPending) {
      throw new PolicyError(
        `There are already ${pending} pending proposal(s).`,
        "Approve or reject them with /skill and /tool before asking for more.",
      );
    }
  }

  private async assertNameFree(name: string): Promise<void> {
    const [skills, tools] = await Promise.all([
      this.deps.store.listSkills(),
      this.deps.store.listTools(),
    ]);
    if (skills.some((skill) => skill.name === name) || tools.some((tool) => tool.name === name)) {
      throw new PolicyError(
        `A capability named "${name}" already exists.`,
        "Use a different name, or remove the existing one.",
      );
    }
  }

  private async requireSkill(reference: string): Promise<Skill> {
    const name = cleanName(reference);
    const skill = await this.deps.store.readSkill(name);
    if (!skill) throw new PolicyError(`No skill named "${name}".`, "Use /skills to list them.");
    return skill;
  }

  private async requireTool(reference: string): Promise<AuthoredTool> {
    const name = cleanName(reference);
    const tool = await this.deps.store.readTool(name);
    if (!tool) throw new PolicyError(`No tool named "${name}".`, "Use /tools to list them.");
    return tool;
  }

  private async requirePendingSkill(reference: string): Promise<Skill> {
    const skill = await this.requireSkill(reference);
    if (skill.status !== "pending") {
      throw new PolicyError(`"${skill.name}" is already approved.`);
    }
    return skill;
  }

  private async requirePendingTool(reference: string): Promise<AuthoredTool> {
    const tool = await this.requireTool(reference);
    if (tool.status !== "pending") {
      throw new PolicyError(`"${tool.name}" is already approved.`);
    }
    return tool;
  }

  private async requireActiveSkill(reference: string): Promise<Skill> {
    const skill = await this.requireSkill(reference);
    if (skill.status !== "active") {
      throw new PolicyError(`"${skill.name}" is still pending.`, "Approve it first.");
    }
    return skill;
  }

  private async requireActiveTool(reference: string): Promise<AuthoredTool> {
    const tool = await this.requireTool(reference);
    if (tool.status !== "active") {
      throw new PolicyError(`"${tool.name}" is still pending.`, "Approve it first.");
    }
    return tool;
  }
}
