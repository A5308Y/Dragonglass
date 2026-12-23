import { vi } from "vitest";
import type { TFile } from "obsidian";
import type { Action, InboxItem, Project } from "../src/domain/types";

/**
 * Just enough document to run a compiled Elm view: its first draw can be read and clicked, and the
 * commands it sends are collected. Later draws happen only when a test asks for one with `drawFrame`.
 */
export class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  className = "";
  disabled = false;
  isFragment = false;
  style = {};
  private readonly listeners = new Map<string, (event: unknown) => void>();
  constructor(public text = "") {}
  insertBefore(child: FakeNode, next: FakeNode | null): FakeNode {
    // A fragment hands over its children, and a node moves rather than being in two places.
    const added = child.isFragment ? child.childNodes.splice(0) : [child];
    for (const node of added) {
      if (!child.isFragment) node.parentNode?.removeChild(node);
      node.parentNode = this;
    }
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, ...added);
    return child;
  }
  appendChild(child: FakeNode): FakeNode { return this.insertBefore(child, null); }
  replaceChild(child: FakeNode, old: FakeNode): FakeNode { child.parentNode = this; this.childNodes = this.childNodes.map((node) => node === old ? child : node); return old; }
  removeChild(child: FakeNode): FakeNode { child.parentNode = null; this.childNodes = this.childNodes.filter((node) => node !== child); return child; }
  /** How Elm changes a text node. */
  get length(): number { return this.text.length; }
  replaceData(start: number, count: number, text: string): void { this.text = this.text.slice(0, start) + text + this.text.slice(start + count); }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  removeAttribute(name: string): void { delete this.attributes[name]; }
  addEventListener(name: string, listener: (event: unknown) => void): void { this.listeners.set(name, listener); }
  removeEventListener(name: string): void { this.listeners.delete(name); }
  get content(): string { return this.text + this.childNodes.map((child) => child.content).join(""); }
  all(): FakeNode[] { return [this, ...this.childNodes.flatMap((child) => child.all())]; }
  withClass(name: string): FakeNode[] {
    return this.all().filter((node) => [...node.className.split(" "), ...(node.attributes.class ?? "").split(" ")].includes(name));
  }
  /** Everything clickable that shows exactly `label`. */
  buttons(label: string): FakeNode[] { return this.all().filter((node) => node.listeners.has("click") && node.content === label); }
  click(label: string): void {
    const [button] = this.buttons(label);
    if (!button) throw new Error(`No button '${label}'.`);
    button.press();
  }
  /** Any other event; a key press or typing needs the fields its handler reads. */
  fire(name: string, event: unknown): void { this.listeners.get(name)?.(event); }
  press(): void { this.listeners.get("click")!({}); }
}

interface Program {
  init(options: { node: HTMLElement; flags: unknown }): {
    ports: Record<string, { send(event: unknown): void } & { subscribe(listener: (value: unknown) => void): void }>;
  };
}

const frames: (() => void)[] = [];

/** Lets the programs draw what changed since their last draw. */
export function drawFrame(): void {
  for (const draw of frames.splice(0)) draw();
}

/** The compiled programs, once the fake document is in place; call from `beforeAll`. */
export async function loadElm(): Promise<Record<string, Program>> {
  const create = () => new FakeNode();
  vi.stubGlobal("document", { createElement: create, getElementById: () => null, createElementNS: create, createTextNode: (text: string) => new FakeNode(text), createDocumentFragment: () => Object.assign(create(), { isFragment: true }) });
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => frames.push(draw));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  return (await import("../.generated/elm-runtime.js")).Elm as unknown as Record<string, Program>;
}

/** Draws a program with `flags`; what it draws is under `page`. */
export function start(program: Program, flags: unknown) {
  const page = new FakeNode();
  const node = page.appendChild(new FakeNode()) as unknown as HTMLElement;
  return { page, ports: program.init({ node, flags }).ports };
}

const file = (path: string) => {
  const name = path.split("/").pop()!;
  const dot = name.lastIndexOf(".");
  return { path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1) } as unknown as TFile;
};

export const project = (id: string, fields: Partial<Project> = {}): Project =>
  ({ type: "gtd-project", id, title: `Project ${id}`, status: "active", created: "2026-09-20", file: file(`${id}.md`), ...fields }) as Project;

export const action = (id: string, fields: Partial<Action> = {}): Action =>
  ({ type: "gtd-action", id, title: `Action ${id}`, status: "next", context: "Laptop", created: "2026-12-01", projectId: "P1", file: file(`${id}.md`), ...fields }) as Action;

export const inboxItem = (path: string): InboxItem => {
  const its = file(path);
  return { type: "gtd-inbox", id: path, title: its.extension === "md" ? its.basename : its.name, created: "2026-12-20", file: its } as unknown as InboxItem;
};
