import { z } from "zod";
import type { AuthoredTool, Skill } from "../../domain/entities";
import type { Tool } from "../../domain/ports/platform";
import { defineTool } from "./defineTool";

export interface SkillReader {
  readActive(name: string): Promise<Skill | undefined>;
}

/** Loads the full body of an approved skill from the index in the prompt. */
export function skillTools(deps: SkillReader): Tool[] {
  const skillRead = defineTool({
    name: "skill_read",
    title: "Read a skill",
    description:
      "Load the full instructions for one skill listed in <skills_index>. Use it before following a multi-step procedure. " +
      "Do NOT use it for skills that are not listed, and do not dump the whole body back to the user.",
    schema: z.object({
      name: z.string().min(2).max(40).describe("Skill name exactly as shown in <skills_index>."),
    }),
    permissions: ["read"],
    timeoutMs: 5_000,
    maxOutputChars: 8_000,
    examples: ['{"name": "release-checklist"}'],
    async execute(input) {
      const skill = await deps.readActive(input.name);
      if (!skill) {
        throw new Error(`No approved skill named "${input.name}".`);
      }
      return { summary: `# Skill: ${skill.name}\n${skill.description}\n\n${skill.content}` };
    },
  });

  return [skillRead];
}

export interface CapabilityProposer {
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

/**
 * Lets the agent draft a skill or declarative tool mid-conversation. The draft
 * is stored under `pending/` and does nothing until the user approves it.
 */
export function proposalTools(proposer: CapabilityProposer): Tool[] {
  const skillPropose = defineTool({
    name: "skill_propose",
    title: "Propose a skill",
    description:
      "Draft a reusable markdown procedure for the user to approve. Use after solving a multi-step task that will recur. " +
      "The draft is NOT active until the user approves it. Keep it short, concrete, and free of secrets.",
    schema: z.object({
      name: z
        .string()
        .regex(/^[a-z][a-z0-9_-]{1,39}$/)
        .describe("Lowercase slug, 2–40 characters."),
      description: z.string().min(4).max(300).describe("When to load this skill."),
      content: z.string().min(20).max(8_000).describe("Markdown body with concrete steps."),
    }),
    permissions: [],
    timeoutMs: 5_000,
    maxOutputChars: 1_000,
    async execute(input) {
      const skill = await proposer.proposeSkill({ ...input, source: "agent" });
      return {
        summary: `Drafted skill "${skill.name}" (pending). Approve it with: /skill approve ${skill.name}`,
      };
    },
  });

  const toolPropose = defineTool({
    name: "tool_propose",
    title: "Propose a tool",
    description:
      "Draft a small declarative tool for the user to approve. Authored tools never execute generated code: " +
      "kind is http_get (public https GET), workspace_read (relative file read), or template (placeholder text). " +
      "The draft is NOT callable until the user approves it.",
    schema: z.object({
      name: z
        .string()
        .regex(/^[a-z][a-z0-9_-]{1,39}$/)
        .describe("Lowercase slug, 2–40 characters. Must not collide with a built-in tool."),
      title: z.string().min(2).max(80),
      description: z.string().min(4).max(600).describe("When to use it, and when not to."),
      parameters: z
        .record(z.string(), z.unknown())
        .describe('JSON Schema object: {"type":"object","properties":{...},"required":[...]}.'),
      spec: z
        .object({
          kind: z.enum(["http_get", "workspace_read", "template"]),
          url: z.string().optional().describe("http_get only. https URL; {{param}} placeholders allowed."),
          path: z
            .string()
            .optional()
            .describe("workspace_read only. Relative path inside the workspace."),
          template: z.string().optional().describe("template only. Text with {{param}} placeholders."),
          maxChars: z.number().int().min(200).max(8_000).optional(),
        })
        .describe("What the tool does. No shell commands and no generated code."),
    }),
    permissions: [],
    timeoutMs: 5_000,
    maxOutputChars: 1_000,
    async execute(input) {
      const tool = await proposer.proposeTool({ ...input, source: "agent" });
      return {
        summary: `Drafted tool "${tool.name}" (pending). Approve it with: /tool approve ${tool.name}`,
      };
    },
  });

  return [skillPropose, toolPropose];
}
