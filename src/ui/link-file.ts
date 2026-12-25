import type { App, TFile } from "obsidian";
import { FilePickerModal } from "obsidian-elm-kit";

/** Fuzzy-searches the vault for a file to link to a Project. */
export class LinkFileModal extends FilePickerModal {
  constructor(app: App, files: readonly TFile[], choose: (file: TFile) => void) {
    super(app, files, choose, "Search files to link…");
    this.modalEl.addClass("dg-prompt");
  }
}
