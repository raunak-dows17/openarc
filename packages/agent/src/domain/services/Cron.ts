import { PolicyError } from "../errors";

export interface CronSchedule {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  /** Both restricted means Vixie's OR semantics between day-of-month and day-of-week. */
  dayOfMonthRestricted: boolean;
  dayOfWeekRestricted: boolean;
}

interface FieldSpec {
  label: string;
  min: number;
  max: number;
  normalize?: (value: number) => number;
}

const FIELDS: FieldSpec[] = [
  { label: "minute", min: 0, max: 59 },
  { label: "hour", min: 0, max: 23 },
  { label: "day of month", min: 1, max: 31 },
  { label: "month", min: 1, max: 12 },
  {
    label: "day of week",
    min: 0,
    max: 7,
    normalize: (value) => (value === 7 ? 0 : value),
  },
];

function fail(expression: string, detail: string): never {
  throw new PolicyError(
    `Invalid cron expression "${expression}": ${detail}.`,
    "Use five fields: minute hour day-of-month month day-of-week. Example: 0 9 * * 1-5",
  );
}

function parseNumber(raw: string, spec: FieldSpec, expression: string): number {
  if (!/^\d+$/.test(raw)) fail(expression, `${spec.label} "${raw}" is not a number`);
  const value = Number(raw);
  if (value < spec.min || value > spec.max) {
    fail(expression, `${spec.label} ${value} is outside ${spec.min}-${spec.max}`);
  }
  return value;
}

function parseField(
  field: string,
  spec: FieldSpec,
  expression: string,
): { values: Set<number>; restricted: boolean } {
  const values = new Set<number>();

  for (const part of field.split(",")) {
    if (!part) fail(expression, "empty rule");

    const [rangePart, stepPart, extra] = part.split("/");
    if (extra !== undefined || rangePart === undefined) {
      fail(expression, `${spec.label} rule "${part}" is malformed`);
    }
    const step = stepPart === undefined ? 1 : parseNumber(stepPart, { ...spec, min: 1 }, expression);
    if (step <= 0) fail(expression, `${spec.label} step must be positive`);

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = spec.min;
      end = spec.max;
    } else if (rangePart.includes("-")) {
      const [rawStart, rawEnd, overflow] = rangePart.split("-");
      if (overflow !== undefined || rawStart === undefined || rawEnd === undefined) {
        fail(expression, `${spec.label} range "${rangePart}" is malformed`);
      }
      start = parseNumber(rawStart, spec, expression);
      end = parseNumber(rawEnd, spec, expression);
      if (start > end) fail(expression, `${spec.label} range ${start}-${end} is backwards`);
    } else {
      start = parseNumber(rangePart, spec, expression);
      // "5/15" means "from 5 to the end, every 15".
      end = stepPart === undefined ? start : spec.max;
    }

    for (let value = start; value <= end; value += step) {
      values.add(spec.normalize ? spec.normalize(value) : value);
    }
  }

  if (values.size === 0) fail(expression, `no ${spec.label} values matched`);
  const full = new Set<number>();
  for (let value = spec.min; value <= spec.max; value += 1) {
    full.add(spec.normalize ? spec.normalize(value) : value);
  }
  const restricted = [...full].some((value) => !values.has(value));
  return { values, restricted };
}

/** Parses a standard five-field cron expression (local time). */
export function parseCron(expression: string): CronSchedule {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    fail(expression, `expected 5 fields, got ${fields.length}`);
  }

  const parsed = FIELDS.map((spec, index) =>
    parseField(fields[index] ?? "", spec, expression),
  );

  const [minutes, hours, days, months, weekdays] = parsed;
  if (!minutes || !hours || !days || !months || !weekdays) fail(expression, "missing field");

  return {
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: days.values,
    months: months.values,
    daysOfWeek: weekdays.values,
    dayOfMonthRestricted: days.restricted,
    dayOfWeekRestricted: weekdays.restricted,
  };
}

function dayMatches(schedule: CronSchedule, date: Date): boolean {
  const dom = schedule.daysOfMonth.has(date.getDate());
  const dow = schedule.daysOfWeek.has(date.getDay());
  if (schedule.dayOfMonthRestricted && schedule.dayOfWeekRestricted) return dom || dow;
  if (schedule.dayOfMonthRestricted) return dom;
  if (schedule.dayOfWeekRestricted) return dow;
  return true;
}

export function cronMatches(schedule: CronSchedule, date: Date): boolean {
  return (
    schedule.months.has(date.getMonth() + 1) &&
    dayMatches(schedule, date) &&
    schedule.hours.has(date.getHours()) &&
    schedule.minutes.has(date.getMinutes())
  );
}

function nextDay(date: Date): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + 1);
  next.setHours(0, 0, 0, 0);
  return next;
}

function nextMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 1, 0, 0, 0, 0);
}

function nextHour(date: Date): Date {
  const next = new Date(date);
  next.setHours(next.getHours() + 1, 0, 0, 0);
  return next;
}

function nextMinute(date: Date): Date {
  const next = new Date(date);
  next.setMinutes(next.getMinutes() + 1, 0, 0);
  return next;
}

/** Returns the first matching minute strictly after `from`. */
export function nextCronRun(schedule: CronSchedule, from: Date): Date {
  let candidate = new Date(from);
  candidate.setSeconds(0, 0);
  candidate = nextMinute(candidate);

  const limit = new Date(from);
  // Eight years covers leap-day schedules across a skipped century leap year.
  limit.setFullYear(limit.getFullYear() + 8);

  while (candidate.getTime() <= limit.getTime()) {
    if (!schedule.months.has(candidate.getMonth() + 1)) {
      candidate = nextMonth(candidate);
      continue;
    }
    if (!dayMatches(schedule, candidate)) {
      candidate = nextDay(candidate);
      continue;
    }
    if (!schedule.hours.has(candidate.getHours())) {
      candidate = nextHour(candidate);
      continue;
    }
    if (!schedule.minutes.has(candidate.getMinutes())) {
      candidate = nextMinute(candidate);
      continue;
    }
    return candidate;
  }

  throw new PolicyError(
    "That cron expression never runs.",
    "Check the day and month combination, for example February 30th never exists.",
  );
}
