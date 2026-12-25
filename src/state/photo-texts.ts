import type { TFile } from "obsidian";

/**
 * The texts read from photos in the Inbox, as corrected, until their Items are decided: a picture has no place for
 * them, and a note beside it would be another Item. Kept in memory for every view, so nothing is lost between Decide
 * and the Inbox; after a restart a photo is simply read again.
 */
export class PhotoTexts {
  private readonly texts = new Map<string, string>();

  get(file: TFile): string {
    return this.texts.get(key(file)) ?? "";
  }

  set(file: TFile, text: string): void {
    this.texts.set(key(file), text);
  }
}

/** By size too, so that another photo saved under the same name doesn't get the text; Undo brings back both. */
function key(file: TFile): string {
  return `${file.path}\n${file.stat?.size ?? 0}`;
}
