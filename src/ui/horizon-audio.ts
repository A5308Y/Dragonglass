import type { DataAdapter } from "obsidian";

// Sound's original filenames, plus stable short names for copies saved from the preview.
const originals = {
  score: "music-92s-98db9ba5f596",
  open: "music-1.6s-c474b853fc2e",
  select: "music-1.1s-a9608c14d3be",
  confirm: "music-1.8s-bccd26d60022",
};
type Clip = keyof typeof originals;
type Effect = Exclude<Clip, "score">;
const clips = Object.keys(originals) as Clip[];

export function horizonClip(name: string): Clip | undefined {
  const match = /^(.+?)(?: \(\d+\))?\.wav$/i.exec(name);
  return clips.find(key => match?.[1]?.toLowerCase() === key || match?.[1] === originals[key]);
}

/** One player per clip for the whole plugin, even with multiple panes open. */
export class HorizonAudio {
  private players = new Map<Clip, HTMLAudioElement>();
  private active = false;
  private disposed = false;
  music = false;
  effects = false;

  constructor(
    private readonly adapter: Pick<DataAdapter, "exists" | "writeBinary" | "getResourcePath" | "mkdir">,
    private readonly folder: string,
    private readonly report: (message: string) => void,
    private readonly makePlayer = (url: string) => new Audio(url),
  ) {}

  private path(key: Clip): string { return `${this.folder}/${key}.wav`; }

  async load(): Promise<void> {
    await Promise.all(clips.map(async key => {
      if (await this.adapter.exists(this.path(key)) && !this.disposed && !this.players.has(key)) this.attach(key);
    }));
  }

  private attach(key: Clip): void {
    this.players.get(key)?.pause();
    const player = this.makePlayer(this.adapter.getResourcePath(this.path(key)));
    player.preload = key === "score" ? "none" : "auto";
    player.loop = key === "score";
    player.volume = key === "score" ? 0.18 : 0.35;
    this.players.set(key, player);
  }

  async import(files: File[]): Promise<void> {
    const imported = new Set<Clip>();
    for (const file of files) {
      const key = horizonClip(file.name);
      if (!key || imported.has(key)) continue;
      const bytes = await file.arrayBuffer();
      const header = new TextDecoder().decode(bytes.slice(0, 12));
      if (!header.startsWith("RIFF") || !header.endsWith("WAVE")) continue;
      if (!await this.adapter.exists(this.folder)) await this.adapter.mkdir(this.folder);
      await this.adapter.writeBinary(this.path(key), bytes);
      if (this.disposed) return;
      this.attach(key);
      imported.add(key);
    }
    this.sync();
    this.report(imported.size ? `Horizon audio imported: ${[...imported].join(", ")}.` : "Choose the Horizon WAV files (score, open, select and confirm).");
  }

  toggle(kind: "music" | "effects"): void {
    if (kind === "music" ? !this.players.has("score") : !clips.some(key => key !== "score" && this.players.has(key))) {
      this.report("Use Import Horizon audio to choose the downloaded WAV files first.");
      return;
    }
    this[kind] = !this[kind];
    this.sync();
    if (kind === "effects" && this.effects) this.cue("open");
    if (kind === "effects" && !this.effects) this.stopEffects();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) this.stopEffects();
    this.sync();
  }

  private sync(): void {
    const score = this.players.get("score");
    if (!score) return;
    if (!this.active || !this.music) score.pause();
    else if (score.paused) void score.play().catch(error => {
      if (this.players.get("score") !== score || !this.active || !this.music || error?.name === "AbortError") return;
      this.music = false;
      this.report("Horizon music could not start. Try enabling it again from the sound menu.");
    });
  }

  cue(effect: Effect): void {
    if (!this.effects || !this.active) return;
    const player = this.players.get(effect);
    if (!player) return;
    player.currentTime = 0;
    void player.play().catch(() => undefined);
  }

  private stopEffects(): void {
    for (const [key, player] of this.players) if (key !== "score") player.pause();
  }

  destroy(): void {
    this.disposed = true;
    this.setActive(false);
    this.players.clear();
  }
}
