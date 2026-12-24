import { describe, expect, it, vi } from "vitest";
import { HorizonAudio, horizonClip, prepareHorizonLoop } from "../src/ui/horizon-audio";

function sampleBuffer(length: number, sampleRate: number) {
  const channels = [new Float32Array(length), new Float32Array(length)];
  return { length, sampleRate, numberOfChannels: channels.length, getChannelData: (i: number) => channels[i]! };
}

function setup() {
  const sources = new Map<string, { paused: boolean; loop: boolean; play: () => Promise<void>; pause: () => void }>();
  const adapter = {
    exists: async (path: string) => path.endsWith(".wav"),
    mkdir: vi.fn(async () => undefined),
    readBinary: vi.fn(async (_path: string) => new ArrayBuffer(8)),
    writeBinary: vi.fn(async (_path: string, _bytes: ArrayBuffer) => undefined),
    getResourcePath: (path: string) => path,
  };
  const report = vi.fn();
  const source = { start: vi.fn(), connect: vi.fn(), loop: false, loopStart: 0 };
  const gain = { gain: { value: 0 }, connect: vi.fn() };
  const context = {
    resume: vi.fn(async () => undefined),
    suspend: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    decodeAudioData: vi.fn(async () => sampleBuffer(9200, 100)),
    createBufferSource: () => source,
    createGain: () => gain,
  };
  const audio = new HorizonAudio(adapter, "demo", report, url => {
    const player = {
      paused: true, loop: false,
      play: vi.fn(async () => { player.paused = false; }),
      pause: vi.fn(() => { player.paused = true; }),
    };
    sources.set(url, player);
    return player as unknown as HTMLAudioElement;
  }, () => context as unknown as AudioContext);
  return { audio, adapter, sources, report, context, source, gain };
}

describe("Horizon sound", () => {
  it("recognises the generated files and short names without treating arbitrary files as music", () => {
    expect(horizonClip("music-92s-98db9ba5f596.wav")).toBe("score");
    expect(horizonClip("music-1.6s-c474b853fc2e (1).wav")).toBe("open");
    expect(horizonClip("music-1.1s-a9608c14d3be.wav")).toBe("select");
    expect(horizonClip("music-1.8s-bccd26d60022.wav")).toBe("confirm");
    expect(horizonClip("SCORE.WAV")).toBe("score");
    for (const name of ["score.dat", "other.wav", "../open.wav"]) expect(horizonClip(name)).toBeUndefined();
  });

  it("only imports recognised WAVs to fixed paths", async () => {
    const { audio, adapter } = setup();
    await audio.import([new File(["RIFF0000WAVE"], "open.wav"), new File(["invalid"], "select.wav"), new File([], "music.dat")]);
    expect(adapter.writeBinary).toHaveBeenCalledTimes(1);
    expect(adapter.writeBinary.mock.calls[0]?.[0]).toBe("demo/open.wav");
  });

  it("crossfades both channels into consecutive samples before the score's first downbeat", () => {
    const buffer = sampleBuffer(9200, 100);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    left.fill(0.5, 8900);
    right.fill(0.25, 1175, 1475);
    left[1474] = -0.3;
    left[1475] = -0.31;
    const start = prepareHorizonLoop(buffer) * buffer.sampleRate;
    expect(start).toBe(1475);
    expect(left[8900]).toBe(0.5);
    expect(right[8900]).toBe(0);
    expect(left[9050]).toBeCloseTo(0.5 * Math.SQRT1_2);
    expect(right[9050]).toBeCloseTo(0.25 * Math.SQRT1_2);
    expect(left.at(-1)).toBe(left[start - 1]);
    expect(right.at(-1)).toBe(right[start - 1]);
    expect(left[start]).toBeCloseTo(-0.31);
    expect(left[0]).toBe(0);
  });

  it("bounds the overlap for shorter replacement tracks", () => {
    const buffer = sampleBuffer(40, 100);
    buffer.getChannelData(0)[9] = 0.4;
    expect(prepareHorizonLoop(buffer)).toBe(0.1);
    expect(buffer.getChannelData(0)[39]).toBeCloseTo(0.4);
    expect(prepareHorizonLoop(sampleBuffer(4, 100))).toBe(0);
  });

  it("loops on the audio clock and resumes the same source independently of effects", async () => {
    const { audio, adapter, sources, context, source, gain } = setup();
    await audio.load();
    const select = sources.get("demo/select.wav")!;
    audio.setActive(true);
    audio.cue("select");
    expect(select.play).not.toHaveBeenCalled();
    expect(adapter.readBinary).not.toHaveBeenCalled();
    audio.toggle("music");
    audio.setActive(true);
    await vi.waitFor(() => expect(source.start).toHaveBeenCalledOnce());
    expect(source.loop).toBe(true);
    expect(source.loopStart).toBe(14.75);
    expect(gain.gain.value).toBe(0.18);
    audio.toggle("effects");
    audio.cue("select");
    expect(select.play).toHaveBeenCalledTimes(1);
    audio.setActive(false);
    expect(select.paused).toBe(true);
    expect(context.suspend).toHaveBeenCalledOnce();
    audio.cue("select");
    expect(select.play).toHaveBeenCalledTimes(1);
    audio.setActive(true);
    audio.toggle("effects");
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(source.start).toHaveBeenCalledOnce();
    expect(adapter.readBinary).toHaveBeenCalledOnce();
    audio.destroy();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it.each(["replace", "unload"])("discards a pending decode on %s", async action => {
    const { audio, context, source } = setup();
    await audio.load();
    audio.setActive(true);
    let finish!: () => void;
    context.decodeAudioData.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve(sampleBuffer(9200, 100));
    }));
    audio.toggle("music");
    await vi.waitFor(() => expect(context.decodeAudioData).toHaveBeenCalledOnce());
    if (action === "replace") {
      await audio.import([new File(["RIFF0000WAVE"], "score.wav")]);
      await vi.waitFor(() => expect(source.start).toHaveBeenCalledOnce());
    } else {
      audio.destroy();
    }
    expect(context.close).toHaveBeenCalledOnce();
    finish();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(source.start).toHaveBeenCalledTimes(action === "replace" ? 1 : 0);
  });

  it("allows another attempt after a failed decode", async () => {
    const { audio, context, report, source } = setup();
    await audio.load();
    audio.setActive(true);
    context.decodeAudioData.mockRejectedValueOnce(new Error("invalid file"));
    audio.toggle("music");
    await vi.waitFor(() => expect(audio.music).toBe(false));
    expect(report).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    audio.toggle("music");
    await vi.waitFor(() => expect(source.start).toHaveBeenCalledOnce());
  });

  it("does not claim that missing audio is playing", () => {
    const { audio, report } = setup();
    audio.toggle("music");
    expect(audio.music).toBe(false);
    expect(report).toHaveBeenCalledOnce();
  });
});
