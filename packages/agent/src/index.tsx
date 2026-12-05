import { randomUUID } from "node:crypto";
import { render } from "ink";
import { createContainer } from "./composition/container";
import { VERSION } from "./version";
import { App } from "./interface/cli/App";
import { ThemeProvider } from "./interface/cli/theme";
import { parseArgs } from "./interface/cli/args";
import { runDoctor } from "./interface/cli/doctor";
import { printError, printHelp } from "./interface/cli/help";
import { printLogo } from "./interface/cli/brand";
import { runOneShot } from "./interface/cli/oneShot";
import { runTelegram } from "./interface/cli/telegram";
import {
  listJobs,
  printDaemonStatus,
  runDaemon,
  runJobCommand,
  stopDaemon,
} from "./interface/cli/daemon";
import {
  listSkills,
  listTools,
  runAuthor,
  runCapabilityCommand,
} from "./interface/cli/capabilities";
import { ConfigError } from "./domain/errors";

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
  if (args.command === "logo") {
    printLogo();
    return;
  }
  if (args.command === "doctor") {
    process.exitCode = await runDoctor({ ...(args.model ? { model: args.model } : {}) });
    return;
  }

  if (args.command === "daemon") {
    const action = args.daemonAction ?? "start";
    if (action === "status") {
      printDaemonStatus();
      return;
    }
    if (action === "stop") {
      process.exitCode = await stopDaemon();
      return;
    }

    const daemonContainer = await createContainer({
      ...(args.model ? { model: args.model } : {}),
    });
    try {
      process.exitCode = await runDaemon(daemonContainer, {
        ...(args.pollMs !== undefined ? { pollMs: args.pollMs } : {}),
        ...(args.detach ? { detach: true } : {}),
        ...(args.model ? { model: args.model } : {}),
      });
    } finally {
      daemonContainer.close();
    }
    return;
  }

  if (args.command === "jobs") {
    const jobsContainer = await createContainer({
      ...(args.model ? { model: args.model } : {}),
    });
    try {
      await listJobs(jobsContainer);
    } finally {
      jobsContainer.close();
    }
    return;
  }

  if (
    args.command === "skills" ||
    args.command === "tools" ||
    args.command === "skill" ||
    args.command === "tool" ||
    args.command === "author"
  ) {
    const capabilityContainer = await createContainer({
      ...(args.model ? { model: args.model } : {}),
    });
    try {
      if (args.command === "skills") await listSkills(capabilityContainer);
      else if (args.command === "tools") await listTools(capabilityContainer);
      else if (args.command === "author") {
        process.exitCode = await runAuthor(capabilityContainer);
      } else if (args.command === "skill" || args.command === "tool") {
        if (!args.capabilityAction || !args.name) {
          throw new ConfigError(`\`${args.command}\` needs an action and a name.`);
        }
        process.exitCode = await runCapabilityCommand(
          capabilityContainer,
          args.command,
          args.capabilityAction,
          args.name,
        );
      }
    } finally {
      capabilityContainer.close();
    }
    return;
  }

  if (args.command === "telegram") {
    const telegramContainer = await createContainer({
      ...(args.model ? { model: args.model } : {}),
    });
    try {
      process.exitCode = await runTelegram(telegramContainer);
    } finally {
      telegramContainer.close();
    }
    return;
  }

  if (args.command === "job") {
    if (!args.jobAction || !args.name) {
      throw new ConfigError("`job` needs an action and a name.");
    }
    const jobContainer = await createContainer({
      ...(args.model ? { model: args.model } : {}),
    });
    try {
      process.exitCode = await runJobCommand(jobContainer, {
        action: args.jobAction,
        name: args.name,
        ...(args.cron ? { cron: args.cron } : {}),
        ...(args.prompt ? { prompt: args.prompt } : {}),
      });
    } finally {
      jobContainer.close();
    }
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

  const app = render(
    <ThemeProvider initial={container.config.ui.theme}>
      <App container={container} sessionId={sessionId} />
    </ThemeProvider>,
    {
      exitOnCtrlC: true,
    },
  );

  await app.waitUntilExit();
  container.close();
}

main().catch((error) => {
  printError(error);
  process.exitCode = 1;
});
