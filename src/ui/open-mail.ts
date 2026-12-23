import { appleMailLink } from "../domain/mail-note";
import type { InboxItem } from "../domain/types";

/** Opens the email an Inbox Item was imported from. */
export function openInMail(item: InboxItem | undefined): void {
  const link = appleMailLink(item?.messageId ?? "");
  if (!link) throw new Error("This Inbox Item was not imported from email.");
  // Obsidian hands a `message:` link to macOS, which opens it in Apple Mail.
  window.open(link);
}
