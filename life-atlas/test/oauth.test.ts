import { describe, expect, it } from "vitest";
import {
  authCodeBody,
  buildAuthorizeUrl,
  needsRefresh,
  parseRedirect,
  redirectMode,
  refreshBody,
  tokenSetFrom,
} from "../src/domain/oauth";

describe("redirectMode", () => {
  it("detects how the code comes back", () => {
    expect(redirectMode("obsidian://oura-auth")).toBe("protocol");
    expect(redirectMode("http://localhost:8723/callback")).toBe("loopback");
    expect(redirectMode("http://127.0.0.1:8723/callback")).toBe("loopback");
    expect(redirectMode("http://localhost/callback")).toBe("manual");
    expect(redirectMode("https://example.com/callback")).toBe("manual");
    expect(redirectMode("not a url")).toBe("manual");
  });
});

describe("buildAuthorizeUrl", () => {
  it("includes all parameters, scopes space-separated", () => {
    const url = new URL(
      buildAuthorizeUrl({ clientId: "cid", redirectUri: "http://localhost:8723/callback", scopes: " daily  heartrate ", state: "s1" }),
    );
    expect(url.origin + url.pathname).toBe("https://cloud.ouraring.com/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "cid",
      redirect_uri: "http://localhost:8723/callback",
      scope: "daily heartrate",
      state: "s1",
    });
  });
});

describe("parseRedirect", () => {
  it("reads a full redirect URL", () => {
    expect(parseRedirect("https://example.com/cb?code=abc&state=s1")).toEqual({ kind: "code", code: "abc", state: "s1" });
  });

  it("reads a query string, a parameter map and a bare code", () => {
    expect(parseRedirect("code=abc&state=s1")).toEqual({ kind: "code", code: "abc", state: "s1" });
    expect(parseRedirect({ action: "oura-auth", code: "abc", state: "s1" })).toEqual({ kind: "code", code: "abc", state: "s1" });
    expect(parseRedirect("  abc  ")).toEqual({ kind: "code", code: "abc", state: null });
  });

  it("reports errors", () => {
    expect(parseRedirect("https://x/cb?error=access_denied&error_description=User+denied")).toEqual({
      kind: "error",
      error: "access_denied",
      description: "User denied",
    });
  });

  it("returns null when there is nothing to use", () => {
    expect(parseRedirect("")).toBeNull();
    expect(parseRedirect("https://x/cb?state=s1")).toBeNull();
  });
});

describe("token requests", () => {
  it("encodes the bodies as forms", () => {
    expect(Object.fromEntries(new URLSearchParams(authCodeBody({ code: "c", redirectUri: "r", clientId: "i", clientSecret: "s" })))).toEqual({
      grant_type: "authorization_code",
      code: "c",
      redirect_uri: "r",
      client_id: "i",
      client_secret: "s",
    });
    expect(Object.fromEntries(new URLSearchParams(refreshBody({ refreshToken: "t", clientId: "i", clientSecret: "s" })))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "t",
      client_id: "i",
      client_secret: "s",
    });
  });

  it("builds a token set with an absolute expiry", () => {
    expect(tokenSetFrom({ access_token: "a", refresh_token: "r", expires_in: 86400 }, 1_000)).toEqual({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: 1_000 + 86_400_000,
    });
  });

  it("keeps the previous refresh token if none is returned", () => {
    expect(tokenSetFrom({ access_token: "a", expires_in: "60" }, 0, "old").refreshToken).toBe("old");
  });

  it("rejects responses without tokens", () => {
    expect(() => tokenSetFrom({ refresh_token: "r" }, 0)).toThrow();
    expect(() => tokenSetFrom({ access_token: "a" }, 0)).toThrow();
    expect(() => tokenSetFrom(null, 0)).toThrow();
  });

  it("refreshes a few minutes before expiry", () => {
    expect(needsRefresh(10 * 60_000, 0)).toBe(false);
    expect(needsRefresh(10 * 60_000, 6 * 60_000)).toBe(true);
    expect(needsRefresh(0, 0)).toBe(true);
  });
});
