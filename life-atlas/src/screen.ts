import type * as ChildProcess from "child_process";
import { type App, normalizePath, Platform, type TFile } from "obsidian";
import type { Core } from "./elm/core";
import type { LifeAtlasSettings } from "./domain/settings";
import { ensureFolder, parentFolder } from "./vault";
import { zoneEras } from "./zone";

/** What elm/src/Atlas/Screen.elm needs: see Screen.inputDecoder. */
export interface ScreenInput {
  log: string;
  zone: { start: number; offset: number }[];
  now: number;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * This Mac's display on/off times, from macOS's power log (`pmset -g log`,
 * readable without special permissions, kept about a week). Copied into the
 * vault log at most hourly, so the history grows; parsing and merging are the
 * Elm core's job.
 */
export class ScreenLog {
  private lastFetch = 0;

  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly settings: () => LifeAtlasSettings,
  ) {}

  enabled(): boolean {
    // isMacOS alone is also true on iPads.
    return Platform.isDesktopApp && Platform.isMacOS && this.settings().trackScreen;
  }

  isLogFile(file: TFile): boolean {
    return file.path === normalizePath(this.settings().screenLog);
  }

  /** Copies new display events into the vault log; at most once an hour unless forced. */
  async refresh(force = false): Promise<void> {
    if (!this.enabled() || (!force && Date.now() - this.lastFetch < HOUR)) return;
    this.lastFetch = Date.now();

    // Loaded here rather than imported, so the plugin still loads on mobile.
    const { execFile } = require("child_process") as typeof ChildProcess;
    const output = await new Promise<string>((resolve, reject) =>
      execFile("/usr/bin/pmset", ["-g", "log"], { maxBuffer: 512 * 1024 * 1024 }, (error, stdout) =>
        error ? reject(error) : resolve(stdout),
      ),
    );
    // Only what the core needs: the first dated line (where the log starts) and the display events.
    const lines = output.split("\n");
    const first = lines.find((line) => /^\d{4}-\d{2}-\d{2} /.test(line));
    const pmset = [first ?? "", ...lines.filter((line) => line.includes("Display is turned"))].join("\n");

    const now = Date.now();
    const path = normalizePath(this.settings().screenLog);
    const file = this.app.vault.getFileByPath(path);
    const existing = file ? await this.app.vault.read(file) : null;
    const result = await this.core.call("mergeScreenLog", {
      existing,
      pmset,
      zone: zoneEras(now - 14 * DAY, now + DAY),
      now,
    });
    if (!result.changed) return;
    if (file) {
      await this.app.vault.modify(file, result.text);
    } else {
      await ensureFolder(this.app, parentFolder(path));
      await this.app.vault.create(path, result.text);
    }
  }

  /** Null without a log. An existing log is shown even with tracking off, e.g. in the test vault. */
  async input(from: number, to: number): Promise<ScreenInput | null> {
    const file = this.app.vault.getFileByPath(normalizePath(this.settings().screenLog));
    if (!file) return null;
    return {
      log: await this.app.vault.cachedRead(file),
      zone: zoneEras(from - DAY, to + DAY),
      now: Date.now(),
    };
  }
}
