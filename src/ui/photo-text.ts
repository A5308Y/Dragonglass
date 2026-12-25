import { Platform } from "obsidian";
import type { InboxItem } from "../domain/types";
import type { GtdServices } from "./services";

/** Whether this device can read the text in a photo: the recognition is macOS's own. */
export function readsPhotos(): boolean {
  return Platform.isDesktopApp && Platform.isMacOS;
}

/** Reads a photo in the Inbox and keeps its text for when the Item is decided. */
export async function readPhotoText({ textReader, repository }: Pick<GtdServices, "textReader" | "repository">, item: InboxItem): Promise<string> {
  const text = await textReader.read(item.file);
  repository.photoTexts.set(item.file, text);
  return text;
}
