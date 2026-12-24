import { type App, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type { DailyNoteMode } from "./dailyNotes";
import { DEFAULT_SCOPES, PROTOCOL_ACTION } from "./domain/oauth";
import type { CollectionName } from "./elm/core";
import type LifeAtlasPlugin from "./main";
import { localDay } from "./vault";

declare const __ATLAS_BUILD__: string;

export interface LifeAtlasSettings {
  /** Names of entries in Obsidian's secret storage, not the values. */
  clientIdSecret: string;
  clientSecretSecret: string;
  redirectUri: string;
  scopes: string;
  dataFolder: string;
  tagsFile: string;
  caloriesFile: string;
  foodsFile: string;
  presetsFile: string;
  /** Dragonglass's check-ins (read only); empty turns them off. */
  checkInsFile: string;
  /** Life Atlas's own mood check-ins. */
  moodsFile: string;
  /** The words the mood dialog offers as pills, separated by commas. */
  moodWords: string;
  /** Dragonglass's Sittings and usage log, for the day report (read only); empty turns them off. */
  sittingsFile: string;
  usageFolder: string;
  /** Marks a day as reviewed when nothing happened; no row of its own in the report. */
  checkInTag: string;
  tagReminder: boolean;
  /** Morning time for the reminder about yesterday, "HH:MM". */
  yesterdayReminderTime: string;
  lastReminderDay: string | null;
  locationLog: string;
  trackScreen: boolean;
  screenLog: string;
  weatherFolder: string;
  /** Home coordinates, for sunrise and sunset; null when not set. */
  homeLatitude: number | null;
  homeLongitude: number | null;
  calendarEnabled: boolean;
  /** The Apps Script bridge's /exec URL (Dragonglass's Google Calendar bridge). */
  calendarEndpointUrl: string;
  /** Name of the secret-storage entry holding the bridge's shared secret. */
  calendarSecretName: string;
  calendarIds: string[];
  calendarFolder: string;
  dailyNotes: DailyNoteMode;
  /** Empty: use the core Daily notes plugin's folder and format. */
  dailyNoteFolder: string;
  dailyNoteFormat: string;
  reportFile: string;
  dayReportFile: string;
  excludedTags: string[];
  baselineTaggedOnly: boolean;
  minNights: number;
  autoSync: boolean;
  initialDays: number;
  overlapDays: number;
  lastSyncDay: string | null; // "YYYY-MM-DD"
  /** Collections added after the first version whose earlier days have been fetched. */
  backfilled: CollectionName[];
  tokenExpiresAt: number | null;
}

export const DEFAULT_SETTINGS: LifeAtlasSettings = {
  clientIdSecret: "",
  clientSecretSecret: "",
  redirectUri: "http://localhost:8723/callback",
  scopes: DEFAULT_SCOPES,
  dataFolder: "Life Atlas/data",
  tagsFile: "Life Atlas/tags.json",
  caloriesFile: "Life Atlas/calories.json",
  foodsFile: "Life Atlas/Foods.md",
  presetsFile: "Life Atlas/Presets.md",
  checkInsFile: "GTD/check-ins.json",
  moodsFile: "Life Atlas/moods.json",
  moodWords: "happy, content, calm, grateful, motivated, tired, stressed, anxious, sad, irritated, bored, lonely",
  sittingsFile: "GTD/sittings.json",
  usageFolder: "GTD/Usage",
  checkInTag: "nothing notable",
  tagReminder: true,
  yesterdayReminderTime: "09:00",
  lastReminderDay: null,
  locationLog: "Life Atlas/location.log",
  trackScreen: true,
  screenLog: "Life Atlas/screen-mac.log",
  weatherFolder: "Life Atlas/weather",
  homeLatitude: null,
  homeLongitude: null,
  calendarEnabled: false,
  calendarEndpointUrl: "",
  calendarSecretName: "dragonglass-calendar-secret",
  calendarIds: ["primary"],
  calendarFolder: "Life Atlas/calendar",
  dailyNotes: "existing",
  dailyNoteFolder: "",
  dailyNoteFormat: "",
  reportFile: "Life Atlas/Sleep report.md",
  dayReportFile: "Life Atlas/Day report.md",
  excludedTags: [],
  baselineTaggedOnly: false,
  minNights: 8,
  autoSync: true,
  initialDays: 30,
  overlapDays: 7,
  lastSyncDay: null,
  backfilled: [],
  tokenExpiresAt: null,
};

export class LifeAtlasSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: LifeAtlasPlugin,
  ) {
    super(app, plugin);
  }

  override display(): void {
    const { containerEl } = this;
    const settings = this.plugin.settings;
    containerEl.empty();

    new Setting(containerEl).setName("Oura app").setHeading();
    new Setting(containerEl)
      .setName("Client ID")
      .setDesc("From your app in the Oura developer portal. Stored in Obsidian's secret storage.")
      .addComponent((el) =>
        new SecretComponent(this.app, el).setValue(settings.clientIdSecret).onChange(async (value) => {
          settings.clientIdSecret = value ?? "";
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Client secret")
      .setDesc("Stored in Obsidian's secret storage.")
      .addComponent((el) =>
        new SecretComponent(this.app, el).setValue(settings.clientSecretSecret).onChange(async (value) => {
          settings.clientSecretSecret = value ?? "";
          await this.plugin.saveSettings();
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
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Scopes")
      .setDesc("Space-separated OAuth scopes to request.")
      .addText((text) =>
        text.setValue(settings.scopes).onChange(async (value) => {
          settings.scopes = value.trim() || DEFAULT_SCOPES;
          await this.plugin.saveSettings();
        }),
      );

    const connected = this.plugin.auth.isConnected();
    const connection = new Setting(containerEl)
      .setName("Connection")
      .setDesc(connected ? "Connected." : "Not connected.");
    if (connected) {
      connection
        .addButton((b) =>
          b.setButtonText("Test").onClick(async () => {
            try {
              const info = await this.plugin.api.personalInfo();
              new Notice(`Oura connection works${typeof info.email === "string" ? ` (${info.email})` : ""}.`);
            } catch (e) {
              new Notice(`Oura test failed: ${(e as Error).message}`, 10_000);
            }
          }),
        )
        .addButton((b) =>
          b.setButtonText("Disconnect").onClick(async () => {
            await this.plugin.disconnect();
            this.display();
          }),
        );
    } else {
      connection.addButton((b) =>
        b
          .setButtonText("Connect")
          .setCta()
          .onClick(() => this.plugin.connect(() => this.display())),
      );
    }

    new Setting(containerEl).setName("Import").setHeading();
    new Setting(containerEl)
      .setName("Data folder")
      .setDesc("Monthly JSON files (YYYY-MM.json) go here.")
      .addText((text) =>
        text.setValue(settings.dataFolder).onChange(async (value) => {
          settings.dataFolder = value.trim().replace(/\/+$/, "") || DEFAULT_SETTINGS.dataFolder;
          await this.plugin.saveSettings();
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
          await this.plugin.saveSettings();
        }),
      );
    numberSetting(containerEl, "Initial days", "How far back the first import goes.", settings.initialDays, async (n) => {
      settings.initialDays = n;
      await this.plugin.saveSettings();
    });
    numberSetting(
      containerEl,
      "Overlap days",
      "The first import of a day re-fetches this many days before the last one, since Oura revises recent data.",
      settings.overlapDays,
      async (n) => {
        settings.overlapDays = n;
        await this.plugin.saveSettings();
      },
    );
    new Setting(containerEl)
      .setName("Last import")
      .setDesc(this.plugin.freshnessLine()?.text ?? settings.lastSyncDay ?? "Never.")
      .addButton((b) =>
        b.setButtonText("Reset").onClick(async () => {
          settings.lastSyncDay = null;
          settings.backfilled = [];
          await this.plugin.saveSettings();
          this.display();
        }),
      );

    new Setting(containerEl).setName("Tags").setHeading();
    new Setting(containerEl)
      .setName("Tags file")
      .setDesc("Your tags. Safe to edit on several devices; changes are merged.")
      .addText((text) =>
        text.setValue(settings.tagsFile).onChange(async (value) => {
          settings.tagsFile = value.trim() || DEFAULT_SETTINGS.tagsFile;
          await this.plugin.saveSettings();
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
          await this.plugin.saveSettings();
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
          await this.plugin.saveSettings();
        }),
      )
      .addText((text) => {
        text.inputEl.type = "time";
        text.setValue(settings.yesterdayReminderTime).onChange(async (value) => {
          if (!/^\d{2}:\d{2}$/.test(value)) return;
          settings.yesterdayReminderTime = value;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl).setName("Calories").setHeading();
    new Setting(containerEl)
      .setName("Calorie log")
      .setDesc("Your calorie log. Safe to edit on several devices; changes are merged.")
      .addText((text) =>
        text.setValue(settings.caloriesFile).onChange(async (value) => {
          settings.caloriesFile = value.trim() || DEFAULT_SETTINGS.caloriesFile;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Foods")
      .setDesc("A note with a table of foods and their calories. Created with the built-in list if it's missing.")
      .addText((text) =>
        text.setValue(settings.foodsFile).onChange(async (value) => {
          settings.foodsFile = value.trim() || DEFAULT_SETTINGS.foodsFile;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Presets")
      .setDesc("A note with your meal presets and favorites. Created with the built-in list if it's missing.")
      .addText((text) =>
        text.setValue(settings.presetsFile).onChange(async (value) => {
          settings.presetsFile = value.trim() || DEFAULT_SETTINGS.presetsFile;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl).setName("Check-ins").setHeading();
    new Setting(containerEl)
      .setName("Check-ins file")
      .setDesc(
        "Written by Dragonglass's \"What to do next?\": energy, tiredness, mood and stress at a moment. " +
          "Life Atlas only reads it, for the timeline, the daily notes and the day report. Empty turns it off.",
      )
      .addText((text) =>
        text.setValue(settings.checkInsFile).onChange(async (value) => {
          settings.checkInsFile = value.trim();
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Moods file")
      .setDesc(
        "What you enter with \"Check in mood\". It counts together with the moods from Dragonglass. " +
          "Safe to edit on several devices; changes are merged.",
      )
      .addText((text) =>
        text.setValue(settings.moodsFile).onChange(async (value) => {
          settings.moodsFile = value.trim() || DEFAULT_SETTINGS.moodsFile;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Mood words")
      .setDesc("The pills in \"Check in mood\", separated by commas. Changing them leaves earlier check-ins as they are.")
      .addTextArea((text) =>
        text.setValue(settings.moodWords).onChange(async (value) => {
          settings.moodWords = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl).setName("Location").setHeading();
    new Setting(containerEl)
      .setName("Location log")
      .setDesc(
        "Written by iPhone Shortcuts automations: one line per event, " +
          "like 2026-10-04T08:12:31+02:00 leave home or … arrive home.",
      )
      .addText((text) =>
        text.setValue(settings.locationLog).onChange(async (value) => {
          settings.locationLog = value.trim() || DEFAULT_SETTINGS.locationLog;
          await this.plugin.saveSettings();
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
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName("Google Calendar").setHeading();
    new Setting(containerEl)
      .setName("Show calendar events")
      .setDesc(
        "Read events through the Google Apps Script bridge that Dragonglass deploys " +
          "(integrations/google-calendar in the Dragonglass repository; it needs the version with the list operation). " +
          "Each import fetches its days and two weeks ahead.",
      )
      .addToggle((t) =>
        t.setValue(settings.calendarEnabled).onChange(async (value) => {
          settings.calendarEnabled = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Bridge URL")
      .setDesc("The web-app URL ending in /exec, the same as in Dragonglass's settings.")
      .addText((text) =>
        text
          .setPlaceholder("https://script.google.com/macros/s/…/exec")
          .setValue(settings.calendarEndpointUrl)
          .onChange(async (value) => {
            settings.calendarEndpointUrl = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Shared secret")
      .setDesc(
        "The bridge's secret in Obsidian's secret storage. Dragonglass keeps it as dragonglass-calendar-secret, " +
          "so on a device where Dragonglass is set up nothing needs copying.",
      )
      .addComponent((el) =>
        new SecretComponent(this.app, el).setValue(settings.calendarSecretName).onChange(async (value) => {
          settings.calendarSecretName = value ?? "";
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Calendars")
      .setDesc(
        "One calendar ID per line: primary for your main calendar, others from Google Calendar's " +
          "Settings and sharing → Integrate calendar.",
      )
      .addTextArea((text) => {
        text.inputEl.rows = 3;
        text.setValue(settings.calendarIds.join("\n")).onChange(async (value) => {
          settings.calendarIds = [...new Set(value.split("\n").map((l) => l.trim()).filter((l) => l !== ""))];
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("Calendar folder")
      .setDesc("Monthly JSON files (YYYY-MM.json) of the events go here.")
      .addText((text) =>
        text.setValue(settings.calendarFolder).onChange(async (value) => {
          settings.calendarFolder = value.trim().replace(/\/+$/, "") || DEFAULT_SETTINGS.calendarFolder;
          await this.plugin.saveSettings();
        }),
      )
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          try {
            const result = await this.plugin.calendar.test(localDay());
            const problems = result.problems.map((p) => `\n${p}`).join("");
            new Notice(
              `Calendar bridge works: ${result.events} event(s) today in ${result.calendars} calendar(s).${problems}`,
              problems ? 15_000 : 6_000,
            );
          } catch (e) {
            new Notice(`Calendar test failed: ${(e as Error).message}`, 10_000);
          }
        }),
      );

    new Setting(containerEl).setName("Mac screen time").setHeading();
    new Setting(containerEl)
      .setName("Track this Mac's screen time")
      .setDesc(
        "Reads when the display was on from macOS's power log (pmset), at most hourly, " +
          "and keeps it in the screen log below. macOS only keeps about a week, so the history starts now.",
      )
      .addToggle((t) =>
        t.setValue(settings.trackScreen).onChange(async (value) => {
          settings.trackScreen = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl).setName("Screen log").addText((text) =>
      text.setValue(settings.screenLog).onChange(async (value) => {
        settings.screenLog = value.trim() || DEFAULT_SETTINGS.screenLog;
        await this.plugin.saveSettings();
      }),
    );

    new Setting(containerEl).setName("Sleep report").setHeading();
    new Setting(containerEl)
      .setName("Report note")
      .setDesc("Overwritten each time the report is created.")
      .addText((text) =>
        text.setValue(settings.reportFile).onChange(async (value) => {
          settings.reportFile = value.trim() || DEFAULT_SETTINGS.reportFile;
          await this.plugin.saveSettings();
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
          await this.plugin.saveSettings();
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
          await this.plugin.saveSettings();
        }),
      );
    numberSetting(containerEl, "Minimum days", "Tags with fewer tagged days get a warning.", settings.minNights, async (n) => {
      settings.minNights = n;
      await this.plugin.saveSettings();
    });

    new Setting(containerEl).setName("Day report").setHeading();
    const pathSetting = (name: string, desc: string, key: "dayReportFile" | "sittingsFile" | "usageFolder") =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((text) =>
          text.setValue(settings[key]).onChange(async (value) => {
            settings[key] = value.trim().replace(/\/+$/, "");
            await this.plugin.saveSettings();
          }),
        );
    pathSetting("Day report note", "Overwritten each time the day report is created.", "dayReportFile");
    pathSetting("Sittings file", "Written by Dragonglass. Empty leaves Sittings out.", "sittingsFile");
    pathSetting("Usage log folder", "Where Dragonglass notes which views are used. Empty leaves the views out.", "usageFolder");

    new Setting(containerEl).setName("Daily notes").setHeading();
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
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("Daily note folder")
      .setDesc("Leave empty to use the core Daily notes settings.")
      .addText((text) =>
        text.setValue(settings.dailyNoteFolder).onChange(async (value) => {
          settings.dailyNoteFolder = value.trim();
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Daily note format")
      .setDesc("Moment.js format, e.g. YYYY-MM-DD. Leave empty to use the core Daily notes settings.")
      .addText((text) =>
        text.setValue(settings.dailyNoteFormat).onChange(async (value) => {
          settings.dailyNoteFormat = value.trim();
          await this.plugin.saveSettings();
        }),
      );

    containerEl.createEl("p", { cls: "setting-item-description", text: `Build ${__ATLAS_BUILD__}.` });
  }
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
