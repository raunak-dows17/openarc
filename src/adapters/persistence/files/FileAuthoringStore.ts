import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
  AuthoredTool,
  AuthoredToolSpec,
  CapabilitySource,
  CapabilityStatus,
  Permission,
  Skill,
} from "../../../domain/entities";
import { StorageError } from "../../../domain/errors";
import type { AuthoringStore } from "../../../domain/ports/platform";

interface StorePaths {
  home: string;
  skills: string;
  tools: string;
}

const SAFE_NAME = /^[a-z][a-z0-9_-]{1,39}$/;
const KINDS = new Set(["http_get", "workspace_read", "template"]);
const PERMISSIONS = new Set<Permission>(["read", "write", "network", "shell", "memory", "dangerous"]);

function assertName(name: string): string {
  if (!SAFE_NAME.test(name)) {
    throw new StorageError(`Invalid capability name: ${name}`);
  }
  return name;
}

function atomicWrite(file: string, content: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, content, "utf8");
  renameSync(temporary, file);
}

function jsonString(value: string): string {
  return JSON.stringify(value);
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  return value;
}

interface Frontmatter {
  fields: Map<string, string>;
  body: string;
}

function parseFrontmatter(text: string): Frontmatter | undefined {
  if (!text.startsWith("---\n")) return undefined;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return undefined;
  const raw = text.slice(4, end);
  const bodyStart = text.indexOf("\n", end + 4);
  const body = bodyStart >= 0 ? text.slice(bodyStart + 1) : "";
  const fields = new Map<string, string>();
  for (const line of raw.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    fields.set(line.slice(0, colon).trim(), unquote(line.slice(colon + 1)));
  }
  return { fields, body };
}

function bool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

function date(raw: string | undefined): Date | undefined {
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function source(raw: string | undefined): CapabilitySource {
  return raw === "user" ? "user" : "agent";
}

function toSkill(text: string, status: CapabilityStatus): Skill | undefined {
  const parsed = parseFrontmatter(text);
  if (!parsed) return undefined;
  const name = parsed.fields.get("name");
  if (!name || !SAFE_NAME.test(name)) return undefined;
  const createdAt = date(parsed.fields.get("created_at")) ?? new Date(0);
  const updatedAt = date(parsed.fields.get("updated_at")) ?? createdAt;
  const approvedAt = date(parsed.fields.get("approved_at"));
  return {
    id: name,
    name,
    description: parsed.fields.get("description") ?? "",
    content: parsed.body,
    enabled: bool(parsed.fields.get("enabled"), true),
    status,
    source: source(parsed.fields.get("source")),
    createdAt,
    updatedAt,
    ...(approvedAt ? { approvedAt } : {}),
  };
}

function skillText(skill: Skill): string {
  return [
    "---",
    `name: ${jsonString(skill.name)}`,
    `description: ${jsonString(skill.description)}`,
    `enabled: ${skill.enabled}`,
    `source: ${jsonString(skill.source)}`,
    `created_at: ${jsonString(skill.createdAt.toISOString())}`,
    `updated_at: ${jsonString(skill.updatedAt.toISOString())}`,
    ...(skill.approvedAt ? [`approved_at: ${jsonString(skill.approvedAt.toISOString())}`] : []),
    "---",
    skill.content.trimStart(),
    "",
  ].join("\n");
}

function toTool(text: string, status: CapabilityStatus): AuthoredTool | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== "object") return undefined;
  const data = raw as Record<string, unknown>;
  const name = typeof data["name"] === "string" ? data["name"] : "";
  if (!SAFE_NAME.test(name)) return undefined;
  const specRaw = data["spec"];
  if (!specRaw || typeof specRaw !== "object") return undefined;
  const specData = specRaw as Record<string, unknown>;
  const kind = typeof specData["kind"] === "string" ? specData["kind"] : "";
  if (!KINDS.has(kind)) return undefined;

  const spec: AuthoredToolSpec = {
    kind: kind as AuthoredToolSpec["kind"],
  };
  if (typeof specData["url"] === "string") spec.url = specData["url"];
  if (typeof specData["path"] === "string") spec.path = specData["path"];
  if (typeof specData["template"] === "string") spec.template = specData["template"];
  if (typeof specData["maxChars"] === "number") spec.maxChars = specData["maxChars"];

  const permissions = Array.isArray(data["permissions"])
    ? data["permissions"].filter((entry): entry is Permission => PERMISSIONS.has(entry as Permission))
    : [];
  const parameters =
    data["parameters"] && typeof data["parameters"] === "object"
      ? (data["parameters"] as Record<string, unknown>)
      : { type: "object", properties: {} };
  const createdAt = date(typeof data["createdAt"] === "string" ? data["createdAt"] : undefined) ?? new Date(0);
  const updatedAt = date(typeof data["updatedAt"] === "string" ? data["updatedAt"] : undefined) ?? createdAt;
  const approvedAt = date(typeof data["approvedAt"] === "string" ? data["approvedAt"] : undefined);

  return {
    id: name,
    name,
    title: typeof data["title"] === "string" ? data["title"] : name,
    description: typeof data["description"] === "string" ? data["description"] : "",
    parameters,
    spec,
    permissions,
    enabled: data["enabled"] !== false,
    status,
    source: source(typeof data["source"] === "string" ? data["source"] : undefined),
    createdAt,
    updatedAt,
    ...(approvedAt ? { approvedAt } : {}),
  };
}

