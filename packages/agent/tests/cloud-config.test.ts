import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/adapters/config/TomlConfig";
import { defaultConfig } from "../src/application/config";
import {
  assertCloudReady,
  buildChatModel,
  buildEmbedder,
  chooseModelName,
} from "../src/composition/models";

const ENV_KEYS = [
  "OPENARC_PROVIDER",
  "OPENARC_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENARC_BASE_URL",
  "OPENARC_EMBED_BASE_URL",
  "OPENARC_EMBED_API_KEY",
  "OPENARC_MODEL",
] as const;

describe("cloud model configuration", () => {
  let dir: string;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "openarc-cloud-"));
    for (const key of ENV_KEYS) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function write(...lines: string[]): void {
    writeFileSync(join(dir, "config.toml"), `${lines.join("\n")}\n`, "utf8");
  }

  it("keeps Ollama as the zero-cost default", () => {
    const config = loadConfig(dir);

    expect(config.model.provider).toBe("ollama");
    expect(config.model.baseUrl).toBe("http://127.0.0.1:11434");
    expect(config.model.apiKey).toBe("");
    expect(config.embed.provider).toBe("ollama");
    expect(config.embed.model).toBe("nomic-embed-text");
  });

  it("reads an OpenAI-compatible provider and derives cloud defaults", () => {
    write(
      "[model]",
      'provider = "openai"',
      'name = "gpt-4.1-mini"',
      'api_key = "file-key"',
      "[embed]",
      'provider = "openai"',
    );

    const config = loadConfig(dir);

    expect(config.model.provider).toBe("openai");
    expect(config.model.name).toBe("gpt-4.1-mini");
    expect(config.model.baseUrl).toBe("https://api.openai.com/v1");
    expect(config.model.apiKey).toBe("file-key");
    // The embedder follows the chat key and model unless pinned.
    expect(config.embed.model).toBe("text-embedding-3-small");
    expect(config.embed.baseUrl).toBe("https://api.openai.com/v1");
    expect(config.embed.dimensions).toBe(1536);
    expect(config.embed.apiKey).toBe("file-key");
  });

  it("reads Anthropic and its provider-specific environment key", () => {
    write("[model]", 'provider = "anthropic"', 'name = "claude-sonnet-4-5"');
    process.env["ANTHROPIC_API_KEY"] = "ant-key";

    const config = loadConfig(dir);

    expect(config.model.provider).toBe("anthropic");
    expect(config.model.baseUrl).toBe("https://api.anthropic.com/v1");
    expect(config.model.apiKey).toBe("ant-key");
  });

  it("honours an explicitly configured embedding model and size", () => {
    write(
      "[embed]",
      'provider = "openai"',
      'model = "custom-embed"',
      "dimensions = 1024",
    );

    const config = loadConfig(dir);

    expect(config.embed.provider).toBe("openai");
    expect(config.embed.model).toBe("custom-embed");
    expect(config.embed.dimensions).toBe(1024);
    expect(config.embed.baseUrl).toBe("https://api.openai.com/v1");
  });

  it("ignores a leftover Ollama base URL when switching to a cloud provider", () => {
    write(
      "[model]",
      'provider = "openai"',
      'name = "gpt-4.1-mini"',
      'api_key = "k"',
      'base_url = "http://127.0.0.1:11434"',
    );

    expect(loadConfig(dir).model.baseUrl).toBe("https://api.openai.com/v1");
  });

  it("lets environment variables override provider, base URL, and key", () => {    write(
      "[model]",
      'provider = "ollama"',
      'name = "qwen3:8b"',
      'base_url = "http://127.0.0.1:11434"',
    );
    process.env["OPENARC_PROVIDER"] = "openai";
    process.env["OPENARC_BASE_URL"] = "https://proxy.test/v1";
    process.env["OPENARC_API_KEY"] = "env-key";

    const config = loadConfig(dir);

    expect(config.model.provider).toBe("openai");
    expect(config.model.baseUrl).toBe("https://proxy.test/v1");
    expect(config.model.apiKey).toBe("env-key");
  });

  it("rejects an unknown provider in the environment", () => {
    process.env["OPENARC_PROVIDER"] = "gemini";
    expect(() => loadConfig(dir)).toThrow(/OPENARC_PROVIDER/);
  });

  it("requires a key and a model name before using a cloud provider", () => {
    const config = defaultConfig("/tmp/openarc-cloud-check");
    config.model.provider = "openai";
    config.model.baseUrl = "https://api.openai.com/v1";

    expect(() => assertCloudReady(config, "gpt-4.1-mini")).toThrow(/API key/);
    config.model.apiKey = "k";
    expect(() => assertCloudReady(config, "")).toThrow(/model name/);
    expect(() => chooseModelName(config, "gpt-4.1-mini", [])).not.toThrow();
  });

  it("builds the selected chat provider while keeping embeddings local", () => {
    const config = defaultConfig("/tmp/openarc-cloud-check");
    config.model.provider = "openai";
    config.model.baseUrl = "https://api.openai.com/v1";
    config.model.apiKey = "k";
    config.model.name = "gpt-4.1-mini";

    expect(buildChatModel(config).id).toBe("openai");
    expect(buildEmbedder(config).model).toBe("nomic-embed-text");

    // Switching providers clears the previous provider's defaults, exactly as
    // the config loader does when the embed model is left unset.
    config.embed.provider = "openai";
    config.embed.model = "";
    config.embed.dimensions = 0;
    expect(buildEmbedder(config).model).toBe("text-embedding-3-small");
    expect(buildEmbedder(config).dimensions).toBe(1536);
  });
});
