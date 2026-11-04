import { ToolError } from "../errors";

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validates model-supplied arguments against the small JSON Schema subset that
 * authored tools are allowed to use. Returns the original argument object.
 */
export function validateToolArguments(
  schema: Record<string, unknown>,
  input: unknown,
): Record<string, unknown> {
  if (!isObject(input)) {
    throw new ToolError("Tool arguments must be a JSON object.");
  }

  const properties = isObject(schema["properties"]) ? schema["properties"] : {};
  const required = Array.isArray(schema["required"])
    ? schema["required"].filter((entry): entry is string => typeof entry === "string")
    : [];

  for (const key of required) {
    if (input[key] === undefined || input[key] === null) {
      throw new ToolError(`Missing required argument "${key}".`);
    }
  }

  if (schema["additionalProperties"] === false) {
    for (const key of Object.keys(input)) {
      if (!properties[key]) throw new ToolError(`Unknown argument "${key}".`);
    }
  }

  for (const [key, rawSchema] of Object.entries(properties)) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (!isObject(rawSchema)) continue;

    const expected = rawSchema["type"];
    if (typeof expected === "string") {
      const ok =
        (expected === "string" && typeof value === "string") ||
        (expected === "number" && typeof value === "number" && Number.isFinite(value)) ||
        (expected === "integer" && typeof value === "number" && Number.isInteger(value)) ||
        (expected === "boolean" && typeof value === "boolean");
      if (!ok) throw new ToolError(`Argument "${key}" must be ${expected}.`);
    }

    const allowed = rawSchema["enum"];
    if (Array.isArray(allowed) && !allowed.some((entry) => entry === value)) {
      throw new ToolError(`Argument "${key}" must be one of: ${allowed.join(", ")}.`);
    }

    const maxLength = rawSchema["maxLength"];
    if (typeof value === "string" && typeof maxLength === "number" && value.length > maxLength) {
      throw new ToolError(`Argument "${key}" is longer than ${maxLength} characters.`);
    }
  }

  return input;
}
