import { type App, requestUrl } from "obsidian";
import {
  TOKEN_URL,
  authCodeBody,
  needsRefresh,
  refreshBody,
  tokenSetFrom,
  type TokenSet,
} from "../domain/oauth";
import type { LifeAtlasSettings } from "../domain/settings";

// Fixed secret-storage ids for the tokens the plugin manages itself. Client ID
// and secret are user-chosen secrets referenced from the settings.
const ACCESS_TOKEN_ID = "oura-access-token";
const REFRESH_TOKEN_ID = "oura-refresh-token";

export class OuraAuthError extends Error {}

export class OuraAuth {
  private refreshing: Promise<string> | null = null;

  constructor(
    private readonly app: App,
    private readonly settings: () => LifeAtlasSettings,
    private readonly save: () => Promise<void>,
  ) {}

  isConnected(): boolean {
    return this.secret(REFRESH_TOKEN_ID) !== null;
  }

  credentials(): { clientId: string; clientSecret: string } {
    const s = this.settings();
    // Trimmed: a pasted ID with a trailing newline makes Oura reject the request.
    const clientId = s.clientIdSecret ? this.secret(s.clientIdSecret)?.trim() : null;
    const clientSecret = s.clientSecretSecret ? this.secret(s.clientSecretSecret)?.trim() : null;
    if (!clientId || !clientSecret) {
      throw new OuraAuthError("Set the Oura client ID and client secret in the Dragonglass settings first.");
    }
    return { clientId, clientSecret };
  }

  async exchangeCode(code: string): Promise<void> {
    const { clientId, clientSecret } = this.credentials();
    const json = await this.postToken(
      authCodeBody({ code, redirectUri: this.settings().redirectUri, clientId, clientSecret }),
    );
    await this.store(tokenSetFrom(json, Date.now()));
  }

  /** A valid access token, refreshed when close to expiry or when `force` is set. */
  async accessToken(force: boolean): Promise<string> {
    const access = this.secret(ACCESS_TOKEN_ID);
    const expiresAt = this.settings().tokenExpiresAt ?? 0;
    if (!force && access && !needsRefresh(expiresAt, Date.now())) return access;

    // Concurrent callers share one refresh: Oura rotates the refresh token,
    // so a second parallel refresh would use an already-spent one.
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  async disconnect(): Promise<void> {
    this.app.secretStorage.setSecret(ACCESS_TOKEN_ID, "");
    this.app.secretStorage.setSecret(REFRESH_TOKEN_ID, "");
    this.settings().tokenExpiresAt = null;
    await this.save();
  }

  private async refresh(): Promise<string> {
    const refreshToken = this.secret(REFRESH_TOKEN_ID);
    if (!refreshToken) throw new OuraAuthError("Not connected to Oura. Connect in the Dragonglass settings.");
    const { clientId, clientSecret } = this.credentials();
    let json: unknown;
    try {
      json = await this.postToken(refreshBody({ refreshToken, clientId, clientSecret }));
    } catch (e) {
      if (e instanceof OuraAuthError) {
        await this.disconnect();
        throw new OuraAuthError(`Oura session expired, please reconnect in the settings. (${e.message})`);
      }
      throw e;
    }
    const tokens = tokenSetFrom(json, Date.now(), refreshToken);
    await this.store(tokens);
    return tokens.accessToken;
  }

  private async postToken(body: string): Promise<unknown> {
    const response = await requestUrl({
      url: TOKEN_URL,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body,
      throw: false,
    });
    if (response.status >= 400) {
      // 4xx from the token endpoint means the grant or the credentials are bad.
      const message = `Token request failed (${response.status}): ${response.text.slice(0, 200)}`;
      if (response.status < 500) throw new OuraAuthError(message);
      throw new Error(message);
    }
    return response.json;
  }

  private async store(tokens: TokenSet): Promise<void> {
    this.app.secretStorage.setSecret(ACCESS_TOKEN_ID, tokens.accessToken);
    this.app.secretStorage.setSecret(REFRESH_TOKEN_ID, tokens.refreshToken);
    this.settings().tokenExpiresAt = tokens.expiresAt;
    await this.save();
  }

  private secret(id: string): string | null {
    const value = this.app.secretStorage.getSecret(id);
    return value ? value : null;
  }
}
