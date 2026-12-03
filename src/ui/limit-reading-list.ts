import { Notice } from "obsidian";
import { READING_LIST_KEEP, readingActionsToCancel } from "../domain/reading-list";
import { confirmDialog } from "./confirm";
import type { GtdServices } from "./services";
import { showUndoNotice } from "./undo";
import { displayDate } from "../utils/date";

/** The context reading Actions are made in. */
export function readingContext(services: GtdServices): string {
  return services.getSettings().feeds.readingContext.trim() || "Read/Review";
}

/**
 * Cancels the reading list's Next Actions past the newest five, after asking, since it writes one
 * file each. Undo opens them again as Next Actions.
 */
export async function limitReadingList(services: GtdServices): Promise<void> {
  const context = readingContext(services);
  const old = readingActionsToCancel(services.repository.index.getSnapshot().actions, context);
  if (!old.length) {
    new Notice(`📍 ${context} has ${READING_LIST_KEEP} or fewer Next Actions; there's nothing to cancel.`);
    return;
  }
  const actions = old.length === 1 ? "1 older Next Action" : `${old.length} older Next Actions`;
  if (!await confirmDialog(services.app, {
    title: `Keep the newest ${READING_LIST_KEEP} in 📍 ${context}?`,
    message: `${actions} in 📍 ${context} will be cancelled, the oldest from ${displayDate(old[0]!.created)}. `
      + `The newest ${READING_LIST_KEEP} stay, and so do Actions in focus, scheduled or waiting.`,
    confirmText: `Cancel ${old.length}`,
  })) return;
  const cancelled: string[] = [];
  try {
    for (const action of old) {
      await services.repository.setActionStatus(action.id, "cancelled");
      cancelled.push(action.id);
    }
  } finally {
    if (cancelled.length) {
      showUndoNotice(`Cancelled ${cancelled.length === 1 ? "1 older Action" : `${cancelled.length} older Actions`} in 📍 ${context}.`, async () => {
        for (const id of cancelled) {
          if (services.repository.index.getSnapshot().actionsById.has(id)) await services.repository.setActionStatus(id, "next");
        }
      });
    }
  }
}
