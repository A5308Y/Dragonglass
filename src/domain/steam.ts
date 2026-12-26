/**
 * The Steam games the person owns, as suggestions beside the lists in "What to do next?".
 *
 * Only games that fit how the person said they are get suggested; without a recent check-in there
 * are none. What a game is like is told by the tags Steam's players gave it. Dragonglass only reads
 * from Steam. The games are kept in `GTD/steam.json`, so devices without the key have them too.
 */

import { capacityLevel, SCALES, saidScale, type CheckIn, type CheckInAnswers, type CheckInStore, type EnergyNeed } from "./check-in";
import { mergeKeyed, recordMap } from "./merge";
import { localDate } from "../utils/date";

export const STEAM_STORE_VERSION = 1;
/** How long a check-in still says which games fit. Longer than for the work to do: a mood changes more slowly than what is urgent. */
export const MOOD_HOURS = 3;
/** The most games offered at once. */
export const STEAM_LIMIT = 8;
/** Below this there is no point in starting a game. */
export const LEAST_GAME_MINUTES = 30;
/** A feeling fainter than this on the star (1 to 10) doesn't choose the games. */
const FELT = 3;
/** The tags kept of each game, the most given first; further down they say little about it. */
const TAG_LIMIT = 12;
const DAY = 86_400_000;

export interface SteamSettings {
  enabled: boolean;
  /** The name of the secret holding the Web API key in this device's secret storage. */
  apiKeySecret: string;
  /** Whose games: a SteamID, a profile's address or its custom name, as typed. */
  profile: string;
  /** Games never to suggest, by name. */
  leftOut: string[];
  /** The vault-relative JSON file holding the games. */
  storePath: string;
}

export const DEFAULT_STEAM: SteamSettings = { enabled: false, apiKeySecret: "", profile: "", leftOut: [], storePath: "GTD/steam.json" };

export function parseSteamSettings(saved: unknown): SteamSettings {
  const value = record(saved);
  const path = text(value.storePath).trim().replace(/^\/+|\/+$/g, "");
  return {
    enabled: value.enabled === true,
    apiKeySecret: text(value.apiKeySecret),
    profile: text(value.profile).trim(),
    leftOut: Array.isArray(value.leftOut) ? parseLeftOut(value.leftOut.map(text).join("\n")) : [],
    storePath: path || DEFAULT_STEAM.storePath,
  };
}

/** Names as typed in the settings, one per line. */
export function parseLeftOut(typed: string): string[] {
  return [...new Set(typed.split("\n").map((line) => line.trim()).filter(Boolean))];
}

