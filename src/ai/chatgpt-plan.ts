import { Platform, requestUrl, type App } from "obsidian";
import type * as NodeHttp from "http";
import type * as NodeHttps from "https";
import {
  CHATGPT_API,
  CHATGPT_ISSUER,
  CHATGPT_TOKEN_URL,
  SseReader,
  authorizeUrl,
  checkIdToken,
  listedModels,
  planErrorMessage,
  readCallback,
  readTokenResponse,
  refreshNeedsSignIn,
  replyEvent,
  type ChatEffort,
  type InputMessage,
  type PlanTokens,
} from "../domain/chat";

/**
 * This device's sign-in to a ChatGPT plan ("Sign in with ChatGPT" for locally hosted apps):
 * the client registered for this device, its host id and the tokens, all in Obsidian's
 * secret storage, which stays on the device. Requests spend the plan's allowance, never an
 * API account. Signing in needs a loopback listener, so only the desktop app can.
 */
const SECRET_ID = "dragonglass-chatgpt-plan";
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** Renew the access token this long before it expires. */
const REFRESH_MARGIN_MS = 2 * 60_000;

interface StoredPlan {
  hostId: string;
  clientId: string | null;
  account: string;
  tokens: PlanTokens | null;
}

export interface PlanStatus {
  /** Whether this device can sign in and chat at all (the desktop app). */
  available: boolean;
  signedIn: boolean;
  account: string;
}

export interface ReplyRequest {
  model: string;
  instructions: string;
  input: InputMessage[];
  /** Left out for the model's own default. */
  reasoning?: { effort: ChatEffort };
}

interface NodeModules {
  http: typeof NodeHttp;
  https: typeof NodeHttps;
}

function nodeModules(): NodeModules | null {
  const required = (globalThis as Record<string, unknown>).require;
  if (typeof required !== "function" || !Platform.isDesktopApp) return null;
  const load = required as (id: string) => unknown;
  return { http: load("http") as typeof NodeHttp, https: load("https") as typeof NodeHttps };
}

export class ChatGptPlan {
  private listeners = new Set<() => void>();
  private refreshing: Promise<PlanTokens> | null = null;
  private models: string[] | null = null;

  constructor(private readonly app: App) {}

