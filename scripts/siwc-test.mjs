#!/usr/bin/env node
// A one-off test of "Sign in with ChatGPT" plan usage for locally hosted apps
// (https://developers.openai.com/siwc/token-sharing-open-source), outside Obsidian.
//
//   node scripts/siwc-test.mjs ["your question"]
//   MODEL=<id> node scripts/siwc-test.mjs ["your question"]
//   IMAGE=<path to a .png/.jpg/.webp/.gif> node scripts/siwc-test.mjs ["what is in this picture?"]
//
// IMAGE sends the picture with the question (as `input_image`), to see whether the plan's
// route takes images; the docs don't say.
//
//   EFFORT=<none|minimal|low|medium|high|xhigh> node scripts/siwc-test.mjs ["a question worth thinking about"]
//
// EFFORT sends `reasoning: { effort }`, to see whether the route takes it (the docs don't say);
// the usage line at the end shows the reasoning tokens it spent.
//
// It signs in through the browser, lists the models the plan offers, streams one reply
// and revokes the session at the end. Nothing is written to disk; no vault is touched.
// The ID token's signature isn't checked: this only tests the route, it isn't the plugin.

import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { exec } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const API = "https://api.openai.com/v1";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const imagePath = process.env.IMAGE;
const question = process.argv[2] ?? (imagePath ? "What is in this picture? One sentence." : "In two sentences: what is the GTD weekly review for?");
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

/** The question as the request's content: plain text, or text and the picture as a data URL. */
function questionContent() {
  if (!imagePath) return question;
  const type = IMAGE_TYPES[extname(imagePath).toLowerCase()];
  if (!type) throw new Error(`IMAGE must be one of ${Object.keys(IMAGE_TYPES).join(", ")}.`);
  const data = readFileSync(imagePath).toString("base64");
  console.log(`Sending ${imagePath} (${Math.round(data.length * 0.75 / 1024)} KB) with the question.`);
  return [
    { type: "input_text", text: question },
    { type: "input_image", image_url: `data:${type};base64,${data}` },
  ];
}

const base64url = (buffer) => buffer.toString("base64url");
const verifier = base64url(randomBytes(32));
const challenge = base64url(createHash("sha256").update(verifier).digest());
const state = base64url(randomBytes(16));
const nonce = base64url(randomBytes(16));
const hostId = `urn:uuid:${randomUUID()}`;

function decodeJwt(token) {
  const payload = token.split(".")[1];
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

/** Starts the loopback listener first, then opens the browser, and resolves with the callback's query. */
function signIn() {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/auth/callback") {
        response.writeHead(404).end();
        return;
      }
      const params = url.searchParams;
      const ok = params.get("state") === state && !params.get("error");
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(ok ? "Signed in. You can close this tab and go back to the terminal." : "Sign-in failed; see the terminal.");
      server.close();
      if (params.get("state") !== state) reject(new Error("The callback's state didn't match; stopped."));
      else if (params.get("error")) reject(new Error(`Sign-in refused: ${params.get("error")} ${params.get("error_description") ?? ""}`));
      else resolve({ params, redirectUri });
    });
    let redirectUri = "";
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      redirectUri = `http://127.0.0.1:${port}/auth/callback`;
      const url = new URL(AUTHORIZE);
      url.search = new URLSearchParams({
        client_id: "dynamic_agent_client",
        agent_name_hint: "Dragonglass",
        ext_agent_host_id: hostId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: SCOPES,
        resource: API,
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
      }).toString();
      console.log(`\nOpening the sign-in page. If no browser opens, visit:\n\n${url}\n`);
      exec(`open ${JSON.stringify(url.toString())}`);
    });
    server.on("error", reject);
  });
}

