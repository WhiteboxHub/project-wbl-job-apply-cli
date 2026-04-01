import os from "node:os";
import path from "node:path";

export function getConfigDir(): string {
  return path.join(os.homedir(), ".wbox");
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), "config.json");
}

export function getSecretsFallbackPath(): string {
  return path.join(getConfigDir(), "secrets.enc");
}

export function getServiceName(): string {
  return "wbox";
}
