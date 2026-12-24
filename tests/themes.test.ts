import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GtdChange } from "../src/domain/usage-log";
import { changeCue, CueFilter, soundLevel } from "../src/themes/cues";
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
    expect(Object.values(theme.sounds).flat()).toHaveLength(files.length);
  });

  it.each(THEMES.map(({ id }) => [id]))("%s changes nothing while another theme is worn", (id) => {
    const css = readFileSync(`src/themes/${id}/theme.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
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
