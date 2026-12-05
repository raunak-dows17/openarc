import { execFileSync } from "node:child_process";
import { statfsSync } from "node:fs";
import { arch, cpus, freemem, homedir, platform, totalmem } from "node:os";
import type { HardwareProfile } from "../../domain/entities";

interface DisplayInfo {
  _name?: string;
  sppci_model?: string;
  sppci_cores?: string | number;
  spdisplays_vram?: string;
  spdisplays_vram_shared?: string;
}

function parseBytes(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const match = /([\d.]+)\s*(GB|MB|KB)/i.exec(value);
  if (!match) return undefined;
  const amount = Number.parseFloat(match[1] ?? "0");
  const unit = match[2]?.toUpperCase();
  if (unit === "GB") return Math.round(amount * 1024 ** 3);
  if (unit === "MB") return Math.round(amount * 1024 ** 2);
  return Math.round(amount * 1024);
}

function detectMacGpu(): Pick<HardwareProfile, "gpuModel" | "gpuVramBytes" | "unifiedMemory"> {
  try {
    const raw = execFileSync("system_profiler", ["SPDisplaysDataType", "-json"], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = JSON.parse(raw) as { SPDisplaysDataType?: DisplayInfo[] };
    const info = parsed.SPDisplaysDataType?.[0];
    if (!info) return {};
    const model = info.sppci_model?.trim() || info._name?.trim();
    const vram = parseBytes(info.spdisplays_vram) ?? parseBytes(info.spdisplays_vram_shared);
    const unified = platform() === "darwin" && arch() === "arm64" && Boolean(model?.includes("Apple"));
    return {
      ...(model ? { gpuModel: model } : {}),
      ...(vram ? { gpuVramBytes: vram } : {}),
      ...(unified ? { unifiedMemory: true } : {}),
    };
  } catch {
    return {};
  }
}

function detectNvidiaGpu(): Pick<HardwareProfile, "gpuModel" | "gpuVramBytes"> {
  try {
    const raw = execFileSync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
      { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] },
    );
    const first = raw.split("\n")[0]?.trim();
    if (!first) return {};
    const [name, memory] = first.split(",").map((part) => part.trim());
    const megabytes = memory ? Number(memory) : undefined;
    return {
      ...(name ? { gpuModel: name } : {}),
      ...(megabytes && Number.isFinite(megabytes)
        ? { gpuVramBytes: Math.round(megabytes * 1024 ** 2) }
        : {}),
    };
  } catch {
    return {};
  }
}

function detectDisk(): Pick<HardwareProfile, "diskFreeBytes" | "diskTotalBytes"> {
  try {
    const stats = statfsSync(homedir());
    return {
      diskFreeBytes: Number(stats.bavail) * Number(stats.bsize),
      diskTotalBytes: Number(stats.blocks) * Number(stats.bsize),
    };
  } catch {
    return {};
  }
}

export class SystemProfiler {
  profile(): HardwareProfile {
    const cores = cpus();
    const gpu = platform() === "darwin" ? detectMacGpu() : detectNvidiaGpu();
    const disk = detectDisk();
    return {
      totalRamBytes: totalmem(),
      freeRamBytes: freemem(),
      cpuModel: cores[0]?.model?.trim() ?? "unknown CPU",
      platform: platform(),
      arch: arch(),
      cores: cores.length,
      ...gpu,
      ...disk,
    };
  }
}
