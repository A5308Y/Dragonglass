import type { Component } from "obsidian";

const FIELDS = "input, textarea, select, [contenteditable='true']";

/**
 * Keeps the field being typed in on the screen when the on-screen keyboard opens. The system scrolls to a field as
 * it gets the focus, but Obsidian makes the view shorter for the keyboard only after that, which leaves the field
 * below the new edge. So the field is brought back whenever the view gets shorter. The view's size is watched
 * rather than the keyboard's events, which come before the new size.
 */
export function keepFieldInView(owner: Component, view: HTMLElement): void {
  let height = 0;
  const observer = new ResizeObserver(() => {
    const before = height;
    height = view.clientHeight;
    // A height of 0 is a tab in the background.
    if (height === 0 || height >= before) return;
    const field = view.ownerDocument.activeElement;
    if (field && view.contains(field) && field.matches(FIELDS)) field.scrollIntoView({ block: "center" });
  });
  observer.observe(view);
  owner.register(() => observer.disconnect());
}