  status(): PlanStatus {
    const stored = this.stored();
    return { available: nodeModules() !== null, signedIn: Boolean(stored.tokens), account: stored.account };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Signs in through the browser; resolves once the plan may be used, or rejects with why not. */
  async signIn(): Promise<void> {
    const node = nodeModules();
    if (!node) throw new Error("Signing in to ChatGPT needs the desktop app.");
    const stored = this.stored();
    const state = randomToken();
    const nonce = randomToken();
    const verifier = randomToken(32);
    const challenge = await sha256Base64Url(verifier);
    const { query, redirectUri } = await loopbackCallback(node.http, (redirect) => {
      window.open(authorizeUrl({
        clientId: stored.clientId,
        hostId: stored.hostId,
        redirectUri: redirect,
        state,
        nonce,
        codeChallenge: challenge,
        ...(stored.tokens?.idToken ? { idTokenHint: stored.tokens.idToken } : {}),
      }));
    }, state);
    const callback = readCallback(query, state, stored.clientId);
    if (!callback.ok) throw new Error(callback.error);
    const tokens = readTokenResponse(await this.tokenRequest({
      grant_type: "authorization_code",
      client_id: callback.clientId,
      code: callback.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: CHATGPT_API,
    }), Date.now());
    const account = tokens.idToken ? checkIdToken(tokens.idToken, callback.clientId, nonce, Date.now() / 1000) : "";
    this.models = null;
    this.save({ ...stored, clientId: callback.clientId, account, tokens });
  }

  /** Ends the sign-in on OpenAI's side too; the device's registration stays for the next sign-in. */
  async signOut(): Promise<void> {
    const stored = this.stored();
    if (stored.tokens?.refreshToken && stored.clientId) {
      try {
        const discovery = await requestUrl({ url: `${CHATGPT_ISSUER}/.well-known/openid-configuration`, throw: false });
        const endpoint = (discovery.json as { revocation_endpoint?: unknown } | null)?.revocation_endpoint;
        if (typeof endpoint === "string") {
          await requestUrl({
            url: endpoint,
            method: "POST",
            contentType: "application/x-www-form-urlencoded",
            body: new URLSearchParams({ token: stored.tokens.refreshToken, token_type_hint: "refresh_token", client_id: stored.clientId }).toString(),
            throw: false,
          });
        }
      } catch {
        // Offline: the tokens are forgotten here all the same, and the refresh token expires on its own.
      }
    }
    this.models = null;
    this.save({ ...stored, account: "", tokens: null });
  }

  /** The models already asked for this sign-in, without asking; `null` until they are. */
  knownModels(): string[] | null {
    return this.models;
  }

  /** The models the plan offers, asked once per sign-in. */
  async listModels(): Promise<string[]> {
    if (this.models) return this.models;
    const token = await this.accessToken();
    const response = await requestUrl({ url: `${CHATGPT_API}/models`, headers: { Authorization: `Bearer ${token}` }, throw: false });
    if (response.status < 200 || response.status >= 300) throw new Error(planErrorMessage(response.status, response.text));
    this.models = listedModels(response.json);
    return this.models;
  }

  /**
   * Streams one reply, calling `onText` with each piece as it arrives. Resolves when the reply
   * is complete; rejects if it fails, breaks off or is stopped through `signal`.
   */
  async streamReply(request: ReplyRequest, onText: (text: string) => void, signal: AbortSignal): Promise<void> {
    const node = nodeModules();
    if (!node) throw new Error("Chatting needs the desktop app for now.");
    const token = await this.accessToken();
    const body = JSON.stringify({ ...request, store: false, stream: true });
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      const req = node.https.request(`${CHATGPT_API}/responses`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "Content-Length": new TextEncoder().encode(body).length,
        },
      }, (response) => {
        response.setEncoding("utf8");
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          let text = "";
          response.on("data", (chunk: string) => { text += chunk; });
          response.on("end", () => finish(new Error(planErrorMessage(status, text))));
          return;
        }
        let failure: string | null = null;
        let completed = false;
        const reader = new SseReader((data) => {
          const event = replyEvent(data);
          if (event.type === "delta") onText(event.text);
          else if (event.type === "completed") completed = true;
          else if (event.type === "failed") failure = event.message;
        });
        response.on("data", (chunk: string) => reader.push(chunk));
        response.on("end", () => {
          if (failure) finish(new Error(failure));
          else if (completed) finish();
          else finish(new Error("The reply broke off before it was finished."));
        });
        response.on("error", (error) => finish(error));
      });
      req.on("error", (error) => finish(signal.aborted ? new StoppedError() : new Error(`ChatGPT isn't reachable: ${error.message}`)));
      signal.addEventListener("abort", () => {
        req.destroy();
        finish(new StoppedError());
      }, { once: true });
      req.write(body);
      req.end();
    });
  }

  /** A current access token, renewed first when it is about to expire. */
  private async accessToken(): Promise<string> {
    const stored = this.stored();
    if (!stored.tokens || !stored.clientId) throw new Error("Sign in with ChatGPT in the Chat settings first.");
    if (stored.tokens.expiresAt - REFRESH_MARGIN_MS > Date.now()) return stored.tokens.accessToken;
    // One renewal at a time: the refresh token is replaced each time, so two at once would race.
    this.refreshing ??= this.refresh(stored).finally(() => { this.refreshing = null; });
    return (await this.refreshing).accessToken;
  }

  private async refresh(stored: StoredPlan): Promise<PlanTokens> {
    const previous = stored.tokens!;
    const response = await requestUrl({
      url: CHATGPT_TOKEN_URL,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: stored.clientId!,
        refresh_token: previous.refreshToken,
        resource: CHATGPT_API,
      }).toString(),
      throw: false,
    });
    if (response.status < 200 || response.status >= 300) {
      let error: unknown;
      try {
        error = (JSON.parse(response.text) as { error?: unknown } | null)?.error;
      } catch {
        error = undefined;
      }
      if (typeof error === "string" && refreshNeedsSignIn(error)) {
        this.save({ ...stored, tokens: null });
        throw new Error("The ChatGPT sign-in has run out. Sign in again in the Chat settings.");
      }
      throw new Error(planErrorMessage(response.status, response.text));
    }
    const tokens = readTokenResponse(response.json, Date.now(), previous.refreshToken);
    this.save({ ...stored, tokens: { ...tokens, ...(tokens.idToken || !previous.idToken ? {} : { idToken: previous.idToken }) } });
    return tokens;
  }

  private async tokenRequest(fields: Record<string, string>): Promise<unknown> {
    const response = await requestUrl({
      url: CHATGPT_TOKEN_URL,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams(fields).toString(),
      throw: false,
    });
    if (response.status < 200 || response.status >= 300) throw new Error(planErrorMessage(response.status, response.text));
    return response.json;
  }

  private stored(): StoredPlan {
    const raw = this.app.secretStorage.getSecret(SECRET_ID);
    if (raw) {
      try {
        const value = JSON.parse(raw) as Partial<StoredPlan>;
        if (typeof value.hostId === "string" && value.hostId) {
          return {
            hostId: value.hostId,
            clientId: typeof value.clientId === "string" ? value.clientId : null,
            account: typeof value.account === "string" ? value.account : "",
            tokens: value.tokens && typeof value.tokens.accessToken === "string" ? value.tokens : null,
          };
        }
      } catch {
        // Unreadable: start over with a new host id.
      }
    }
    const fresh: StoredPlan = { hostId: `urn:uuid:${crypto.randomUUID()}`, clientId: null, account: "", tokens: null };
    this.save(fresh, false);
    return fresh;
  }

  private save(plan: StoredPlan, notify = true): void {
    this.app.secretStorage.setSecret(SECRET_ID, JSON.stringify(plan));
    if (notify) for (const listener of this.listeners) listener();
  }
}

