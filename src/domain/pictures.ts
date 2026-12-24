import type { TFile } from "obsidian";

/** The image formats Obsidian's window can show; `isImage` in `Inbox.elm` lists them too. */
export const IMAGE_EXTENSIONS = new Set(["avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"]);

export function isVaultImage(file: Pick<TFile, "extension">): boolean {
  return IMAGE_EXTENSIONS.has(file.extension.toLocaleLowerCase());
}

/** A photo of a paper, by when it was added: it has no name of its own until something is made of it. */
export function photoFileName(date: string, time: string, extension: string): string {
  return `Photo ${date} ${time.replace(":", ".")}.${extension}`;
}

export function isUnnamedPhoto(fileName: string): boolean {
  return /^Photo \d{4}-\d{2}-\d{2} \d{2}\.\d{2}( \d+)?\.\w+$/.test(fileName);
}
