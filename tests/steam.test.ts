import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { addCheckIn, defaultAnswers, emptyCheckInStore, newCheckIn, type CheckInAnswers, type CheckInExtras, type Scale } from "../src/domain/check-in";
import {
  DEFAULT_STEAM, emptySteamStore, fittingGames, gameFacts, mergeSteamStores, moodCheckIn, parseOwned, parseSteamSettings, parseSteamStore, sameName, steamLink, steamProfile,
  wishes, type SteamGame, type SteamStoreData,
} from "../src/domain/steam";
import { SteamService } from "../src/steam/steam-service";

const NOW = new Date(2026, 11, 26, 19, 0);
const ID = "76561190000000001";
const game = (name: string, tags: string[], changes: Partial<SteamGame> = {}): SteamGame =>
  ({ name, minutes: 0, recentMinutes: 0, tags, tagsRead: "2026-12-20T00:00:00Z", ...changes });
const library = (games: SteamGame[], changes: Partial<SteamStoreData> = {}): SteamStoreData =>
  ({ ...emptySteamStore(), games: Object.fromEntries(games.map((entry, index) => [String(index + 1), entry])), ...changes });

const SCALE_NAMES: Scale[] = ["energy", "tiredness", "mood", "stress"];
/** A check-in that said only this. */
function said(answers: Partial<CheckInAnswers>, extras: CheckInExtras = {}, at = NOW) {
  return newCheckIn("C1", { ...defaultAnswers(), ...answers }, {}, at, { unsaid: SCALE_NAMES.filter((scale) => answers[scale] === undefined), feelings: [], strengths: {}, ...extras });
}
const shelf = library([
  game("Doom Hall", ["Horror", "Action", "Gore"]),
  game("Tea Garden", ["Cozy", "Relaxing", "Farming Sim"]),
  game("Iron Peak", ["Difficult", "Platformer", "Colorful"]),
  game("Long Road", ["Story Rich", "Emotional", "Adventure"]),
  game("Paint Tool", ["Casual"], { notAGame: true }),
  game("Unknown", []),
]);
const fitting = (answers: Partial<CheckInAnswers>, extras: CheckInExtras = {}, leftOut: string[] = [], store = shelf) => {
  const mood = said(answers, extras);
  return fittingGames(store, wishes(mood, mood), leftOut, NOW).map(({ name }) => name).sort();
};

describe("the games that fit a mood", () => {
  it("are calm ones under stress, by the scale, a ray or a word", () => {
    for (const names of [fitting({ stress: 5 }), fitting({}, { feelings: ["angst"], strengths: { angst: 7 } }), fitting({}, { feelings: ["gestresst"] })]) {
      expect(names).toEqual(["Tea Garden"]);
    }
  });

  it("are neither grim nor hard in a low mood", () => {
    expect(fitting({ mood: 1 })).toEqual(["Tea Garden"]);
    expect(fitting({ mood: 5 })).toEqual(["Doom Hall", "Iron Peak", "Long Road"]);
  });

  it("may be hard with a lot of energy, but not with little", () => {
    expect(fitting({ energy: 5, tiredness: 1 })).toContain("Iron Peak");
    expect(fitting({ energy: 1, tiredness: 5 })).toEqual(["Tea Garden"]);
  });

  it("never include what has no tags, isn't a game or is left out", () => {
    for (const mood of [1, 3, 5]) for (const name of ["Unknown", "Paint Tool"]) expect(fitting({ mood })).not.toContain(name);
    expect(fitting({ stress: 5 }, {}, ["tea garden™"])).toEqual([]);
  });

  it("don't follow a faint feeling or a word nobody mapped", () => {
    expect(fitting({ mood: 5 }, { feelings: ["angst", "wuselig"], strengths: { angst: 1 } })).toEqual(fitting({ mood: 5 }));
  });

  it("start with what is being played, and stay put for the day", () => {
    const many = library([...Array.from({ length: 20 }, (_, index) => game(`Calm ${index}`, ["Relaxing"])), game("Current", ["Relaxing"], { minutes: 700, recentMinutes: 90 })]);
    const mood = said({ stress: 5 });
    const order = (now: Date) => fittingGames(many, wishes(mood, mood), [], now).map(({ name }) => name);
    expect(order(NOW)[0]).toBe("Current");
    expect(order(new Date(2026, 11, 26, 23, 0))).toEqual(order(NOW));
    expect(order(new Date(2026, 11, 27, 19, 0))).not.toEqual(order(NOW));
  });

  it("say why by their tags, never by the feeling", () => {
    const mood = said({}, { feelings: ["angst"] });
    const [first] = fittingGames(shelf, wishes(mood, mood), [], NOW);
    expect(gameFacts(first!)).toEqual(["Cozy, Relaxing", "never played"]);
    expect(gameFacts({ ...first!, minutes: 125 })[1]).toBe("played for 2 h");
  });
});

