import { FuzzySuggestModal, type App, type FuzzyMatch, type TFile } from "obsidian";
import { isChatImage } from "../domain/chat";

/** Picks a note or picture to attach to a chat: all but those already attached, newest first. */
export class AttachNoteModal extends FuzzySuggestModal<TFile> {
  private readonly files: TFile[];

  constructor(app: App, exclude: ReadonlySet<string>, private readonly choose: (file: TFile) => void) {
    super(app);
    this.files = app.vault.getFiles()
      .filter((file) => (file.extension === "md" || isChatImage(file.extension)) && !exclude.has(file.path))
      .sort((left, right) => right.stat.mtime - left.stat.mtime);
    this.modalEl.addClass("dg-prompt");
    this.limit = 50;
    this.setPlaceholder("Attach a note or picture to this chat…");
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  renderSuggestion(match: FuzzyMatch<TFile>, el: HTMLElement): void {
    el.addClass("dg-project-suggestion");
    el.createDiv({ cls: "dg-project-suggestion-title", text: match.item.extension === "md" ? match.item.basename : `🖼 ${match.item.name}` });
    el.createDiv({ cls: "dg-project-suggestion-meta", text: match.item.parent?.path === "/" ? "" : match.item.parent?.path ?? "" });
  }

  onChooseItem(file: TFile): void {
    this.choose(file);
  }
}
