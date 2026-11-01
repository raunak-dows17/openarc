import type { OpenArc } from "../../composition/container";

export async function runOneShot(
  container: OpenArc,
  sessionId: string,
  prompt: string,
): Promise<number> {
  const autoApprove = process.env["OPENARC_AUTO_APPROVE"] === "1";
  container.setApprovals({
    request: async () => (autoApprove ? "approve" : "deny"),
  });

  let printed = false;
  let finalText = "";
  let failed = false;

  for await (const event of container.agent.execute({ text: prompt, sessionId })) {
    switch (event.type) {
      case "assistant.delta":
        process.stdout.write(event.text);
        printed = true;
        break;
      case "tool.requested":
        process.stderr.write(`\n[tool] ${event.call.name}\n`);
        break;
      case "tool.completed":
        process.stderr.write(
          `[tool] ${event.result.name} ${event.result.ok ? "ok" : "failed"} ${event.result.durationMs}ms\n`,
        );
        break;
      case "error":
        process.stderr.write(`\n[error] ${event.message}${event.hint ? ` (${event.hint})` : ""}\n`);
        failed = true;
        break;
      case "assistant.message":
        finalText = event.text;
        break;
      default:
        break;
    }
  }

  if (!printed && finalText) process.stdout.write(finalText);
  if (printed) process.stdout.write("\n");
  return failed && !finalText ? 1 : 0;
}
