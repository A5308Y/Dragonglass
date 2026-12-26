// Where things are in the hand-off repository. Every file has one writer, Dragonglass or the helper,
// so the two never change the same one. Types: `layout.d.mts`.
//
//   projects/<project id>/notes/<vault path>   the notes shared for a Project, kept from task to task  (Dragonglass)
//   tasks/<task id>/task.json                  one task: what to do, which agent, for which Project    (Dragonglass)
//   tasks/<task id>/brief.md                   what the agent is told, word for word                   (Dragonglass)
//   tasks/<task id>/answers/<question>.json    the answer to a question                                (Dragonglass)
//   tasks/<task id>/stop.json                  the person took the task back                           (Dragonglass)
//   tasks/<task id>/received.json              the device that brings the results into the vault       (Dragonglass)
//   runs/<task id>/status.json                 how far it is, and what it asks                         (helper)
//   runs/<task id>/conversation.jsonl          what was said, one turn per line                        (helper)
//   runs/<task id>/outbox/<file>               the results                                             (helper)
//   helpers/<device>.json                      a machine that takes tasks, and its agents              (helper)
//   settings.json                              the helper's settings, none of them secret              (the person)

const TASK_ID = /^\d{8}-\d{6}-[a-z0-9]{6}$/;
/** Entity ids are ULIDs; a task without a Project keeps its notes under its own id. */
const FOLDER_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Sortable by when it was made. */
export function newTaskId(now = new Date(), random = Math.random) {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `${stamp}-${Array.from({ length: 6 }, () => Math.floor(random() * 36).toString(36)).join("")}`;
}

export function isTaskId(value) {
  return typeof value === "string" && TASK_ID.test(value);
}

/** The ids of all tasks, oldest first. */
export function taskIds(files) {
  return [...files.keys()].flatMap((path) => /^tasks\/([^/]+)\/task\.json$/.exec(path)?.[1] ?? []).filter(isTaskId).sort();
}

export function taskPath(taskId, name) {
  return `tasks/${taskId}/${name}`;
}

export function runPath(taskId, name) {
  return `runs/${taskId}/${name}`;
}

export function notesPath(folderId) {
  if (!FOLDER_ID.test(folderId)) throw new Error("This Project's id can't name a folder.");
  return `projects/${folderId}/notes/`;
}

/**
 * A relative path that stays where it is put: no way up, nothing hidden (`.obsidian`, `.git`), and
 * no characters a file system or Obsidian refuses. `null` for any other.
 */
export function safePath(path) {
  if (typeof path !== "string" || path.length > 400) return null;
  const parts = path.split("/");
  const fine = parts.every((part) => part && !part.startsWith(".") && part.trim() === part && !/[\\:\u0000-\u001f]/.test(part));
  return fine ? path : null;
}

/** An answer's or question's id, as the runners make them. */
export function isQuestionId(value) {
  return typeof value === "string" && /^[\w-]{1,80}$/.test(value);
}

export function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}
