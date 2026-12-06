import { FuzzySuggestModal, type App, type FuzzyMatch, type TFile } from "obsidian";

/** Picks a note to attach to a chat: every Markdown note but those already attached, newest first. */
export class AttachNoteModal extends FuzzySuggestModal<TFile> {
  private readonly files: TFile[];

  constructor(app: App, exclude: ReadonlySet<string>, private readonly choose: (file: TFile) => void) {
    super(app);
    this.files = app.vault.getMarkdownFiles()
      .filter((file) => !exclude.has(file.path))
      .sort((left, right) => right.stat.mtime - left.stat.mtime);
    this.limit = 50;
    this.setPlaceholder("Attach a note to this chat…");
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  renderSuggestion(match: FuzzyMatch<TFile>, el: HTMLElement): void {
    el.addClass("dg-project-suggestion");
    el.createDiv({ cls: "dg-project-suggestion-title", text: match.item.basename });
    el.createDiv({ cls: "dg-project-suggestion-meta", text: match.item.parent?.path === "/" ? "" : match.item.parent?.path ?? "" });
  }

  onChooseItem(file: TFile): void {
    this.choose(file);
  }
}
