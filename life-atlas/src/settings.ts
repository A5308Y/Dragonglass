import { type App, Notice, SecretComponent, Setting } from "obsidian";
import type { DailyNoteMode } from "./dailyNotes";
import { DEFAULT_SCOPES, PROTOCOL_ACTION } from "./domain/oauth";
import { DEFAULT_SETTINGS, type LifeAtlasSettings } from "./domain/settings";
import type { LifeAtlas } from "./life-atlas";

/** What a section of Dragonglass's settings page needs to show and save Life Atlas's settings. */
export interface SettingsContext {
  app: App;
  atlas: LifeAtlas;
  settings: LifeAtlasSettings;
  save: () => Promise<void>;
  /** Draws the settings page again, after a change that adds or removes settings. */
  redraw: () => void;
}

/** Life Atlas's own settings, by section. What it shares with the rest of Dragonglass is set there, once. */
export const SETTINGS_SECTIONS: readonly { name: string; draw: (containerEl: HTMLElement, context: SettingsContext) => void }[] = [
  { name: "Oura", draw: ouraSettings },
  { name: "Tags and moods", draw: tagsSettings },
  { name: "Calories", draw: caloriesSettings },
  { name: "Location, weather and screen time", draw: locationSettings },
  { name: "Reports", draw: reportsSettings },
  { name: "Daily notes", draw: dailyNotesSettings },
];

