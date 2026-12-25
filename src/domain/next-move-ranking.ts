/**
 * Ranking the next-move candidates with a model (the ChatGPT plan): it sees the check-in, the
 * day's health values, what was chosen and set aside lately, and the candidates the rules
 * gathered; it picks up to five in order with a reason each, suggests a time slice, and now and
 * then one thing that isn't on any list (the wildcard).
 *
 * It only orders what the rules offer: an answer naming an unknown candidate loses that pick,
 * and an answer without a usable pick is no answer, so the rules' order stays.
 */

import { jsonObject, tidy, withoutThinking } from "./brainstorm-partner";
import { AWAY_REASON_TEXT, capacityLevel, saidScale, type CheckIn, type CheckInAnswers, type DayHealth, type Scale } from "./check-in";
import { TOP_COUNT, type Candidate } from "./next-move";

export interface RankingPick {
  id: string;
  reason: string;
}

export interface Ranking {
  picks: RankingPick[];
  slice: { minutes: number; line: string } | null;
  wildcard: { title: string; reason: string } | null;
}

/** A past check-in as the model sees it. */
export interface RecentCheckIn {
  at: string;
  energy: number | null;
  mood: number | null;
  chosen: string | null;
  dismissed: string[];
}

export const RANKING_INSTRUCTIONS = [
  "You help one person decide what to do next. They use GTD (Getting Things Done): their next actions, an inbox to",
  "process, focused work sessions called Sittings, checklists, and lists of books, podcasts and games for their free time.",
  "You get a short check-in (how they feel now), health values from their ring and food log, what they picked lately,",
  "and candidates gathered by rules, each with an id. Pick up to 5 candidates, best first. The first is your recommendation.",
  "Weigh their state honestly: low energy or high tiredness favours light, short things or rest; high energy favours the",
  "hardest important work; stress favours something small and finishable or a reset; restlessness favours moving.",
  "If they name the mode they are in (their inner state, such as focused or creative), prefer actions marked with that mode.",
  "If they name the contexts possible now (where they are, what is at hand), actions that need another one are already left out.",
  "The time available already ends at their next calendar event, if one is named: pick what can be finished before it.",
  "Actions that are on the calendar now or about to start come before other work.",
  "Body needs come first when they are real: hungry means food before work, thirsty means a drink.",
  "Among Actions, those in focus come first, then the next step of a Project in focus, then deadlines (overdue, due today); all of them matter during working hours. Evenings and weekends lean to rest,",
  "reading, podcasts and games unless something is due. Don't pick more than two body suggestions.",
  "Don't push what they set aside in the last hours again unless something changed.",
  "If they say what kept them away from their list, let it shape the picks: fewer, smaller and clearer ones when there were",
  "too many options or tasks were unclear, something light when energy was short, rest or something enjoyable when they",
  "needed time off. Never reproach them for having been away.",
  "Give each pick a reason of one short line, addressed to them, naming what in their state or the facts makes it fit.",
  "Also suggest a time slice: how many minutes to give the first pick, at most the time they have, and one line saying what",
  "to do in it (e.g. a 50-minute Sitting, then a walk).",
  "Occasionally, and only when it clearly fits better than everything on the list, add one wildcard: a small, concrete",
  "thing not among the candidates (e.g. call a friend, stretch for five minutes, tidy the desk). Most of the time it is null.",
  "Write in the language of their note if they wrote one, otherwise in English.",
  "Answer with JSON only:",
  '{"picks": [{"id": "c1", "reason": "…"}], "slice": {"minutes": 50, "line": "…"}, "wildcard": {"title": "…", "reason": "…"} or null}',
].join(" ");

/** The short ids the model sees (`c1`, `c2`…), so it can't garble an Action id or a path. */
export function promptKeys(candidates: readonly Candidate[]): Map<string, Candidate> {
  return new Map(candidates.map((candidate, index) => [`c${index + 1}`, candidate]));
}

