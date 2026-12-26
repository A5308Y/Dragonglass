/**
 * Handing a task to an agent on another machine through a private GitHub repository: what it is
 * told, what is remembered about it, and how its state reads. `agent/handoff/layout.mjs` says where
 * things are in the repository, `src/handoff/handoff-service.ts` does the asking.
 *
 * The person chooses every note that goes along. Nothing else leaves the vault but the message, which
 * they can read before it is sent.
 */

import { isQuestionId, safePath } from "../../agent/handoff/layout.mjs";
import { repositoryName } from "../../agent/handoff/repository.mjs";
import type { ActionBefore } from "./delegated-action";
import type { AgentRunStatus } from "./delegation";
import { mergeKeyed, recordMap } from "./merge";
import { ACTION_STATUSES, type ActionStatus } from "./types";

export const HANDOFF_STORE_VERSION = 1;

/** GitHub's page for a new token, filled in with the one permission needed; the repository is chosen there. */
export const HANDOFF_NEW_TOKEN = "https://github.com/settings/personal-access-tokens/new?name=Dragonglass%20hand-offs&expires_in=365&contents=write";

export interface HandoffSettings {
  /** The private repository, as `owner/name`; empty while hand-offs aren't set up. */
  repository: string;
  /** The name of the secret holding its access token in this device's secret storage. */
  tokenSecret: string;
  /** Where results go that belong to no Project. */
  directory: string;
  /** The vault-relative JSON file the hand-offs are remembered in. */
  storePath: string;
}

export const DEFAULT_HANDOFF: HandoffSettings = { repository: "", tokenSecret: "", directory: "Agent results", storePath: "GTD/handoffs.json" };

export function parseHandoffSettings(saved: unknown): HandoffSettings {
  const value = record(saved);
  const path = (raw: unknown, otherwise: string) => text(raw).trim().replace(/^\/+|\/+$/g, "") || otherwise;
  return {
    repository: repositoryName(value.repository),
    tokenSecret: text(value.tokenSecret),
    directory: path(value.directory, DEFAULT_HANDOFF.directory),
    storePath: path(value.storePath, DEFAULT_HANDOFF.storePath),
  };
}

// THE AGENTS

/** An agent some machine offers, as its helper says in `helpers/<device>.json`. */
export interface HandoffAgent {
  provider: string;
  /** "Claude" */
  name: string;
  detail: string;
  device: string;
}

export function parseHelper(raw: unknown): HandoffAgent[] {
  const { device, providers } = record(raw);
  if (!text(device)) return [];
  return (Array.isArray(providers) ? providers : []).map(record).filter(({ id, name }) => text(id) && text(name))
    .map(({ id, name, detail }) => ({ provider: text(id), name: line(text(name), 40), detail: line(text(detail), 80), device: line(text(device), 40) }));
}

export function agentLabel({ name, device }: Pick<HandoffAgent, "name" | "device">): string {
  return `${name} on ${device}`;
}

// THE MESSAGE

export interface HandoffBriefInput {
  instructions: string;
  /** The Action handed over, with the text of its note. */
  action?: { title: string; body: string };
  project?: { breadcrumb: string; desiredOutcome: string };
  /** For a whole Project: its open Actions, one per line. */
  openActions?: readonly string[];
  /** The vault paths of the notes that go along. */
  notes: readonly string[];
}

/** What the agent is told, word for word; the dialog shows it before anything is sent. */
export function handoffBrief(input: HandoffBriefInput): string {
  const section = (title: string, body: string) => (body.trim() ? [`## ${title}`, "", body.trim(), ""] : []);
  return [
    "# Task",
    "",
    input.instructions.trim(),
    "",
    ...section("The Action this is about", input.action ? `${input.action.title}\n\n${input.action.body.trim()}` : ""),
    ...section("The Project it belongs to", input.project?.breadcrumb ?? ""),
    ...section("What the Project is meant to achieve", input.project?.desiredOutcome ?? ""),
    ...section("The Project's open Actions", (input.openActions ?? []).map((title) => `- ${title}`).join("\n")),
    ...section("Notes that go with it", input.notes.map((path) => `- \`material/${path}\``).join("\n")),
  ].join("\n");
}

// WHAT IS REMEMBERED

export interface HandoffQuestion {
  id: string;
  question: string;
  askedAt: string;
}

/** `sent` until the other machine has it; `stopping` until it says that it has stopped. */
export type HandoffState = "sent" | "blocked" | "running" | "waiting" | "stopping" | "finished" | "failed" | "stopped";

