/**
 * Planning a Project (David Allen's Natural Planning Model): its purpose, desired outcome and ideas
 * come from a Brainstorm session on the Project; organising them happens on the Project page.
 *
 * The ideas still to organise live in an ordinary note in the Project's support folder, marked
 * `dragonglass: plan` in its frontmatter, as a task list: an open box is an idea not yet decided,
 * a ticked one has become an Action, a Sub-project or Someday, or was let go. So the state of a plan
 * is plain Markdown anyone can read or fix by hand.
 *
 * A plan made in one go (the Brainstorm view's Organise and Next Actions steps, `ProjectPlan`) also
 * keeps the steps that come later there, in order, under `## Next steps`: decided, but not on the
 * board until the one before is done. They are boxes too, each ticked once it is an Action.
 */

import { displayDate } from "../utils/date";

/** The frontmatter key and value that mark a plan note. */
export const PLAN_NOTE_KEY = "dragonglass";
export const PLAN_NOTE_VALUE = "plan";

/** Ideas typed one per line, as a list of ideas; bullets, numbering and task boxes are taken off. */
export function ideasFromText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]\]\s+/, "").trim())
    .filter(Boolean);
}

/** The heading in a plan note that holds its later steps; boxes anywhere else are ideas. */
const STEPS_HEADING = "Next steps";

/** The body of a new plan note: a heading, the date, the later steps in order and every idea, each an open box. */
export function planNoteBody(title: string, date: string, ideas: readonly string[], steps: readonly string[] = []): string {
  const section = (heading: string, lines: readonly string[]) => lines.length ? ["", `## ${heading}`, "", ...lines.map((line) => `- [ ] ${line}`)] : [];
  return [`# ${title}`, "", `*${displayDate(date)}*`, ...section(STEPS_HEADING, steps), ...section("Ideas", ideas), ""].join("\n");
}

/** An idea is one line: a longer text stays a note of its own. */
const IDEA_TEXT_LIMIT = 200;

/** Whether an idea's line has room for all an Inbox Item says. */
export function ideaHoldsText(text: string): boolean {
  return oneLine(text).length <= IDEA_TEXT_LIMIT && !/!\[|^```/m.test(text);
}

/** An Inbox Item as an idea: its title, and its text where that is short. */
export function inboxIdea(title: string, text: string): string {
  const details = ideaHoldsText(text) ? oneLine(text) : "";
  return details ? `${oneLine(title)}: ${details}` : oneLine(title);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The ideas of a plan note still to organise: its open boxes, in order, without the later steps. */
export function openPlanIdeas(content: string): string[] {
  return openBoxes(content).filter((box) => !box.step).map((box) => box.text);
}

/** The later steps of a plan note not yet Actions, in order. */
export function openPlanSteps(content: string): string[] {
  return openBoxes(content).filter((box) => box.step).map((box) => box.text);
}

function openBoxes(content: string): Array<{ text: string; step: boolean }> {
  const boxes: Array<{ text: string; step: boolean }> = [];
  let step = false;
  for (const line of content.split(/\r?\n/)) {
    const heading = /^#{1,6}[ \t]+(.+?)[ \t]*$/.exec(line);
    if (heading) step = heading[1]!.toLowerCase() === STEPS_HEADING.toLowerCase();
    const box = /^[ \t]*[-*+] \[ \][ \t]+(.+?)[ \t]*$/.exec(line);
    if (box) boxes.push({ text: box[1]!, step });
  }
  return boxes;
}

/** Ticks the first open box carrying exactly this idea; the note is returned unchanged when there is none. */
export function tickPlanIdea(content: string, idea: string): string {
  const lines = content.split("\n");
  const index = lines.findIndex((line) => {
    const match = /^([ \t]*[-*+]) \[ \][ \t]+(.+?)[ \t]*\r?$/.exec(line);
    return match?.[2] === idea;
  });
  if (index < 0) return content;
  lines[index] = lines[index]!.replace("[ ]", "[x]");
  return lines.join("\n");
}

/** A step to do now: it becomes a Next Action. */
export interface PlanStep {
  text: string;
  context: string;
}

/** A part of the plan: a new sub-project, or one the Project already has, which only gains steps. */
export interface PlanPart {
  /** Names the part within the plan, for `after`. */
  key: string;
  /** The existing sub-project, or `""` for a new one. */
  projectId: string;
  title: string;
  /** The key of the part a new one starts after, which then blocks it, or `""` to start now. */
  after: string;
  next: PlanStep[];
  /** Steps that come later, in order; they wait in the part's plan note. */
  later: string[];
}

/** Everything a Brainstorm session decided, written at once by `GtdRepository.savePlan`. */
export interface ProjectPlan {
  /** The Project planned, or `""` for a new one named `title`. */
  projectId: string;
  title: string;
  purpose: string;
  desiredOutcome: string;
  /** The Action the session was about, done once the plan is saved, or `""`. */
  actionId: string;
  /** The ideas as they were written, kept as a note. */
  ideas: string;
  /** Steps of the Project itself, outside any part. */
  next: PlanStep[];
  later: string[];
  parts: PlanPart[];
  notes: string[];
  someday: string[];
  /** Ideas nobody decided about yet: they wait under "Ideas to organise". */
  undecided: string[];
  /** Ideas from earlier plan notes that now have their place; their boxes are ticked. */
  taken: Array<{ path: string; text: string }>;
}

/** What stops a plan from being saved, checked before anything is written, or `undefined`. */
export function planProblem(plan: ProjectPlan): string | undefined {
  if (!plan.projectId && !plan.title.trim()) return "Name the Project.";
  const steps = [...plan.next, ...plan.parts.flatMap((part) => part.next)];
  if (steps.some((step) => !step.text.trim())) return "A Next Action has no text.";
  const without = steps.find((step) => !step.context.trim());
  if (without) return `“${without.text.trim()}” needs a context.`;
  const keys = new Set(plan.parts.map((part) => part.key));
  if (keys.size !== plan.parts.length) return "Two parts of the plan have the same key.";
  for (const part of plan.parts) {
    if (!part.projectId && !part.title.trim()) return "A part of the plan has no name.";
    if (!part.after) continue;
    if (part.projectId) return `“${part.title}” already exists, so the plan can't change when it starts.`;
    if (!keys.has(part.after)) return `“${part.title}” starts after a part that isn't in the plan.`;
    if (part.next.length) return `“${part.title}” starts later, so it has no Next Action yet.`;
  }
  return partsInOrder(plan.parts) ? undefined : "Parts of the plan wait for each other.";
}

/** The parts with each after the one it waits for, else as given; `undefined` when they wait in a circle. */
export function partsInOrder(parts: readonly PlanPart[]): PlanPart[] | undefined {
  const placed = new Set<string>();
  const order: PlanPart[] = [];
  let left = [...parts];
  while (left.length) {
    const ready = left.filter((part) => !part.after || placed.has(part.after));
    if (!ready.length) return undefined;
    for (const part of ready) {
      placed.add(part.key);
      order.push(part);
    }
    left = left.filter((part) => !placed.has(part.key));
  }
  return order;
}
