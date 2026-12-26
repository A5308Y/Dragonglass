import { normalizePath, requestUrl, type App } from "obsidian";
import { same } from "../domain/merge";
import {
  emptySteamStore, mergeSteamStores, parseOwned, parseSteamStore, parseTagged, parseTagNames, parseVanity, steamProfile, untagged, withOwned,
  type SteamSettings, type SteamStoreData,
} from "../domain/steam";
import { SyncedJsonFile } from "../state/synced-json-file";

type Get = (request: { url: string; headers: Record<string, string>; throw: boolean }) => Promise<{ status: number; text: string }>;

export interface SteamStatus {
  state: "idle" | "syncing" | "success" | "error";
  error?: string;
}

const API = "https://api.steampowered.com";
/** A library changes slowly, and only what was played lately needs a look each day. */
const REFRESH_HOURS = 12;
/** After a failed look. */
const RETRY_HOURS = 1;
/** How many games the store is asked about at once. */
const TAG_BATCH = 50;

/**
 * Reads which games the person owns on Steam and what their tags are, and keeps both in
 * `GTD/steam.json` (`domain/steam.ts` says which of them fit a mood). It never changes anything on Steam.
 *
 * The library comes from a documented call. The tags come from the calls Steam's own store page makes,
 * which aren't documented: should they change, the library is still kept, and the status says what failed.
 */
export class SteamService {
  private store: SteamStoreData = emptySteamStore();
  private loading: Promise<void> | null = null;
  private readonly file: SyncedJsonFile<SteamStoreData>;
  private status: SteamStatus = { state: "idle" };
  private readonly listeners = new Set<() => void>();
  private timer: number | null = null;
  private stopped = false;
  private settingsSeen = "";
  private active: Promise<void> | null = null;