export interface Handoff {
  id: string;
  title: string;
  projectId?: string;
  /** The Action that waits for it: the one handed over, or one made for a whole Project's task. */
  actionId?: string;
  /** What the handed-over Action was like, to put it back; one made for the task has none. */
  before?: ActionBefore;
  provider: string;
  agent: string;
  device: string;
  createdAt: string;
  state: HandoffState;
  /** Why it isn't going on, or why it failed. */
  note?: string;
  questions: HandoffQuestion[];
  /** The questions answered here, whether or not the agent has the answer yet. */
  answered: string[];
  model?: string;
  /** The vault folder the results are in. */
  folder?: string;
  /** Its end has been dealt with in the vault. */
  settled?: true;
  /** When any of this last changed. */
  updatedAt: string;
}

export interface HandoffStoreData {
  version: number;
  tasks: Record<string, Handoff>;
}

export function emptyHandoffStore(): HandoffStoreData {
  return { version: HANDOFF_STORE_VERSION, tasks: {} };
}

const STATES: readonly HandoffState[] = ["sent", "blocked", "running", "waiting", "stopping", "finished", "failed", "stopped"];

export function parseHandoffStore(raw: unknown): HandoffStoreData {
  const tasks: Record<string, Handoff> = {};
  for (const [id, saved] of Object.entries(record(record(raw).tasks))) {
    const value = record(saved);
    const state = STATES.find((known) => known === value.state);
    if (!state || !text(value.title) || !text(value.createdAt)) continue;
    const before = record(value.before);
    const optional = (key: "projectId" | "actionId" | "note" | "model" | "folder") => (text(value[key]) ? { [key]: text(value[key]) } : {});
    tasks[id] = {
      id,
      title: text(value.title),
      ...optional("projectId"),
      ...optional("actionId"),
      ...(ACTION_STATUSES.includes(before.status as ActionStatus) ? { before: before as unknown as ActionBefore } : {}),
      provider: text(value.provider),
      agent: text(value.agent),
      device: text(value.device),
      createdAt: text(value.createdAt),
      state,
      ...optional("note"),
      questions: parseQuestions(value.questions),
      answered: (Array.isArray(value.answered) ? value.answered : []).filter(isQuestionId),
      ...optional("model"),
      ...optional("folder"),
      ...(value.settled === true ? { settled: true as const } : {}),
      updatedAt: text(value.updatedAt),
    };
  }
  return { version: HANDOFF_STORE_VERSION, tasks };
}

/** What has been dealt with stays so, answers add up, and otherwise the later state counts. */
export function mergeHandoffStores(base: HandoffStoreData, mine: HandoffStoreData, theirs: HandoffStoreData): HandoffStoreData {
  return {
    version: HANDOFF_STORE_VERSION,
    tasks: Object.fromEntries(mergeKeyed(recordMap(base.tasks), recordMap(mine.tasks), recordMap(theirs.tasks), (_base, my, their) => {
      const settled = my.settled !== their.settled;
      const chosen = settled ? (my.settled ? my : their) : my.updatedAt >= their.updatedAt ? my : their;
      return { ...chosen, answered: [...new Set([...my.answered, ...their.answered])].sort() };
    })),
  };
}

/** Settled ones are kept for a while, to be seen on the Project's page; their results stay in the vault. */
const KEPT_DAYS = 90;

export function withoutOldHandoffs(store: HandoffStoreData, now: Date): HandoffStoreData {
  const oldest = new Date(now.getTime() - KEPT_DAYS * 24 * 60 * 60_000).toISOString();
  return { ...store, tasks: Object.fromEntries(Object.entries(store.tasks).filter(([, task]) => !task.settled || task.updatedAt >= oldest)) };
}

// WHAT THE OTHER MACHINE SAYS

export interface HandoffReport {
  state: Exclude<HandoffState, "sent" | "stopping">;
  note?: string;
  questions: HandoffQuestion[];
  model?: string;
  /** Results that stayed on the other machine: links, hidden files, or too much at once. */
  left: string[];
}

export function parseReport(raw: unknown): HandoffReport | null {
  const value = record(raw);
  const state = STATES.find((known) => known === value.state);
  if (!state || state === "sent" || state === "stopping") return null;
  const note = line(text(value.error) || text(value.note), 300);
  return {
    state,
    ...(note ? { note } : {}),
    questions: state === "waiting" ? parseQuestions(value.questions) : [],
    ...(text(value.model) ? { model: line(text(value.model), 80) } : {}),
    left: (Array.isArray(value.left) ? value.left : []).map(text).filter(Boolean),
  };
}

