import { Notice, Platform, type Component } from "obsidian";

/**
 * Reports a change whose result is on the screen anyway: the Item left the list, the page it made is open. A phone
 * leaves it out, since a notice covers a good part of the little it shows. Errors, Undo and results that are
 * somewhere else are never left out: use `Notice` or `showUndoNotice` for those.
 */
export function noticeUnlessSeen(message: string, duration?: number): void {
  if (!Platform.isPhone) new Notice(message, duration);
}

/** What stays at the bottom of the screen on a phone, Obsidian's own first. Notices stand above it. */
const BOTTOM_BARS = [
  ".mobile-navbar", ".mobile-toolbar",
  ".dg-fab", ".dg-done-today", ".dg-processor-action", ".dg-day-capture", ".dg-look-answers", ".dg-chat-composer", ".dg-plan-footer",
].join(", ");
/** The buttons of a dialog, which covers all of the above. */
const DIALOG_BARS = ".dg-modal-actions, .modal-button-container";

/** What a notice of a line or two needs. Bars and dialogs float, but with less than this below one, a notice would cover it. */
const NOTICE_ROOM = 72;

/**
 * Where notices end, so that they cover none of the `bars`: the top of the lowest one, then of the one standing on
 * that, and so on. A bar that scrolled out below `floor`, or is somewhere up the page, doesn't count.
 */
export function clearOfBars(floor: number, bars: ReadonlyArray<{ top: number; bottom: number }>): number {
  let edge = floor;
  for (const bar of [...bars].sort((left, right) => right.bottom - left.bottom)) {
    if (bar.bottom > bar.top && bar.top < edge && bar.bottom >= edge - NOTICE_ROOM) edge = bar.top;
  }
  return edge;
}

/**
 * On a phone, keeps notices (everyone's, they share one place) at the bottom, clear of the bars there and of the
 * keyboard; the styles use `--dg-notice-bottom`. Measured, as those bars come, go and grow, and only while a notice
 * is up.
 */
export function keepNoticesClear(owner: Component): void {
  const { body } = document;
  let timer: number | null = null;
  const stop = () => {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  };
  const place = () => {
    const dialog = [...body.querySelectorAll(".modal-container")].pop();
    const floor = body.querySelector(".app-container")?.getBoundingClientRect().bottom ?? window.innerHeight;
    const bars = [...(dialog ?? body).querySelectorAll(dialog ? DIALOG_BARS : BOTTOM_BARS)].map((bar) => bar.getBoundingClientRect());
    body.style.setProperty("--dg-notice-bottom", `${Math.round(window.innerHeight - clearOfBars(floor, bars))}px`);
  };
  // Obsidian adds the container with the first notice and removes it with the last.
  const observer = new MutationObserver(() => {
    if (!body.querySelector(":scope > .notice-container")) return stop();
    if (timer !== null) return;
    place();
    timer = window.setInterval(place, 150);
  });
  observer.observe(body, { childList: true });
  owner.register(() => {
    observer.disconnect();
    stop();
    body.style.removeProperty("--dg-notice-bottom");
  });
}
