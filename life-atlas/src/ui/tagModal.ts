import { type App, Modal, Notice } from "obsidian";
import { Elm } from "../elm/compiled.js";
import type { TagDraft, TagJson } from "../elm/core";
import type { TagStore } from "../tagStore";
import { localDay } from "../vault";

export interface TagDialogOptions {
  day?: string;
  time?: string;
  /** Open with this tag loaded for editing. */
  edit?: TagJson;
}

/** Hosts the Elm tag dialog (elm/src/TagDialog.elm) in a modal. */
export class TagModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(
    app: App,
    private readonly store: TagStore,
    /** The tag that marks a day as reviewed when nothing happened. */
    private readonly checkInTag: string,
    private readonly options: TagDialogOptions = {},
  ) {
    super(app);
  }

  override onOpen(): void {
    // The kit's dialog look (`ElmModal`'s classes).
    this.modalEl.addClass("atlas-modal-shell", "atlas-tag-modal");
    this.contentEl.addClass("atlas-modal");
    this.setTitle(this.options.edit ? "Edit tag" : "Add tag");
    const now = new Date();
    const elm = Elm.TagDialog.init({
      node: this.contentEl.createDiv(),
      flags: {
        day: this.options.day ?? localDay(now),
        time: this.options.time ?? "now",
        now: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
        tags: this.store.all(),
        edit: this.options.edit ?? null,
        checkInTag: this.checkInTag,
      },
    });

    const fromElm = (msg: { save?: unknown; remove?: string }) => void this.handle(msg, elm.ports.tagDialogIn.send);
    elm.ports.tagDialogOut.subscribe(fromElm);
    const ref = this.store.on("changed", () => elm.ports.tagDialogIn.send({ tags: this.store.all() }));
    this.cleanup = () => {
      elm.ports.tagDialogOut.unsubscribe(fromElm);
      this.store.offref(ref);
    };
  }

  override onClose(): void {
    this.cleanup?.();
    this.contentEl.empty();
  }

  private async handle(
    msg: { save?: unknown; remove?: string },
    reply: (m: { saved: true } | { error: string }) => void,
  ): Promise<void> {
    try {
      if (msg.save) {
        const draft = msg.save as TagDraft;
        await this.store.edit({ save: draft });
        reply({ saved: true });
        new Notice(`Tagged ${draft.day}: ${draft.type}`);
      } else if (msg.remove) {
        await this.store.edit({ remove: msg.remove });
      }
    } catch (e) {
      reply({ error: `Could not save: ${(e as Error).message}` });
    }
  }
}
