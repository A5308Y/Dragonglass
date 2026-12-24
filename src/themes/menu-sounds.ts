import { CueFilter, fitSound } from "./cues";
import { CUES, type Cue, type Theme } from "./theme";

/** After this long without a sound the audio engine sleeps, so silence costs nothing. */
const IDLE_MS = 4_000;
/** An MP3 decoder puts a little silence in front; a sound starts where it gets louder than this. */
const SILENCE = 0.002;

interface Take {
  buffer: AudioBuffer;
  start: number;
  gain: number;
}

/** Plays a theme's finished sound files. Nothing is synthesised live, and nothing is decoded before it is needed. */
export class MenuSounds {
  private context: AudioContext | null = null;
  private volume: GainNode | null = null;
  private takes = new Map<Cue, Take[]>();
  private readonly lastTake = new Map<Cue, number>();
  private readonly filter = new CueFilter();
  private theme: Theme | null = null;
  private gain = 0;
  private busyUntil = 0;
  private reading = 0;
  private sleep: number | null = null;

  /** `own` reads the person's sounds for a theme; each replaces the theme's for that cue. */
  constructor(private readonly own: (theme: Theme) => Promise<Map<Cue, ArrayBuffer[]>>) {}

  get on(): boolean { return this.theme !== null && this.gain > 0; }

  use(theme: Theme | null, gain: number): void {
    this.gain = gain;
    if (this.volume) this.volume.gain.value = gain;
    if (theme !== this.theme) {
      this.theme = theme;
      this.takes = new Map();
      if (this.context && this.on) void this.decode();
    }
    if (!this.on) this.close();
  }

  /** Gets ready to play. Browsers allow sound only after a click or a key, so this is called from one. */
  wake(): void {
    if (this.context || !this.on) return;
    try {
      // On an iPhone: mix with music that is playing, and keep quiet when the phone is on silent.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "ambient";
      this.context = new AudioContext({ latencyHint: "interactive" });
    } catch {
      return;
    }
    this.volume = this.context.createGain();
    this.volume.gain.value = this.gain;
    this.volume.connect(this.context.destination);
    void this.decode();
    this.stayAwake(0);
  }

  /** `step` picks a certain take instead of the next one. */
  play(cue: Cue, step?: number): void {
    const { context, volume } = this;
    if (!context || !volume || !this.on || document.hidden) return;
    const takes = this.takes.get(cue);
    if (!takes?.length || !this.filter.hears(cue, Date.now())) return;
    if (context.state !== "running") void context.resume().catch(() => undefined);
    const index = (step ?? (this.lastTake.get(cue) ?? -1) + 1) % takes.length;
    this.lastTake.set(cue, index);
    const { buffer, start, gain } = takes[index]!;
    const source = context.createBufferSource();
    source.buffer = buffer;
    // A hair higher or lower each time, as a real switch would be.
    if (step === undefined) source.playbackRate.value = 0.985 + Math.random() * 0.03;
    const level = context.createGain();
    // The start may lie inside a recording's noise, so it fades in, too fast to be heard as such.
    level.gain.setValueAtTime(0, context.currentTime);
    level.gain.linearRampToValueAtTime(gain, context.currentTime + 0.002);
    source.connect(level).connect(volume);
    source.start(0, start);
    this.stayAwake(buffer.duration * 1000);
  }

  /** The person's own sounds changed. */
  reload(): void { void this.decode(); }

  close(): void {
    if (this.sleep !== null) window.clearTimeout(this.sleep);
    this.sleep = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.volume = null;
    this.takes = new Map();
  }

  private stayAwake(length: number): void {
    this.busyUntil = Math.max(this.busyUntil, Date.now() + length + IDLE_MS);
    if (this.sleep !== null) window.clearTimeout(this.sleep);
    this.sleep = window.setTimeout(() => {
      this.sleep = null;
      void this.context?.suspend().catch(() => undefined);
    }, this.busyUntil - Date.now());
  }

  private async decode(): Promise<void> {
    const { context, theme } = this;
    if (!context || !theme) return;
    const reading = ++this.reading;
    const current = () => this.context === context && this.reading === reading;
    const read = async (cue: Cue, files: readonly ArrayBuffer[], fit: (buffer: AudioBuffer) => Omit<Take, "buffer">): Promise<boolean> => {
      try {
        const buffers = await Promise.all(files.map((bytes) => context.decodeAudioData(bytes)));
        if (current()) this.takes.set(cue, buffers.map((buffer) => ({ buffer, ...fit(buffer) })));
        return true;
      } catch (error) {
        if (current()) console.error(`[Dragonglass] The sound “${cue}” could not be read.`, error);
        return false;
      }
    };
    const own = await this.own(theme).catch((error: unknown) => {
      console.error("[Dragonglass] The vault's menu sounds could not be read.", error);
      return new Map<Cue, ArrayBuffer[]>();
    });
    if (!current()) return;
    await Promise.all(CUES.map(async (cue) => {
      const mine = own.get(cue);
      if (mine && await read(cue, mine, (buffer) => fitSound(cue, buffer.getChannelData(0), buffer.sampleRate))) return;
      // `decodeAudioData` takes the bytes away from whoever hands them over, so it gets copies.
      const files = theme.sounds[cue];
      if (files) await read(cue, files.map((bytes) => bytes.slice().buffer), (buffer) => ({ start: firstSound(buffer), gain: 1 }));
      else if (current()) this.takes.delete(cue);
    }));
  }
}

function firstSound(buffer: AudioBuffer): number {
  const samples = buffer.getChannelData(0);
  const first = samples.findIndex((sample) => Math.abs(sample) > SILENCE);
  return first < 0 ? 0 : first / buffer.sampleRate;
}
