import { type App, moment, normalizePath, TFile, TFolder } from "obsidian";
import type { Core, CoreApi, MoodJson } from "./elm/core";
import type { OuraData } from "./ouraData";
import type { LifeAtlasSettings } from "./settings";
import { localDay } from "./vault";
import { zoneEras } from "./zone";

type DayReportPayload = CoreApi["dayReport"]["payload"];

/** Zone offsets are worked out from here on; Dragonglass is younger than this. */
const EARLIEST = Date.UTC(2025, 0, 1);
const DAY = 86_400_000;

/**
 * Has the core build the day report from Dragonglass's data and the nights. Works without Oura
 * data too, just without the part about nights.
 */
export async function buildDayReport(
  app: App,
  core: Core,
  settings: LifeAtlasSettings,
  data: OuraData,
  moods: MoodJson[],
): Promise<CoreApi["dayReport"]["result"]> {
  const actions = dragonglassActions(app);
  const sittings = await readText(app, settings.sittingsFile);
  const checkIns = await readText(app, settings.checkInsFile);
  const usage = await usageTexts(app, settings.usageFolder);
  if (actions.length === 0 && !sittings && !checkIns && usage.length === 0) {
    throw new Error("Nothing from Dragonglass found in this vault.");
  }
  return core.call("dayReport", {
    months: await data.texts(data.months()),
    today: localDay(),
    generated: moment().format("YYYY-MM-DD HH:mm"),
    minDays: settings.minNights,
    zone: zoneEras(EARLIEST, Date.now() + DAY),
    actions,
    sittings,
    checkIns,
    moods,
    usage,
  });
}

/** Every Action note's properties; which of them make sense is the core's to say. */
function dragonglassActions(app: App): DayReportPayload["actions"] {
  return app.vault.getMarkdownFiles().flatMap((file) => {
    const properties = app.metadataCache.getFileCache(file)?.frontmatter;
    if (properties?.type !== "gtd-action") return [];
    return [{
      id: properties.id as unknown,
      path: file.path,
      status: properties.status as unknown,
      created: properties.created as unknown,
      completed: properties.completed as unknown,
      context: properties.context as unknown,
      mode: properties.mode as unknown,
      energy: properties.energy as unknown,
      estimate: properties.estimate_minutes as unknown,
    }];
  });
}

/** Empty when the setting is empty or there is no such file. */
async function readText(app: App, path: string): Promise<string> {
  const file = path ? app.vault.getFileByPath(normalizePath(path)) : null;
  return file ? app.vault.cachedRead(file) : "";
}

/** Dragonglass's usage log: one file per device and month. */
async function usageTexts(app: App, path: string): Promise<string[]> {
  const folder = path ? app.vault.getAbstractFileByPath(normalizePath(path)) : null;
  if (!(folder instanceof TFolder)) return [];
  const files = folder.children.filter((file): file is TFile => file instanceof TFile && file.extension === "jsonl");
  return Promise.all(files.map((file) => app.vault.cachedRead(file)));
}