/** A reply stopped on request, which isn't a failure to report. */
export class StoppedError extends Error {
  constructor() {
    super("Stopped.");
    this.name = "StoppedError";
  }
}

/**
 * Starts a listener on 127.0.0.1 (any free port) before the browser opens, and resolves
 * with the first callback whose state matches. Gives up after five minutes.
 */
function loopbackCallback(
  http: typeof NodeHttp,
  open: (redirectUri: string) => void,
  state: string,
): Promise<{ query: URLSearchParams; redirectUri: string }> {
  return new Promise((resolve, reject) => {
    let redirectUri = "";
    let timer = 0;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/auth/callback") {
        response.writeHead(404).end();
        return;
      }
      const matches = url.searchParams.get("state") === state;
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><meta charset="utf-8"><title>Dragonglass</title><p style="font:16px system-ui;margin:3em">${
        matches && !url.searchParams.get("error") ? "Signed in. You can close this tab and go back to Obsidian." : "Signing in didn't work. Go back to Obsidian for details."
      }</p>`);
      if (!matches) return;
      window.clearTimeout(timer);
      server.close();
      resolve({ query: url.searchParams, redirectUri });
    });
    server.on("error", (error) => reject(new Error(`Couldn't wait for the sign-in: ${error.message}`)));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Couldn't wait for the sign-in."));
        return;
      }
      redirectUri = `http://127.0.0.1:${address.port}/auth/callback`;
      timer = window.setTimeout(() => {
        server.close();
        reject(new Error("Signing in took too long. Try again."));
      }, SIGN_IN_TIMEOUT_MS);
      open(redirectUri);
    });
  });
}

function randomToken(bytes = 16): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256Base64Url(text: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