/** The hand-off with what the other machine says about it; the same object when that is nothing new. */
export function reported(task: Handoff, report: HandoffReport, now: string): Handoff {
  const ended = report.state === "finished" || report.state === "failed" || report.state === "stopped";
  // A stop that is under way isn't undone by news from before it.
  const state = task.state === "stopping" && !ended ? "stopping" : report.state;
  const { note: _note, model: _model, ...rest } = task;
  const next: Handoff = {
    ...rest,
    state,
    questions: report.questions,
    ...(report.note ? { note: report.note } : {}),
    ...(report.model ?? task.model ? { model: (report.model ?? task.model)! } : {}),
  };
  const told = (one: Handoff) => JSON.stringify([one.state, one.note, one.questions, one.model]);
  return told(next) === told(task) ? task : { ...next, updatedAt: now };
}

/** What it asks and nobody has answered yet. */
export function openQuestions(task: Handoff): HandoffQuestion[] {
  return task.state === "waiting" ? task.questions.filter(({ id }) => !task.answered.includes(id)) : [];
}

export function isOver(task: Handoff): boolean {
  return task.state === "finished" || task.state === "failed" || task.state === "stopped";
}

// HOW IT READS

/** The hand-off as a run on the Project's page, which knows runs on this Mac already. */
export function handoffRunStatus(task: Handoff): AgentRunStatus {
  switch (task.state) {
    case "sent":
    case "blocked":
      return "queued";
    case "waiting":
      return openQuestions(task).length ? "waiting" : "running";
    case "stopping":
      return "running";
    default:
      return task.state;
  }
}

export function handoffStatusText(task: Handoff): string {
  switch (task.state) {
    case "sent":
      return `Sent; ${task.device} hasn't picked it up yet`;
    case "blocked":
      return `Has to wait: ${task.note ?? `${task.device} can't start it`}`;
    case "running":
      return "Working";
    case "waiting":
      return openQuestions(task).length ? "Waiting for your answer" : "Your answer is on its way";
    case "stopping":
      return "Stopping";
    case "finished":
      return "Finished";
    case "stopped":
      return "Stopped";
    case "failed":
      return `Failed${task.note ? `: ${task.note.replace(/\.$/, "")}` : ""}`;
  }
}

/** Who a handed-over Action waits for, with what they ask, as its card shows it (`delegated_to`). */
export function waitsFor(task: Handoff): string {
  const [question] = openQuestions(task);
  return question ? `${agentLabel({ name: task.agent, device: task.device })} asks: ${line(question.question, 80)}` : agentLabel({ name: task.agent, device: task.device });
}

/** What was said on both sides, as a note beside the results; `""` when there is nothing. */
export function conversationNote(title: string, agent: string, brief: string, jsonl: string): string {
  const names: Record<string, string> = { agent, question: `${agent} asks`, answer: "You" };
  const turns = jsonl.split("\n").flatMap((entry) => {
    try {
      const { role, text: said } = record(JSON.parse(entry));
      const name = names[text(role)];
      return name && text(said).trim() ? [`## ${name}\n\n${belowTurn(text(said).trim())}`] : [];
    } catch {
      return [];
    }
  });
  if (!turns.length) return "";
  return `${[`# ${line(title, 200)}`, `## You\n\n${belowTurn(brief.trim())}`, ...turns].join("\n\n")}\n`;
}

/** Headings in what was said, moved below the headings that say who said it. */
function belowTurn(said: string): string {
  let fence = false;
  return said.split("\n").map((row) => {
    if (/^\s*(```|~~~)/.test(row)) fence = !fence;
    return !fence && /^#{1,4} /.test(row) ? `##${row}` : row;
  }).join("\n");
}

/** Where a result goes below the results' folder, or `null` for a name that has no place in a vault. */
export function resultPath(folder: string, name: string): string | null {
  const safe = safePath(name);
  return safe && !/[*?"<>|]/.test(safe) ? `${folder}/${safe}` : null;
}

function parseQuestions(value: unknown): HandoffQuestion[] {
  return (Array.isArray(value) ? value : []).map(record).filter(({ id, question }) => isQuestionId(id) && text(question).trim())
    .map(({ id, question, askedAt }) => ({ id: text(id), question: text(question).trim().slice(0, 5_000), askedAt: text(askedAt) }));
}

function line(value: string, limit: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
