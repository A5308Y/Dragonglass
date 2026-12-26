import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HorizonAudio } from "../src/ui/horizon-audio";
import { musicScene, type MusicFiles } from "../src/ui/horizon-music";

const files: MusicFiles = {
  score: btoa("score"), projects: btoa("projects"), lake: btoa("lake"),
  resolution: btoa("resolution"), pulse: btoa("pulse"),
};

function setup(imported = false, shelter = false) {
  function buffer(name: string) {
    return { name, duration: 6, length: 60, sampleRate: 10, numberOfChannels: 1, getChannelData: () => new Float32Array(60) };
  }
  function source() {
    return {
      loop: false, buffer: buffer(""), start: vi.fn(), stop: vi.fn(),
      connect(node: ReturnType<typeof gain>) { this.output = node; },
      output: gain(),
    };
  }
  function gain() {
    return { connect: vi.fn(), gain: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn<(target: number) => void>() } };
  }
  const sources: ReturnType<typeof source>[] = [];
  const context = {
    currentTime: 0, state: "running",
    resume: vi.fn(async () => undefined), suspend: vi.fn(async () => undefined), close: vi.fn(async () => undefined),
    createGain: gain, createBufferSource() { const s = source(); sources.push(s); return s; },
    decodeAudioData: vi.fn(async (data: ArrayBuffer) => buffer(new TextDecoder().decode(data))),
  };
  const adapter = {
    exists: vi.fn(async (path: string) => imported && path === "demo/score.wav"),
    readBinary: vi.fn(async () => new TextEncoder().encode("custom").buffer),
    mkdir: vi.fn(), writeBinary: vi.fn(), getResourcePath: vi.fn(),
  };
  const report = vi.fn();
  const player = { play: vi.fn(async () => undefined), pause: vi.fn() };
  const makePlayer = vi.fn(() => player as unknown as HTMLAudioElement);
  const audio = new HorizonAudio(adapter, "demo", report, makePlayer, () => context as unknown as AudioContext,
    shelter ? { music: false, rain: true, effects: false } : { music: true, effects: false }, undefined,
    shelter ? { ...files, lake: btoa("rain"), effects: { open: "o", confirm: "c", select: "s" } } : files);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    adapter, audio, report, context, sources, buffer, settle, player, makePlayer,
    count: (name: string) => sources.filter(s => s.buffer.name === name).length,
    level: (name: string) => sources.find(s => s.buffer.name === name)?.output.gain.setTargetAtTime.mock.lastCall?.[0] ?? 0,
    async start() { await audio.load(); audio.setActive(true); await settle(); },
    async at(seconds: number) { context.currentTime = seconds; await vi.advanceTimersByTimeAsync(1000); },
  };
}

