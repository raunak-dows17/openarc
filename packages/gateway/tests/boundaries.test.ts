import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("package boundaries", () => {
  it("keeps the gateway independent of the v1 agent", () => {
    const offenders = sourceFiles(SRC).filter((file) => {
      const text = readFileSync(file, "utf8");
      return /from\s+["'][^"']*packages\/agent/.test(text) || /from\s+["'][^"']*\.\.\/\.\.\/\.\.\/agent/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("keeps node built-ins out of the domain layer", () => {
    const domain = join(SRC, "domain");
    const offenders = sourceFiles(domain).filter((file) =>
      /from\s+["']node:/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("keeps the application layer free of storage and http imports", () => {
    const application = join(SRC, "application");
    const offenders = sourceFiles(application).filter((file) => {
      const text = readFileSync(file, "utf8");
      return /from\s+["']node:(http|sqlite|fs)/.test(text) || /from\s+["'][^"']*adapters\//.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
