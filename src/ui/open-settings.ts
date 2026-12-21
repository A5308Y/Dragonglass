import type { App } from "obsidian";

/** Obsidian's settings window, which its typings leave out. */
interface SettingsWindow {
  open(): void;
  openTabById(id: string): unknown;
}

/** Opens Dragonglass's page in Obsidian's settings. */
export function openDragonglassSettings(app: App): void {
  const settings = (app as App & { setting?: SettingsWindow }).setting;
  settings?.open();
  settings?.openTabById("dragonglass-gtd");
}
