import keytar from "keytar";
import { getServiceName } from "../utils/platform";
import type { SecretsConfig } from "./types";

const SERVICE = getServiceName();

type SecretKey = keyof SecretsConfig;

export class SecretsManager {
  public async setSecret(account: SecretKey, value: string): Promise<void> {
    await keytar.setPassword(SERVICE, account, value);
  }

  public async getSecret(account: SecretKey): Promise<string | null> {
    return keytar.getPassword(SERVICE, account);
  }

  public async deleteSecret(account: SecretKey): Promise<boolean> {
    return keytar.deletePassword(SERVICE, account);
  }

  public async loadSecrets(): Promise<SecretsConfig> {
    const [password, openaiApiKey, geminiApiKey, analyticsApiToken] =
      await Promise.all([
        this.getSecret("password"),
        this.getSecret("openaiApiKey"),
        this.getSecret("geminiApiKey"),
        this.getSecret("analyticsApiToken")
      ]);

    return {
      password: password ?? undefined,
      openaiApiKey: openaiApiKey ?? undefined,
      geminiApiKey: geminiApiKey ?? undefined,
      analyticsApiToken: analyticsApiToken ?? undefined
    };
  }

  public async clearAllSecrets(): Promise<void> {
    await Promise.all([
      this.deleteSecret("password"),
      this.deleteSecret("openaiApiKey"),
      this.deleteSecret("geminiApiKey"),
      this.deleteSecret("analyticsApiToken")
    ]);
  }
}
