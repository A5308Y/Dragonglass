import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepFieldInView } from "../src/ui/field-in-view";

let resized: () => void;
const disconnect = vi.fn();

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resized = callback; }
    observe(): void { /* The test says when the size changed. */ }
    disconnect = disconnect;
  });
});
afterEach(() => vi.unstubAllGlobals());

function setup(inView = true, isField = true) {
  const field = { matches: () => isField, scrollIntoView: vi.fn() };
  const view = { clientHeight: 0, ownerDocument: { activeElement: field }, contains: () => inView };
  const cleanups: (() => void)[] = [];
  keepFieldInView({ register: (cleanup: () => void) => cleanups.push(cleanup) } as never, view as never);
  const resize = (height: number) => { view.clientHeight = height; resized(); };
  return { field, resize, unload: () => cleanups.forEach((cleanup) => cleanup()) };
}

describe("keepFieldInView", () => {
  it("brings the focused field back when the keyboard makes the view shorter", () => {
    const { field, resize } = setup();
    resize(800);
    expect(field.scrollIntoView).not.toHaveBeenCalled();
    resize(460);
    expect(field.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "center" });
  });

  it("leaves the view alone when the keyboard closes or the tab goes to the background", () => {
    const { field, resize } = setup();
    resize(460);
    resize(800);
    resize(0);
    resize(800);
    expect(field.scrollIntoView).not.toHaveBeenCalled();
  });

  it("scrolls only to a field, and only to one of its own view", () => {
    for (const { field, resize } of [setup(false), setup(true, false)]) {
      resize(800);
      resize(460);
      expect(field.scrollIntoView).not.toHaveBeenCalled();
    }
  });

  it("stops watching when the view closes", () => {
    setup().unload();
    expect(disconnect).toHaveBeenCalled();
  });
});
