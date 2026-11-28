import { type App, moment, normalizePath } from "obsidian";
import type { Core, FoodInput } from "./elm/core";
import { type LocationLog, startOfDay } from "./location";
import type { OuraData } from "./ouraData";
import type { ScreenLog } from "./screen";
import type { LifeAtlasSettings } from "./settings";
import type { TagStore } from "./tagStore";
import { ensureFolder, localDay, parentFolder } from "./vault";

/**
 * Has the core build the report from all stored data and tags, writes the note
 * and opens it: in the current tab, or in a new one (from the timeline).
 */
export async function createTagReport(
  app: App,
  core: Core,
  settings: LifeAtlasSettings,
  data: OuraData,
  tags: TagStore,
  location: LocationLog,
  screen: ScreenLog,
  food: FoodInput | null,
  newTab = false,
): Promise<void> {
  const months = data.months();
  if (months.length === 0) throw new Error("No Oura data yet. Run Import Oura data first.");

  const range = { start: `${months[0]}-01`, end: localDay() };
  const markdown = await core.call("tagReport", {
    months: await data.texts(months),
    tags: tags.all(),
    range,
    excluded: settings.excludedTags,
    checkInTag: settings.checkInTag,
    baselineTaggedOnly: settings.baselineTaggedOnly,
    minNights: settings.minNights,
    generated: moment().format("YYYY-MM-DD HH:mm"),
    location: await location.input(startOfDay(range.start), startOfDay(range.end) + 86_400_000),
    screen: await screen.input(startOfDay(range.start), startOfDay(range.end) + 2 * 86_400_000),
    food,
  });

  const path = normalizePath(settings.reportFile);
  let file = app.vault.getFileByPath(path);
  if (file) {
    await app.vault.modify(file, markdown);
  } else {
    await ensureFolder(app, parentFolder(path));
    file = await app.vault.create(path, markdown);
  }
  await app.workspace.getLeaf(newTab ? "tab" : false).openFile(file);
}
