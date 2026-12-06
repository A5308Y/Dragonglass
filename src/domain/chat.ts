/**
 * Chats with a model on the user's ChatGPT plan: the conversation note's format, and the
 * pure parts of signing in and of reading a streamed reply. The note is the conversation:
 * what it holds is what the next turn sends, so it can be edited by hand.
 *
 *     ---
 *     dragonglass: chat
 *     model: gpt-6.2-sol
 *     created: 2026-12-05T14:03
 *     ---
 *
 *     ## You
 *
 *     The question.
 *
 *     ## ChatGPT · gpt-6.2-sol
 *
 *     The reply.
 *
 * Only `## You` and `## ChatGPT` lines outside code blocks start a turn; headings written
 * in a turn are moved two levels down when it is saved, so they never look like one.
 * Anything above the first turn is the person's own and is never sent.
 */

import { actionDetails } from "./project-export";
import { plainTitle } from "./text";
import type { Action, ActionStatus, ProjectStatus } from "./types";

export interface ChatSettings {
  /** The folder conversation notes are written to. */
  directory: string;
  /** The model a new conversation uses; empty takes the first the plan lists. */
  model: string;
  /** How hard the model thinks before replying (`reasoning.effort`); empty leaves it to the model. */
  effort: ChatEffort | "";
}

/**
 * The thinking efforts the chat offers. The plan's route takes `reasoning.effort` (tested Dec 2026: `high`
 * thought, `low` and the default didn't); a model that refuses a level says so in its error.
 */
export const CHAT_EFFORTS = ["low", "medium", "high"] as const;
export type ChatEffort = (typeof CHAT_EFFORTS)[number];

export function isChatEffort(value: unknown): value is ChatEffort {
  return typeof value === "string" && (CHAT_EFFORTS as readonly string[]).includes(value);
}

export const DEFAULT_CHAT: ChatSettings = { directory: "Chats", model: "", effort: "" };

export function parseChatSettings(value: unknown): ChatSettings {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const directory = typeof saved.directory === "string" ? saved.directory.trim().replace(/^\/+|\/+$/g, "") : "";
  return {
    directory: directory || DEFAULT_CHAT.directory,
    model: typeof saved.model === "string" ? saved.model.trim() : DEFAULT_CHAT.model,
    effort: isChatEffort(saved.effort) ? saved.effort : DEFAULT_CHAT.effort,
  };
}

export type ChatRole = "user" | "assistant";

export interface ChatTurn {
  role: ChatRole;
  text: string;
  /** The model that wrote an assistant turn, when its heading names one. */
  model?: string;
}

/** The frontmatter value marking a conversation note. */
export const CHAT_NOTE_KIND = "chat";
const USER_HEADING = "## You";
const ASSISTANT_HEADING = "## ChatGPT";
const TURN_HEADING = /^## (You|ChatGPT)(?: · (.+?))?\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** The turns of a conversation note; text before the first turn and empty turns are left out. */
export function parseChatTurns(markdown: string): ChatTurn[] {
  const turns: ChatTurn[] = [];
  let current: { role: ChatRole; model?: string; lines: string[] } | null = null;
  let fence: string | null = null;
  const finish = () => {
    if (!current) return;
    const text = current.lines.join("\n").trim();
    if (text) turns.push({ role: current.role, text, ...(current.model ? { model: current.model } : {}) });
  };
  for (const line of withoutFrontmatter(markdown).split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) fence = fence === null ? fenceMatch[1]! : fence === fenceMatch[1] ? null : fence;
    const heading = fence === null && !fenceMatch ? TURN_HEADING.exec(line) : null;
    if (heading) {
      finish();
      const model = heading[2]?.trim();
      current = { role: heading[1] === "You" ? "user" : "assistant", lines: [], ...(model ? { model } : {}) };
    } else if (current) {
      current.lines.push(line);
    }
  }
  finish();
  return turns;
}

function withoutFrontmatter(markdown: string): string {
  const text = markdown.replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return text;
  const end = text.indexOf("\n---", 4);
  if (end < 0) return text;
  const after = text.indexOf("\n", end + 4);
  return after < 0 ? "" : text.slice(after + 1);
}

/**
 * A turn as Markdown to append to the note: its heading, then its text with level-one and
 * level-two headings outside code blocks moved two levels down.
 */
