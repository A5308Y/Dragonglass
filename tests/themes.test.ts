import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GtdChange } from "../src/domain/usage-log";
import { changeCue, CueFilter, fileCue, fitSound, soundLevel } from "../src/themes/cues";
import { moodOf, playingTime, shuffled } from "../src/themes/shuffle";
import { resolveAssets, themeClass } from "../src/themes/theme";
import { THEMES } from "../src/themes/themes";

describe("Theme files", () => {
  it.each(THEMES.map((theme) => [theme.id, theme] as const))("%s has every file its stylesheet asks for, and no other", (id, theme) => {
    const folder = `src/themes/${id}`;
    const css = readFileSync(`${folder}/theme.css`, "utf8");
    const asked = new Set<string>();
    resolveAssets(css, (name) => {
      asked.add(name);
      return theme.files[name] && "blob:x";
    });
    expect([...asked].sort()).toEqual(Object.keys(theme.files).sort());
    for (const name of asked) expect(existsSync(`${folder}/${name}`) || existsSync(`${folder}/fonts/${name}`)).toBe(true);
  });

  it.each(THEMES.map((theme) => [theme.id, theme] as const))("%s plays every sound file in its folder", (id, theme) => {
    const index = readFileSync(`src/themes/${id}/index.ts`, "utf8");
    const files = readdirSync(`src/themes/${id}/sounds`);
    for (const file of files) expect(index).toContain(`./sounds/${file}`);
    expect(new Set(Object.values(theme.sounds).flat()).size).toBe(files.length);
    if (!theme.music) return;
    const music = readdirSync(`src/themes/${id}/music`);
    for (const file of music) expect(index).toContain(`./music/${file}`);
    expect(theme.music.tracks.flatMap((track) => Object.values(track.layers))).toHaveLength(music.length);
  });

  it("mixes every layer of every track in every mood", () => {
    for (const { music } of THEMES) {
      for (const track of music?.tracks ?? []) {
        for (const mix of Object.values(music!.mix)) expect(Object.keys(mix).sort()).toEqual(Object.keys(track.layers).sort());
      }
    }
  });

  it.each(THEMES.map(({ id }) => [id]))("%s changes nothing while another theme is worn", (id) => {
    const css = readFileSync(`src/themes/${id}/theme.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^{}]*\})*\s*\}/g, "");
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};]+)\{/g)].map((match) => match[2]!.trim()).filter((selector) => !selector.startsWith("@"));
    expect(selectors.length).toBeGreaterThan(5);
    for (const selector of selectors) expect(selector).toMatch(new RegExp(`^body\\.${themeClass(id)}\\b`));
  });

  it("never animates without end", () => {
    for (const { id } of THEMES) expect(readFileSync(`src/themes/${id}/theme.css`, "utf8")).not.toMatch(/infinite/);
  });

  it("says which file a stylesheet lacks", () => {
    expect(() => resolveAssets('a { src: asset("gone.webp"); }', () => undefined)).toThrow("gone.webp");
  });
});

describe("Sounds of one's own", () => {
  it("knows the moment by the file's name, further takes included", () => {
    expect(fileCue("select")).toBe("select");
    expect(fileCue("Hover-2")).toBe("hover");
    expect(fileCue("segment-01")).toBe("segment");
    expect(fileCue("Gloved_fingertip_tap_2")).toBeNull();
  });

  it("starts a press at its hit, a slow sound where it begins, and evens out the level", () => {
    const quiet = Float32Array.from({ length: 1000 }, (_, i) => i < 100 ? 0 : i < 400 ? 0.001 : i === 500 ? -0.02 : 0.001);
    const press = fitSound("select", quiet, 1000);
    expect(press.start).toBeCloseTo(0.496);
    expect(press.gain * 0.02).toBeCloseTo(0.6);
    expect(fitSound("open", quiet, 1000).start).toBeCloseTo(0.096);
    expect(fitSound("hover", quiet, 1000).gain).toBeLessThan(press.gain / 3);
    expect(fitSound("hover", new Float32Array(10), 1000)).toEqual({ start: 0, gain: 1 });
  });
});

describe("What a change sounds like", () => {
  const change = (part: Partial<GtdChange>): GtdChange => ({ entity: "action", id: "1", change: "status", ...part });

  it("tells finishing from deciding", () => {
    expect(changeCue(change({ to: "done" }))).toBe("done");
    expect(changeCue(change({ to: "waiting" }))).toBe("stamp");
    expect(changeCue(change({ entity: "project", to: "completed" }))).toBe("clear");
    expect(changeCue(change({ entity: "inbox-item", change: "processed", to: "action" }))).toBe("stamp");
    expect(changeCue(change({ change: "focus" }))).toBe("focus");
  });

  it("keeps quiet about what nobody just did, and about edits", () => {
    expect(changeCue(change({ to: "done", automatic: true }))).toBeNull();
    expect(changeCue(change({ change: "edited" }))).toBeNull();
    expect(changeCue(change({ change: "created" }))).toBeNull();
  });
});

describe("Cues close together", () => {
  it("plays one event once", () => {
    const filter = new CueFilter();
    expect(filter.hears("stamp", 1000)).toBe(true);
    expect(filter.hears("stamp", 1100)).toBe(false);
    expect(filter.hears("done", 1100)).toBe(true);
    expect(filter.hears("stamp", 1300)).toBe(true);
  });

  it("closes a dialog aloud only when nothing else said so", () => {
    const filter = new CueFilter();
    expect(filter.hears("select", 1000)).toBe(true);
    expect(filter.hears("back", 1100)).toBe(false);
    expect(filter.hears("back", 2000)).toBe(true);
  });

  it("doesn't count a button turning up under the pointer as reaching it", () => {
    const filter = new CueFilter();
    expect(filter.hears("hover", 1000)).toBe(true);
    expect(filter.hears("hover", 1050)).toBe(true);
    expect(filter.hears("select", 1100)).toBe(true);
    expect(filter.hears("hover", 1200)).toBe(false);
    expect(filter.hears("hover", 1600)).toBe(true);
  });
});

describe("Sound level", () => {
  it("is normal until this device chose one", () => {
    expect(soundLevel(null)).toBe("normal");
    expect(soundLevel("off")).toBe("off");
    expect(soundLevel("toString")).toBe("normal");
  });
});

describe("Music", () => {
  const none = { running: false, quiet: false };

  it("plays for Dragonglass's views only", () => {
    expect(moodOf("markdown", none)).toBeNull();
    expect(moodOf(null, none)).toBeNull();
    expect(moodOf("dragonglass-today", none)).toBe("today");
    expect(moodOf("dragonglass-action-board", none)).toBe("work");
  });

  it("follows a running Sitting, and leaves one with a sound of its own alone", () => {
    expect(moodOf("dragonglass-today", { running: true, quiet: false })).toBe("sitting");
    expect(moodOf("dragonglass-today", { running: true, quiet: true })).toBeNull();
    expect(moodOf("dragonglass-today", { running: false, quiet: true })).toBe("today");
  });

  it("plays every track once before any comes back, and none twice in a row", () => {
    const tracks = ["a", "b", "c", "d"];
    for (let seed = 0; seed < 50; seed += 1) {
      let step = seed;
      const random = (): number => (step = (step * 7 + 3) % 97) / 97;
      const deck = shuffled(tracks, "a", random);
      expect([...deck].sort()).toEqual(tracks);
      expect(deck[0]).not.toBe("a");
    }
    expect(shuffled(["only"], "only", Math.random)).toEqual(["only"]);
  });

  it("changes tracks at the end of a loop", () => {
    expect(playingTime(40)).toBe(160);
    expect(playingTime(400)).toBe(400);
  });
});
