import { randomUUID } from "node:crypto";
import { render } from "ink";
import { createContainer } from "./composition/container";
import { VERSION } from "./version";
import { App } from "./interface/cli/App";
import { parseArgs } from "./interface/cli/args";
import { runDoctor } from "./interface/cli/doctor";
import { printError, printHelp } from "./interface/cli/help";
import { runOneShot } from "./interface/cli/oneShot";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "help") {
    printHelp();
    return;
  }
  if (args.command === "version") {
    console.log(VERSION);
    return;
  }
  if (args.command === "doctor") {
    process.exitCode = await runDoctor({ ...(args.model ? { model: args.model } : {}) });
    return;
  }

  const container = await createContainer({ ...(args.model ? { model: args.model } : {}) });
  const sessionId = args.session ?? container.sessions.newSessionId();

  if (args.rate && !args.prompt) {
    try {
      const outcome = await container.feedback.execute({ sessionId, rating: args.rate });
      console.error(
        `rated ${outcome.turn.id.slice(0, 8)} ${args.rate} · ${outcome.memoryAdjusted} memories · ${outcome.knowledgeAdjusted} sources`,
      );
    } catch (error) {
      printError(error);
      process.exitCode = 1;
    } finally {
      container.close();
    }
    return;
  }

  if (args.prompt) {
    process.exitCode = await runOneShot(container, sessionId, args.prompt);
    if (args.rate) {
      try {
        await container.feedback.execute({ sessionId, rating: args.rate });
      } catch (error) {
        printError(error);
      }
    }
    container.close();
    return;
  }

  if (!process.stdin.isTTY) {
    console.error("openarc needs an interactive terminal, or use -p \"question\".");
    container.close();
    process.exitCode = 1;
    return;
  }

  const app = render(<App container={container} sessionId={sessionId} />, {
    exitOnCtrlC: true,
  });

  await app.waitUntilExit();
  container.close();
}

main().catch((error) => {
  printError(error);
  process.exitCode = 1;
});
