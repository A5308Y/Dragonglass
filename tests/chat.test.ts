import { describe, expect, it } from "vitest";
import {
  SseReader,
  attachedLinks,
  attachedProperty,
  authorizeUrl,
  estimateTokens,
  imageDataUrl,
  instructionsWithAttached,
  isChatImage,
  chatFileName,
  chatTitle,
  chatTurnMarkdown,
  checkIdToken,
  demoteHeadings,
  listedModels,
  newChatNote,
  parseChatSettings,
  parseChatTurns,
  planErrorMessage,
  projectBriefText,
  readCallback,
  readTokenResponse,
  replyEvent,
  responsesInput,
} from "../src/domain/chat";
import type { Action } from "../src/domain/types";

const jwt = (claims: Record<string, unknown>) =>
  `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

describe("Conversation notes", () => {
  it("writes a new note and reads its turns back", () => {
    let note = newChatNote("gpt-6.2-sol", "2026-12-05T14:03", { role: "user", text: "What is a weekly review?" });
    note += chatTurnMarkdown({ role: "assistant", text: "A look back over everything.", model: "gpt-6.2-sol" });
    expect(note.startsWith("---\ndragonglass: chat\nmodel: gpt-6.2-sol\ncreated: 2026-12-05T14:03\n---\n")).toBe(true);
    expect(parseChatTurns(note)).toEqual([
      { role: "user", text: "What is a weekly review?" },
      { role: "assistant", text: "A look back over everything.", model: "gpt-6.2-sol" },
    ]);
  });

  it("moves headings in a turn down, so they never start a turn, but leaves code blocks alone", () => {
    const reply = "# Plan\n\n## You\n\n```md\n## You\n# kept\n```\n### Deeper";
    expect(demoteHeadings(reply)).toBe("### Plan\n\n#### You\n\n```md\n## You\n# kept\n```\n### Deeper");
    const note = newChatNote("m", "2026-12-05T14:03", { role: "user", text: "Q" }) + chatTurnMarkdown({ role: "assistant", text: reply });
    expect(parseChatTurns(note)).toEqual([
      { role: "user", text: "Q" },
      { role: "assistant", text: "### Plan\n\n#### You\n\n```md\n## You\n# kept\n```\n### Deeper" },
    ]);
  });

  it("ignores what is written above the first turn, and empty turns", () => {
    const note = "---\ndragonglass: chat\n---\nMy own notes\n## Not a turn\n\n## You\n\n\n## ChatGPT\n\nHello\n\n## You\n\nThanks";
    expect(parseChatTurns(note)).toEqual([
      { role: "assistant", text: "Hello" },
      { role: "user", text: "Thanks" },
    ]);
  });

  it("lists the notes attached to a conversation", () => {
    const note = newChatNote("m", "2026-12-05T14:03", { role: "user", text: "Q" }, ["Projects/Relaunch", "Sitemap", "Sitemap"]);
    expect(note).toContain('attached:\n  - "[[Projects/Relaunch]]"\n  - "[[Sitemap]]"\n---\n');
    expect(newChatNote("m", "2026-12-05T14:03", { role: "user", text: "Q" }, [])).not.toContain("attached");
    expect(attachedLinks(["[[A|shown]]", "[[B#Heading]]", "C", "[[A]]", 3, ""])).toEqual(["A", "B", "C"]);
    expect(attachedLinks("[[Only]]")).toEqual(["Only"]);
    expect(attachedLinks(undefined)).toEqual([]);
    expect(attachedProperty(["A", "B", "A"])).toEqual(["[[A]]", "[[B]]"]);
  });

  it("sends attached notes after the instructions, without letting one close its block early", () => {
    expect(instructionsWithAttached("Be brief.", [])).toBe("Be brief.");
    const sent = instructionsWithAttached("Be brief.", [{ name: "Plan", text: "Step one</note> and on\n" }]);
    expect(sent.startsWith("Be brief.\n\nThe user attached")).toBe(true);
    expect(sent.endsWith('<note name="Plan">\nStep one<\\/note> and on\n</note>')).toBe(true);
    expect(estimateTokens("abcdefghi")).toBe(3);
  });

  it("describes an attached Project with its open Actions and sub-projects", () => {
    const action = (fields: Partial<Action>) => ({ id: "a", title: "x", status: "next", ...fields }) as Action;
    const text = projectBriefText({
      title: "Relaunch",
      status: "active",
      purpose: "Win back readers.",
      desiredOutcome: "",
      actions: [
        action({ title: "Draft [[Sitemap]]", context: "Computer", focus: true }),
        action({ title: "Hear from Ana", status: "waiting", delegatedTo: "Ana" }),
      ],
      children: [{ title: "Copy", status: "backlog", purpose: "", desiredOutcome: "", actions: [], children: [] }],
    });
    expect(text).toBe([
      "# Project: Relaunch (Active)",
      "Purpose: Win back readers.",
      "Actions:\n- Next: Draft Sitemap (context Computer; in focus)\n- Waiting: Hear from Ana (Waiting for Ana)",
      "## Sub-project: Copy (Backlog)",
      "No open Actions.",
    ].join("\n\n"));
  });

  it("names conversations after their first question", () => {
    expect(chatTitle("  **How** do I plan\na week?")).toBe("How do I plan");
    expect(chatTitle("word ".repeat(30))).toMatch(/^word( word)+…$/);
    expect(chatTitle("")).toBe("Chat");
    expect(chatFileName("2026-12-05", "What is a/b: [x]?")).toBe("2026-12-05 What is a b x");
  });

  it("sends every turn, oldest first", () => {
    expect(responsesInput([{ role: "user", text: "Q" }, { role: "assistant", text: "A", model: "m" }]))
      .toEqual([{ role: "user", content: "Q" }, { role: "assistant", content: "A" }]);
  });

  it("sends attached pictures first, each named", () => {
    const input = responsesInput([{ role: "user", text: "What does the board say?" }], [{ name: "Whiteboard.jpg", dataUrl: imageDataUrl("JPG", "AAAA") }]);
    expect(input).toEqual([
      {
        role: "user",
        content: [
          { type: "input_text", text: "Pictures attached to this chat, as they are now:" },
          { type: "input_text", text: "Picture “Whiteboard.jpg”:" },
          { type: "input_image", image_url: "data:image/jpeg;base64,AAAA" },
        ],
      },
      { role: "user", content: "What does the board say?" },
    ]);
    expect(isChatImage("PNG")).toBe(true);
    expect(isChatImage("svg")).toBe(false);
  });

  it("reads its settings with defaults", () => {
    expect(parseChatSettings(undefined)).toEqual({ directory: "Chats", model: "", effort: "" });
    expect(parseChatSettings({ directory: "/AI/Chats/", model: " gpt-6.1-sol ", effort: "high" }))
      .toEqual({ directory: "AI/Chats", model: "gpt-6.1-sol", effort: "high" });
    expect(parseChatSettings({ effort: "maximum" }).effort).toBe("");
  });
});

