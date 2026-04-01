import os from "node:os";
import path from "node:path";

export function getConfigDir(): string {
  return path.join(os.homedir(), ".jobcli");
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), "config.json");
}

export function getServiceName(): string {
  return "jobcli";
}
