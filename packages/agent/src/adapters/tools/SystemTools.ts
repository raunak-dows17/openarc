import { z } from "zod";
import type { Tool } from "../../domain/ports/platform";
import { defineTool } from "./defineTool";

export function systemTools(): Tool[] {
  const timeNow = defineTool({
    name: "time_now",
    title: "Current date and time",
    description:
      "Get the current date and time on this machine. Use it whenever the answer depends on 'today', " +
      "a deadline, elapsed time, or a schedule. Never guess the current date.",
    schema: z.object({
      timezone: z.string().optional().describe("IANA timezone, e.g. Asia/Kolkata. Defaults to the system timezone."),
    }),
    permissions: ["read"],
    timeoutMs: 2000,
    examples: ['{"timezone": "Asia/Kolkata"}'],
    async execute(input, context) {
      const timezone = input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const now = context.now;
      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: timezone,
        }).format(now);
      } catch {
        formatted = now.toISOString();
      }
      return {
        summary: `${formatted}\nISO: ${now.toISOString()}\nTimezone: ${timezone}`,
      };
    },
  });

  return [timeNow];
}