function ouraSettings(containerEl: HTMLElement, { app, atlas, redraw, settings, save }: SettingsContext): void {
  new Setting(containerEl)
    .setName("Client ID")
    .setDesc("From your app in the Oura developer portal. Stored in Obsidian's secret storage.")
    .addComponent((el) =>
      new SecretComponent(app, el).setValue(settings.clientIdSecret).onChange(async (value) => {
        settings.clientIdSecret = value ?? "";
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Client secret")
    .setDesc("Stored in Obsidian's secret storage.")
    .addComponent((el) =>
      new SecretComponent(app, el).setValue(settings.clientSecretSecret).onChange(async (value) => {
        settings.clientSecretSecret = value ?? "";
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Redirect URI")
    .setDesc(
      createFragment((f) => {
        f.appendText("Must match a redirect URI registered for your Oura app exactly. ");
        f.appendText("http://localhost:<port>/… is caught by a temporary local server; ");
        f.appendText(`obsidian://${PROTOCOL_ACTION} by Obsidian itself; `);
        f.appendText("for anything else you paste the URL the browser lands on.");
      }),
    )
    .addText((text) =>
      text.setValue(settings.redirectUri).onChange(async (value) => {
        settings.redirectUri = value.trim();
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Scopes")
    .setDesc("Space-separated OAuth scopes to request.")
    .addText((text) =>
      text.setValue(settings.scopes).onChange(async (value) => {
        settings.scopes = value.trim() || DEFAULT_SCOPES;
        await save();
      }),
    );

  const connected = atlas.auth.isConnected();
  const connection = new Setting(containerEl)
    .setName("Connection")
    .setDesc(connected ? "Connected." : "Not connected.");
  if (connected) {
    connection
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          try {
            const info = await atlas.api.personalInfo();
            new Notice(`Oura connection works${typeof info.email === "string" ? ` (${info.email})` : ""}.`);
          } catch (e) {
            new Notice(`Oura test failed: ${(e as Error).message}`, 10_000);
          }
        }),
      )
      .addButton((b) =>
        b.setButtonText("Disconnect").onClick(async () => {
          await atlas.disconnect();
          redraw();
        }),
      );
  } else {
    connection.addButton((b) =>
      b
        .setButtonText("Connect")
        .setCta()
        .onClick(() => atlas.connect(() => redraw())),
    );
  }

  new Setting(containerEl)
    .setName("Data folder")
    .setDesc("Monthly JSON files (YYYY-MM.json) go here.")
    .addText((text) =>
      text.setValue(settings.dataFolder).onChange(async (value) => {
        settings.dataFolder = value.trim().replace(/\/+$/, "") || DEFAULT_SETTINGS.dataFolder;
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Sync automatically")
    .setDesc(
      "Import when Obsidian starts, when you come back to it, and every hour while it is open; " +
        "more often in the morning until last night's sleep is there, and soon again after a failed import.",
    )
    .addToggle((t) =>
      t.setValue(settings.autoSync).onChange(async (value) => {
        settings.autoSync = value;
        await save();
      }),
    );
  numberSetting(containerEl, "Initial days", "How far back the first import goes.", settings.initialDays, async (n) => {
    settings.initialDays = n;
    await save();
  });
  numberSetting(
    containerEl,
    "Overlap days",
    "The first import of a day re-fetches this many days before the last one, since Oura revises recent data.",
    settings.overlapDays,
    async (n) => {
      settings.overlapDays = n;
      await save();
    },
  );
  new Setting(containerEl)
    .setName("Last import")
    .setDesc(atlas.freshnessLine()?.text ?? settings.lastSyncDay ?? "Never.")
    .addButton((b) =>
      b.setButtonText("Reset").onClick(async () => {
        settings.lastSyncDay = null;
        settings.backfilled = [];
        await save();
        redraw();
      }),
    );
}

function tagsSettings(containerEl: HTMLElement, { settings, save }: SettingsContext): void {
  new Setting(containerEl)
    .setName("Tags file")
    .setDesc("Your tags. Safe to edit on several devices; changes are merged.")
    .addText((text) =>
      text.setValue(settings.tagsFile).onChange(async (value) => {
        settings.tagsFile = value.trim() || DEFAULT_SETTINGS.tagsFile;
        await save();
      }),
    );

  new Setting(containerEl)
    .setName("Check-in tag")
    .setDesc(
      "One click in the tag dialog marks a day as reviewed when nothing notable happened. " +
        "It counts as a tagged day but gets no row in the report.",
    )
    .addText((text) =>
      text.setValue(settings.checkInTag).onChange(async (value) => {
        settings.checkInTag = value.trim() || DEFAULT_SETTINGS.checkInTag;
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Daily tag reminder")
    .setDesc(
      "From this time in the morning: if yesterday has no tag, a notice in Obsidian and a system notification. " +
        "Once a day; clicking it opens the tag dialog for yesterday.",
    )
    .addToggle((t) =>
      t.setValue(settings.tagReminder).onChange(async (value) => {
        settings.tagReminder = value;
        await save();
      }),
    )
    .addText((text) => {
      text.inputEl.type = "time";
      text.setValue(settings.yesterdayReminderTime).onChange(async (value) => {
        if (!/^\d{2}:\d{2}$/.test(value)) return;
        settings.yesterdayReminderTime = value;
        await save();
      });
    });

  new Setting(containerEl)
    .setName("Earlier moods file")
    .setDesc(
      "Your mood check-ins from before there was one check-in. They still count everywhere, and the file is only read. " +
        "New check-ins go to Dragonglass's check-in file.",
    )
    .addText((text) =>
      text.setValue(settings.moodsFile).onChange(async (value) => {
        settings.moodsFile = value.trim() || DEFAULT_SETTINGS.moodsFile;
        await save();
      }),
    );
}

function caloriesSettings(containerEl: HTMLElement, { settings, save }: SettingsContext): void {
  new Setting(containerEl)
    .setName("Calorie log")
    .setDesc("Your calorie log. Safe to edit on several devices; changes are merged.")
    .addText((text) =>
      text.setValue(settings.caloriesFile).onChange(async (value) => {
        settings.caloriesFile = value.trim() || DEFAULT_SETTINGS.caloriesFile;
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Foods")
    .setDesc("A note with a table of foods and their calories. Created with the built-in list if it's missing.")
    .addText((text) =>
      text.setValue(settings.foodsFile).onChange(async (value) => {
        settings.foodsFile = value.trim() || DEFAULT_SETTINGS.foodsFile;
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Presets")
    .setDesc("A note with your meal presets and favorites. Created with the built-in list if it's missing.")
    .addText((text) =>
      text.setValue(settings.presetsFile).onChange(async (value) => {
        settings.presetsFile = value.trim() || DEFAULT_SETTINGS.presetsFile;
        await save();
      }),
    );
}

function locationSettings(containerEl: HTMLElement, { settings, save }: SettingsContext): void {
  new Setting(containerEl)
    .setName("Location log")
    .setDesc(
      "Written by iPhone Shortcuts automations: one line per event, " +
        "like 2026-10-04T08:12:31+02:00 leave home or … arrive home.",
    )
    .addText((text) =>
      text.setValue(settings.locationLog).onChange(async (value) => {
        settings.locationLog = value.trim() || DEFAULT_SETTINGS.locationLog;
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Home coordinates")
    .setDesc(
      "Latitude and longitude of home, e.g. 51.34, 12.37, for sunrise, sunset and the weather. " +
        "Rounded to two decimals, they are sent to Open-Meteo (free, no account) on each import " +
        "to fetch hourly sunlight. Leave empty to skip daylight and weather.",
    )
    .addText((text) =>
      text
        .setPlaceholder("52.52, 13.405")
        .setValue(settings.homeLatitude !== null ? `${settings.homeLatitude}, ${settings.homeLongitude}` : "")
        .onChange(async (value) => {
          const coordinates = parseCoordinates(value);
          text.inputEl.toggleClass("mod-warning", value.trim() !== "" && coordinates === null);
          if (value.trim() !== "" && coordinates === null) return;
          settings.homeLatitude = coordinates?.latitude ?? null;
          settings.homeLongitude = coordinates?.longitude ?? null;
          await save();
        }),
    );

  new Setting(containerEl)
    .setName("Track this Mac's screen time")
    .setDesc(
      "Reads when the display was on from macOS's power log (pmset), at most hourly, " +
        "and keeps it in the screen log below. macOS only keeps about a week, so the history starts now.",
    )
    .addToggle((t) =>
      t.setValue(settings.trackScreen).onChange(async (value) => {
        settings.trackScreen = value;
        await save();
      }),
    );
  new Setting(containerEl).setName("Screen log").addText((text) =>
    text.setValue(settings.screenLog).onChange(async (value) => {
      settings.screenLog = value.trim() || DEFAULT_SETTINGS.screenLog;
      await save();
    }),
  );
}

function reportsSettings(containerEl: HTMLElement, { settings, save }: SettingsContext): void {
  new Setting(containerEl)
    .setName("Sleep report note")
    .setDesc("Overwritten each time the report is created.")
    .addText((text) =>
      text.setValue(settings.reportFile).onChange(async (value) => {
        settings.reportFile = value.trim() || DEFAULT_SETTINGS.reportFile;
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Context tags")
    .setDesc("Comma-separated, e.g. sick, travel. Days with these tags are left out when comparing other tags.")
    .addText((text) =>
      text.setValue(settings.excludedTags.join(", ")).onChange(async (value) => {
        settings.excludedTags = value
          .split(",")
          .map((t) => t.trim())
          .filter((t) => t !== "");
        await save();
      }),
    );
  new Setting(containerEl)
    .setName("Compare only with tagged days")
    .setDesc(
      'Count a day as "without the tag" only if it has some tag, so days you forgot to tag don\'t blur ' +
        "the comparison. Use the check-in tag on days where nothing notable happened.",
    )
    .addToggle((t) =>
      t.setValue(settings.baselineTaggedOnly).onChange(async (value) => {
        settings.baselineTaggedOnly = value;
        await save();
      }),
    );
  numberSetting(containerEl, "Minimum days", "Tags with fewer tagged days get a warning.", settings.minNights, async (n) => {
    settings.minNights = n;
    await save();
  });

  new Setting(containerEl)
    .setName("Day report note")
    .setDesc("Overwritten each time the day report is created.")
    .addText((text) =>
      text.setValue(settings.dayReportFile).onChange(async (value) => {
        settings.dayReportFile = value.trim() || DEFAULT_SETTINGS.dayReportFile;
        await save();
      }),
    );
}

function dailyNotesSettings(containerEl: HTMLElement, { settings, save }: SettingsContext): void {
  new Setting(containerEl)
    .setName("Daily note properties")
    .setDesc(
      "Write Oura's sleep score, HRV, sleep durations and steps as oura_* properties, and the day's tags, " +
        "calories, daylight and screen time as atlas_* properties. " +
        "Sleep values are for the night before the day, as in the Oura app.",
    )
    .addDropdown((d) =>
      d
        .addOptions({ off: "Off", existing: "Existing notes only", create: "Create missing notes" })
        .setValue(settings.dailyNotes)
        .onChange(async (value) => {
          settings.dailyNotes = value as DailyNoteMode;
          await save();
        }),
    );
}

/** "52.52, 13.405" → coordinates, or null if that isn't a valid pair. */
function parseCoordinates(value: string): { latitude: number; longitude: number } | null {
  const parts = value.split(",").map((p) => Number.parseFloat(p.trim()));
  if (parts.length !== 2) return null;
  const [latitude, longitude] = parts as [number, number];
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

function numberSetting(
  containerEl: HTMLElement,
  name: string,
  desc: string,
  value: number,
  save: (n: number) => Promise<void>,
): void {
  new Setting(containerEl)
    .setName(name)
    .setDesc(desc)
    .addText((text) => {
      text.inputEl.type = "number";
      text.setValue(String(value)).onChange(async (raw) => {
        const n = Number.parseInt(raw, 10);
        if (Number.isFinite(n) && n >= 1) await save(n);
      });
    });
}