  constructor(
    private readonly app: App,
    private readonly getSettings: () => SteamSettings,
    private readonly get: Get = requestUrl as unknown as Get,
  ) {
    this.file = new SyncedJsonFile(app, {
      path: () => normalizePath(this.getSettings().storePath),
      parse: parseSteamStore,
      empty: emptySteamStore,
      merge: mergeSteamStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
        this.notify();
      },
    });
  }

  start(): () => void {
    this.settingsSeen = this.accountSettings();
    const watching = this.file.watch();
    void this.load().then(() => this.schedule());
    return () => {
      this.stopped = true;
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = null;
      for (const ref of watching) this.app.vault.offref(ref);
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStatus(): SteamStatus {
    return this.status;
  }

  /** The games as last read by any device. */
  library(): SteamStoreData {
    return this.store;
  }

  /** Called whenever any setting is saved; looks again only if whose games to read changed. */
  settingsChanged(): void {
    const settings = this.accountSettings();
    if (settings === this.settingsSeen) return;
    this.settingsSeen = settings;
    void this.load().then(() => this.schedule());
  }

  private accountSettings(): string {
    const { enabled, apiKeySecret, profile, storePath } = this.getSettings();
    return JSON.stringify([enabled, apiKeySecret, profile, storePath]);
  }

  private key(): string {
    const name = this.getSettings().apiKeySecret;
    return (name ? this.app.secretStorage.getSecret(name) ?? "" : "").trim();
  }

  /** Arms the timer for the next look: soon when the library is old or somebody else's, else once it is old. */
  private schedule(least = 5_000): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    const { enabled, profile } = this.getSettings();
    if (this.stopped || !enabled || !this.key() || !steamProfile(profile)) return;
    const due = this.store.fetched && this.store.profile === profile ? Date.parse(this.store.fetched) + REFRESH_HOURS * 3_600_000 - Date.now() : 0;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      // The status says what went wrong.
      void this.sync().then(() => this.schedule(), () => this.schedule(RETRY_HOURS * 3_600_000));
    }, Math.max(least, due || 0));
  }

  async sync(): Promise<void> {
    if (this.active) return this.active;
    this.setStatus({ state: "syncing" });
    this.active = this.look()
      .then(() => this.setStatus({ state: "success" }), (error: unknown) => {
        this.setStatus({ state: "error", error: error instanceof Error ? error.message : String(error) });
        throw error;
      })
      .finally(() => {
        this.active = null;
      });
    return this.active;
  }

  private async look(): Promise<void> {
    await this.load();
    await this.file.reload();
    const { profile } = this.getSettings();
    if (!this.key()) throw new Error("There is no Steam Web API key on this device.");
    const steamid = await this.steamId(profile);
    const owned = parseOwned(await this.ask("IPlayerService/GetOwnedGames/v1", { steamid, include_appinfo: "true", include_played_free_games: "true" }));
    if (!owned) {
      throw new Error("Steam doesn't show this profile's games. Use a key made with the same account, or set “Game details” to public in Steam's privacy settings.");
    }
    await this.save((store) => withOwned(store, owned, profile, new Date()));
    await this.readTags();
  }

  private async steamId(typed: string): Promise<string> {
    const profile = steamProfile(typed);
    if (!profile) throw new Error("The Steam profile in the settings is neither a SteamID nor a profile's address.");
    if ("id" in profile) return profile.id;
    const id = parseVanity(await this.ask("ISteamUser/ResolveVanityURL/v1", { vanityurl: profile.name }));
    if (!id) throw new Error(`Steam knows no profile called “${profile.name}”. The number in your profile's address works too.`);
    return id;
  }

  /** A batch at a time, each kept at once, so a large library that is interrupted goes on where it was. */
  private async readTags(): Promise<void> {
    const ids = untagged(this.store, new Date());
    if (!ids.length) return;
    const names = parseTagNames(await this.ask("IStoreService/GetTagList/v1", { language: "english" }));
    if (!names.size) throw new Error("Steam didn't say what its tags are called, so no game can be matched to a mood yet.");
    for (let from = 0; from < ids.length; from += TAG_BATCH) {
      const batch = ids.slice(from, from + TAG_BATCH);
      const tagged = parseTagged(await this.ask("IStoreBrowseService/GetItems/v1", {
        input_json: JSON.stringify({
          ids: batch.map((id) => ({ appid: Number(id) })),
          context: { language: "english", country_code: "US" },
          data_request: { include_tag_count: 20 },
        }),
      }), names);
      if (!tagged.size) throw new Error("Steam's store didn't answer with the games' tags.");
      const read = new Date().toISOString();
      await this.save((store) => {
        const games = { ...store.games };
        for (const id of batch) {
          const game = games[id];
          if (!game) continue;
          const { notAGame: _before, ...rest } = game;
          // One the store no longer has keeps the tags it had.
          games[id] = { ...rest, tags: game.tags, ...tagged.get(id), tagsRead: read };
        }
        return { ...store, games };
      });
    }
  }

  /** The key goes in a header, so it is in no address that an error or a log could show. */
  private async ask(method: string, parameters: Record<string, string>): Promise<unknown> {
    let answer: { status: number; text: string };
    try {
      answer = await this.get({ url: `${API}/${method}/?${new URLSearchParams(parameters).toString()}`, headers: { "x-webapi-key": this.key() }, throw: false });
    } catch {
      throw new Error("Steam could not be reached.");
    }
    if (answer.status === 401 || answer.status === 403) throw new Error("Steam didn't accept the Web API key.");
    if (answer.status === 429) throw new Error("Steam was asked too often; the next look tries again.");
    if (answer.status >= 400) throw new Error(`Steam answered with status ${answer.status}.`);
    try {
      return JSON.parse(answer.text) as unknown;
    } catch {
      throw new Error("Steam's answer could not be read.");
    }
  }

  private load(): Promise<void> {
    return this.loading ??= this.file.load().then((store) => {
      this.store = store;
      this.notify();
    });
  }

  private async save(change: (store: SteamStoreData) => SteamStoreData): Promise<void> {
    const next = change(this.store);
    if (same(next, this.store)) return;
    this.store = next;
    this.notify();
    await this.file.write(next);
  }

  private setStatus(status: SteamStatus): void {
    this.status = status;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
