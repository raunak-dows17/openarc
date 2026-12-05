import type { OpenArc } from "../../composition/container";
import type { AuthoredTool, Skill } from "../../domain/entities";
import type { CapabilityAction } from "./args";
import { style } from "./style";

function state(skill: Skill | AuthoredTool): string {
  if (skill.status === "pending") return style.yellow("pending");
  return skill.enabled ? style.green("active ") : style.dim("off    ");
}

function line(entry: Skill | AuthoredTool, detail: string): string {
  return `${state(entry)} ${entry.name.padEnd(28)} ${style.dim(detail)}`;
}

export async function listSkills(container: OpenArc): Promise<void> {
  const skills = await container.authoring.listSkills();
  if (skills.length === 0) {
    console.log("No skills yet.");
    console.log(style.dim("  The agent can draft one while idle, or you can ask it to use skill_propose."));
    return;
  }
  for (const skill of skills) {
    console.log(
      line(
        skill,
        `${skill.source} · ${skill.description}${
          skill.status === "pending" ? ` · approve: openarc skill approve ${skill.name}` : ""
        }`,
      ),
    );
  }
  const pending = skills.filter((skill) => skill.status === "pending").length;
  console.log(
    style.dim(`\n${skills.filter((skill) => skill.status === "active" && skill.enabled).length} active · ${pending} pending`),
  );
}

export async function listTools(container: OpenArc): Promise<void> {
  const tools = await container.authoring.listTools();
  if (tools.length === 0) {
    console.log("No authored tools yet.");
    console.log(style.dim("  The agent can draft one while idle, or you can ask it to use tool_propose."));
    return;
  }
  for (const tool of tools) {
    console.log(
      line(
        tool,
        `${tool.spec.kind} · ${tool.source} · ${tool.description}${
          tool.status === "pending" ? ` · approve: openarc tool approve ${tool.name}` : ""
        }`,
      ),
    );
  }
  const pending = tools.filter((tool) => tool.status === "pending").length;
  console.log(
    style.dim(`\n${tools.filter((tool) => tool.status === "active" && tool.enabled).length} active · ${pending} pending`),
  );
}

export async function runCapabilityCommand(
  container: OpenArc,
  kind: "skill" | "tool",
  action: CapabilityAction,
  name: string,
): Promise<number> {
  if (kind === "skill") {
    if (action === "approve") {
      const skill = await container.authoring.approveSkill(name);
      console.log(`approved skill "${skill.name}"`);
    } else if (action === "reject") {
      const skill = await container.authoring.rejectSkill(name);
      console.log(`rejected skill "${skill.name}"`);
    } else if (action === "on" || action === "off") {
      const skill = await container.authoring.setSkillEnabled(name, action === "on");
      console.log(`${action === "on" ? "enabled" : "disabled"} skill "${skill.name}"`);
    } else {
      const skill = await container.authoring.removeSkill(name);
      console.log(`removed skill "${skill.name}"`);
    }
    return 0;
  }

  if (action === "approve") {
    const tool = await container.authoring.approveTool(name);
    await container.refreshAuthoredTools();
    console.log(`approved tool "${tool.name}" — active for new turns`);
  } else if (action === "reject") {
    const tool = await container.authoring.rejectTool(name);
    console.log(`rejected tool "${tool.name}"`);
  } else if (action === "on" || action === "off") {
    const tool = await container.authoring.setToolEnabled(name, action === "on");
    await container.refreshAuthoredTools();
    console.log(`${action === "on" ? "enabled" : "disabled"} tool "${tool.name}"`);
  } else {
    const tool = await container.authoring.removeTool(name);
    await container.refreshAuthoredTools();
    console.log(`removed tool "${tool.name}"`);
  }
  return 0;
}

export async function runAuthor(container: OpenArc): Promise<number> {
  const outcome = await container.author.propose();
  if (outcome.kind === "skipped") {
    console.log(`skipped: ${outcome.reason}`);
    return 0;
  }
  console.log(
    `drafted ${outcome.kind} "${outcome.name}" · approve with \`openarc ${outcome.kind} approve ${outcome.name}\``,
  );
  return 0;
}
