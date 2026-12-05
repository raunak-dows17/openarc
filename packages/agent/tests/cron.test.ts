import { describe, expect, it } from "vitest";
import { PolicyError } from "../src/domain/errors";
import { cronMatches, nextCronRun, parseCron } from "../src/domain/services/Cron";

function run(expression: string, from: Date): Date {
  return nextCronRun(parseCron(expression), from);
}

describe("cron parsing", () => {
  it("parses names, ranges, lists, and steps", () => {
    const schedule = parseCron("*/15 9-17 * * 1,3,5");

    expect([...schedule.minutes].sort((a, b) => a - b)).toEqual([0, 15, 30, 45]);
    expect([...schedule.hours].sort((a, b) => a - b)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...schedule.daysOfWeek].sort((a, b) => a - b)).toEqual([1, 3, 5]);
    expect(schedule.dayOfMonthRestricted).toBe(false);
    expect(schedule.dayOfWeekRestricted).toBe(true);
  });

  it("treats both day fields as unrestricted when they are stars", () => {
    const schedule = parseCron("0 0 * * *");

    expect(schedule.dayOfMonthRestricted).toBe(false);
    expect(schedule.dayOfWeekRestricted).toBe(false);
  });

  it("normalizes Sunday 7 to 0", () => {
    const schedule = parseCron("0 0 * * 7");

    expect([...schedule.daysOfWeek]).toEqual([0]);
  });

  it("starts an open-ended step at its first value", () => {
    const schedule = parseCron("5/20 * * * *");

    expect([...schedule.minutes].sort((a, b) => a - b)).toEqual([5, 25, 45]);
  });

  it.each([
    ["four fields", "0 9 * *"],
    ["minute out of range", "60 9 * * *"],
    ["hour out of range", "0 24 * * *"],
    ["day out of range", "0 0 32 * *"],
    ["month out of range", "0 0 1 13 *"],
    ["weekday out of range", "0 0 * * 8"],
    ["backwards range", "0 9 * * 5-1"],
    ["zero step", "*/0 * * * *"],
    ["empty rule", "0 9,, * * *"],
    ["text", "0 nine * * *"],
  ])("rejects %s", (_label, expression) => {
    expect(() => parseCron(expression)).toThrow(PolicyError);
  });
});

describe("cron matching", () => {
  it("matches weekdays at the scheduled minute", () => {
    const schedule = parseCron("0 9 * * 1-5");

    expect(cronMatches(schedule, new Date(2026, 10, 2, 9, 0))).toBe(true); // Monday
    expect(cronMatches(schedule, new Date(2026, 10, 2, 9, 1))).toBe(false);
    expect(cronMatches(schedule, new Date(2026, 10, 1, 9, 0))).toBe(false); // Sunday
  });

  it("uses OR semantics when both day fields are restricted", () => {
    const schedule = parseCron("0 0 13 * 5");

    expect(cronMatches(schedule, new Date(2026, 10, 6, 0, 0))).toBe(true); // Friday the 6th
    expect(cronMatches(schedule, new Date(2026, 10, 13, 0, 0))).toBe(true); // Friday the 13th
    expect(cronMatches(schedule, new Date(2026, 10, 2, 0, 0))).toBe(false); // Monday
  });
});

describe("next cron run", () => {
  it("returns the next matching minute strictly after the input", () => {
    const from = new Date(2026, 10, 2, 8, 59, 30);

    expect(run("0 9 * * 1-5", from)).toEqual(new Date(2026, 10, 2, 9, 0));
  });

  it("advances to the next day when today's time has passed", () => {
    const from = new Date(2026, 10, 2, 9, 0, 0);

    expect(run("0 9 * * 1-5", from)).toEqual(new Date(2026, 10, 3, 9, 0));
  });

  it("handles step schedules", () => {
    const from = new Date(2026, 10, 2, 10, 7, 12);

    expect(run("*/15 * * * *", from)).toEqual(new Date(2026, 10, 2, 10, 15));
  });

  it("handles monthly schedules", () => {
    const from = new Date(2026, 10, 2, 12, 0);

    expect(run("0 0 1 * *", from)).toEqual(new Date(2026, 11, 1, 0, 0));
  });

  it("skips to the next Friday for an OR day rule", () => {
    const from = new Date(2026, 10, 2, 0, 0); // Monday

    expect(run("0 0 13 * 5", from)).toEqual(new Date(2026, 10, 6, 0, 0));
  });

  it("treats Sunday 0 and 7 the same", () => {
    const from = new Date(2026, 10, 2, 12, 0);

    expect(run("0 8 * * 0", from)).toEqual(new Date(2026, 10, 8, 8, 0));
    expect(run("0 8 * * 7", from)).toEqual(new Date(2026, 10, 8, 8, 0));
  });

  it("explains a schedule that can never run", () => {
    expect(() => run("0 0 30 2 *", new Date(2026, 0, 1))).toThrow(/never runs/i);
  });
});
