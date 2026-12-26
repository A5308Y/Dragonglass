/** The state belongs to the foreground pane. No note contents reach the player. */
export type MusicScene = "home" | "projects" | "clear" | { remaining: number };
type Layer = "score" | "projects" | "pulse" | "lake";
export type MusicFiles = Record<Layer | "resolution", string>;

export function musicScene(projects: boolean, state?: DOMStringMap): MusicScene {
  if (projects) return "projects";
  if (state?.dgClear) return "clear";
  return state?.dgDecisions ? { remaining: Number(state.dgDecisions) } : "home";
}

export function musicBytes(base64: string): ArrayBuffer {
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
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

interface Voice {
  gain: AudioParam;
  level: number;
}

/**
 * One audio clock, including the breathing spaces. Changing views fades between
 * independent loops. Suspending the clock freezes all playheads and deadlines.
 */
export class HorizonMusic {
  private voices = new Map<Layer, Voice>();
  private requested = new Set<Layer>();
  private scene: MusicScene = "home";
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private closed = false;
  private resting = false;
  private changeAt = 150;
  private pulseUntil = 0;
  private momentum = 0;
  private cueUntil = 0;
  private cueSource: AudioBufferSourceNode | undefined;
  private cueBuffer: Promise<AudioBuffer> | undefined;
  private generation = 0;
  private instrumental = true;
  private ambience = true;

  constructor(
    readonly context: AudioContext,
    private readonly files: MusicFiles | undefined,
    private readonly readScore: () => Promise<ArrayBuffer>,
    private readonly failed: () => void,
  ) {}

  /** Horizon mixes its lake with the score. Shelter can also play rain on its own. */
  layers(instrumental: boolean, ambience: boolean): void {
    if (instrumental === this.instrumental && ambience === this.ambience) return;
    this.instrumental = instrumental;
    this.ambience = ambience;
    // A suspended context freezes the old gain. Don't briefly bring the previous
    // layer back when resuming with just the other one switched on.
    if (!this.running) {
      for (const [layer, voice] of this.voices) {
        if (layer === "lake" ? ambience : instrumental) continue;
        voice.gain.setValueAtTime(0, this.context.currentTime);
        voice.level = 0;
      }
    }
    if (!instrumental) {
      this.generation++;
      this.cueSource?.stop();
      this.cueSource = undefined;
      this.cueUntil = 0;
    }
    this.mix();
  }

  start(scene: MusicScene): void {
    if (this.running || this.closed) return;
    this.running = true;
    this.scene = scene;
    if (typeof scene === "object") this.pulseUntil = this.context.currentTime + 24;
    if (this.files) this.timer = setInterval(() => this.mix(), 1000);
    this.mix();
  }

  destroy(): void {
    this.closed = true;
    this.pause(false);
    void this.context.close().catch(() => undefined);
  }

  pause(fade: boolean): void {
    this.running = false;
    clearInterval(this.timer);
    this.generation++;
    this.cueSource?.stop();
    this.cueSource = undefined;
    this.cueUntil = 0;
    if (fade) for (const voice of this.voices.values()) this.level(voice, 0, 0.13);
  }

  move(next: MusicScene): void {
    if (!this.running) return;
    const before = this.scene;
    if (before === next) return;
    if (typeof next === "object") {
      if (typeof before === "object" && before.remaining === next.remaining) return;
      this.momentum = typeof before === "object" && before.remaining > next.remaining
        ? Math.min(3, this.momentum + 1) : 0;
      this.pulseUntil = this.context.currentTime + 24;
    }
    this.scene = next;
    this.mix();
  }

  /** A brief glint on return, the full phrase for a Project, a slower bloom at sunrise. */
  accent(kind: "arrival" | "return" | "project" | "sunrise"): boolean {
    const { context, files } = this;
    if (!this.instrumental || !this.running || !files || context.state !== "running") return false;
    if (context.currentTime < this.cueUntil) {
      if (kind !== "project" && kind !== "sunrise") return true;
      this.cueSource?.stop();
      this.generation++;
    }
    const token = this.generation;
    const brief = kind === "arrival" || kind === "return";
    this.cueUntil = context.currentTime + (brief ? 1.6 : 6);
    this.mix();
    this.cueBuffer ??= context.decodeAudioData(musicBytes(files.resolution));
    void this.cueBuffer.then(buffer => {
      if (token !== this.generation || context.currentTime >= this.cueUntil) return;
      const source = context.createBufferSource();
      const gain = context.createGain();
      const now = context.currentTime;
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(context.destination);
      gain.gain.value = kind === "project" ? 0.24 : 0.14;
      if (kind === "sunrise" || kind === "arrival") {
        gain.gain.value = 0;
        gain.gain.setTargetAtTime(kind === "arrival" ? 0.12 : 0.18, now, 0.36);
      }
      if (brief) gain.gain.setTargetAtTime(0, now + 0.7, 0.22);
      this.cueSource = source;
      source.start(now, kind === "arrival" ? 1.2 : 0, brief ? 2 : buffer.duration);
    }).catch(() => { this.cueBuffer = undefined; });
    return true;
  }

  private mix(): void {
    if (!this.running) return;
    const now = this.context.currentTime;
    if (now >= this.changeAt) {
      this.resting = !this.resting;
      this.changeAt = now + (this.resting ? 30 + Math.random() * 60 : 120 + Math.random() * 60);
    }
    const scene = this.scene;
    const processing = typeof scene === "object";
    const quiet = !this.instrumental || this.resting || scene === "clear" || (processing && !scene.remaining);
    const duck = now < this.cueUntil;
    const levels: Record<Layer, number> = {
      score: quiet || scene === "projects" ? 0 : processing ? 0.11 : 0.18,
      projects: !quiet && scene === "projects" ? 0.18 : 0,
      pulse: processing && !quiet && now < this.pulseUntil ? 0.08 + this.momentum * 0.04 : 0,
      lake: !this.ambience ? 0 : quiet ? 0.24 : 0.055,
    };
    for (const layer of Object.keys(levels) as Layer[]) {
      if (!this.files && layer !== "score") continue;
      const target = levels[layer] * (duck ? 0.18 : 1);
      const voice = this.voices.get(layer);
      const muted = layer === "lake" ? !this.ambience : !this.instrumental;
      if (voice) this.level(voice, target, muted ? 0.04 : duck ? 0.14 : 0.78);
      else if (target && !this.requested.has(layer)) this.load(layer);
    }
  }

  private level(voice: Voice, target: number, seconds: number): void {
    if (voice.level === target) return;
    voice.level = target;
    voice.gain.setTargetAtTime(target, this.context.currentTime, seconds);
  }

  private load(layer: Layer): void {
    this.requested.add(layer);
    const { context } = this;
    const bytes = layer === "score" ? this.readScore() : Promise.resolve(musicBytes(this.files![layer]));
    void bytes.then(data => context.decodeAudioData(data)).then(buffer => {
      if (this.closed) return;
      const source = context.createBufferSource();
      source.loopStart = prepareHorizonLoop(buffer);
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(context.destination);
      this.voices.set(layer, { gain: gain.gain, level: 0 });
      source.start();
      // A late decode must follow the current scene, never the one that requested it.
      this.mix();
    }).catch(() => this.failed());
  }
}
