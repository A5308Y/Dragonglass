// OAuth2 authorization-code flow for the Oura Cloud API: the pure parts.

export const AUTHORIZE_URL = "https://cloud.ouraring.com/oauth/authorize";
export const TOKEN_URL = "https://api.ouraring.com/oauth/token";
export const PROTOCOL_ACTION = "oura-auth";

export const DEFAULT_SCOPES = "email personal daily heartrate workout tag session spo2";

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
}

export type RedirectResult =
  | { kind: "code"; code: string; state: string | null }
  | { kind: "error"; error: string; description: string | null };

/**
 * How the authorization code gets back to the plugin:
 * - protocol: `obsidian://oura-auth?...`, via Obsidian's protocol handler
 * - loopback: `http://localhost:<port>/...`, via a short-lived local server
 * - manual: anything else; the user pastes the URL the browser ended up on
 */
export type RedirectMode = "protocol" | "loopback" | "manual";

export function redirectMode(redirectUri: string): RedirectMode {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return "manual";
  }
  if (url.protocol === "obsidian:") return "protocol";
  const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
  if (url.protocol === "http:" && loopbackHosts.includes(url.hostname) && url.port !== "") {
    return "loopback";
  }
  return "manual";
}

export function buildAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  scopes: string;
  state: string;
}): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: params.scopes.trim().split(/\s+/).join(" "),
    state: params.state,
  });
  return `${AUTHORIZE_URL}?${query.toString()}`;
}

/**
 * Read the result from whatever the user or a callback hands us: a full
 * redirect URL, just its query string, a parameter map, or a bare code.
 */
export function parseRedirect(input: string | Record<string, string>): RedirectResult | null {
  const params = typeof input === "string" ? paramsFromText(input) : new URLSearchParams(input);
  if (params === null) return null;

  const error = params.get("error");
  if (error) return { kind: "error", error, description: params.get("error_description") };

  const code = params.get("code");
  if (code) return { kind: "code", code, state: params.get("state") };
  return null;
}

function paramsFromText(text: string): URLSearchParams | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const queryStart = trimmed.indexOf("?");
  if (queryStart >= 0) return new URLSearchParams(trimmed.slice(queryStart + 1).split("#")[0]);
  if (trimmed.includes("=")) return new URLSearchParams(trimmed);
  return new URLSearchParams({ code: trimmed });
}

export function authCodeBody(params: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): string {
  return new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    client_secret: params.clientSecret,
  }).toString();
}

export function refreshBody(params: {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
}): string {
  return new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
    client_id: params.clientId,
    client_secret: params.clientSecret,
  }).toString();
}

/**
 * Turn a token endpoint response into a TokenSet. Oura rotates refresh tokens,
 * but if a response leaves one out, the previous one stays valid.
 */
export function tokenSetFrom(json: unknown, now: number, previousRefreshToken?: string): TokenSet {
  if (typeof json !== "object" || json === null) throw new Error("Empty token response");
  const r = json as Record<string, unknown>;
  const accessToken = r.access_token;
  const refreshToken = typeof r.refresh_token === "string" ? r.refresh_token : previousRefreshToken;
  const expiresIn = typeof r.expires_in === "number" ? r.expires_in : Number(r.expires_in);
  if (typeof accessToken !== "string" || accessToken === "") {
    throw new Error("Token response has no access_token");
  }
  if (!refreshToken) throw new Error("Token response has no refresh_token");
  return {
    accessToken,
    refreshToken,
    expiresAt: now + (Number.isFinite(expiresIn) ? expiresIn : 0) * 1000,
  };
}

/** Refresh a few minutes early so a sync never starts with a dying token. */
export function needsRefresh(expiresAt: number, now: number, skewMs = 5 * 60_000): boolean {
  return now >= expiresAt - skewMs;
}
