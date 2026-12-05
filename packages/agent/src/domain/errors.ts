export class OpenArcError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly hint?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ConfigError extends OpenArcError {
  constructor(message: string, hint?: string, options?: ErrorOptions) {
    super(message, "CONFIG", hint, options);
  }
}

export class ProviderError extends OpenArcError {
  constructor(message: string, hint?: string, options?: ErrorOptions) {
    super(message, "PROVIDER", hint, options);
  }
}

export class ToolError extends OpenArcError {
  constructor(message: string, hint?: string, options?: ErrorOptions) {
    super(message, "TOOL", hint, options);
  }
}

export class PolicyError extends OpenArcError {
  constructor(message: string, hint?: string, options?: ErrorOptions) {
    super(message, "POLICY", hint, options);
  }
}

export class StorageError extends OpenArcError {
  constructor(message: string, hint?: string, options?: ErrorOptions) {
    super(message, "STORAGE", hint, options);
  }
}

export class TelegramError extends OpenArcError {
  constructor(message: string, hint?: string, options?: ErrorOptions) {
    super(message, "TELEGRAM", hint, options);
  }
}

export function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
