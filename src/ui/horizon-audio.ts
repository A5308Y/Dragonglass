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
/** What the person switched on; kept per device by the themes. */
export interface HorizonSound { music: boolean; effects: boolean }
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

/** Crossfade the decoded tail in place and return the next sample's time. */
export function prepareHorizonLoop(buffer: Pick<AudioBuffer, "length" | "sampleRate" | "numberOfChannels" | "getChannelData">): number {
  const { length, sampleRate } = buffer;
  const fade = Math.min(3 * sampleRate, Math.floor(length / 4));
  if (fade < 2) return 0;

  // The 92s score opens quietly. Blend 89–92s into 11.75–14.75s, just
  // before the first strong downbeat. Other imports blend into their opening.
  const start = Math.abs(length - 92 * sampleRate) <= 1 ? Math.round(14.75 * sampleRate) : fade;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < fade; i++) {
      const angle = (i / (fade - 1)) * Math.PI / 2;
      const tail = length - fade + i;
      data[tail] = data[tail]! * Math.cos(angle) + data[start - fade + i]! * Math.sin(angle);
    }
  }
  return start / sampleRate;
}

/** One player per clip for the whole plugin, even with multiple panes open. */
export class HorizonAudio {
  private players = new Map<Effect, HTMLAudioElement>();
  private clickUrl: string | undefined;
  private hasScore = false;
  private score: { context: AudioContext; playing: boolean } | undefined;
  private active = false;
  private disposed = false;
  /** Music that wouldn't start counts as off for now. The choice stays, since the next start may well work. */
  private failed = false;

  constructor(
    private readonly adapter: Pick<DataAdapter, "exists" | "readBinary" | "writeBinary" | "getResourcePath" | "mkdir">,
    private readonly folder: string,
    private readonly report: (message: string) => void,
    private readonly makePlayer = (url: string) => new Audio(url),
    private readonly makeContext = () => new AudioContext(),
    private readonly sound: HorizonSound = { music: false, effects: false },
    private readonly remember: (sound: HorizonSound) => void = () => undefined,
  ) {}

  /** Switched on and there to be heard: a device without the files shows neither as on. */
  get music(): boolean { return this.sound.music && !this.failed && this.hasScore; }
  get effects(): boolean { return this.sound.effects && this.players.size > 0; }

  private path(key: Clip): string { return `${this.folder}/${key}.wav`; }

  async load(): Promise<void> {
    await Promise.all(clips.map(async key => {
      if (!await this.adapter.exists(this.path(key)) || this.disposed) return;
      if (key === "score" ? this.hasScore : this.players.has(key)) return;
      const bytes = key === "select" ? await this.adapter.readBinary(this.path(key)).catch(() => undefined) : undefined;
      if (this.disposed || (key === "select" && this.players.has(key))) return;
      this.attach(key, bytes);
    }));
    void this.sync();
  }

  private attach(key: Clip, bytes?: ArrayBuffer): void {
    if (key === "score") {
      this.closeScore();
      this.hasScore = true;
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

  toggle(kind: "music" | "effects"): void {
    if (kind === "music" ? !this.hasScore : !this.players.size) {
      this.report("Use Import Horizon audio to choose the downloaded WAV files first.");
      return;
    }
    this.sound[kind] = !this[kind];
    if (kind === "music") this.failed = false;
    this.remember({ ...this.sound });
    void this.sync();
    if (kind === "effects" && this.effects) this.cue("open");
    if (kind === "effects" && !this.effects) this.stopEffects();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) this.stopEffects();
    void this.sync();
  }

  /** A click or a key. After a start, phones hold music back until there is one. */
  touched(): void {
    if (this.score?.playing && this.score.context.state !== "running") void this.score.context.resume().catch(() => undefined);
  }

  private async sync(): Promise<void> {
    const playing = this.active && this.music;
    if (this.disposed || playing === (this.score?.playing ?? false)) return;
    let score = this.score;
    try {
      // Suspending this dedicated context preserves the playhead, even mid-fade.
      if (score) {
        score.playing = playing;
        await (playing ? score.context.resume() : score.context.suspend());
        return;
      }

      const context = this.makeContext();
      score = { context, playing };
      this.score = score;
      const [, buffer] = await Promise.all([
        context.resume(),
        this.adapter.readBinary(this.path("score")).then(bytes => context.decodeAudioData(bytes)),
      ]);
      if (this.score !== score) return;
      const source = context.createBufferSource();
      source.loopStart = prepareHorizonLoop(buffer);
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      gain.gain.value = 0.18;
      source.connect(gain);
      gain.connect(context.destination);
      source.start();
    } catch {
      if (this.score !== score) return;
      this.closeScore();
      this.failed = true;
      this.report("Horizon music could not start. Try enabling it again from the sound menu.");
    }
  }

  private closeScore(): void {
    void this.score?.context.close().catch(() => undefined);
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
