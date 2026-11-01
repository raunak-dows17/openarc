import { cpus, platform, totalmem, arch } from "node:os";
import type { HardwareProfile } from "../../domain/entities";

export class SystemProfiler {
  profile(): HardwareProfile {
    const cores = cpus();
    return {
      totalRamBytes: totalmem(),
      cpuModel: cores[0]?.model?.trim() ?? "unknown CPU",
      platform: platform(),
      arch: arch(),
      cores: cores.length,
    };
  }
}
