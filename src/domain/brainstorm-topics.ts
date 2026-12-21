import type { Action, Project } from "./types";

const OPEN_STATUSES: ReadonlySet<Action["status"]> = new Set(["next", "waiting", "scheduled"]);

/**
 * Whether an Action is a Brainstorm topic: open, "brainstorm" in its title, and not in a Someday/Maybe
 * Project or below one. Such Actions open in the Brainstorm view rather than as notes.
 * `candidates` / `inSomeday` in `Brainstorm.elm` copy this rule: change both together.
 */
export function isBrainstormTopic(action: Action, projectsById: ReadonlyMap<string, Project>): boolean {
  if (!OPEN_STATUSES.has(action.status) || !action.title.toLowerCase().includes("brainstorm")) return false;
  let projectId = action.projectId;
  // The depth guards against a parent loop, as in the Elm copy.
  for (let depth = 0; projectId && depth <= 20; depth += 1) {
    const project = projectsById.get(projectId);
    if (!project) return true;
    if (project.status === "someday") return false;
    projectId = project.parentProjectId;
  }
  return true;
}
