import { playingTime, shuffled } from "./shuffle";
import type { Mood, ThemeMusic } from "./theme";

type Track = ThemeMusic["tracks"][number];
type Layers = Map<string, { source: AudioBufferSourceNode; gain: GainNode }>;

/** The files are made at this rate; decoding at a higher one would only take memory. */
const SAMPLE_RATE = 32_000;
/** Every file starts a little before its loop does, which hides the silence an MP3 decoder puts in front. */
const LEAD_IN = 0.15;
/** Seconds the old track takes to fade out under the new one. */
const CROSSFADE = 5;
/** The engine sleeps this long after the music was sent away. */
const FADE_OUT_MS = 2_500;

/**
 * Plays a theme's music: the layers of one track, mixed for the mood, then the next track of a shuffled deck.
 * The files are finished music. While nobody wants any, the audio engine sleeps and a track waits where it was.
 */
export class MusicPlayer {
  private context: AudioContext | null = null;
  private volume: GainNode | null = null;
  private music: ThemeMusic | null = null;
  private gain = 0;
  private mood: Mood | null = null;
  private deck: Track[] = [];
  private track: Track | null = null;
  private layers: Layers | null = null;
  /** The engine's own time at which the next track takes over, so time asleep doesn't count. */
  private endsAt = 0;
  private turn: number | null = null;
  private sleep: number | null = null;
  private loading: Promise<void> | null = null;

  use(music: ThemeMusic | null, gain: number): void {
    this.gain = gain;
    if (music !== this.music || gain === 0) this.close();
    this.music = music;
    if (this.context && this.volume) this.volume.gain.setTargetAtTime(gain, this.context.currentTime, 0.1);
  }

  /** Which mood to play for; `null` fades the music out. */
  want(mood: Mood | null): void {
    this.mood = mood;
    const { context } = this;
    if (!context) return;
    if (this.sleep !== null) window.clearTimeout(this.sleep);
    this.sleep = null;
    if (mood) {
      if (context.state !== "running") void context.resume().catch(() => undefined);
      if (!this.layers) this.next();
      else this.watch();
    } else {
      this.stopWatching();
      this.sleep = window.setTimeout(() => {
        this.sleep = null;
        void this.context?.suspend().catch(() => undefined);
      }, FADE_OUT_MS);
    }
    this.mix();
  }

  /** Gets ready to play. Browsers allow sound only after a click or a key, so this is called from one. */
  wake(): void {
    if (this.context || !this.music || this.gain === 0 || !this.mood) return;
    try {
      this.context = new AudioContext({ latencyHint: "playback", sampleRate: SAMPLE_RATE });
    } catch {
      return;
    }
    this.volume = this.context.createGain();
    this.volume.gain.value = this.gain;
    this.volume.connect(this.context.destination);
    this.want(this.mood);
  }

  close(): void {
    this.stopWatching();
    if (this.sleep !== null) window.clearTimeout(this.sleep);
    this.sleep = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.volume = null;
    this.layers = null;
    this.deck = [];
    this.loading = null;
  }

  /** Goes on to the next track and tells its name, or `null` while no music is to be heard. */
  async skip(): Promise<string | null> {
    if (!this.music || !this.mood || this.gain === 0) return null;
    if (this.context) this.next();
    else this.wake();
    await this.loading;
    return this.track?.name ?? null;
  }

  private next(): void {
    const { context, volume, music } = this;
    if (context && volume && music?.tracks.length) this.loading ??= this.load(context, volume, music);
  }

  private async load(context: AudioContext, volume: GainNode, music: ThemeMusic): Promise<void> {
    if (!this.deck.length) this.deck = shuffled(music.tracks, this.track, Math.random);
    const track = this.deck.shift()!;
    try {
      // `decodeAudioData` takes the bytes away from whoever hands them over, so it gets a copy.
      const decoded = await Promise.all(Object.entries(track.layers).map(async ([name, bytes]) =>
        [name, await context.decodeAudioData(bytes.slice().buffer)] as const));
      if (this.context !== context) return;
      this.fadeOut(context);
      const at = context.currentTime + 0.1;
      this.layers = new Map(decoded.map(([name, buffer]) => {
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.loopStart = LEAD_IN;
        source.loopEnd = LEAD_IN + track.loop;
        const gain = context.createGain();
        gain.gain.value = 0;
        source.connect(gain).connect(volume);
        source.start(at, LEAD_IN);
        return [name, { source, gain }];
      }));
      this.track = track;
      this.endsAt = at + playingTime(track.loop) - CROSSFADE / 2;
      this.loading = null;
      this.mix();
      if (this.mood) this.watch();
    } catch (error) {
      if (this.context !== context) return;
      this.loading = null;
      console.error(`[Dragonglass] The track “${track.name}” could not be played.`, error);
    }
  }

  private fadeOut(context: AudioContext): void {
    for (const { source, gain } of this.layers?.values() ?? []) {
      gain.gain.setTargetAtTime(0, context.currentTime, CROSSFADE / 4);
      source.stop(context.currentTime + CROSSFADE);
    }
    this.layers = null;
  }

  private mix(): void {
    const { context, layers, music, mood } = this;
    if (!context || !layers || !music) return;
    for (const [name, { gain }] of layers) {
      gain.gain.setTargetAtTime(mood ? music.mix[mood][name] ?? 0 : 0, context.currentTime, mood ? 0.9 : 0.5);
    }
  }

  private watch(): void {
    this.stopWatching();
    const { context } = this;
    if (!context) return;
    this.turn = window.setTimeout(() => {
      this.turn = null;
      if (this.context !== context) return;
      if (context.currentTime < this.endsAt - 0.2) this.watch();
      else this.next();
    }, Math.max(1_000, (this.endsAt - context.currentTime) * 1_000));
  }

  private stopWatching(): void {
    if (this.turn !== null) window.clearTimeout(this.turn);
    this.turn = null;
  }
}