describe("Horizon music", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("plays Shelter rain independently, uses bundled effects, and silences the mix for a Sitting", async () => {
    const { start, audio, makePlayer, player, adapter, count, level, context, settle } = setup(true, true);
    await start();
    expect(adapter.exists).not.toHaveBeenCalled();
    expect(makePlayer).toHaveBeenCalledWith("data:audio/mpeg;base64,s");
    expect(count("rain")).toBe(1);
    expect(count("score")).toBe(0);
    expect(audio.projectFinished()).toBe(false);
    audio.toggle("effects");
    expect(player.play).toHaveBeenCalledOnce();
    audio.toggle("music");
    await settle();
    expect(level("score")).toBe(0.18);
    expect(level("rain")).toBeGreaterThan(0);
    audio.toggle("rain");
    expect(level("rain")).toBe(0);
    audio.toggle("rain");
    audio.toggle("music");
    expect(level("score")).toBe(0);
    expect(level("rain")).toBe(0.24);
    audio.setActive(false, "sitting");
    await vi.advanceTimersByTimeAsync(900);
    expect(context.suspend).toHaveBeenCalledOnce();
    audio.setActive(true, "return");
    await settle();
    expect(count("resolution")).toBe(0);
    expect(count("rain")).toBe(1);
    expect(level("rain")).toBe(0.24);
    audio.destroy();
  });

  it("mutes the suspended rain before resuming with music alone", async () => {
    const { audio, start, settle, sources, level } = setup(false, true);
    await start();
    audio.toggle("rain");
    audio.toggle("music");
    await settle();
    const rain = sources.find(s => s.buffer.name === "rain");
    expect(rain?.output.gain.setValueAtTime).toHaveBeenCalledWith(0, 0);
    expect(level("score")).toBeGreaterThan(0);
    audio.destroy();
  });

  it("uses the displayed state, including a zero count and a sunrise already in progress", () => {
    expect(musicScene(true)).toBe("projects");
    expect(musicScene(false, { dgDecisions: "" })).toBe("home");
    expect(musicScene(false, { dgDecisions: "0" })).toEqual({ remaining: 0 });
    expect(musicScene(false, { dgClear: "sunrise" })).toBe("clear");
  });

  it("plays without imported WAVs, introduces each score once and crossfades back without a restart", async () => {
    const { audio, start, at, level, count, adapter, settle, report } = setup();
    await start();
    expect(count("resolution")).toBe(1);
    await at(3);
    expect(level("score")).toBe(0.18);
    audio.sceneChanged("projects");
    await settle();
    expect(level("projects")).toBe(0.18);
    expect(level("score")).toBe(0);
    audio.sceneChanged("home");
    expect(level("score")).toBe(0.18);
    expect(level("projects")).toBe(0);
    expect(count("score")).toBe(1);
    expect(adapter.readBinary).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    audio.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("builds a pulse on progress, leaves room for thought and lets the lake take over at zero", async () => {
    const { audio, start, at, level, count } = setup(true);
    audio.sceneChanged({ remaining: 4 });
    await start();
    await at(4);
    expect(level("custom")).toBeGreaterThan(0);
    expect(count("score")).toBe(0);
    const initial = level("pulse");
    expect(initial).toBeGreaterThan(0);
    audio.sceneChanged({ remaining: 3 });
    expect(level("pulse")).toBeGreaterThan(initial);
    await at(27);
    audio.sceneChanged({ remaining: 3 });
    await at(29);
    expect(level("pulse")).toBe(0);
    audio.sceneChanged({ remaining: 2 });
    expect(level("pulse")).toBeGreaterThan(0);
    audio.sceneChanged({ remaining: 0 });
    expect(level("custom") + level("pulse")).toBe(0);
    expect(level("lake")).toBeGreaterThan(0);
    audio.destroy();
  });

  it("rests between passages, keeps the active scene and only scores a real sunrise", async () => {
    const { audio, start, at, level, count, settle } = setup();
    audio.sceneChanged("clear");
    await start();
    expect(count("resolution")).toBe(0);
    expect(count("score")).toBe(0);
    audio.sceneChanged("home");
    await at(151);
    audio.sceneChanged("projects");
    expect(level("score") + level("projects")).toBe(0);
    expect(level("lake")).toBeGreaterThan(0);
    await at(242);
    expect(level("projects")).toBeGreaterThan(0);
    audio.sceneChanged("clear");
    audio.sunrise();
    await settle();
    expect(count("resolution")).toBe(1);
    expect(level("projects")).toBe(0);
    audio.destroy();
  });

  it("fades for a Sitting, cancels a quick suspension and silences cues on mute", async () => {
    const { audio, start, context, level, at, settle, count } = setup();
    await start();
    await at(10);
    audio.setActive(false, "sitting");
    expect(level("score")).toBe(0);
    expect(audio.projectFinished()).toBe(false);
    audio.setActive(true, "return");
    await at(11);
    expect(context.suspend).not.toHaveBeenCalled();
    expect(count("resolution")).toBe(2);
    audio.setActive(false, "sitting");
    await at(12);
    expect(context.suspend).toHaveBeenCalledOnce();
    audio.setActive(true);
    await settle();
    expect(audio.projectFinished()).toBe(true);
    await settle();
    expect(count("resolution")).toBe(3);
    audio.toggle("music");
    expect(audio.projectFinished()).toBe(false);
    expect(context.suspend).toHaveBeenCalledTimes(2);
    audio.destroy();
  });

  it("never fades up a late download after switching away", async () => {
    const { audio, context, start, level, buffer, settle } = setup();
    await start();
    let finish!: () => void;
    context.decodeAudioData.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(buffer("projects")); }));
    audio.sceneChanged("projects");
    await settle();
    audio.sceneChanged("home");
    finish();
    await settle();
    expect(level("projects")).toBe(0);
    expect(level("score")).toBeGreaterThan(0);
    audio.destroy();
  });
});