export interface RankingRequest {
  now: Date;
  answers: CheckInAnswers;
  /** The scales the person left out, which are left out here too. */
  unsaid?: readonly Scale[];
  /** The minutes there are. */
  minutes: number;
  /** When the next commitment starts, if that is what ends the time. Never what it is: it may be someone else's business. */
  until: string;
  health: DayHealth | null;
  recent: readonly RecentCheckIn[];
  candidates: readonly Candidate[];
}

/** The input the model reads: when, how they are, health, recent picks, and the candidates. */
export function rankingInput(request: RankingRequest): string {
  const { now, answers } = request;
  const weekday = now.toLocaleDateString("en-GB", { weekday: "long" });
  const lines = [
    `Now: ${weekday}, ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    "",
    "Check-in (scales 1 to 5):",
    ...([
      ["energy", "1 drained, 5 full"],
      ["tiredness", "1 wide awake, 5 very tired"],
      ["mood", "1 low, 5 good"],
      ["stress", "1 calm, 5 very tense"],
    ] as const).filter(([scale]) => !request.unsaid?.includes(scale)).map(([scale, ends]) => `- ${scale} ${answers[scale]} (${ends})`),
    `- overall capacity: ${capacityLevel(answers)}`,
    `- time available: ${request.until
      ? `about ${request.minutes} minutes, until their next calendar event at ${request.until}`
      : answers.available === "open" ? "open-ended" : `about ${request.minutes} minutes`}`,
    ...(answers.contexts.length ? [`- contexts possible now: ${clipLine(answers.contexts.join(", "), 300)}`] : []),
    ...(answers.mode ? [`- mode they are in: ${clipLine(answers.mode, 100)}`] : []),
    ...(answers.hungry ? ["- hungry"] : []),
    ...(answers.thirsty ? ["- thirsty"] : []),
    ...(answers.restless ? ["- restless"] : []),
    ...(answers.note.trim() ? [`- their note: ${clipLine(answers.note, 500)}`] : []),
    ...(answers.away.length
      ? [`- what kept them away from their list: ${answers.away.map((reason) => `“${AWAY_REASON_TEXT[reason]}”`).join(", ")}`]
      : []),
    "",
    ...healthLines(request.health),
    ...recentLines(request.recent),
    "Candidates:",
    ...[...promptKeys(request.candidates)].map(([key, candidate]) => candidateLine(key, candidate)),
  ];
  return lines.join("\n");
}

/**
 * Reads the model's answer. Picks naming unknown or repeated ids are dropped, at most `TOP_COUNT`
 * are kept, the slice is clamped to the time available, and there is at most one wildcard.
 * `null` when nothing usable came back, so the rules' order stays.
 */
export function parseRanking(text: string, candidates: readonly Candidate[], available: number): Ranking | null {
  const parsed = jsonObject(withoutThinking(text));
  if (!parsed) return null;
  const keys = promptKeys(candidates);
  const seen = new Set<string>();
  const picks: RankingPick[] = [];
  for (const raw of Array.isArray(parsed.picks) ? parsed.picks : []) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const key = typeof entry.id === "string" ? entry.id.trim() : "";
    const candidate = keys.get(key) ?? candidates.find((other) => other.id === key);
    if (!candidate || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    picks.push({ id: candidate.id, reason: typeof entry.reason === "string" ? tidy(entry.reason) : "" });
    if (picks.length === TOP_COUNT) break;
  }
  if (!picks.length) return null;
  return { picks, slice: parseSlice(parsed.slice, available), wildcard: parseWildcard(parsed.wildcard) };
}

/** Recent check-ins as the model sees them: the last two weeks, at most ten. */
export function recentForRanking(entries: readonly CheckIn[], now: Date, excludeId: string): RecentCheckIn[] {
  const since = now.getTime() - 14 * 86_400_000;
  return entries
    .filter((entry) => !entry.deleted && !entry.moment && entry.id !== excludeId && Date.parse(entry.at) >= since)
    .slice(0, 10)
    .map((entry) => ({
      at: entry.at,
      energy: saidScale(entry, "energy"),
      mood: saidScale(entry, "mood"),
      chosen: entry.chosen?.title ?? null,
      dismissed: entry.dismissed.map((pick) => pick.title),
    }));
}

function parseSlice(raw: unknown, available: number): Ranking["slice"] {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const minutes = Math.round(Number(entry.minutes));
  const line = typeof entry.line === "string" ? tidy(entry.line) : "";
  if (!Number.isFinite(minutes) || minutes <= 0 || !line) return null;
  return { minutes: Math.min(minutes, available), line };
}

function parseWildcard(raw: unknown): Ranking["wildcard"] {
  if (Array.isArray(raw)) raw = raw[0];
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const title = typeof entry.title === "string" ? tidy(entry.title) : "";
  if (!title) return null;
  return { title, reason: typeof entry.reason === "string" ? tidy(entry.reason) : "" };
}

function healthLines(health: DayHealth | null): string[] {
  if (!health) return [];
  const parts = [
    health.sleepScore !== undefined ? `sleep score ${health.sleepScore}` : "",
    health.sleepMinutes !== undefined ? `slept ${Math.floor(health.sleepMinutes / 60)} h ${health.sleepMinutes % 60} min` : "",
    health.readiness !== undefined ? `readiness ${health.readiness}` : "",
    health.hrv !== undefined ? `HRV ${health.hrv} ms` : "",
    health.lowestHr !== undefined ? `lowest heart rate ${health.lowestHr}` : "",
    health.steps !== undefined ? `${health.steps} steps so far` : "",
    health.outsideMinutes !== undefined ? `${health.outsideMinutes} min outside today` : "",
    health.daylightOutsideMinutes !== undefined ? `${health.daylightOutsideMinutes} min in daylight` : "",
    health.lastMeal ? `last meal at ${health.lastMeal}` : "",
    health.lastCaffeine ? `last caffeine at ${health.lastCaffeine}` : "",
    health.kcal !== undefined ? `${health.kcal} kcal eaten today` : "",
  ].filter(Boolean);
  return parts.length ? ["Health today (Oura ring, food log):", ...parts.map((part) => `- ${part}`), ""] : [];
}

function recentLines(recent: readonly RecentCheckIn[]): string[] {
  if (!recent.length) return [];
  return [
    "Recent check-ins, newest first:",
    ...recent.map((entry) => {
      const at = new Date(entry.at);
      const when = `${at.toLocaleDateString("en-GB", { weekday: "short" })} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
      const parts = [
        [entry.energy === null ? "" : `energy ${entry.energy}`, entry.mood === null ? "" : `mood ${entry.mood}`].filter(Boolean).join(", "),
        entry.chosen ? `chose “${clipLine(entry.chosen, 120)}”` : "chose nothing",
        ...(entry.dismissed.length ? [`set aside ${entry.dismissed.slice(0, 5).map((title) => `“${clipLine(title, 80)}”`).join(", ")}`] : []),
      ];
      return `- ${when}: ${parts.filter(Boolean).join("; ")}`;
    }),
    "",
  ];
}

function candidateLine(key: string, candidate: Candidate): string {
  const details = [
    candidate.minutes !== undefined ? `${candidate.minutes} min` : "",
    candidate.energy && candidate.energy !== "normal" ? `${candidate.energy} energy` : "",
    candidate.project ? `project: ${clipLine(candidate.project, 120)}` : "",
    candidate.context ? `context: ${candidate.context}` : "",
    candidate.mode ? `mode: ${candidate.mode}` : "",
    ...candidate.facts,
  ].filter(Boolean);
  return `- ${key} [${candidate.label}] ${clipLine(candidate.title, 200)}${details.length ? ` (${details.join("; ")})` : ""}`;
}

function clipLine(text: string, limit: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