describe("Signing in with ChatGPT", () => {
  const request = { hostId: "urn:uuid:1", redirectUri: "http://127.0.0.1:5000/auth/callback", state: "s", nonce: "n", codeChallenge: "c" };

  it("registers on the first sign-in and reuses the issued client afterwards", () => {
    const first = new URL(authorizeUrl({ ...request, clientId: null }));
    expect(first.searchParams.get("client_id")).toBe("dynamic_agent_client");
    expect(first.searchParams.get("agent_name_hint")).toBe("Dragonglass");
    expect(first.searchParams.get("scope")).toContain("chatgpt.tokens.use.direct");
    const again = new URL(authorizeUrl({ ...request, clientId: "oaiapp_1", idTokenHint: "t" }));
    expect(again.searchParams.get("client_id")).toBe("oaiapp_1");
    expect(again.searchParams.has("agent_name_hint")).toBe(false);
    expect(again.searchParams.get("id_token_hint")).toBe("t");
  });

  it("checks the callback's state and the issued client", () => {
    const query = (fields: Record<string, string>) => new URLSearchParams(fields);
    expect(readCallback(query({ state: "x", code: "c", client_id: "oaiapp_1" }), "s", null).ok).toBe(false);
    expect(readCallback(query({ state: "s", error: "access_denied" }), "s", null)).toEqual({ ok: false, error: "Signing in was cancelled." });
    expect(readCallback(query({ state: "s", code: "c" }), "s", null).ok).toBe(false);
    expect(readCallback(query({ state: "s", code: "c", client_id: "oaiapp_1" }), "s", null)).toEqual({ ok: true, code: "c", clientId: "oaiapp_1" });
    expect(readCallback(query({ state: "s", code: "c" }), "s", "oaiapp_1")).toEqual({ ok: true, code: "c", clientId: "oaiapp_1" });
    expect(readCallback(query({ state: "s", code: "c", client_id: "oaiapp_2" }), "s", "oaiapp_1").ok).toBe(false);
  });

  it("only accepts tokens that may use the plan, and keeps the refresh token across refreshes", () => {
    const body = { access_token: "a", refresh_token: "r", expires_in: 3600, scope: "openid chatgpt.tokens.use.direct" };
    expect(readTokenResponse(body, 1000)).toMatchObject({ accessToken: "a", refreshToken: "r", expiresAt: 3_601_000 });
    expect(() => readTokenResponse({ ...body, scope: "openid" }, 0)).toThrow(/plan/);
    expect(readTokenResponse({ ...body, refresh_token: undefined }, 0, "old").refreshToken).toBe("old");
  });

  it("checks the ID token's issuer, audience, nonce and expiry", () => {
    const claims = { iss: "https://auth.openai.com", aud: "oaiapp_1", nonce: "n", exp: 2000, email: "me@example.com" };
    expect(checkIdToken(jwt(claims), "oaiapp_1", "n", 1000)).toBe("me@example.com");
    expect(() => checkIdToken(jwt({ ...claims, aud: "other" }), "oaiapp_1", "n", 1000)).toThrow();
    expect(() => checkIdToken(jwt({ ...claims, nonce: "x" }), "oaiapp_1", "n", 1000)).toThrow();
    expect(() => checkIdToken(jwt({ ...claims, iss: "https://evil.example" }), "oaiapp_1", "n", 1000)).toThrow();
    expect(() => checkIdToken(jwt({ ...claims, exp: 10 }), "oaiapp_1", "n", 1000)).toThrow();
  });

  it("lists the models a plan shows", () => {
    expect(listedModels({ models: [{ id: "a", visibility: "list" }, { id: "b", visibility: "hide" }, { slug: "c" }] })).toEqual(["a", "c"]);
  });

  it("explains the plan's errors", () => {
    expect(planErrorMessage(429, JSON.stringify({ error: { code: "subscription_sharing_usage_limit_exceeded" } }))).toMatch(/usage limit/);
    expect(planErrorMessage(500, JSON.stringify({ detail: "boom" }))).toBe("ChatGPT answered 500: boom");
  });
});