export function chatTurnMarkdown(turn: ChatTurn): string {
  const heading = turn.role === "user" ? USER_HEADING : `${ASSISTANT_HEADING}${turn.model ? ` · ${turn.model}` : ""}`;
  return `\n${heading}\n\n${demoteHeadings(turn.text.trim())}\n`;
}

export function demoteHeadings(text: string): string {
  let fence: string | null = null;
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      fence = fence === null ? fenceMatch[1]! : fence === fenceMatch[1] ? null : fence;
      return line;
    }
    return fence === null && /^#{1,2} /.test(line) ? `##${line}` : line;
  }).join("\n");
}

/** A new conversation note: frontmatter (with the notes attached so far), then its first turn. */
export function newChatNote(model: string, created: string, first: ChatTurn, attached: readonly string[] = []): string {
  const list = attachedProperty(attached).map((link) => `\n  - ${JSON.stringify(link)}`).join("");
  return `---\ndragonglass: ${CHAT_NOTE_KIND}\nmodel: ${yamlScalar(model)}\ncreated: ${created}\n`
    + `${list ? `${ATTACHED_PROPERTY}:${list}\n` : ""}---\n${chatTurnMarkdown(first)}`;
}

// ATTACHED NOTES

/**
 * The property listing the notes a conversation is about, as wiki links. They are read again
 * for every reply, so the model sees them as they are now, and sent with the instructions,
 * never written into the conversation. ("context" is taken: it is an Action's context.)
 */
export const ATTACHED_PROPERTY = "attached";

/** The link texts in an `attached` property (one link or a list): no brackets, alias or heading, each once. */
export function attachedLinks(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  const links: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") continue;
    const inner = entry.trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "");
    const link = inner.split("|")[0]!.split("#")[0]!.trim();
    if (link && !links.includes(link)) links.push(link);
  }
  return links;
}

/** Link texts as the property's values. */
export function attachedProperty(links: readonly string[]): string[] {
  return attachedLinks(links.map((link) => `[[${link}]]`)).map((link) => `[[${link}]]`);
}

/** A rough token count (four characters each), enough to show what attaching something costs. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface AttachedText {
  /** The name the model and the person know it by. */
  name: string;
  text: string;
}

/**
 * A Project as a chat sees it when its note is attached: Purpose, Desired outcome, its open Actions,
 * and the same for each open sub-project (the tree of "Export for reading", without finished work).
 * Built from the index for every reply, so it is as current as the Project page.
 */
export interface ProjectBrief {
  title: string;
  status: ProjectStatus;
  purpose: string;
  desiredOutcome: string;
  actions: readonly Action[];
  children: readonly ProjectBrief[];
}

const BRIEF_STATUS: Record<ProjectStatus, string> = {
  active: "Active", backlog: "Backlog", someday: "Someday/Maybe", completed: "Completed", cancelled: "Cancelled",
};

const BRIEF_ACTION_STATUS: Record<ActionStatus, string> = {
  next: "Next", waiting: "Waiting", scheduled: "Scheduled", done: "Done", cancelled: "Cancelled",
};

/** The Project brief as Markdown: a heading per Project, deeper for each level of sub-project. */
export function projectBriefText(brief: ProjectBrief, depth = 0): string {
  const level = "#".repeat(Math.min(depth + 1, 6));
  const parts = [`${level} ${depth === 0 ? "Project" : "Sub-project"}: ${brief.title} (${BRIEF_STATUS[brief.status]})`];
  if (brief.purpose.trim()) parts.push(`Purpose: ${brief.purpose.trim()}`);
  if (brief.desiredOutcome.trim()) parts.push(`Desired outcome: ${brief.desiredOutcome.trim()}`);
  parts.push(brief.actions.length === 0
    ? "No open Actions."
    : `Actions:\n${brief.actions.map(briefActionLine).join("\n")}`);
  return [parts.join("\n\n"), ...brief.children.map((child) => projectBriefText(child, depth + 1))].join("\n\n");
}

function briefActionLine(action: Action): string {
  const details = [
    action.context ? `context ${action.context}` : "",
    action.focus ? "in focus" : "",
    ...actionDetails(action),
  ].filter(Boolean);
  return `- ${BRIEF_ACTION_STATUS[action.status]}: ${plainTitle(action.title)}${details.length ? ` (${details.join("; ")})` : ""}`;
}

