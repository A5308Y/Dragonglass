import type { DataAdapter } from "obsidian";
import { HorizonMusic, musicBytes, type MusicFiles, type MusicScene } from "./horizon-music";

export { prepareHorizonLoop } from "./horizon-music";

declare const __DRAGONGLASS_MUSIC__: MusicFiles;

// Sound's original filenames, plus stable short names for copies saved from the preview.
const originals = {
  score: "music-92s-98db9ba5f596",
  open: "music-1.6s-c474b853fc2e",
  select: "music-1.1s-a9608c14d3be",
  confirm: "music-1.8s-bccd26d60022",
};
type Clip = keyof typeof originals;
type Effect = Exclude<Clip, "score">;
/** What the person switched on; kept per device by the themes. */
export interface HorizonSound { music: boolean; effects: boolean; rain?: boolean }
export type ShelterAudioFiles = MusicFiles & { effects: Record<Effect, string> };
const clips = Object.keys(originals) as Clip[];

export function horizonClip(name: string): Clip | undefined {
  const match = /^(.+?)(?: \(\d+\))?\.wav$/i.exec(name);
  return clips.find(key => match?.[1]?.toLowerCase() === key || match?.[1] === originals[key]);
}

/** Gently roll off the click's top end in a playback copy of the supplied stereo PCM WAV. */
export function softenClick(bytes: ArrayBuffer): Blob | undefined {
  const tags = new TextDecoder("latin1").decode(bytes.slice(0, 44));
  if (!tags.startsWith("RIFF") || !tags.startsWith("WAVEfmt ", 8) || !tags.startsWith("data", 36) || bytes.byteLength < 44) return;
  const header = new DataView(bytes);
  if (header.getUint16(20, true) !== 1 || header.getUint16(22, true) !== 2 || header.getUint16(34, true) !== 16) return;
  const size = header.getUint32(40, true);
  if (size % 4 || size > bytes.byteLength - 44) return;

  const copy = bytes.slice(0);
  const input = new Int16Array(bytes, 44, size / 2);
  const output = new Int16Array(copy, 44, size / 2);
  // Mix in a little of each adjacent frame, keeping left and right separate.
  for (let i = 2; i < input.length - 2; i++) {
    output[i] = Math.round(0.88 * input[i]! + 0.06 * (input[i - 2]! + input[i + 2]!));
  }
  return new Blob([copy], { type: "audio/wav" });
}

/** One player per clip for the whole plugin, even with multiple panes open. */
export class HorizonAudio {
  private players = new Map<Effect, HTMLAudioElement>();
  private clickUrl: string | undefined;
  private importedScore = false;
  private loaded = false;
  private scene: MusicScene = "home";
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;
  private score: { mixer: HorizonMusic; playing: boolean } | undefined;
  private active = false;
  private disposed = false;
  /** Music that wouldn't start counts as off for now. The choice stays, since the next start may well work. */
  private failed = false;

  constructor(
    private readonly adapter: Pick<DataAdapter, "exists" | "readBinary" | "writeBinary" | "getResourcePath" | "mkdir">,
    private readonly folder: string,
    private readonly report: (message: string) => void,
    private readonly makePlayer = (url: string) => new Audio(url),
    private readonly makeContext = () => new AudioContext({ sampleRate: 24000 }),
    private readonly sound: HorizonSound = { music: false, effects: false },
    private readonly remember: (sound: HorizonSound) => void = () => undefined,
    private readonly files: MusicFiles | ShelterAudioFiles | undefined = typeof __DRAGONGLASS_MUSIC__ === "undefined" ? undefined : __DRAGONGLASS_MUSIC__,
  ) {}

  private get hasScore(): boolean { return this.importedScore || (this.loaded && !!this.files); }
  get music(): boolean { return this.sound.music && !this.failed && this.hasScore; }
  get rain(): boolean { return this.sound.rain === true && !this.failed && this.hasScore; }
  get effects(): boolean { return this.sound.effects && this.players.size > 0; }

  private path(key: Clip): string { return `${this.folder}/${key}.wav`; }

  async load(): Promise<void> {
    // Shelter ships all three effects. Never read or replace Horizon's imported WAVs.
    if (this.files && "effects" in this.files) {
      for (const key of ["open", "select", "confirm"] as const) {
        this.setPlayer(key, "data:audio/mpeg;base64," + this.files.effects[key]);
      }
    } else await Promise.all(clips.map(async key => {
      if (!await this.adapter.exists(this.path(key)) || this.disposed) return;
      if (key === "score" ? this.importedScore : this.players.has(key)) return;
      const bytes = key === "select" ? await this.adapter.readBinary(this.path(key)).catch(() => undefined) : undefined;
      if (this.disposed || (key === "select" && this.players.has(key))) return;
      this.attach(key, bytes);
    }));
    this.loaded = true;
    void this.sync();
  }