/** Whose games to read: a SteamID, or a custom name Steam has to look up; `null` when it is neither. */
export function steamProfile(typed: string): { id: string } | { name: string } | null {
  const value = typed.trim();
  const address = /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(id|profiles)\/([^/?#\s]+)/i.exec(value);
  const word = address ? address[2]! : value;
  if (/^7656119\d{10}$/.test(word)) return { id: word };
  if (address?.[1]?.toLowerCase() === "profiles") return null;
  return /^[A-Za-z0-9_-]{2,32}$/.test(word) ? { name: word } : null;
}

export interface SteamGame {
  name: string;
  /** Minutes played, ever and in the last two weeks. */
  minutes: number;
  recentMinutes: number;
  /** The most given first; empty when Steam has none, or none were read yet. */
  tags: string[];
  /** ISO, when the tags were read; `""` for never. */
  tagsRead: string;
  /** Software, videos and the like, which are in the library too. */
  notAGame?: true;
}

export interface SteamStoreData {
  version: number;
  /** ISO, when the library was last read; `""` for never. */
  fetched: string;
  /** Whose library it is, as set in `profile`. */
  profile: string;
  /** By Steam's app id. */
  games: Record<string, SteamGame>;
}

export function emptySteamStore(): SteamStoreData {
  return { version: STEAM_STORE_VERSION, fetched: "", profile: "", games: {} };
}

export function parseSteamStore(raw: unknown): SteamStoreData {
  const value = record(raw);
  const games: Record<string, SteamGame> = {};
  for (const [id, saved] of Object.entries(record(value.games))) {
    const game = record(saved);
    if (!/^\d+$/.test(id) || !text(game.name)) continue;
    games[id] = {
      name: text(game.name),
      minutes: count(game.minutes),
      recentMinutes: count(game.recentMinutes),
      tags: Array.isArray(game.tags) ? game.tags.map(text).filter(Boolean) : [],
      tagsRead: text(game.tagsRead),
      ...(game.notAGame === true ? { notAGame: true } : {}),
    };
  }
  return { version: STEAM_STORE_VERSION, fetched: text(value.fetched), profile: text(value.profile), games };
}

/** Of two libraries the one read last counts whole; two reads of the same one keep the newer tags of each game. */
export function mergeSteamStores(base: SteamStoreData, mine: SteamStoreData, theirs: SteamStoreData): SteamStoreData {
  const newer = mine.fetched >= theirs.fetched ? mine : theirs;
  if (mine.profile !== theirs.profile) return newer;
  const games = mergeKeyed(recordMap(base.games), recordMap(mine.games), recordMap(theirs.games), (_base, my, their) => {
    const [latest, other] = newer === mine ? [my, their] : [their, my];
    const tagged = latest.tagsRead >= other.tagsRead ? latest : other;
    const { notAGame: _kind, ...rest } = latest;
    return { ...rest, tags: tagged.tags, tagsRead: tagged.tagsRead, ...(tagged.notAGame ? { notAGame: true as const } : {}) };
  });
  return { ...newer, games: Object.fromEntries(games) };
}

// WHAT STEAM ANSWERS

export interface OwnedGame {
  id: string;
  name: string;
  minutes: number;
  recentMinutes: number;
}

/** The library, or `null` when Steam doesn't show it: a private profile's answer is empty, not an error. */
export function parseOwned(body: unknown): OwnedGame[] | null {
  const response = record(record(body).response);
  if (!Array.isArray(response.games)) return response.game_count === 0 ? [] : null;
  return response.games.map(record).flatMap((game) => (count(game.appid) && text(game.name).trim()
    ? [{ id: String(count(game.appid)), name: text(game.name).trim(), minutes: count(game.playtime_forever), recentMinutes: count(game.playtime_2weeks) }]
    : []));
}

/** The SteamID behind a custom name, or `null` when nobody has it. */
export function parseVanity(body: unknown): string | null {
  const response = record(record(body).response);
  return response.success === 1 && /^\d{17}$/.test(text(response.steamid)) ? text(response.steamid) : null;
}

/** Tag id → English name. */
export function parseTagNames(body: unknown): Map<number, string> {
  const tags = record(record(body).response).tags;
  return new Map((Array.isArray(tags) ? tags.map(record) : []).flatMap((tag) => (count(tag.tagid) && text(tag.name) ? [[count(tag.tagid), text(tag.name)] as const] : [])));
}

/** What the store says of these apps: their tags, and whether each is a game at all. One the store no longer has comes back without tags. */
export function parseTagged(body: unknown, names: ReadonlyMap<number, string>): Map<string, Pick<SteamGame, "tags" | "notAGame">> {
  const items = record(record(body).response).store_items;
  return new Map((Array.isArray(items) ? items.map(record) : []).flatMap((item) => {
    const id = count(item.appid) || count(item.id);
    if (!id) return [];
    const weighed = (Array.isArray(item.tags) ? item.tags.map(record) : []).sort((left, right) => count(right.weight) - count(left.weight));
    const tags = weighed.map((tag) => names.get(count(tag.tagid)) ?? "").filter(Boolean).slice(0, TAG_LIMIT);
    // 0, a game, is the default and may be left out of the answer.
    return [[String(id), { tags, ...(count(item.type) !== 0 ? { notAGame: true as const } : {}) }] as const];
  }));
}

/** The library as just read, keeping the tags known already. */
export function withOwned(store: SteamStoreData, owned: readonly OwnedGame[], profile: string, now: Date): SteamStoreData {
  const games = Object.fromEntries(owned.map(({ id, ...game }) => {
    const known = store.games[id];
    return [id, { ...game, tags: known?.tags ?? [], tagsRead: known?.tagsRead ?? "", ...(known?.notAGame ? { notAGame: true as const } : {}) }];
  }));
  return { version: STEAM_STORE_VERSION, fetched: now.toISOString(), profile, games };
}

/** Whose tags to read: those never read, and those read so long ago that players may have changed them. */
export function untagged(store: SteamStoreData, now: Date): string[] {
  return Object.entries(store.games).filter(([, game]) => !game.tagsRead || now.getTime() - Date.parse(game.tagsRead) > 90 * DAY).map(([id]) => id);
}

// WHAT FITS HOW THE PERSON IS

/** What a game is like, as far as it matters to a mood. */
type Trait = "calm" | "light" | "cheerful" | "absorbing" | "active" | "social" | "demanding" | "tense" | "heavy";

/** Steam's own tag names, as its store shows them in English. */
export const TRAIT_TAGS: Record<Trait, readonly string[]> = {
  calm: ["Relaxing", "Cozy", "Wholesome", "Walking Simulator", "Farming Sim", "Life Sim", "Nature", "Fishing", "Beautiful", "Gardening"],
  light: ["Casual", "Relaxing", "Cozy", "Short", "Arcade", "Hidden Object", "Point & Click", "Visual Novel", "Clicker", "Idler", "Match 3", "Walking Simulator", "Family Friendly"],
  cheerful: ["Funny", "Comedy", "Cute", "Colorful", "Wholesome", "Family Friendly", "Cartoony", "Cartoon", "Parody", "Memes", "Party", "Party Game"],
  absorbing: ["Story Rich", "Exploration", "Open World", "RPG", "Adventure", "Puzzle", "Mystery", "Building", "Base Building", "Crafting", "City Builder", "Sandbox",
    "Management", "Metroidvania", "Immersive", "Choices Matter", "Detective", "Automation"],
  active: ["Action", "Fast-Paced", "Hack and Slash", "FPS", "Shooter", "Platformer", "3D Platformer", "Racing", "Sports", "Rhythm", "Bullet Hell", "Beat 'em up",
    "Action Roguelike", "Action-Adventure", "Arcade", "Parkour", "Skateboarding"],
  social: ["Co-op", "Online Co-Op", "Local Co-Op", "Local Multiplayer", "Multiplayer", "Party", "Party Game", "Split Screen"],
  demanding: ["Difficult", "Souls-like", "Precision Platformer", "Grand Strategy", "4X", "RTS", "Programming", "Wargame", "MOBA", "e-sports", "Competitive",
    "Permadeath", "Traditional Roguelike", "Bullet Hell", "Colony Sim", "Political Sim", "Automation"],
  tense: ["Horror", "Survival Horror", "Psychological Horror", "Lovecraftian", "Thriller", "Gore", "Violent", "Souls-like", "PvP", "Battle Royale", "Zombies",
    "Dark", "Survival", "Permadeath", "Time Attack", "Competitive"],
  heavy: ["Horror", "Survival Horror", "Psychological Horror", "Psychological", "Dark", "Drama", "Emotional", "War", "Post-apocalyptic", "Dystopian", "Gore"],
};

interface Wish {
  wants: readonly Trait[];
  avoids: readonly Trait[];
}

/**
 * After Bowman and Tamborini (2012, doi:10.1177/1461444812450426): games lift a bad mood by asking
 * something of the player, but asking too much undoes it. So stress and low moods leave out what is
 * hard or grim, not what holds the attention. Which tags stand for that is a judgement of our own.
 */
const LOW: Wish = { wants: ["cheerful", "calm", "absorbing"], avoids: ["heavy", "tense", "demanding"] };
const GOOD: Wish = { wants: ["cheerful", "absorbing", "active", "social"], avoids: [] };
const TENSE: Wish = { wants: ["calm", "light", "cheerful"], avoids: ["tense", "demanding"] };
const CURIOUS: Wish = { wants: ["absorbing"], avoids: [] };
const QUIET: Wish = { wants: ["calm", "cheerful", "absorbing"], avoids: ["tense"] };
const EVEN: Wish = { wants: ["absorbing", "cheerful", "calm", "light"], avoids: ["demanding"] };
const CAPACITY: Record<EnergyNeed, Wish | null> = {
  low: { wants: ["light", "calm"], avoids: ["demanding"] },
  normal: null,
  high: { wants: ["active", "absorbing", "demanding"], avoids: [] },
};

/** By the name a feeling is stored under; one not here, such as a word of the person's own, changes nothing. */
const FEELINGS: Record<string, Wish> = {
  trauer: LOW,
  niedergeschlagenheit: LOW,
  scham: LOW,
  angst: TENSE,
  "ärger": { wants: ["active", "calm"], avoids: ["demanding"] },
  abneigung: { wants: ["absorbing", "cheerful"], avoids: ["heavy"] },
  freude: GOOD,
  zuneigung: { wants: ["social", "cheerful", "calm"], avoids: ["heavy"] },
  "gleichgültigkeit": { wants: ["absorbing", "active"], avoids: [] },
  // The words beside the star, which have no strength.
  begeistert: GOOD,
  stolz: GOOD,
  motiviert: GOOD,
  neugierig: CURIOUS,
  inspiriert: CURIOUS,
  dankbar: QUIET,
  zufrieden: QUIET,
  ruhig: QUIET,
  entspannt: QUIET,
  erleichtert: QUIET,
  geborgen: QUIET,
  hoffnungsvoll: GOOD,
  verbunden: { wants: ["social", "cheerful", "calm"], avoids: ["heavy"] },
  gestresst: TENSE,
  "überfordert": TENSE,
  angespannt: TENSE,
  ungeduldig: { wants: ["active", "light"], avoids: ["demanding"] },
  genervt: { wants: ["active", "calm"], avoids: ["demanding"] },
  frustriert: { wants: ["cheerful", "calm"], avoids: ["demanding"] },
  "erschöpft": { wants: ["light", "calm"], avoids: ["demanding", "tense"] },
  antriebslos: { wants: ["light", "absorbing"], avoids: ["demanding"] },
  gelangweilt: { wants: ["absorbing", "active", "demanding"], avoids: [] },
  einsam: { wants: ["social", "cheerful", "absorbing"], avoids: ["heavy"] },
  "enttäuscht": LOW,
};

/** How the person last said they are, or `null` when that is too long ago or it says nothing the rules understand. */
export function moodCheckIn(store: CheckInStore, now: Date): CheckIn | null {
  // A quick look only names the energy; its other answers are carried over.
  const latest = store.entries.find((entry) => !entry.deleted && !entry.quick);
  if (!latest) return null;
  const age = now.getTime() - Date.parse(latest.at);
  if (!(age >= 0 && age < MOOD_HOURS * 3_600_000)) return null;
  return SCALES.some((scale) => saidScale(latest, scale) !== null) || latest.restless || latest.feelings.some((name) => FEELINGS[name]) ? latest : null;
}

/** What to look for in a game, given the check-in and the energy there is now. */
export function wishes(mood: CheckIn, answers: Pick<CheckInAnswers, "energy" | "tiredness">): Wish[] {
  const scale = { mood: saidScale(mood, "mood"), stress: saidScale(mood, "stress") };
  const found: (Wish | null | undefined)[] = [
    scale.mood === null ? null : scale.mood <= 2 ? LOW : scale.mood >= 4 ? GOOD : null,
    scale.stress !== null && scale.stress >= 4 ? TENSE : null,
    CAPACITY[capacityLevel(answers)],
    mood.restless ? { wants: ["active"], avoids: [] } : null,
    ...mood.feelings.map((name) => ((mood.strengths[name] ?? FELT) >= FELT ? FEELINGS[name] : null)),
  ];
  const wished = found.filter((wish): wish is Wish => Boolean(wish));
  return wished.length ? wished : [EVEN];
}

export interface FittingGame {
  id: string;
  name: string;
  /** The tags that make it fit, at most two. */
  because: string[];
  minutes: number;
  recentMinutes: number;
}

/**
 * The games that fit: none with anything a wish avoids, each with something that at least half of the
 * wishes want. A game without tags is left out, since nothing says that it fits. Those being played
 * come first, then the ones that fit best; which of equals changes from day to day.
 */
export function fittingGames(store: SteamStoreData, wished: readonly Wish[], leftOut: readonly string[], now: Date): FittingGame[] {
  const avoided = new Set(wished.flatMap((wish) => wish.avoids).flatMap((trait) => TRAIT_TAGS[trait]).map(sameName));
  const never = new Set(leftOut.map(sameName));
  const day = localDate(now);
  const rated = Object.entries(store.games).flatMap(([id, game]) => {
    if (game.notAGame || never.has(sameName(game.name)) || game.tags.some((tag) => avoided.has(sameName(tag)))) return [];
    const has = (trait: Trait) => game.tags.filter((tag) => TRAIT_TAGS[trait].some((name) => sameName(name) === sameName(tag)));
    const met = wished.map((wish) => new Set(wish.wants.flatMap(has))).filter((tags) => tags.size > 0);
    if (met.length * 2 < wished.length) return [];
    // A tag that answers several wishes says the most.
    const answers = new Map<string, number>();
    for (const tag of met.flatMap((tags) => [...tags])) answers.set(tag, (answers.get(tag) ?? 0) + 1);
    const because = [...answers].sort((left, right) => right[1] - left[1] || game.tags.indexOf(left[0]) - game.tags.indexOf(right[0])).map(([tag]) => tag);
    return [{ id, name: game.name, because: because.slice(0, 2), minutes: game.minutes, recentMinutes: game.recentMinutes, met: met.length, strength: Math.min(3, because.length) }];
  });
  return rated
    .sort((left, right) => Number(right.recentMinutes > 0) - Number(left.recentMinutes > 0)
      || right.met - left.met || right.strength - left.strength || shuffle(left.id, day) - shuffle(right.id, day))
    .map(({ met: _met, strength: _strength, ...game }) => game);
}

/** "Relaxing, Cozy", then how much it was played. */
export function gameFacts(game: FittingGame): string[] {
  const played = game.recentMinutes > 0 ? "played in the last two weeks" : game.minutes === 0 ? "never played" : `played for ${game.minutes < 60 ? `${game.minutes} min` : `${Math.round(game.minutes / 60)} h`}`;
  return [game.because.join(", "), played];
}

/** Two spellings of one name, such as a list's "Hades" and Steam's "Hades™". */
export function sameName(name: string): string {
  return name.replace(/[™®©]/g, "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Where a tap opens it: its page in Steam's library, which has the Play button, or on a phone its page in the store. */
export function steamLink(id: string, mobile: boolean): string {
  return mobile ? `https://store.steampowered.com/app/${id}` : `steam://nav/games/details/${id}`;
}

/** A number that looks random but stays the same all day. */
function shuffle(id: string, day: string): number {
  let hash = 2_166_136_261;
  for (const char of `${day}:${id}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16_777_619) >>> 0;
  return hash;
}

function count(value: unknown): number {
  return Number.isInteger(value) && (value as number) > 0 ? value as number : 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
