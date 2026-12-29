import type { SecretResolver } from "@lumi-desktop/engine-core";
import type { ByokProviderId } from "@lumi-desktop/shared";

/**
 * 内存级本地密钥仓库（运行时驻留于 Daemon 内存，绝不落明文到 SQLite 或注入 Agent 子进程 env）。
 * 在 Electron 桌面端运行时，由 Main 进程通过 macOS Keychain (safeStorage) 解密后注入。
 */
export class InMemorySecretStore implements SecretResolver {
  private readonly providerKeys = new Map<ByokProviderId, string>();
  private lumipathToken: string | undefined;

  setProviderApiKey(provider: ByokProviderId, apiKey: string | undefined): void {
    const trimmed = apiKey?.trim();
    if (!trimmed) {
      this.providerKeys.delete(provider);
      return;
    }
    this.providerKeys.set(provider, trimmed);
  }

  getProviderApiKey(provider: ByokProviderId): string | undefined {
    return this.providerKeys.get(provider);
  }

  hasProviderApiKey(provider: ByokProviderId): boolean {
    return this.providerKeys.has(provider);
  }

  setLumipathToken(token: string | undefined): void {
    const trimmed = token?.trim();
    this.lumipathToken = trimmed || undefined;
  }

  getLumipathToken(): string | undefined {
    return this.lumipathToken;
  }
}