  private attach(key: Clip, bytes?: ArrayBuffer): void {
    if (key === "score") {
      this.closeScore();
      this.importedScore = true;
      this.failed = false;
      return;
    }
    this.players.get(key)?.pause();
    let url = this.adapter.getResourcePath(this.path(key));
    if (key === "select") {
      if (this.clickUrl) URL.revokeObjectURL(this.clickUrl);
      const click = bytes && softenClick(bytes);
      this.clickUrl = click ? URL.createObjectURL(click) : undefined;
      url = this.clickUrl ?? url;
    }
    this.setPlayer(key, url);
  }

  private setPlayer(key: Effect, url: string): void {
    const player = this.makePlayer(url);
    player.preload = "auto";
    player.volume = key === "select" ? 0.33 : 0.35;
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
      this.attach(key, bytes);
      imported.add(key);
    }
    void this.sync();
    this.report(imported.size ? `Horizon audio imported: ${[...imported].join(", ")}.` : "Choose the Horizon WAV files (score, open, select and confirm).");
  }

  toggle(kind: keyof HorizonSound): void {
    if (kind === "effects" ? !this.players.size : !this.hasScore) {
      this.report("Use Import Horizon audio to choose the downloaded WAV files first.");
      return;
    }
    this.sound[kind] = !this[kind];
    if (kind !== "effects") this.failed = false;
    this.remember({ ...this.sound });
    void this.sync();
    if (kind === "effects" && this.effects) this.cue("open");
    if (kind === "effects" && !this.effects) this.stopEffects();
  }

  sceneChanged(scene: MusicScene): void {
    this.scene = scene;
    this.score?.mixer.move(scene);
  }

  projectFinished(): boolean {
    return this.score?.mixer.accent("project") ?? false;
  }

  sunrise(): void {
    this.score?.mixer.accent("sunrise");
  }

  setActive(active: boolean, transition?: "sitting" | "return"): void {
    this.active = active;
    if (!active) this.stopEffects();
    void this.sync(transition);
  }

  /** A click or a key. After a start, phones hold music back until there is one. */
  touched(): void {
    const context = this.score?.mixer.context;
    if (this.score?.playing && context && context.state !== "running") void context.resume().catch(() => undefined);
  }

  private async sync(transition?: "sitting" | "return"): Promise<void> {
    const playing = this.active && (this.music || this.rain);
    if (this.disposed) return;
    let score = this.score;
    const fail = () => {
      if (this.score !== score) return;
      this.closeScore();
      this.failed = true;
      this.report("Audio could not start. Try enabling it again from the sound menu.");
    };
    try {
      if (!playing) {
        if (!score) return;
        const sitting = transition === "sitting";
        // Switching away or muting during a Sitting fade must still silence it immediately.
        if (!score.playing && (sitting || this.fadeTimer === undefined)) return;
        clearTimeout(this.fadeTimer);
        this.fadeTimer = undefined;
        score.playing = false;
        score.mixer.pause(sitting);
        const context = score.mixer.context;
        if (sitting) {
          this.fadeTimer = setTimeout(() => {
            this.fadeTimer = undefined;
            void context.suspend().catch(fail);
          }, 800);
        } else await context.suspend();
        return;
      }
      const ambience = this.sound.rain === undefined || this.rain;
      if (score?.playing) {
        score.mixer.layers(this.music, ambience);
        return;
      }
      clearTimeout(this.fadeTimer);
      this.fadeTimer = undefined;
      const firstPlay = !score;
      if (!score) {
        const mixer = new HorizonMusic(this.makeContext(), this.files, async () =>
          this.importedScore ? this.adapter.readBinary(this.path("score")) : musicBytes(this.files!.score), fail);
        this.score = score = { mixer, playing: true };
      }
      score.mixer.layers(this.music, ambience);
      score.playing = true;
      await score.mixer.context.resume();
      if (this.score !== score || !score.playing) return;
      score.mixer.start(this.scene);
      if (transition === "return") score.mixer.accent("return");
      else if (firstPlay && this.scene !== "clear") score.mixer.accent("arrival");
    } catch { fail(); }
  }

  private closeScore(): void {
    clearTimeout(this.fadeTimer);
    this.fadeTimer = undefined;
    this.score?.mixer.destroy();
    this.score = undefined;
  }

  cue(effect: Effect): void {
    if (!this.effects || !this.active) return;
    const player = this.players.get(effect);
    if (!player) return;
    player.currentTime = 0;
    void player.play().catch(() => undefined);
  }

  private stopEffects(): void {
    for (const player of this.players.values()) player.pause();
  }

  destroy(): void {
    this.disposed = true;
    this.closeScore();
    this.setActive(false);
    this.players.clear();
    if (this.clickUrl) URL.revokeObjectURL(this.clickUrl);
  }
}
