import { type App, Modal, Notice } from "obsidian";
import { Elm, type MoodDialogOut } from "../elm/compiled.js";
import type { MoodStore } from "../moodStore";
import { zoneEras } from "../zone";

const DAY = 86_400_000;

/** Hosts the Elm mood dialog (elm/src/MoodDialog.elm) in a modal, which closes once it's saved. */
export class MoodModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(
    app: App,
    private readonly store: MoodStore,
    /** The words offered as pills. */
    private readonly words: string[],
  ) {
    super(app);
  }

  override onOpen(): void {
    // The kit's dialog look (`ElmModal`'s classes).
    this.modalEl.addClass("atlas-modal-shell", "atlas-mood-modal");
    this.contentEl.addClass("atlas-modal");
    this.setTitle("How do you feel?");
    const now = Date.now();
    const elm = Elm.MoodDialog.init({
      node: this.contentEl.createDiv(),
      flags: { now, zone: zoneEras(now - 2 * DAY, now + DAY), moods: this.store.all(), words: this.words },
    });
    const fromElm = (msg: MoodDialogOut) => void this.handle(msg, elm.ports.moodDialogIn.send);
    elm.ports.moodDialogOut.subscribe(fromElm);
    this.cleanup = () => elm.ports.moodDialogOut.unsubscribe(fromElm);
  }

  override onClose(): void {
    this.cleanup?.();
    this.contentEl.empty();
  }

  private async handle(msg: MoodDialogOut, reply: (m: { moods: unknown[] } | { error: string }) => void): Promise<void> {
    try {
      await this.store.edit(msg);
      if ("save" in msg) {
        new Notice(`Mood saved: ${msg.save.mood} of 5.`);
        this.close();
      } else {
        reply({ moods: this.store.all() });
      }
    } catch (e) {
      reply({ error: `Could not save: ${(e as Error).message}` });
    }
  }
}
