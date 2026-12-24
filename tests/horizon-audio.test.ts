import { describe, expect, it, vi } from "vitest";
import { HorizonAudio, horizonClip } from "../src/ui/horizon-audio";

function setup() {
  const sources = new Map<string, { paused: boolean; loop: boolean; play: () => Promise<void>; pause: () => void }>();
  const adapter = {
    exists: async (path: string) => path.endsWith(".wav"),
    mkdir: vi.fn(async () => undefined),
    writeBinary: vi.fn(async (_path: string, _bytes: ArrayBuffer) => undefined),
    getResourcePath: (path: string) => path,
  };
  const report = vi.fn();
  const audio = new HorizonAudio(adapter, "demo", report, url => {
    const player = {
      paused: true, loop: false,
      play: vi.fn(async () => { player.paused = false; }),
      pause: vi.fn(() => { player.paused = true; }),
    };
    sources.set(url, player);
    return player as unknown as HTMLAudioElement;
  });
  return { audio, adapter, sources, report };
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

  it("keeps music and effects independent and stops both outside Horizon", async () => {
    const { audio, sources } = setup();
    await audio.load();
    const music = sources.get("demo/score.wav")!;
    const select = sources.get("demo/select.wav")!;
    expect(music.loop).toBe(true);
    audio.setActive(true);
    audio.cue("select");
    expect(select.play).not.toHaveBeenCalled();
    expect(music.play).not.toHaveBeenCalled();
    audio.toggle("music");
    audio.setActive(true);
    expect(music.play).toHaveBeenCalledTimes(1);
    audio.toggle("effects");
    audio.cue("select");
    expect(select.play).toHaveBeenCalledTimes(1);
    audio.setActive(false);
    expect(select.paused && music.paused).toBe(true);
    audio.cue("select");
    expect(select.play).toHaveBeenCalledTimes(1);
    audio.setActive(true);
    expect(music.play).toHaveBeenCalledTimes(2);
    audio.toggle("effects");
    expect(music.paused).toBe(false);
    audio.destroy();
    expect(music.paused).toBe(true);
  });

  it("does not claim that missing audio is playing", () => {
    const { audio, report } = setup();
    audio.toggle("music");
    expect(audio.music).toBe(false);
    expect(report).toHaveBeenCalledOnce();
  });
});
