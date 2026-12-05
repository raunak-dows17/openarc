import { isAbsolute, join, relative, resolve } from "node:path";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import type { Workspace } from "../../domain/ports/platform";
import { ToolError } from "../../domain/errors";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".cache", "coverage"]);
const MAX_READ_BYTES = 400_000;
const MAX_WALK_FILES = 4000;

function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? "";
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        source += ".*";
        index += 1;
        if (pattern[index + 1] === "/") index += 1;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

export class LocalWorkspace implements Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  resolvePath(input: string): string {
    if (input.includes("\0")) throw new ToolError("Invalid path.");
    const absolute = isAbsolute(input) ? resolve(input) : resolve(this.root, input);
    const rel = relative(this.root, absolute);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new ToolError(
        `Path escapes the workspace: ${input}`,
        `The workspace is ${this.root}. Use a relative path inside it.`,
      );
    }
    return absolute;
  }

  async read(path: string, options: { offset?: number; limit?: number } = {}): Promise<string> {
    const absolute = this.resolvePath(path);
    const info = await stat(absolute).catch(() => undefined);
    if (!info) throw new ToolError(`File not found: ${path}`);
    if (info.isDirectory()) throw new ToolError(`That is a directory: ${path}`);
    if (info.size > MAX_READ_BYTES) {
      throw new ToolError(
        `File is too large (${info.size} bytes).`,
        "Use shell.run with head/tail, or fs.grep to find the relevant part.",
      );
    }
    const content = await readFile(absolute, "utf8");
    if (!options.offset && !options.limit) return content;
    const lines = content.split("\n");
    const start = Math.max(0, (options.offset ?? 1) - 1);
    const end = options.limit ? start + options.limit : lines.length;
    return lines.slice(start, end).join("\n");
  }

  async write(path: string, content: string): Promise<{ bytes: number; path: string }> {
    const absolute = this.resolvePath(path);
    await mkdir(join(absolute, ".."), { recursive: true });
    await writeFile(absolute, content, "utf8");
    return { bytes: Buffer.byteLength(content, "utf8"), path: relative(this.root, absolute) };
  }

  async edit(path: string, oldText: string, newText: string): Promise<{ replacements: number; path: string }> {
    if (!oldText) throw new ToolError("oldText must not be empty.");
    const absolute = this.resolvePath(path);
    const content = await readFile(absolute, "utf8").catch(() => {
      throw new ToolError(`File not found: ${path}`);
    });
    const occurrences = content.split(oldText).length - 1;
    if (occurrences === 0) {
      throw new ToolError(
        "oldText was not found in the file.",
        "Read the file first and copy the exact text, including indentation.",
      );
    }
    if (occurrences > 1) {
      throw new ToolError(
        `oldText appears ${occurrences} times; the edit would be ambiguous.`,
        "Include more surrounding lines so the match is unique.",
      );
    }
    await writeFile(absolute, content.replace(oldText, newText), "utf8");
    return { replacements: 1, path: relative(this.root, absolute) };
  }

  async list(pattern: string, limit = 200): Promise<string[]> {
    const files = await this.walk(MAX_WALK_FILES);
    const regex = globToRegExp(pattern || "**/*");
    return files
      .map((file) => relative(this.root, file))
      .filter((file) => regex.test(file))
      .sort()
      .slice(0, limit);
  }

  async grep(pattern: string, options: { glob?: string; limit?: number } = {}): Promise<string[]> {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "i");
    } catch (error) {
      throw new ToolError(`Invalid regular expression: ${pattern}`, String(error));
    }
    const limit = options.limit ?? 80;
    const files = await this.walk(MAX_WALK_FILES);
    const matches: string[] = [];

    for (const file of files) {
      if (matches.length >= limit) break;
      const rel = relative(this.root, file);
      if (options.glob && !globToRegExp(options.glob).test(rel)) continue;
      const info = await stat(file).catch(() => undefined);
      if (!info || info.size > 1_500_000) continue;
      let content: string;
      try {
        content = await readFile(file, "utf8");
      } catch {
        continue;
      }
      if (content.includes("\0")) continue;
      const lines = content.split("\n");
      for (const [index, line] of lines.entries()) {
        if (!regex.test(line)) continue;
        matches.push(`${rel}:${index + 1}: ${line.trim().slice(0, 240)}`);
        if (matches.length >= limit) break;
      }
    }
    return matches;
  }

  private async walk(limit: number): Promise<string[]> {
    const queue: string[] = [this.root];
    const files: string[] = [];
    while (queue.length > 0 && files.length < limit) {
      const dir = queue.shift();
      if (!dir) break;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (files.length >= limit) break;
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".openarc")) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) queue.push(full);
        else if (entry.isFile()) files.push(full);
      }
    }
    return files;
  }
}