describe("the check-in the games go by", () => {
  const store = (...entries: ReturnType<typeof said>[]) => entries.reduce(addCheckIn, emptyCheckInStore());
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  it("is a recent one that said something, not a quick look", () => {
    expect(moodCheckIn(store(said({ mood: 2 }, {}, hoursAgo(2))), NOW)?.mood).toBe(2);
    expect(moodCheckIn(store(said({ mood: 2 }, {}, hoursAgo(4))), NOW)).toBeNull();
    expect(moodCheckIn(store(said({})), NOW)).toBeNull();
    expect(moodCheckIn(store(said({}, { feelings: ["wuselig"] })), NOW)).toBeNull();
    expect(moodCheckIn(emptyCheckInStore(), NOW)).toBeNull();
    const quick = { ...said({ energy: 2 }, { quick: true }, hoursAgo(0)), id: "C2" };
    expect(moodCheckIn(store(said({ mood: 2 }, {}, hoursAgo(1)), quick), NOW)?.id).toBe("C1");
  });
});

describe("what is typed and stored", () => {
  it("finds the profile in an address, a number or a name", () => {
    expect(steamProfile(`https://steamcommunity.com/profiles/${ID}/games`)).toEqual({ id: ID });
    expect(steamProfile(ID)).toEqual({ id: ID });
    expect(steamProfile("steamcommunity.com/id/some_one/")).toEqual({ name: "some_one" });
    expect(steamProfile("https://example.com/id/x")).toBeNull();
    expect(steamProfile("")).toBeNull();
  });
  it("reads settings and the file with care", () => {
    expect(parseSteamSettings(undefined)).toEqual(DEFAULT_STEAM);
    expect(parseSteamSettings({ enabled: true, leftOut: [" A ", "", "A"], storePath: "/x.json/" })).toMatchObject({ enabled: true, leftOut: ["A"], storePath: "x.json" });
    expect(parseSteamStore(JSON.parse(JSON.stringify(shelf)))).toEqual(shelf);
    expect(parseSteamStore({ games: { x: { name: "A" }, 5: {} } })).toEqual(emptySteamStore());
  });
  it("knows a name in two spellings", () => {
    expect(sameName("Pokémon: Hades™  II")).toBe(sameName("pokemon hades ii"));
  });
  it("tells a hidden library from an empty one", () => {
    expect(parseOwned({ response: {} })).toBeNull();
    expect(parseOwned({ response: { game_count: 0 } })).toEqual([]);
  });
  it("opens Steam on a computer and the store on a phone", () => {
    expect(steamLink("5", false)).toBe("steam://nav/games/details/5");
    expect(steamLink("5", true)).toBe("https://store.steampowered.com/app/5");
  });
  it("merges two devices' reads: the newer library, with the newer tags of each game", () => {
    const base = library([game("A", []), game("Sold", ["Casual"])], { profile: "me", fetched: "1" });
    const mine = library([game("A", ["Cozy"], { tagsRead: "2026-12-25T00:00:00Z" })], { profile: "me", fetched: "2" });
    const theirs = library([game("A", [], { minutes: 60 }), game("Sold", ["Casual"])], { profile: "me", fetched: "3" });
    expect(mergeSteamStores(base, mine, theirs)).toEqual({ ...theirs, games: { 1: { ...theirs.games[1], tags: ["Cozy"], tagsRead: "2026-12-25T00:00:00Z" } } });
    expect(mergeSteamStores(base, mine, { ...theirs, profile: "other" })).toEqual({ ...theirs, profile: "other" });
  });
});