async function form(url, fields) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${url} answered ${response.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function listModels(accessToken) {
  const response = await fetch(`${API}/models`, { headers: { Authorization: `Bearer ${accessToken}` } });
  const text = await response.text();
  if (!response.ok) throw new Error(`Listing models answered ${response.status}: ${text}`);
  const body = JSON.parse(text);
  const entries = body.models ?? body.data ?? [];
  const listed = entries.filter((entry) => entry.visibility === undefined || entry.visibility === "list");
  return listed.map((entry) => entry.id ?? entry.slug ?? JSON.stringify(entry));
}

/** One streamed turn; prints the text as it arrives and returns how the stream ended. */
async function ask(accessToken, model) {
  const response = await fetch(`${API}/responses`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      instructions: "You are a concise assistant.",
      input: [{ role: "user", content: questionContent() }],
      ...(process.env.EFFORT ? { reasoning: { effort: process.env.EFFORT } } : {}),
      store: false,
      stream: true,
    }),
  });
  if (!response.ok || !response.body) throw new Error(`The reply answered ${response.status}: ${await response.text()}`);
  // The docs name no way to read the remaining plan usage; these show whether the reply carries one anyway.
  console.log("Response headers (cookies left out):");
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie") console.log(`  ${name}: ${value}`);
  }
  console.log("");
  const otherEvents = new Set();
  const decoder = new TextDecoder();
  let buffer = "";
  let ending = "stream ended without response.completed";
  const started = Date.now();
  let firstText = 0;
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let split;
    while ((split = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data);
      if (event.type === "response.output_text.delta") {
        if (!firstText) firstText = Date.now();
        process.stdout.write(event.delta);
      } else if (event.type === "response.completed") {
        ending = `completed (${JSON.stringify(event.response?.usage ?? {})})`;
      } else if (event.type === "response.failed" || event.type === "response.incomplete" || event.type === "error") {
        ending = `${event.type}: ${JSON.stringify(event.response?.error ?? event.response?.incomplete_details ?? event)}`;
      } else if (!event.type?.startsWith("response.output_") && !event.type?.startsWith("response.content_part")) {
        otherEvents.add(JSON.stringify(event).slice(0, 400));
      }
    }
  }
  if (otherEvents.size > 0) console.log(`\n\nOther stream events:\n  ${[...otherEvents].join("\n  ")}`);
  return { ending, firstTextMs: firstText ? firstText - started : null, totalMs: Date.now() - started };
}

async function main() {
  const { params, redirectUri } = await signIn();
  const clientId = params.get("client_id");
  if (!clientId || clientId === "dynamic_agent_client") throw new Error(`Registration incomplete: the callback carried no issued client_id (got ${params.toString()}).`);
  console.log(`Registered client: ${clientId}`);

  const tokens = await form(TOKEN, {
    grant_type: "authorization_code",
    client_id: clientId,
    code: params.get("code") ?? "",
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: API,
  });
  const granted = String(tokens.scope ?? "").split(" ");
  const idToken = tokens.id_token ? decodeJwt(tokens.id_token) : {};
  if (idToken.nonce !== nonce) throw new Error("The ID token's nonce didn't match; stopped.");
  console.log(`Granted scopes: ${granted.join(" ")}`);
  console.log(`Access token lifetime: ${tokens.expires_in}s; refresh token: ${tokens.refresh_token ? "yes" : "no"}`);
  if (!granted.includes("chatgpt.tokens.use.direct")) throw new Error("Plan usage (chatgpt.tokens.use.direct) wasn't granted.");

  try {
    const models = await listModels(tokens.access_token);
    console.log(`\nModels on this plan:\n  ${models.join("\n  ")}`);
    const model = process.env.MODEL ?? models[0];
    if (!model) throw new Error("No model is listed; set MODEL to try one.");
    console.log(`\nAsking ${model}: ${question}\n`);
    const result = await ask(tokens.access_token, model);
    console.log(`\n\nStream: ${result.ending}`);
    console.log(`First text after ${result.firstTextMs ?? "–"} ms, whole reply ${result.totalMs} ms.`);
  } finally {
    // Leave no live session behind: revoke the refresh token.
    if (tokens.refresh_token) {
      const discovery = await (await fetch(`${ISSUER}/.well-known/openid-configuration`)).json();
      if (discovery.revocation_endpoint) {
        await form(discovery.revocation_endpoint, { token: tokens.refresh_token, token_type_hint: "refresh_token", client_id: clientId });
        console.log("Session revoked.");
      }
    }
  }
}

main().catch((error) => {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