function toolText(tool: AuthoredTool): string {
  return `${JSON.stringify(
    {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      parameters: tool.parameters,
      spec: tool.spec,
      permissions: tool.permissions,
      enabled: tool.enabled,
      source: tool.source,
      createdAt: tool.createdAt.toISOString(),
      updatedAt: tool.updatedAt.toISOString(),
      ...(tool.approvedAt ? { approvedAt: tool.approvedAt.toISOString() } : {}),
    },
    null,
    2,
  )}\n`;
}

/**
 * Stores agent-authored capabilities as inspectable files. Drafts live in a
 * `pending/` directory and are only promoted by an explicit approval.
 */
export class FileAuthoringStore implements AuthoringStore {
  private readonly skills: string;
  private readonly pendingSkills: string;
  private readonly tools: string;
  private readonly pendingTools: string;
  private readonly stateFile: string;

  constructor(paths: StorePaths) {
    this.skills = paths.skills;
    this.pendingSkills = join(paths.skills, "pending");
    this.tools = paths.tools;
    this.pendingTools = join(paths.tools, "pending");
    this.stateFile = join(paths.home, "authoring.json");
    for (const dir of [this.skills, this.pendingSkills, this.tools, this.pendingTools]) {
      mkdirSync(dir, { recursive: true });
    }
  }

  async listSkills(status?: CapabilityStatus): Promise<Skill[]> {
    return this.readSkills("active", this.skills, status).concat(
      status === "active" ? [] : this.readSkills("pending", this.pendingSkills, status),
    );
  }

  async readSkill(name: string): Promise<Skill | undefined> {
    const safe = assertName(name);
    const active = this.readSkillFile(this.skills, safe, "active");
    if (active) return active;
    return this.readSkillFile(this.pendingSkills, safe, "pending");
  }

  async saveSkill(skill: Skill): Promise<void> {
    const safe = assertName(skill.name);
    const target = join(skill.status === "active" ? this.skills : this.pendingSkills, `${safe}.md`);
    const other = join(skill.status === "active" ? this.pendingSkills : this.skills, `${safe}.md`);
    atomicWrite(target, skillText(skill));
    rmSync(other, { force: true });
  }

  async deleteSkill(name: string): Promise<void> {
    const safe = assertName(name);
    rmSync(join(this.skills, `${safe}.md`), { force: true });
    rmSync(join(this.pendingSkills, `${safe}.md`), { force: true });
  }

  async listTools(status?: CapabilityStatus): Promise<AuthoredTool[]> {
    return this.readTools("active", this.tools, status).concat(
      status === "active" ? [] : this.readTools("pending", this.pendingTools, status),
    );
  }

  async readTool(name: string): Promise<AuthoredTool | undefined> {
    const safe = assertName(name);
    const active = this.readToolFile(this.tools, safe, "active");
    if (active) return active;
    return this.readToolFile(this.pendingTools, safe, "pending");
  }

  async saveTool(tool: AuthoredTool): Promise<void> {
    const safe = assertName(tool.name);
    const target = join(tool.status === "active" ? this.tools : this.pendingTools, `${safe}.json`);
    const other = join(tool.status === "active" ? this.pendingTools : this.tools, `${safe}.json`);
    atomicWrite(target, toolText(tool));
    rmSync(other, { force: true });
  }

  async deleteTool(name: string): Promise<void> {
    const safe = assertName(name);
    rmSync(join(this.tools, `${safe}.json`), { force: true });
    rmSync(join(this.pendingTools, `${safe}.json`), { force: true });
  }

  async lastAuthoringRun(): Promise<Date | undefined> {
    if (!existsSync(this.stateFile)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(this.stateFile, "utf8")) as { lastRun?: unknown };
      if (typeof parsed.lastRun !== "string") return undefined;
      const at = new Date(parsed.lastRun);
      return Number.isNaN(at.getTime()) ? undefined : at;
    } catch {
      return undefined;
    }
  }

  async markAuthoringRun(at: Date): Promise<void> {
    atomicWrite(this.stateFile, `${JSON.stringify({ lastRun: at.toISOString() }, null, 2)}\n`);
  }

  private readSkills(status: CapabilityStatus, dir: string, filter?: CapabilityStatus): Skill[] {
    if (filter && filter !== status) return [];
    return this.files(dir, ".md")
      .map((file) => this.parseFile(join(dir, file), (text) => toSkill(text, status)))
      .filter((skill): skill is Skill => skill !== undefined);
  }

  private readSkillFile(dir: string, name: string, status: CapabilityStatus): Skill | undefined {
    return this.parseFile(join(dir, `${name}.md`), (text) => toSkill(text, status));
  }

  private readTools(status: CapabilityStatus, dir: string, filter?: CapabilityStatus): AuthoredTool[] {
    if (filter && filter !== status) return [];
    return this.files(dir, ".json")
      .map((file) => this.parseFile(join(dir, file), (text) => toTool(text, status)))
      .filter((tool): tool is AuthoredTool => tool !== undefined);
  }

  private readToolFile(dir: string, name: string, status: CapabilityStatus): AuthoredTool | undefined {
    return this.parseFile(join(dir, `${name}.json`), (text) => toTool(text, status));
  }

  private files(dir: string, extension: string): string[] {
    try {
      return readdirSync(dir).filter((file) => file.endsWith(extension) && !file.startsWith("."));
    } catch {
      return [];
    }
  }

  private parseFile<T>(file: string, parse: (text: string) => T | undefined): T | undefined {
    if (!existsSync(file)) return undefined;
    try {
      return parse(readFileSync(file, "utf8"));
    } catch {
      return undefined;
    }
  }
}
