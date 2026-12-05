export class GatewayError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 500,
    readonly hint?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The upstream model server refused or failed. The client sees its status. */
export class UpstreamError extends GatewayError {
  constructor(message: string, status = 502, hint?: string, options?: ErrorOptions) {
    super(message, "UPSTREAM", status, hint, options);
  }
}

/** A daily token budget was exhausted. Returned as HTTP 429. */
export class BudgetExceededError extends GatewayError {
  constructor(message: string, hint?: string) {
    super(message, "BUDGET_EXCEEDED", 429, hint);
  }
}

export class ConfigError extends GatewayError {
  constructor(message: string, hint?: string) {
    super(message, "CONFIG", 500, hint);
  }
}