/** The instructions with the attached notes after them; every reply sends them again. */
export function instructionsWithAttached(instructions: string, attached: readonly AttachedText[]): string {
  if (attached.length === 0) return instructions;
  const notes = attached.map((note) =>
    `<note name=${JSON.stringify(note.name)}>\n${note.text.trim().replace(/<\/note>/gi, "<\\/note>")}\n</note>`);
  return `${instructions}\n\nThe user attached these notes from their vault, as they are now. `
    + `Use them where they help, and name the note you draw on.\n\n${notes.join("\n\n")}`;
}

function yamlScalar(value: string): string {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : JSON.stringify(value);
}

/** A conversation's title, from its first question: one line, at most `max` characters. */
export function chatTitle(text: string, max = 60): string {
  const line = text.replace(/[`*_>#[\]]/g, "").split("\n").map((part) => part.trim()).find(Boolean) ?? "";
  const plain = line.replace(/\s+/g, " ");
  if (!plain) return "Chat";
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

/** The note's file name (without `.md`): the day, then the title without characters file names can't hold. */
export function chatFileName(day: string, title: string): string {
  const safe = title.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return `${day} ${safe || "Chat"}`.slice(0, 120).trim();
}

export type InputPart = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
export interface InputMessage {
  role: ChatRole;
  content: string | InputPart[];
}

/** An attached picture as sent: its name and the file as a data URL. */
export interface ChatImage {
  name: string;
  dataUrl: string;
}

/**
 * The conversation as the Responses API's `input`: the attached pictures first (one message, sent
 * again with every reply, like the attached notes), then every turn, oldest first.
 */
export function responsesInput(turns: readonly ChatTurn[], images: readonly ChatImage[] = []): InputMessage[] {
  const messages: InputMessage[] = turns.map((turn) => ({ role: turn.role, content: turn.text }));
  if (images.length === 0) return messages;
  const parts: InputPart[] = [{ type: "input_text", text: "Pictures attached to this chat, as they are now:" }];
  for (const image of images) {
    parts.push({ type: "input_text", text: `Picture “${image.name}”:` }, { type: "input_image", image_url: image.dataUrl });
  }
  return [{ role: "user", content: parts }, ...messages];
}

/** The picture types the model reads, by file extension, with their MIME types. */
export const CHAT_IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};

/** Larger pictures stay unsent (the chip says so); every reply would send them again. */
export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;

/** What a picture roughly costs per reply; the real count depends on its size, which isn't read for the chip. */
export const IMAGE_TOKEN_ESTIMATE = 1000;

export function isChatImage(extension: string): boolean {
  return Object.hasOwn(CHAT_IMAGE_TYPES, extension.toLowerCase());
}

export function imageDataUrl(extension: string, base64: string): string {
  return `data:${CHAT_IMAGE_TYPES[extension.toLowerCase()] ?? "application/octet-stream"};base64,${base64}`;
}

/** What every conversation is told; the plan's preview takes `instructions`, not a system message. */
export function chatInstructions(today: string): string {
  return `You are a helpful assistant in the user's Obsidian vault. Today is ${today}. Answer in Markdown; `
    + "use the language the user writes in.";
}

// SIGNING IN (https://developers.openai.com/siwc/token-sharing-open-source)

export const CHATGPT_ISSUER = "https://auth.openai.com";
export const CHATGPT_AUTHORIZE_URL = `${CHATGPT_ISSUER}/api/accounts/authorize`;
export const CHATGPT_TOKEN_URL = `${CHATGPT_ISSUER}/api/accounts/oauth/token`;
export const CHATGPT_API = "https://api.openai.com/v1";
export const CHATGPT_SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
/** The scope that lets requests spend the plan; a sign-in without it is useless here. */
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
/** The first sign-in registers this device's client through this id; later ones use the issued one. */
export const DYNAMIC_CLIENT_ID = "dynamic_agent_client";

export interface AuthorizeRequest {
  /** The issued client id, or none for the first sign-in, which registers one. */
  clientId: string | null;
  hostId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  /** The last ID token, so a returning sign-in can skip choosing the account. */
  idTokenHint?: string;
}

export function authorizeUrl(request: AuthorizeRequest): string {
  const params = new URLSearchParams({
    client_id: request.clientId ?? DYNAMIC_CLIENT_ID,
    ...(request.clientId ? {} : { agent_name_hint: "Dragonglass" }),
    ext_agent_host_id: request.hostId,
    response_type: "code",
    redirect_uri: request.redirectUri,
    scope: CHATGPT_SCOPES,
    resource: CHATGPT_API,
    state: request.state,
    nonce: request.nonce,
    code_challenge: request.codeChallenge,
    code_challenge_method: "S256",
    ...(request.idTokenHint ? { id_token_hint: request.idTokenHint } : {}),
  });
  return `${CHATGPT_AUTHORIZE_URL}?${params.toString()}`;
}

export type CallbackResult =
  | { ok: true; code: string; clientId: string }
  | { ok: false; error: string };

/** Reads the loopback callback's query: the state must match, and a registration must carry its client id. */
export function readCallback(query: URLSearchParams, expectedState: string, savedClientId: string | null): CallbackResult {
  if (query.get("state") !== expectedState) return { ok: false, error: "The sign-in answer didn't belong to this sign-in. Try again." };
  const error = query.get("error");
  if (error) return { ok: false, error: error === "access_denied" ? "Signing in was cancelled." : `Signing in failed: ${error}.` };
  const code = query.get("code");
  if (!code) return { ok: false, error: "The sign-in answer carried no code. Try again." };
  const issued = query.get("client_id");
  if (savedClientId) {
    if (issued && issued !== savedClientId) return { ok: false, error: "ChatGPT answered for a different app registration. Sign out and in again." };
    return { ok: true, code, clientId: savedClientId };
  }
  if (!issued || issued === DYNAMIC_CLIENT_ID) return { ok: false, error: "ChatGPT didn't finish registering Dragonglass. Try again." };
  return { ok: true, code, clientId: issued };
}

export interface PlanTokens {
  accessToken: string;
  refreshToken: string;
  /** When the access token expires, in milliseconds since the epoch. */
  expiresAt: number;
  scopes: string[];
  idToken?: string;
}

/** A token endpoint answer, or why it can't be used. `now` is in milliseconds. */
export function readTokenResponse(body: unknown, now: number, previousRefreshToken = ""): PlanTokens {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const accessToken = typeof value.access_token === "string" ? value.access_token : "";
  if (!accessToken) throw new Error("ChatGPT's sign-in answer carried no access token.");
  const scopes = typeof value.scope === "string" ? value.scope.split(/\s+/).filter(Boolean) : [];
  if (!scopes.includes(PLAN_SCOPE)) throw new Error("Using your ChatGPT plan wasn't allowed in this sign-in.");
  const refreshToken = typeof value.refresh_token === "string" ? value.refresh_token : previousRefreshToken;
  if (!refreshToken) throw new Error("ChatGPT's sign-in answer carried no refresh token.");
  const expiresIn = typeof value.expires_in === "number" && value.expires_in > 0 ? value.expires_in : 3600;
  return {
    accessToken,
    refreshToken,
    expiresAt: now + expiresIn * 1000,
    scopes,
    ...(typeof value.id_token === "string" ? { idToken: value.id_token } : {}),
  };
}

/** A JWT's claims, unverified. */
export function jwtClaims(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("The ID token couldn't be read.");
  const base64 = payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=");
  const json = decodeURIComponent(Array.from(atob(base64), (char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`).join(""));
  const claims: unknown = JSON.parse(json);
  if (!claims || typeof claims !== "object") throw new Error("The ID token couldn't be read.");
  return claims as Record<string, unknown>;
}

/**
 * Checks the ID token of a sign-in and returns the account's email (or its id). The token
 * comes straight from the token endpoint over TLS, which OpenID Connect allows in place of
 * checking its signature; issuer, audience, nonce and expiry are still checked.
 */
export function checkIdToken(idToken: string, clientId: string, nonce: string, nowSeconds: number): string {
  const claims = jwtClaims(idToken);
  if (claims.iss !== CHATGPT_ISSUER) throw new Error("The sign-in came from an unexpected issuer.");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(clientId)) throw new Error("The sign-in was meant for a different app.");
  if (claims.nonce !== nonce) throw new Error("The sign-in answer didn't belong to this sign-in. Try again.");
  if (typeof claims.exp === "number" && claims.exp < nowSeconds - 60) throw new Error("The sign-in had already expired. Try again.");
  return typeof claims.email === "string" ? claims.email : typeof claims.sub === "string" ? claims.sub : "";
}

/** Whether a failed refresh means signing in again (rather than trying later). */
export function refreshNeedsSignIn(error: string): boolean {
  return ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]
    .includes(error);
}

/** The ids of the models a plan lists, from `GET /v1/models`. */
export function listedModels(body: unknown): string[] {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const entries = Array.isArray(value.models) ? value.models : Array.isArray(value.data) ? value.data : [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const model = entry as Record<string, unknown>;
    if (model.visibility !== undefined && model.visibility !== "list") return [];
    const id = typeof model.id === "string" ? model.id : typeof model.slug === "string" ? model.slug : "";
    return id ? [id] : [];
  });
}

/** A message for an error the plan route answers with, before or instead of a reply. */
export function planErrorMessage(status: number, body: string): string {
  let code = "";
  let detail = "";
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown; message?: unknown }; detail?: unknown };
    code = typeof parsed.error?.code === "string" ? parsed.error.code : "";
    detail = typeof parsed.error?.message === "string" ? parsed.error.message : typeof parsed.detail === "string" ? parsed.detail : "";
  } catch {
    detail = body.slice(0, 200);
  }
  const known = planCodeMessage(code, detail);
  if (known) return known;
  if (status === 401) return "ChatGPT no longer accepts this sign-in. Sign in again in the Chat settings.";
  // The server's own text may end in a full stop already.
  return `ChatGPT answered ${status}${detail ? `: ${detail}` : "."}`;
}

/** A message for one of the plan route's error codes, which come before a reply or end one midway. */
function planCodeMessage(code: string, detail: string): string | null {
  switch (code) {
    case "subscription_sharing_usage_limit_exceeded":
      return "A usage limit is reached: your plan's (shared with ChatGPT, Codex and other apps) or the one set for this app. "
        + "ChatGPT shows what is left and when it resets under Settings → Usage.";
    case "subscription_sharing_user_not_eligible":
      return "This ChatGPT account can't use its plan in other apps.";
    case "subscription_sharing_usage_unavailable":
    case "subscription_sharing_user_unavailable":
      return "ChatGPT can't take plan requests right now. Try again in a moment.";
    case "subscription_sharing_invalid_user":
      return "ChatGPT no longer accepts this sign-in. Sign in again in the Chat settings.";
    case "subscription_sharing_unsupported_capability":
      return `ChatGPT refused part of the request${detail ? `: ${detail}` : "."}`;
    default:
      return null;
  }
}

// READING A STREAMED REPLY

/** Splits a server-sent event stream into the `data` of each event, however the text arrives in pieces. */
export class SseReader {
  private buffer = "";

  constructor(private readonly onData: (data: string) => void) {}

  push(chunk: string): void {
    this.buffer += chunk.replace(/\r\n?/g, "\n");
    let split: number;
    while ((split = this.buffer.indexOf("\n\n")) >= 0) {
      const block = this.buffer.slice(0, split);
      this.buffer = this.buffer.slice(split + 2);
      const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
      if (data && data !== "[DONE]") this.onData(data);
    }
  }
}

export type ReplyEvent =
  | { type: "delta"; text: string }
  | { type: "completed" }
  | { type: "failed"; message: string }
  | { type: "other" };

/** One event of a Responses stream, as far as a chat needs it. */
export function replyEvent(data: string): ReplyEvent {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return { type: "other" };
  }
  const response = event.response && typeof event.response === "object" ? event.response as Record<string, unknown> : {};
  switch (event.type) {
    case "response.output_text.delta":
      return typeof event.delta === "string" ? { type: "delta", text: event.delta } : { type: "other" };
    case "response.completed":
      return { type: "completed" };
    case "response.failed": {
      const error = response.error && typeof response.error === "object" ? response.error as Record<string, unknown> : {};
      const message = typeof error.message === "string" ? error.message : "";
      const known = typeof error.code === "string" ? planCodeMessage(error.code, message) : null;
      return { type: "failed", message: known ?? (message || "The reply failed.") };
    }
    case "response.incomplete": {
      const details = response.incomplete_details && typeof response.incomplete_details === "object"
        ? response.incomplete_details as Record<string, unknown> : {};
      return { type: "failed", message: `The reply stopped early${typeof details.reason === "string" ? ` (${details.reason})` : ""}.` };
    }
    case "error": {
      const message = typeof event.message === "string" ? event.message : "";
      const known = typeof event.code === "string" ? planCodeMessage(event.code, message) : null;
      return { type: "failed", message: known ?? (message || "The reply failed.") };
    }
    default:
      return { type: "other" };
  }
}
