import { Notice, Platform, type App, type Component } from "obsidian";
import { REMINDER_MINUTES, checkInDue } from "../domain/check-in-reminder";
import type { CheckInService } from "./check-in-service";

/** When this device last asked, or the check-in was opened on it (ISO). Per device: each asks for itself. */
const ASKED_KEY = "dragonglass-check-in-asked";

/** On a phone a notice covers a good part of the screen, so it goes by itself. */
const PHONE_NOTICE_MS = 20_000;

const MESSAGE = "How are you right now?";

export interface CheckInReminderHooks {
  /** Local `HH:MM` times; empty never asks. */
  times: () => readonly string[];
  /** Whether a Sitting is running, which nothing should interrupt. */
  busy: () => boolean;
  /** Opens the check-in dialog. */
  open: () => void;
}

/**
 * Asks for a check-in at a few times a day: a notice in Obsidian and, on the desktop, a system notification. It can
 * only ask while Obsidian is running, and Obsidian gives plugins no system notifications on a phone; there a Shortcut
 * opens `obsidian://dragonglass?view=check-in` instead.
 */
export class CheckInReminder {
  private hideShown: (() => void) | null = null;

  constructor(private readonly app: App, private readonly checkIns: CheckInService, private readonly hooks: CheckInReminderHooks) {}

  start(owner: Component): void {
    const ask = () => void this.askIfDue();
    owner.registerInterval(window.setInterval(ask, 60_000));
    // A phone's timers stand still in the background, so ask on coming back.
    owner.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") ask();
    });
    // Answered here or on another device.
    owner.register(this.checkIns.subscribe(() => {
      if (this.hideShown && !this.due("")) this.hideShown();
    }));
    owner.register(() => this.hideShown?.());
    ask();
  }

  /** The check-in was opened, from wherever: no need to ask for it any more. */
  opened(): void {
    this.markAsked();
    this.hideShown?.();
  }

  private async askIfDue(): Promise<void> {
    await this.checkIns.load();
    if (this.hideShown || this.hooks.busy() || !this.due(this.lastAsked())) return;
    this.markAsked();
    this.show();
  }

  private due(lastAsked: string): boolean {
    return checkInDue(this.hooks.times(), lastAsked, this.checkIns.getStore(), new Date());
  }

  private lastAsked(): string {
    const stored: unknown = this.app.loadLocalStorage(ASKED_KEY);
    return typeof stored === "string" ? stored : "";
  }

  private markAsked(): void {
    this.app.saveLocalStorage(ASKED_KEY, new Date().toISOString());
  }

  private show(): void {
    const fragment = document.createDocumentFragment();
    const body = fragment.createDiv({ cls: "dg-undo-notice" });
    body.createSpan({ text: MESSAGE });
    const button = body.createEl("button", { text: "Check in", cls: "mod-cta" });
    const notice = new Notice(fragment, Platform.isPhone ? PHONE_NOTICE_MS : 0);
    const notification = this.notify();
    const timer = window.setTimeout(() => this.hideShown?.(), Platform.isPhone ? PHONE_NOTICE_MS : REMINDER_MINUTES * 60_000);
    this.hideShown = () => {
      this.hideShown = null;
      window.clearTimeout(timer);
      notice.hide();
      notification?.close();
    };
    // A click beside the button closes the notice, as everywhere: not now.
    notice.noticeEl.addEventListener("click", () => this.hideShown?.());
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.hooks.open();
    });
  }

  private notify(): Notification | null {
    if (Platform.isMobile) return null;
    try {
      const notification = new Notification("Dragonglass: check in", { body: MESSAGE });
      notification.onclick = () => {
        window.focus();
        this.hooks.open();
      };
      return notification;
    } catch {
      // No system notifications here; the notice in Obsidian is enough.
      return null;
    }
  }
}