/** Steam with these games, and a vault that keeps the file. */
function setup(owned: { appid: number; name: string; tags?: number[]; type?: number }[] | null, changes: Partial<typeof DEFAULT_STEAM> = {}) {
  const files: Record<string, string> = {};
  const asked: { url: URL; headers: Record<string, string> }[] = [];
  const failure: { status?: number; method?: string } = {};
  const get = async ({ url, headers }: { url: string; headers: Record<string, string> }) => {
    const address = new URL(url);
    asked.push({ url: address, headers });
    const answer = (response: unknown) => ({ status: 200, text: JSON.stringify({ response }) });
    if (failure.status && (!failure.method || address.pathname.includes(failure.method))) return { status: failure.status, text: "<html>" };
    if (address.pathname.includes("ResolveVanityURL")) return answer(address.searchParams.get("vanityurl") === "me" ? { success: 1, steamid: ID } : { success: 42 });
    if (address.pathname.includes("GetOwnedGames")) return answer(owned ? { game_count: owned.length, games: owned.map(({ appid, name }) => ({ appid, name, playtime_forever: 90 })) } : {});
    if (address.pathname.includes("GetTagList")) return answer({ tags: [{ tagid: 1, name: "Cozy" }, { tagid: 2, name: "Horror" }] });
    const { ids } = JSON.parse(address.searchParams.get("input_json")!) as { ids: { appid: number }[] };
    return answer({ store_items: ids.flatMap(({ appid }) => {
      const item = owned!.find((entry) => entry.appid === appid)!;
      return item.tags ? [{ appid, ...(item.type ? { type: item.type } : {}), tags: item.tags.map((tagid, index) => ({ tagid, weight: index + 1 })) }] : [];
    }) });
  };
  const app = {
    secretStorage: { getSecret: () => "SECRET" },
    vault: { on: () => ({}), offref: () => undefined, adapter: {
      exists: async () => true, mkdir: async () => undefined,
      read: async (path: string) => { if (!(path in files)) throw new Error("none"); return files[path]!; },
      write: async (path: string, text: string) => { files[path] = text; },
    } },
  } as unknown as App;
  const settings = { ...DEFAULT_STEAM, enabled: true, apiKeySecret: "steam", profile: "me", ...changes };
  return { service: new SteamService(app, () => settings, get), asked, failure, files, settings };
}

describe("reading Steam", () => {
  it("keeps the library with its tags, and only ever reads", async () => {
    const steam = setup([{ appid: 10, name: "Tea", tags: [2, 1] }, { appid: 11, name: "Paint", tags: [1], type: 6 }, { appid: 12, name: "Gone" }]);
    await steam.service.sync();
    expect(steam.service.library().games).toMatchObject({ 10: { name: "Tea", minutes: 90, tags: ["Cozy", "Horror"] }, 11: { notAGame: true }, 12: { tags: [] } });
    expect(parseSteamStore(JSON.parse(steam.files["GTD/steam.json"]!))).toEqual(steam.service.library());
    expect(steam.asked.map(({ url }) => url.pathname.split("/")[2])).toEqual(["ResolveVanityURL", "GetOwnedGames", "GetTagList", "GetItems"]);
    expect(steam.asked.every(({ url, headers }) => !url.href.includes("SECRET") && headers["x-webapi-key"] === "SECRET")).toBe(true);
    expect(JSON.stringify(steam.files)).not.toContain("SECRET");
    // The tags are known now.
    await steam.service.sync();
    expect(steam.asked).toHaveLength(6);
  });

  it("asks for a large library's tags fifty at a time", async () => {
    const steam = setup(Array.from({ length: 120 }, (_, index) => ({ appid: index + 1, name: `G${index}`, tags: [1] })), { profile: ID });
    await steam.service.sync();
    expect(steam.asked.filter(({ url }) => url.pathname.includes("GetItems"))).toHaveLength(3);
    expect(Object.values(steam.service.library().games).every(({ tags }) => tags[0] === "Cozy")).toBe(true);
  });

  it("says what is wrong in words that help, without the key", async () => {
    await expect(setup(null).service.sync()).rejects.toThrow("doesn't show this profile's games");
    await expect(setup([], { profile: "nobody" }).service.sync()).rejects.toThrow("no profile called “nobody”");
    const refused = setup([]);
    refused.failure.status = 403;
    await expect(refused.service.sync()).rejects.toThrow("didn't accept");
    expect(refused.service.getStatus()).toEqual({ state: "error", error: "Steam didn't accept the Web API key." });
  });

  it("keeps the games when only the tags fail, and reads the tags next time", async () => {
    const steam = setup([{ appid: 10, name: "Tea", tags: [1] }]);
    Object.assign(steam.failure, { status: 500, method: "GetItems" });
    await expect(steam.service.sync()).rejects.toThrow("status 500");
    expect(steam.service.library().games[10]).toMatchObject({ name: "Tea", tags: [] });
    delete steam.failure.status;
    await steam.service.sync();
    expect(steam.service.library().games[10]!.tags).toEqual(["Cozy"]);
  });

  it("looks again once the library is old, or somebody else's", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const steam = setup([{ appid: 10, name: "Tea", tags: [1] }], { profile: ID });
    const stop = steam.service.start();
    const looks = () => steam.asked.filter(({ url }) => url.pathname.includes("GetOwnedGames")).length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(looks()).toBe(1);
    await vi.advanceTimersByTimeAsync(11 * 3_600_000);
    expect(looks()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(looks()).toBe(2);
    steam.settings.profile = "me";
    steam.service.settingsChanged();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(looks()).toBe(3);
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
