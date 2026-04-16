import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import { exists } from "../utils/fs";
import { getConfigDir, getSecretsFallbackPath, getServiceName } from "../utils/platform";
import type { SecretsConfig } from "./types";

const SERVICE = getServiceName();

type SecretKey = keyof SecretsConfig;

interface SecretBackend {
  setSecret(account: SecretKey, value: string): Promise<void>;
  getSecret(account: SecretKey): Promise<string | null>;
  deleteSecret(account: SecretKey): Promise<boolean>;
}

class FileSecretBackend implements SecretBackend {
  private readonly path = getSecretsFallbackPath();

  public async setSecret(account: SecretKey, value: string): Promise<void> {
    const secrets = await this.readSecrets();
    secrets[account] = value;
    await this.writeSecrets(secrets);
  }

  public async getSecret(account: SecretKey): Promise<string | null> {
    const secrets = await this.readSecrets();
    return secrets[account] ?? null;
  }

  public async deleteSecret(account: SecretKey): Promise<boolean> {
    const secrets = await this.readSecrets();
    const existed = account in secrets;
    delete secrets[account];
    await this.writeSecrets(secrets);
    return existed;
  }

  private async readSecrets(): Promise<SecretsConfig> {
    if (!(await exists(this.path))) {
      return {};
    }

    const encrypted = await fs.readFile(this.path, "utf-8");
    if (!encrypted.trim()) {
      return {};
    }

    const { iv, tag, payload } = JSON.parse(encrypted) as {
      iv: string;
      tag: string;
      payload: string;
    };

    const decipher = crypto.createDecipheriv("aes-256-gcm", getFallbackKey(), Buffer.from(iv, "hex"));
    decipher.setAuthTag(Buffer.from(tag, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload, "hex")),
      decipher.final()
    ]);

    return JSON.parse(decrypted.toString("utf-8")) as SecretsConfig;
  }

  private async writeSecrets(secrets: SecretsConfig): Promise<void> {
    await fs.mkdir(getConfigDir(), { recursive: true });
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv("aes-256-gcm", getFallbackKey(), iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(secrets), "utf-8"),
      cipher.final()
    ]);
    const tag = cipher.getAuthTag();

    await fs.writeFile(
      this.path,
      `${JSON.stringify(
        {
          iv: iv.toString("hex"),
          tag: tag.toString("hex"),
          payload: encrypted.toString("hex")
        },
        null,
        2
      )}\n`,
      "utf-8"
    );
  }
}

class KeytarBackend implements SecretBackend {
  public constructor(private readonly keytar: KeytarModule) { }

  public async setSecret(account: SecretKey, value: string): Promise<void> {
    await this.keytar.setPassword(SERVICE, account, value);
  }

  public async getSecret(account: SecretKey): Promise<string | null> {
    return this.keytar.getPassword(SERVICE, account);
  }

  public async deleteSecret(account: SecretKey): Promise<boolean> {
    return this.keytar.deletePassword(SERVICE, account);
  }
}

type KeytarModule = {
  setPassword(service: string, account: string, password: string): Promise<void>;
  getPassword(service: string, account: string): Promise<string | null>;
  deletePassword(service: string, account: string): Promise<boolean>;
};

export class SecretsManager {
  private backendPromise: Promise<SecretBackend> | null = null;

  public async setSecret(account: SecretKey, value: string): Promise<void> {
    const backend = await this.getBackend();
    await backend.setSecret(account, value);
  }

  public async getSecret(account: SecretKey): Promise<string | null> {
    const backend = await this.getBackend();
    return backend.getSecret(account);
  }

  public async deleteSecret(account: SecretKey): Promise<boolean> {
    const backend = await this.getBackend();
    return backend.deleteSecret(account);
  }

  public async loadSecrets(): Promise<SecretsConfig> {
    const [password, openaiApiKey, geminiApiKey, analyticsApiToken, linkedInEmail, linkedInPassword] = await Promise.all([
      this.getSecret("password"),
      this.getSecret("openaiApiKey"),
      this.getSecret("geminiApiKey"),
      this.getSecret("analyticsApiToken"),
      this.getSecret("linkedInEmail"),
      this.getSecret("linkedInPassword")
    ]);

    return {
      password: password ?? undefined,
      openaiApiKey: openaiApiKey ?? undefined,
      geminiApiKey: geminiApiKey ?? undefined,
      analyticsApiToken: analyticsApiToken ?? undefined,
      linkedInEmail: linkedInEmail ?? undefined,
      linkedInPassword: linkedInPassword ?? undefined
    };
  }

  public async clearAllSecrets(): Promise<void> {
    await Promise.all([
      this.deleteSecret("password"),
      this.deleteSecret("openaiApiKey"),
      this.deleteSecret("geminiApiKey"),
      this.deleteSecret("analyticsApiToken"),
      this.deleteSecret("linkedInEmail"),
      this.deleteSecret("linkedInPassword")
    ]);
  }

  private async getBackend(): Promise<SecretBackend> {
    if (!this.backendPromise) {
      this.backendPromise = this.createBackend();
    }

    return this.backendPromise;
  }

  private async createBackend(): Promise<SecretBackend> {
    try {
      const imported = require("keytar") as { default?: KeytarModule } & KeytarModule;
      const keytar = imported.default ?? imported;
      if (
        typeof keytar.getPassword === "function" &&
        typeof keytar.setPassword === "function" &&
        typeof keytar.deletePassword === "function"
      ) {
        return new KeytarBackend(keytar);
      }
    } catch {
      // fall back to encrypted local file
    }

    return new FileSecretBackend();
  }
}

function getFallbackKey(): Buffer {
  return crypto.scryptSync(
    `${SERVICE}:${os.userInfo().username}:${os.hostname()}`,
    SERVICE,
    32
  );
}
