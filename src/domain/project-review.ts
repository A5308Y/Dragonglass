import type { Action, GtdSnapshot, Project } from "./types";
import { localDayOf } from "./progress";
import { projectDescendantIds } from "./project-hierarchy";
import { strandedProjects } from "./project-tree";

export function projectReviewMembers(root: Project, projects: readonly Project[]): Project[] {
  const ids = projectDescendantIds(root.id, projects);
  const children = new Map<string, Project[]>();
  for (const project of projects) {
    if (!project.parentProjectId || !ids.has(project.id)) continue;
    const siblings = children.get(project.parentProjectId) ?? [];
    siblings.push(project);
    children.set(project.parentProjectId, siblings);
  }
  for (const siblings of children.values()) siblings.sort((left, right) => left.title.localeCompare(right.title));

  const members: Project[] = [];
  const visited = new Set<string>();
  const visit = (project: Project) => {
    if (visited.has(project.id)) return;
    visited.add(project.id);
    members.push(project);
    for (const child of children.get(project.id) ?? []) visit(child);
  };
  visit(root);
  return members;
}

/**
 * Active Projects with nothing moving them forward. A Waiting Action counts: the
 * Project is still active, it is just blocked on someone else.
 */
export function activeProjectsWithoutNextAction(projects: readonly Project[], actions: readonly Action[]): Project[] {
  const nextProjectIds = new Set(actions
    .filter((action) => (action.status === "next" || action.status === "scheduled" || action.status === "waiting") && action.projectId)
    .map((action) => action.projectId!));
  return projects.filter((project) => project.status === "active" && !nextProjectIds.has(project.id));
}

/**
 * Active Projects that still block marking this review tree as reviewed.
 *
 * An active Project needs a Next, Scheduled or Waiting Action only when it has no
 * active descendants to carry the work, at every level of the tree: a sub-project
 * without Actions is fine as long as its own active descendants have them.
 * Returns the Projects to fix, empty when nothing blocks.
 */
export function projectsBlockingReview(_root: Project, members: readonly Project[], actions: readonly Action[]): Project[] {
  return projectsNeedingAction(members, actions);
}

/**
 * Active Projects that need an Action of their own: none is open, and no active
 * sub-project at any depth carries the work instead. The one rule behind every
 * missing-Action marker, the Project issues and the review gate alike.
 *
 * An Active Project below an inactive one breaks the tree rule (see
 * `project-tree.ts`) and counts as parked: it neither needs an Action nor carries
 * the Projects above it. The index reports it as an issue to fix instead.
 */
export function projectsNeedingAction(projects: readonly Project[], actions: readonly Action[]): Project[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const stranded = new Set(strandedProjects(projects).map((entry) => entry.project.id));
  // Walking up from each active Project marks every ancestor it carries, in one pass.
  const carried = new Set<string>();
  for (const project of projects) {
    if (project.status !== "active" || stranded.has(project.id)) continue;
    const seen = new Set([project.id]);
    let parentId = project.parentProjectId;
    while (parentId && !seen.has(parentId) && byId.has(parentId)) {
      seen.add(parentId);
      carried.add(parentId);
      parentId = byId.get(parentId)!.parentProjectId;
    }
  }
  return activeProjectsWithoutNextAction(projects, actions).filter((project) => !carried.has(project.id) && !stranded.has(project.id));
}

export interface ProjectReviewHealth {
  /** Active Projects that need an Action of their own; see `projectsNeedingAction`. */
  needsAction: string[];
  /** For each review root, the Projects that stop its tree being marked reviewed. */
  blockers: Array<{ projectId: string; blockerIds: string[] }>;
}

/**
 * The health verdicts the Project Review shows, decided here so the Elm view
 * never re-implements what counts as a moving Action.
 */
export function projectReviewHealth(
  projects: readonly Project[],
  actions: readonly Action[],
  rootIds: readonly string[],
): ProjectReviewHealth {
  const byId = new Map(projects.map((project) => [project.id, project]));
  return {
    needsAction: projectsNeedingAction(projects, actions).map((project) => project.id),
    blockers: rootIds.flatMap((rootId) => {
      const root = byId.get(rootId);
      if (!root) return [];
      const blockerIds = projectsBlockingReview(root, projectReviewMembers(root, projects), actions).map((project) => project.id);
      return [{ projectId: root.id, blockerIds }];
    }),
  };
}

/** The day a Project was last looked at. Making it was a look too, so a new one isn't due at once. */
export function lastLook(project: Project): string {
  return (project.reviewed || project.created || "").slice(0, 10);
}

/**
 * The active Project trees due for a review: those with an active Project last looked at before
 * `since` (see `reviewedSince`). The one waiting longest comes first, so stopping halfway never
 * leaves the same Projects out each time.
 */
export function projectReviewQueue(snapshot: GtdSnapshot, since: string): string[] {
  return reviewRoots(snapshot)
    .filter((entry) => entry.look < since)
    .sort((left, right) => left.look.localeCompare(right.look) || left.root.title.localeCompare(right.root.title))
    .map((entry) => entry.root.id);
}

/** Every active Project tree, with the oldest look among its active Projects: that one makes it due. */
export function reviewRoots(snapshot: GtdSnapshot): Array<{ root: Project; look: string }> {
  const roots = new Map<string, { root: Project; look: string }>();
  for (const project of snapshot.projects) {
    if (project.status !== "active") continue;
    const root = topmostActiveAncestor(project, snapshot.projectsById);
    const look = lastLook(project);
    const known = roots.get(root.id);
    if (!known || look < known.look) roots.set(root.id, { root, look });
  }
  return [...roots.values()];
}

/** What a review shows of a tree's recent past. */
export interface ReviewLook {
  projectId: string;
  /** The day the tree was last reviewed, `""` when it never was. */
  reviewed: string;
  /** Titles of the Actions done since then, the latest first; since it was made when it was never reviewed. */
  done: string[];
}

export function reviewLook(root: Project, snapshot: GtdSnapshot): ReviewLook {
  const members = projectReviewMembers(root, snapshot.projects);
  const ids = new Set(members.map((project) => project.id));
  const reviewed = root.reviewed
    || members.map((project) => (project.status === "active" ? project.reviewed ?? "" : "")).sort().at(-1) || "";
  return {
    projectId: root.id,
    reviewed: reviewed.slice(0, 10),
    // The day of the review counts as well: better to name something twice than never.
    done: snapshot.actions
      .filter((action) => action.status === "done" && action.projectId && ids.has(action.projectId)
        && (localDayOf(action.completed ?? "") ?? "") >= reviewed.slice(0, 10))
      .sort((left, right) => (right.completed ?? "").localeCompare(left.completed ?? "") || left.title.localeCompare(right.title))
      .map((action) => action.title),
  };
}

function topmostActiveAncestor(project: Project, projectsById: ReadonlyMap<string, Project>): Project {
  const seen = new Set([project.id]);
  let root = project;
  let parentId = project.parentProjectId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = projectsById.get(parentId);
    if (!parent) break;
    if (parent.status === "active") root = parent;
    parentId = parent.parentProjectId;
  }
  return root;
}