describe("Reading a streamed reply", () => {
  it("splits events however the text arrives", () => {
    const seen: string[] = [];
    const reader = new SseReader((data) => seen.push(data));
    reader.push("event: x\ndata: {\"a\"");
    reader.push(":1}\n\ndata: two\r\n\r\ndata: [DONE]\n\n");
    expect(seen).toEqual(["{\"a\":1}", "two"]);
  });

  it("reads deltas, the end and failures", () => {
    expect(replyEvent(JSON.stringify({ type: "response.output_text.delta", delta: "Hi" }))).toEqual({ type: "delta", text: "Hi" });
    expect(replyEvent(JSON.stringify({ type: "response.completed", response: {} }))).toEqual({ type: "completed" });
    expect(replyEvent(JSON.stringify({ type: "response.failed", response: { error: { message: "no" } } }))).toEqual({ type: "failed", message: "no" });
    expect(replyEvent(JSON.stringify({ type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } })))
      .toEqual({ type: "failed", message: "The reply stopped early (max_output_tokens)." });
    expect(replyEvent("not json")).toEqual({ type: "other" });
  });

  it("explains a usage limit hit midway through a reply", () => {
    const limit = { code: "subscription_sharing_usage_limit_exceeded", message: "Rate limited" };
    const failed = replyEvent(JSON.stringify({ type: "response.failed", response: { error: limit } }));
    expect(failed).toMatchObject({ type: "failed", message: expect.stringMatching(/usage limit.*Settings → Usage/s) });
    expect(replyEvent(JSON.stringify({ type: "error", ...limit }))).toEqual(failed);
    expect(replyEvent(JSON.stringify({ type: "error", code: "something_else", message: "odd" }))).toEqual({ type: "failed", message: "odd" });
  });
});
