import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { ChatService } from "../src/chat/chat-service";
import { defaultSettings } from "../src/state/defaults";
import { FakeNode, drawFrame, loadElm } from "./fake-elm";

// These need more of Obsidian than the stub has.
vi.mock("obsidian", async (original) => ({ ...await original<object>(), getFrontMatterInfo: () => ({ exists: false }) }));
vi.mock("../src/ui/image-input", () => ({ projectImageUrl: () => "" }));

let ElmChatHost: (typeof import("../src/adapter/elm-chat"))["ElmChatHost"];
beforeAll(async () => {
  // The compiled views take hold of the document when they are loaded, so the fake one comes first.
  await loadElm();
  ({ ElmChatHost } = await import("../src/adapter/elm-chat"));
});
beforeEach(() => { vi.stubGlobal("window", globalThis); });

const CHAT = "Chats/Garden.md";
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  drawFrame();
  drawFrame();
};

/** The Chat view over a vault in memory; `notes` can be changed, and creating a note or the reply can fail. */
async function chatView(notes: Map<string, string>, fail: { create?: string; reply?: string }, path: string | null) {
  const files = new Map<string, TFile>();
  const fileAt = (at: string) => {
    if (!notes.has(at)) return null;
    if (!files.has(at)) files.set(at, Object.assign(new TFile(), { path: at, basename: at.split("/").pop()!.replace(".md", ""), extension: "md" }));
    return files.get(at)!;
  };
  // Held until the test lets it go, so there is time to type while a question is on its way.
  let letGo = () => undefined as void;
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  const app = {
    vault: {
      on: () => ({}), offref: () => undefined, getMarkdownFiles: () => [],
      getAbstractFileByPath: (at: string) => at === "Chats" ? {} : fileAt(at),
      read: async (file: TFile) => notes.get(file.path)!,
      process: async (file: TFile, change: (text: string) => string) => { notes.set(file.path, change(notes.get(file.path)!)); },
      create: async (at: string, text: string) => {
        await held;
        if (fail.create) throw new Error(fail.create);
        notes.set(at, text);
        return fileAt(at)!;
      },
    },
    metadataCache: {}, fileManager: { processFrontMatter: async () => undefined },
  };
  const settings = defaultSettings();
  settings.chat.model = "gpt";
  settings.chat.directory = "Chats";
  const plan = {
    subscribe: () => () => undefined, status: () => ({ available: true, signedIn: true, account: "" }), knownModels: () => ["gpt"],
    streamReply: async () => { if (fail.reply) throw new Error(fail.reply); },
  };
  const services = {
    app, getSettings: () => settings,
    repository: { index: { subscribe: () => () => undefined, getSnapshot: () => ({ projects: [], projectsById: new Map() }) } },
  };
  const page = new FakeNode();
  const node = page.appendChild(new FakeNode()) as unknown as HTMLElement;
  new ElmChatHost(node, services as never, new ChatService(app as never, plan as never, () => settings.chat), plan as never, path ? { kind: "chat", path } : null);
  await settle();
  const field = () => page.withClass("dg-chat-input")[0] as FakeNode & { value: string };
  const type = async (text: string) => {
    field().fire("input", { target: { value: text }, stopPropagation: () => undefined });
    await settle();
  };
  const send = async (text: string) => { await type(text); page.click("Send"); await settle(); };
  return { page, field, type, send, letGo: async () => { letGo(); await settle(); } };
}

const times = (text: string, part: string) => text.split(part).length - 1;

describe("A question that couldn't be sent", () => {
  it("comes back into the field when its new note can't be created", async () => {
    const notes = new Map<string, string>();
    const { page, field, send, letGo } = await chatView(notes, { create: "The disk is full." }, null);
    await send("When do I prune roses?");
    expect(field().value).toBe("");
    await letGo();
    expect(field().value).toBe("When do I prune roses?");
    expect(page.content).toContain("The disk is full.");
    expect(notes.size).toBe(0);
  });

  it("comes back when the conversation's note is gone", async () => {
    const notes = new Map([[CHAT, "## You\n\nHello\n\n## ChatGPT · gpt\n\nHi\n"]]);
    const { page, field, send } = await chatView(notes, {}, CHAT);
    notes.delete(CHAT);
    await send("When do I prune roses?");
    expect(field().value).toBe("When do I prune roses?");
    expect(page.content).toContain("no longer exists");
  });

  it("goes before what was typed in the meantime", async () => {
    const { field, send, type, letGo } = await chatView(new Map(), { create: "The disk is full." }, null);
    await send("When do I prune roses?");
    await type("And the hedge?");
    await letGo();
    expect(field().value).toBe("When do I prune roses?\n\nAnd the hedge?");
  });

  it("stays out of the field once the note holds it, in a new or an open conversation", async () => {
    for (const path of [null, CHAT]) {
      const notes = new Map(path ? [[path, "## You\n\nHello\n\n## ChatGPT · gpt\n\nHi\n"]] : []);
      const { page, field, send, letGo } = await chatView(notes, { reply: "The limit is reached." }, path);
      await letGo();
      await send("When do I prune roses?");
      expect(page.content).toContain("The limit is reached.");
      expect(field().value).toBe("");
      expect([...notes.values()].map((text) => times(text, "When do I prune roses?"))).toEqual([1]);
      expect(page.buttons("Ask again")).toHaveLength(1);
    }
  });
});
