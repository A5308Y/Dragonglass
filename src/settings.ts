import { App, Notice, Platform, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import { parseCleanupEvery, parseCleanupSpots } from "./domain/cleanup";
import { languageCode } from "./domain/transcription";
import { confirmDialog } from "./ui/confirm";
import { miteAccount } from "./domain/mite";
import {
  dailyTargetMinutes,
  formatHours,
  HOLIDAY_REGION_NAMES,
  HOLIDAY_REGIONS,
  parseDaysOff,
  parseHours,
  type HolidayRegion,
} from "./domain/work-balance";
import { codeRepositoryLabel, type CodeRepository } from "./domain/delegation";
import { DEFAULT_NEXT_MOVE, parseCalendarIds, parsePoorNight } from "./domain/next-move";
import { DEFAULT_USAGE_LOG } from "./domain/usage-log";
import { START_VIEW_KEY, startView, startViewOn } from "./domain/view-links";
import { projectBreadcrumbs } from "./domain/project-hierarchy";
import type { MiteChoice } from "./sitting/mite-sync";
import { displayDateTime, localDate } from "./utils/date";
import { parseClockTimes } from "./domain/clock-times";
import { parseFeedCheckTimes } from "./domain/attention";
import { THEMES, themeFrom } from "./ui/themes";
import { BUILD_TIME } from "./build-info";
import { CodexLoginModal } from "./ui/codex-login";
import { ACTION_STATUSES, type ActionStatus } from "./domain/types";
import type DragonglassGtdPlugin from "./main";
import { addImagePathSetting } from "./ui/image-input";
import { describeImport, describeMailboxState, mailboxState, normalizeMailPort } from "./domain/mail";
import { ATTACHMENT_LIMIT_MB, MAX_ATTACHMENTS_PER_MESSAGE } from "./domain/mail-attachments";
import { repositoryName } from "../agent/handoff/repository.mjs";
import { agentLabel, DEFAULT_HANDOFF, HANDOFF_NEW_TOKEN } from "./domain/handoff";
import { DEFAULT_GITHUB, describeGithubSync, GITHUB_NEW_TOKEN } from "./domain/github";
import { DEFAULT_STEAM, MOOD_HOURS, parseLeftOut, steamProfile } from "./domain/steam";
import { DEFAULT_SETTINGS as DEFAULT_LIFE_ATLAS } from "../life-atlas/src/domain/settings";
import { SETTINGS_SECTIONS } from "../life-atlas/src/settings";
import type { LifeAtlasPart } from "./life-atlas-part";
import { DEFAULT_LINEAR, describeLinearSync } from "./domain/linear";
import { createUlid as createAccountId } from "./utils/ulid";
import { isPathInDirectory, normalizeVaultPath } from "./utils/path";

export class GtdSettingTab extends PluginSettingTab {
  private unsubscribeCalendarStatus: (() => void) | undefined;
  private unsubscribeFeedStatus: (() => void) | undefined;
  private unsubscribeMailStatus: (() => void) | undefined;
  private unsubscribeLinearStatus: (() => void) | undefined;
  private unsubscribeGithubStatus: (() => void) | undefined;
  private unsubscribeSteamStatus: (() => void) | undefined;
  private feedsExpanded = false;
  private sittingExpanded = false;
  /** mite's projects and services, loaded on request while the settings are open. */
  private miteChoices: { projects: MiteChoice[]; services: MiteChoice[] } | null = null;
  /** The coding agent's repositories, loaded on request while the settings are open. */
  private codeRepositoryList: CodeRepository[] | null = null;
  private agentExpanded = false;
  private mailExpanded = false;
  private linearExpanded = false;
  private githubExpanded = false;
  private handoffExpanded = false;
  private steamExpanded = false;
  private calendarExpanded = false;
  private checklistsExpanded = false;
  private partnerExpanded = false;
  private transcriptionExpanded = false;
  private chatExpanded = false;
  private nextMoveExpanded = false;
  /** The names of Life Atlas's unfolded sections. */
  private readonly lifeAtlasExpanded = new Set<string>();

  constructor(app: App, private readonly plugin: DragonglassGtdPlugin) {
    super(app, plugin);
  }

  display(): void {
    // Rebuilding the tab briefly makes it shorter than the viewport, which clamps
    // scrollTop to zero. Several settings redraw to reveal their dependent controls.
    const scrollTop = this.containerEl.scrollTop;
    this.unsubscribeCalendarStatus?.();
    this.unsubscribeCalendarStatus = undefined;
    this.unsubscribeFeedStatus?.();
    this.unsubscribeFeedStatus = undefined;
    this.unsubscribeMailStatus?.();
    this.unsubscribeMailStatus = undefined;
    this.unsubscribeLinearStatus?.();
    this.unsubscribeLinearStatus = undefined;
    this.unsubscribeGithubStatus?.();
    this.unsubscribeGithubStatus = undefined;
    this.unsubscribeSteamStatus?.();
    this.unsubscribeSteamStatus = undefined;
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("dg-settings");
    containerEl.createEl("h2", { text: "Dragonglass GTD" });
    if (BUILD_TIME) {
      containerEl.createEl("p", {
        text: `Version ${this.plugin.manifest.version}, build ${displayDateTime(new Date(BUILD_TIME))}. Devices that sync the plugin through the vault can run `
          + "different builds for a while: if two devices disagree, compare this first.",
      });
    }
    new Setting(containerEl)
      .setName("Theme (this device)")
      .setDesc("Plain uses Obsidian’s appearance. Horizon adds a lake and Shelter adds a rainy forest cabin. Both include navigation, a timeline and optional audio, and cover Life Atlas too. Use the palette icon in any Dragonglass tab to switch instantly.")
      .addDropdown(dropdown => dropdown
        .addOptions(THEMES)
        .setValue(this.plugin.themes.current)
        .onChange(value => this.plugin.themes.select(themeFrom(value))));

    new Setting(containerEl)
      .setName("Open on start (this device)")
      .setDesc("What Dragonglass opens when Obsidian starts here; a running Sitting opens instead. A phone opens Today unless you choose otherwise. Each device keeps its "
        + "own choice. Links open these from outside Obsidian too, e.g. obsidian://dragonglass?view=next from a Shortcut.")
      .addDropdown((dropdown) => dropdown
        .addOptions({ "": "Nothing", today: "Today", next: "What to do next?", board: "Action Board", inbox: "Inbox" })
        .setValue(startViewOn(this.app.loadLocalStorage(START_VIEW_KEY), Platform.isPhone) ?? "")
        .onChange((value) => this.app.saveLocalStorage(START_VIEW_KEY, startView(value) ?? "")));

    containerEl.createEl("p", { text: "Directories are creation destinations. Existing GTD files are discovered by their type property anywhere in the vault." });

    new Setting(containerEl)
      .setName("Inbox directory")
      .setDesc("Vault-relative destination for new Inbox Item files.")
      .addText((text) => text.setValue(this.plugin.settings.inboxDirectory).onChange(async (value) => {
        this.plugin.settings.inboxDirectory = normalizeVaultPath(value) || "GTD/Inbox";
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Actions directory")
      .setDesc("Vault-relative destination for new Action files.")
      .addText((text) => text.setValue(this.plugin.settings.actionsDirectory).onChange(async (value) => {
        this.plugin.settings.actionsDirectory = normalizeVaultPath(value) || "GTD/Actions";
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Reference directory")
      .setDesc("Vault-relative destination when an Inbox Item is filed as reference.")
      .addText((text) => text.setValue(this.plugin.settings.referenceDirectory).onChange(async (value) => {
        this.plugin.settings.referenceDirectory = normalizeVaultPath(value) || "General Reference";
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Projects directory")
      .setDesc("Vault-relative destination for new Project files.")
      .addText((text) => text.setValue(this.plugin.settings.projectsDirectory).onChange(async (value) => {
        this.plugin.settings.projectsDirectory = normalizeVaultPath(value) || "GTD/Projects";
        await this.plugin.saveSettings();
      }));

    addImagePathSetting(
      containerEl,
      this.app,
      this.plugin.settings.defaultProjectImage,
      (value) => {
        this.plugin.settings.defaultProjectImage = normalizeVaultPath(value);
        void this.plugin.saveSettings();
      },
      undefined,
      { name: "Default project image", description: "Used on Project cards and details when a Project has no Main image." },
    );

    new Setting(containerEl)
      .setName("Image style")
      .setDesc("How images from “Create image” should look, in your own words. Empty gives a warm, calm illustration "
        + "without people. To have a person in them, describe one here. The text is sent to OpenAI with every image you create.")
      .addTextArea((text) => {
        text.inputEl.rows = 4;
        text.setPlaceholder("Watercolour in muted greens and blues").setValue(this.plugin.settings.projectImageStyle).onChange(async (value) => {
          this.plugin.settings.projectImageStyle = value;
          await this.plugin.saveSettings(false);
        });
      });

    new Setting(containerEl)
      .setName("Default Action status")
      .addDropdown((dropdown) => {
        for (const status of ACTION_STATUSES) dropdown.addOption(status, status.charAt(0).toUpperCase() + status.slice(1));
        dropdown.setValue(this.plugin.settings.defaultActionStatus).onChange(async (value) => {
          this.plugin.settings.defaultActionStatus = value as ActionStatus;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Show Done column")
      .setDesc("Show Done on the unsaved default board. Saved views keep their own column choices.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.showDoneColumn).onChange(async (value) => {
        this.plugin.settings.showDoneColumn = value;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Sound when something is done")
      .setDesc("A soft chime when an Action is ticked off on the Action Board, a little brighter for the last open Action of a Project, and a longer one when a Project is completed. Horizon and Shelter use their own musical phrase or confirmation sound when enabled.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.doneSound).onChange(async (value) => {
        this.plugin.settings.doneSound = value;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Brainstorm inspiration folder")
      .setDesc("Vault-relative folder of images. A brainstorm shows one of them and moves to the next every three minutes. Empty or missing shows none.")
      .addText((text) => text.setValue(this.plugin.settings.brainstorm.imagesDirectory).onChange(async (value) => {
        this.plugin.settings.brainstorm.imagesDirectory = normalizeVaultPath(value) || "Dragonglass/Brainstorm Inspiration";
        await this.plugin.saveSettings();
      }));

    this.displayProcessingPartner(containerEl);
    this.displayTranscription(containerEl);
    this.displayChat(containerEl);
    this.displayNextMove(containerEl);
    this.displaySitting(containerEl);
    this.displayChecklists(containerEl);
    this.displayFeeds(containerEl);
    this.displayMail(containerEl);
    this.displayLinear(containerEl);
    this.displayGithub(containerEl);
    this.displaySteam(containerEl);
    this.displayAgent(containerEl);
    this.displayHandoff(containerEl);
    this.displayCalendar(containerEl);
    this.displayLifeAtlas(containerEl);
    new Setting(containerEl).setName("Usage and timings").setHeading();
    const usageLog = this.plugin.settings.usageLog;
    new Setting(containerEl)
      .setName("Usage log")
      .setDesc("Notes which Dragonglass view is open and for how long, and what is changed from it, so Statistics and the "
        + "day report can show which views you use. It holds ids and times, no titles or text, and stays in the vault: one file "
        + "per device and month.")
      .addToggle((toggle) => toggle.setValue(usageLog.enabled).onChange(async (value) => {
        usageLog.enabled = value;
        await this.plugin.saveSettings(false);
      }));
    new Setting(containerEl)
      .setName("Usage log folder")
      .addText((text) => text.setPlaceholder(DEFAULT_USAGE_LOG.directory).setValue(usageLog.directory).onChange(async (value) => {
        usageLog.directory = normalizeVaultPath(value) || DEFAULT_USAGE_LOG.directory;
        await this.plugin.saveSettings(false);
      }));
    new Setting(containerEl)
      .setName("Log timings")
      .setDesc("For finding what makes clicks slow: writes to the developer console (View → Toggle Developer Tools → Console) "
        + "how long each click's command takes, how long the index needs after a change, how long each view takes in the "
        + "new data, and when the views have drawn it. Lines start with [Dragonglass].")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.logTimings).onChange(async (value) => {
        this.plugin.settings.logTimings = value;
        await this.plugin.saveSettings(false);
      }));
    containerEl.scrollTop = scrollTop;
  }

  private displayCalendar(containerEl: HTMLElement): void {
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.calendarExpanded;
    sectionSummary(section, "Google Calendar", () => onOff(this.plugin.settings.googleCalendar.enabled, Boolean(this.plugin.settings.googleCalendar.endpointUrl && this.plugin.calendarSecret.get())));
    section.addEventListener("toggle", () => {
      this.calendarExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "One-way sync for Calendar Actions through a user-owned Apps Script bridge. The endpoint is stored in this plugin's data file; the shared secret in each device's secret storage.",
    });

    new Setting(sectionEl)
      .setName("Enable Google Calendar sync")
      .setDesc("Automatically reconcile Calendar Actions after changes and every five minutes.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.googleCalendar.enabled).onChange(async (value) => {
        this.plugin.settings.googleCalendar.enabled = value;
        await this.plugin.saveSettings(false);
        this.display();
      }));

    new Setting(sectionEl)
      .setName("Apps Script URL")
      .setDesc("HTTPS web-app deployment URL ending in /exec.")
      .addText((text) => text
        .setPlaceholder("https://script.google.com/macros/s/…/exec")
        .setValue(this.plugin.settings.googleCalendar.endpointUrl)
        .onChange(async (value) => {
          this.plugin.settings.googleCalendar.endpointUrl = value.trim();
          await this.plugin.saveSettings(false);
        }));

    const calendarSecret = this.plugin.calendarSecret;
    let secretInput: HTMLInputElement;
    new Setting(sectionEl)
      .setName("Shared secret")
      .setDesc("Must match the SHARED_SECRET Script Property. Use Show or Copy to transfer it to Apps Script. "
        + "It stays in this device's secret storage and doesn't sync; enter it on each device that syncs the calendar."
        + (calendarSecret.get() ? "" : " ⚠ Not set on this device."))
      .addText((text) => {
        secretInput = text.inputEl;
        text.inputEl.type = "password";
        text.setValue(calendarSecret.get()).onChange((value) => {
          calendarSecret.set(value);
        });
      })
      .addButton((button) => button.setButtonText("Show").onClick(() => {
        const visible = secretInput.type === "text";
        secretInput.type = visible ? "password" : "text";
        button.setButtonText(visible ? "Show" : "Hide");
      }))
      .addButton((button) => button.setButtonText("Copy").onClick(async () => {
        const secret = calendarSecret.get();
        if (!secret) {
          new Notice("Generate or enter a shared secret first.");
          return;
        }
        try {
          await navigator.clipboard.writeText(secret);
          new Notice("Shared secret copied.");
        } catch {
          secretInput.type = "text";
          secretInput.focus();
          secretInput.select();
          new Notice("Could not copy automatically. The shared secret is selected for copying.");
        }
      }))
      .addButton((button) => button.setButtonText("Generate").onClick(async () => {
        if (calendarSecret.get() && !await confirmDialog(this.app, {
          title: "Replace the shared secret?",
          message: "The current secret stops working. You will also need to update the SHARED_SECRET Script Property, "
            + "and enter the new secret on your other devices.",
          confirmText: "Replace secret",
          warning: true,
        })) return;
        const secret = randomSecret();
        calendarSecret.set(secret);
        secretInput.value = secret;
        secretInput.type = "text";
        secretInput.focus();
        secretInput.select();
        new Notice("Shared secret generated and selected. Copy it to the SHARED_SECRET Script Property.");
      }));

    // The copy from before the secret moved to secret storage, until every device has taken it.
    if (calendarSecret.hasLegacyCopy()) {
      new Setting(sectionEl)
        .setName("Old shared secret copy")
        .setDesc("⚠ The settings file, which syncs with the vault, still holds the shared secret as plain text. This device "
          + "has copied it into its secret storage. Once every device that syncs the calendar has started Dragonglass "
          + "since this update, remove it.")
        .addButton((button) => button.setButtonText("Remove from settings file").setWarning().onClick(async () => {
          if (!await confirmDialog(this.app, {
            title: "Remove the old shared secret copy?",
            message: "A device that hasn't started Dragonglass since this update will then need the secret entered again.",
            confirmText: "Remove",
            warning: true,
          })) return;
          this.plugin.settings.googleCalendar.sharedSecret = "";
          await this.plugin.saveSettings(false);
          this.display();
        }));
    }

    new Setting(sectionEl)
      .setName("Default Calendar Action duration")
      .setDesc("Minutes suggested when an Action first gets a time of day on the calendar.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.step = "1";
        text.setValue(String(this.plugin.settings.googleCalendar.defaultDurationMinutes)).onChange(async (value) => {
          const duration = Number(value);
          if (!Number.isInteger(duration) || duration <= 0) return;
          this.plugin.settings.googleCalendar.defaultDurationMinutes = duration;
          await this.plugin.saveSettings(false);
        });
      });

    const nextMove = this.plugin.settings.nextMove;
    calendarIdsSetting(sectionEl, nextMove.calendarIds, async (ids) => {
      nextMove.calendarIds = ids;
      await this.plugin.saveSettings(false);
    })
      .setName("Calendars")
      .setDesc("Google calendars whose next event ends the time you have in What to do next?, one calendar ID per line: "
        + "primary is your main one, others are under Google Calendar's Settings and sharing → Integrate calendar. They are "
        + "only read while the sync above is on. Empty reads none; Calendar Actions always count. ChatGPT is only told when "
        + "the next event starts.");
    this.displayTimelineCalendar(sectionEl);

    const connectionSetting = new Setting(sectionEl)
      .setName("Connection and sync")
      .addButton((button) => button.setButtonText("Test").onClick(async () => {
        button.setDisabled(true);
        try {
          const result = await this.plugin.testGoogleCalendar();
          new Notice(`Connected to ${result.calendar ?? "Google Calendar"}.`);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Could not connect to Google Calendar.");
        } finally {
          button.setDisabled(false);
          this.display();
        }
      }))
      .addButton((button) => button.setButtonText("Sync now").setCta().onClick(async () => {
        button.setDisabled(true);
        try {
          const result = await this.plugin.syncGoogleCalendar();
          new Notice(`Calendar synced: ${result.created} created, ${result.updated} updated, ${result.deleted} deleted.`);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Could not sync Google Calendar.");
        } finally {
          button.setDisabled(false);
          this.display();
        }
      }));
    const refreshStatus = () => connectionSetting.setDesc(calendarStatusText(this.plugin.getGoogleCalendarStatus()));
    refreshStatus();
    this.unsubscribeCalendarStatus = this.plugin.subscribeGoogleCalendarStatus(refreshStatus);
  }

  /** The calendar events in Life Atlas's timeline, which come through the same bridge. */
  private displayTimelineCalendar(sectionEl: HTMLElement): void {
    const { atlas, settings, save } = this.plugin.lifeAtlas;
    if (!atlas) return;
    new Setting(sectionEl)
      .setName("Events in the timeline")
      .setDesc("Shows calendar events in Life Atlas's personal timeline, also while the sync above is off. Each Oura import "
        + "fetches its days and two weeks ahead, and keeps them in the vault.")
      .addButton((button) => button.setButtonText("Test").onClick(async () => {
        button.setDisabled(true);
        try {
          const { events, calendars, problems } = await atlas.calendar.test(localDate());
          new Notice([`${events} event(s) today in ${calendars} calendar(s).`, ...problems].join("\n"), problems.length ? 15_000 : 6_000);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Could not read the calendar.", 10_000);
        } finally {
          button.setDisabled(false);
        }
      }))
      .addToggle((toggle) => toggle.setValue(settings.calendarEnabled).onChange(async (value) => {
        settings.calendarEnabled = value;
        await save();
        this.display();
      }));
    if (!settings.calendarEnabled) return;
    calendarIdsSetting(sectionEl, settings.calendarIds, async (ids) => {
      settings.calendarIds = ids;
      await save();
    })
      .setName("Other calendars in the timeline")
      .setDesc("Only if the timeline should show other calendars than the ones above. Empty shows the same.");
    new Setting(sectionEl)
      .setName("Calendar folder")
      .setDesc("Vault folder for the timeline's events, one file a month.")
      .addText((text) => text.setValue(settings.calendarFolder).onChange(async (value) => {
        settings.calendarFolder = normalizeVaultPath(value) || DEFAULT_LIFE_ATLAS.calendarFolder;
        await save();
      }));
  }

  /** Life Atlas: whether it runs and which plugin runs it, then its sections. */
  private displayLifeAtlas(containerEl: HTMLElement): void {
    const part = this.plugin.lifeAtlas;
    new Setting(containerEl).setName("Life Atlas").setHeading();
    new Setting(containerEl)
      .setName("Use Life Atlas")
      .setDesc(lifeAtlasStatus(part))
      .addToggle((toggle) => toggle.setValue(part.settings.enabled).onChange(async (value) => {
        toggle.setDisabled(true);
        await part.setEnabled(value);
        this.display();
      }));
    const { atlas, settings, save } = part;
    if (!atlas) return;
    for (const { name, draw } of SETTINGS_SECTIONS) {
      const section = containerEl.createEl("details", { cls: "dg-settings-section" });
      section.open = this.lifeAtlasExpanded.has(name);
      if (name === "Oura") sectionSummary(section, name, () => atlas.auth.isConnected() ? "Connected" : "Not connected");
      else section.createEl("summary", { text: name, cls: "dg-settings-section-summary" });
      section.addEventListener("toggle", () => {
        if (section.open) this.lifeAtlasExpanded.add(name);
        else this.lifeAtlasExpanded.delete(name);
      });
      const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
      draw(sectionEl, { app: this.app, atlas, settings, save, redraw: () => this.display() });
      if (name === "Daily notes") this.displayDailyNotePlace(sectionEl);
    }
  }

  /** Where the daily notes are: Life Atlas writes the health values there, and "What to do next?" reads them. */
  private displayDailyNotePlace(sectionEl: HTMLElement): void {
    const settings = this.plugin.settings.nextMove;
    new Setting(sectionEl)
      .setName("Daily notes folder")
      .setDesc("Empty uses the core Daily notes plugin's folder.")
      .addText((text) => text.setValue(settings.dailyNoteFolder).onChange(async (value) => {
        settings.dailyNoteFolder = normalizeVaultPath(value);
        await this.plugin.saveSettings(false);
      }));
    new Setting(sectionEl)
      .setName("Daily note name")
      .setDesc("The daily note's file name as a date format, e.g. YYYY-MM-DD. Empty uses the core Daily notes plugin's.")
      .addText((text) => text.setPlaceholder("YYYY-MM-DD").setValue(settings.dailyNoteFormat).onChange(async (value) => {
        settings.dailyNoteFormat = value.trim();
        await this.plugin.saveSettings(false);
      }));
  }

  /**
   * Feed subscriptions.
   *
   * Subscribing is frequent and lives in the Feeds view; unsubscribing is not, and
   * lives here, where deleting a feed's triage state is a deliberate act.
   */
  private displaySitting(containerEl: HTMLElement): void {
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.sittingExpanded;
    section.createEl("summary", { text: "Sitting", cls: "dg-settings-section-summary" });
    section.addEventListener("toggle", () => {
      this.sittingExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Timed stretches of focus on one Project, checklist or the Actions in focus, each with an intention and a short reflection. "
        + "Finished Sittings are kept in a log that a time-tracking integration can later sync from.",
    });

    new Setting(sectionEl)
      .setName("Sitting length")
      .setDesc("Minutes a new Sitting starts with. It can be changed before each one.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.max = "180";
        text.setValue(String(this.plugin.settings.sitting.focusMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) return;
          this.plugin.settings.sitting.focusMinutes = minutes;
          await this.plugin.saveSettings();
        });
      });

    const sitting = this.plugin.settings.sitting;
    const soundChanged = async () => {
      await this.plugin.saveSettings(false);
      this.plugin.sittingSoundChanged();
    };
    new Setting(sectionEl)
      .setName("Sound while focusing")
      .setDesc("Plays while a Sitting runs, not while it is paused. The timer has the same choice.")
      .addDropdown((dropdown) => dropdown
        .addOption("off", "Off")
        .addOption("ticking", "Ticking clock")
        .addOption("folder", "Sound folder")
        .setValue(sitting.sound)
        .onChange(async (value) => {
          sitting.sound = value === "ticking" || value === "folder" ? value : "off";
          await soundChanged();
        }));

    new Setting(sectionEl)
      .setName("Sound folder")
      .setDesc("Vault folder of audio files (mp3, m4a, wav, ogg, flac). They play one after another, each next one chosen at random.")
      .addText((text) => text.setValue(sitting.soundFolder).onChange(async (value) => {
        sitting.soundFolder = normalizeVaultPath(value) || "Dragonglass/Focus Sounds";
        await soundChanged();
      }));

    new Setting(sectionEl)
      .setName("Sound volume")
      .addSlider((slider) => slider
        .setLimits(5, 100, 5)
        .setValue(sitting.soundVolume)
        .onChange(async (value) => {
          sitting.soundVolume = value;
          await soundChanged();
        }));

    new Setting(sectionEl)
      .setName("Log to Project Diary")
      .setDesc("Also add one line per finished Sitting to the Project's Diary: length, intention, outcome and reflection.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.sitting.logToDiary).onChange(async (value) => {
        this.plugin.settings.sitting.logToDiary = value;
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Sitting log")
      .setDesc("Vault-relative JSON file holding the running Sitting and every finished one. It syncs with the vault. Changes apply after reloading the plugin.")
      .addText((text) => text.setValue(this.plugin.settings.sitting.storePath).onChange(async (value) => {
        const path = normalizeVaultPath(value) || "GTD/sittings.json";
        if (isPathInDirectory(path, this.plugin.settings.inboxDirectory)) {
          new Notice("The Sitting log cannot live inside the Inbox directory, where every file becomes an Inbox Item.");
          return;
        }
        this.plugin.settings.sitting.storePath = path;
        await this.plugin.saveSettings(false);
      }));

    this.displayMite(sectionEl);
  }

  /**
   * The Inbox's processing partner. An OpenAI key lives in Obsidian's secret storage on
   * each device; the settings, which sync with the vault, hold only the secret's name.
   */
  private displayProcessingPartner(containerEl: HTMLElement): void {
    const partner = this.plugin.settings.processingPartner;
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.partnerExpanded;
    sectionSummary(section, "Processing partner", () => this.partnerState());
    section.addEventListener("toggle", () => {
      this.partnerExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "While processing the Inbox, ask a model about one Item: what it could become, and whether your Action is "
        + "small and real progress. It sees only the processing page: the Item, the form, and your Projects' and contexts' "
        + "names. It is off for every new Item until you ask.",
    });

    new Setting(sectionEl)
      .setName("Model")
      .setDesc(partner.provider === "local"
        ? "The local model server set under Agent delegation, on this Mac only. Nothing leaves the Mac; not available on a phone."
        : partner.provider === "codex"
          ? "Codex on your ChatGPT plan, with the sign-in and model set under Agent delegation. Each question starts the Codex "
            + "container, which takes a while, and counts against the plan's limits; it is refused while a Codex run works. "
            + "The Item and the names above go to OpenAI. On this Mac only, with Docker."
            + (this.plugin.settings.agent.codexModel.trim() ? "" : " With no Codex model set, Codex picks its default.")
          : "OpenAI's API. The Item and the names above are sent to OpenAI and billed to your key.")
      .addDropdown((dropdown) => dropdown
        .addOption("local", "Local model")
        .addOption("codex", "ChatGPT (Codex)")
        .addOption("openai", "OpenAI API")
        .setValue(partner.provider)
        .onChange(async (value) => {
          partner.provider = value === "openai" || value === "codex" ? value : "local";
          await this.plugin.saveSettings();
          this.display();
        }));
    if (partner.provider !== "openai") return;

    const codexModel = this.plugin.settings.agent.codexModel.trim();
    new Setting(sectionEl)
      .setName("OpenAI model")
      .setDesc("The model id, as OpenAI's model list writes it. "
        + (partner.openaiModel
          ? ""
          : codexModel
            ? `Empty uses the Codex runs' model, ${codexModel}.`
            : "Empty uses the Codex runs' model, which isn't set either. ⚠ The partner is off until one is."))
      .addText((text) => text.setPlaceholder(codexModel).setValue(partner.openaiModel).onChange(async (value) => {
        partner.openaiModel = value.trim();
        await this.plugin.saveSettings();
      }));

    const key = partner.openaiKeySecret ? this.app.secretStorage.getSecret(partner.openaiKeySecret) : "";
    new Setting(sectionEl)
      .setName("OpenAI API key")
      .setDesc("Pick or create a secret holding the key. Secrets stay on this device; on each other device, create one with the same name."
        + (key ? "" : " ⚠ Not set on this device."))
      .addComponent((el) => new SecretComponent(this.app, el).setValue(partner.openaiKeySecret).onChange(async (value) => {
        partner.openaiKeySecret = value ?? "";
        await this.plugin.saveSettings();
      }));
  }

  private partnerState(): string {
    const { processingPartner: partner, agent } = this.plugin.settings;
    if (partner.provider === "codex") return "ChatGPT (Codex)";
    if (partner.provider === "local") return "Local model";
    const ready = (partner.openaiModel || agent.codexModel.trim()) && partner.openaiKeySecret && this.app.secretStorage.getSecret(partner.openaiKeySecret);
    return ready ? "OpenAI API" : "Not set up";
  }

  /** Transcribing voice memos in the Inbox processor, with whisper.cpp on this Mac. */
  private displayTranscription(containerEl: HTMLElement): void {
    const settings = this.plugin.settings.transcription;
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.transcriptionExpanded;
    sectionSummary(section, "Transcribing voice memos", () => settings.modelPath ? "On" : "Not set up");
    section.addEventListener("toggle", () => {
      this.transcriptionExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "While processing, a recording in the Inbox gets a Transcribe button. whisper.cpp turns it into text on this Mac; "
        + "the text is only shown there, never saved, and is gone when the Inbox closes. Needs the desktop app, "
        + "“brew install whisper-cpp ffmpeg” and a model file from huggingface.co/ggerganov/whisper.cpp "
        + "(e.g. ggml-large-v3-turbo.bin).",
    });

    new Setting(sectionEl)
      .setName("Model file")
      .setDesc("The full path of the ggml model file; ~/ is your home folder. Empty turns transcribing off.")
      .addText((text) => text.setPlaceholder("~/Models/ggml-large-v3-turbo.bin").setValue(settings.modelPath).onChange(async (value) => {
        settings.modelPath = value.trim();
        await this.plugin.saveSettings();
      }));

    new Setting(sectionEl)
      .setName("Language")
      .setDesc("A language code such as de or en, or auto to let whisper.cpp detect it per recording.")
      .addText((text) => text.setValue(settings.language).onChange(async (value) => {
        settings.language = languageCode(value);
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("whisper-cli")
      .setDesc("Empty looks where Homebrew installs it.")
      .addText((text) => text.setPlaceholder("/opt/homebrew/bin/whisper-cli").setValue(settings.whisperPath).onChange(async (value) => {
        settings.whisperPath = value.trim();
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("ffmpeg")
      .setDesc("Converts the recording to what whisper.cpp reads. Empty looks where Homebrew installs it.")
      .addText((text) => text.setPlaceholder("/opt/homebrew/bin/ffmpeg").setValue(settings.ffmpegPath).onChange(async (value) => {
        settings.ffmpegPath = value.trim();
        await this.plugin.saveSettings(false);
      }));
  }

  /** Chatting with the ChatGPT plan: this device's sign-in and the folder conversations go to. */
  private displayChat(containerEl: HTMLElement): void {
    const settings = this.plugin.settings.chat;
    const plan = this.plugin.chatPlan;
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.chatExpanded;
    sectionSummary(section, "Chat", () => plan.status().signedIn ? "Signed in" : "Not set up");
    section.addEventListener("toggle", () => {
      this.chatExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "The Chat view talks to ChatGPT on your ChatGPT plan, through “Sign in with ChatGPT”: replies count toward the plan's "
        + "usage (shared with Codex), not an API account. Each conversation is a note in the folder below and can be edited "
        + "like any note; what it holds is what the next question sends. The sign-in is kept on this device only, and signing "
        + "in needs the desktop app.",
    });

    const status = plan.status();
    const signIn = new Setting(sectionEl)
      .setName("ChatGPT plan")
      .setDesc(!status.available
        ? "Signing in needs the desktop app."
        : status.signedIn
          ? `Signed in on this device${status.account ? ` as ${status.account}` : ""}.`
          : "Not signed in on this device.");
    if (status.available && !status.signedIn) {
      signIn.addButton((button) => button.setButtonText("Sign in with ChatGPT").setCta().onClick(async () => {
        button.setDisabled(true).setButtonText("Waiting for the browser…");
        try {
          await plan.signIn();
          new Notice("Signed in with ChatGPT.");
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Signing in didn't work.");
        }
        this.display();
      }));
    } else if (status.signedIn) {
      signIn.addButton((button) => button.setButtonText("Sign out").onClick(async () => {
        button.setDisabled(true);
        await plan.signOut();
        this.display();
      }));
    }

    new Setting(sectionEl)
      .setName("Folder")
      .setDesc("Where new conversation notes are written. The Chat view lists the conversations in this folder.")
      .addText((text) => text.setPlaceholder("Chats").setValue(settings.directory).onChange(async (value) => {
        settings.directory = normalizeVaultPath(value) || "Chats";
        await this.plugin.saveSettings(false);
      }));
  }

  /** "What to do next?": where check-ins and lists live, when to ask for one, and what the ranking model is sent. */
  private displayNextMove(containerEl: HTMLElement): void {
    const settings = this.plugin.settings.nextMove;
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.nextMoveExpanded;
    section.createEl("summary", { text: "What to do next?", cls: "dg-settings-section-summary" });
    section.addEventListener("toggle", () => {
      this.nextMoveExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Suggestions for the next move: Actions, processing, a Sitting, checklists, a walk, food or a break, the reading list, and the lists "
        + "below, ordered by rules for the time and energy you have. A check-in (mood, feelings, energy, tiredness, "
        + "stress) is one click away. The time you have ends at the next thing on your calendar. When you're signed in with ChatGPT (Chat, above), it picks too, using the "
        + "ChatGPT plan's allowance: after a check-in by itself, otherwise when asked. ChatGPT's picks need "
        + "the desktop app; the rest works on the phone too.",
    });

    new Setting(sectionEl)
      .setName("Check-in file")
      .setDesc("Vault-relative JSON file holding every check-in and what was chosen. The timeline and the day report read it too.")
      .addText((text) => text.setPlaceholder(DEFAULT_NEXT_MOVE.checkInPath).setValue(settings.checkInPath).onChange(async (value) => {
        settings.checkInPath = normalizeVaultPath(value) || DEFAULT_NEXT_MOVE.checkInPath;
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Check-in reminders")
      .setDesc("Local times, comma-separated, at which Dragonglass asks how you are. It skips one if you checked in within the hour "
        + "before, and waits for a running Sitting to end. Empty never asks. It can only ask while Obsidian is open. On an iPhone, let a "
        + "Shortcuts automation open obsidian://dragonglass?view=check-in instead.")
      .addText((text) => text.setPlaceholder("None").setValue(settings.checkInReminders.join(", ")).onChange(async (value) => {
        settings.checkInReminders = parseClockTimes(value);
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Spots to clean")
      .setDesc("One per line, worded as Today shows it, each small enough for five minutes: a drawer rather than a room. Today offers one as its easy "
        + "suggestion, the one left alone for longest first. Empty never offers one.")
      .addTextArea((area) => {
        area.inputEl.rows = 8;
        area.setPlaceholder("Clean a drawer").setValue(settings.cleanupSpots.join("\n")).onChange(async (value) => {
          settings.cleanupSpots = parseCleanupSpots(value);
          await this.plugin.saveSettings(false);
        });
      });

    new Setting(sectionEl)
      .setName("Days between cleanups")
      .setDesc("How many days after a cleanup Today offers the next one. 1 is every day, 0 never.")
      .addText((text) => text.setPlaceholder(String(DEFAULT_NEXT_MOVE.cleanupEveryDays)).setValue(String(settings.cleanupEveryDays)).onChange(async (value) => {
        settings.cleanupEveryDays = parseCleanupEvery(value);
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Lists folder")
      .setDesc("Every note in this folder is a list to suggest from (Books, Podcasts, Games…): each open list line is one "
        + "suggestion, the first ones first. Properties set defaults: minutes, energy (low, normal, high) and when "
        + "(any, evening, weekend, break). Ticked lines count as done.")
      .addText((text) => text.setPlaceholder(DEFAULT_NEXT_MOVE.listsDirectory).setValue(settings.listsDirectory).onChange(async (value) => {
        settings.listsDirectory = normalizeVaultPath(value) || DEFAULT_NEXT_MOVE.listsDirectory;
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Model")
      .setDesc("The ChatGPT plan's model that ranks. Empty uses the Chat's model.")
      .addText((text) => text.setValue(settings.model).onChange(async (value) => {
        settings.model = value.trim();
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Send health values")
      .setDesc("Health values come from the properties Life Atlas writes into today's daily note, or into its own Today note without one: sleep, readiness, HRV, "
        + "steps, time outside, last meal and caffeine. They are always saved with the check-in in the vault. Switched on, "
        + "they are also sent to OpenAI with the check-in for the ranking (not stored there); switched off, only the "
        + "check-in and the suggestions are.")
      .addToggle((toggle) => toggle.setValue(settings.sendHealth).onChange(async (value) => {
        settings.sendHealth = value;
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Poor night")
      .setDesc("After a night with an Oura sleep score under this, the view and Today start with low energy and put heavy "
        + "Actions last, until you say how you are. 0 switches it off.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.setValue(String(settings.poorNightBelow)).onChange(async (value) => {
          settings.poorNightBelow = parsePoorNight(value);
          await this.plugin.saveSettings(false);
        });
      });
  }

  /** Checklist notes, and the one to work through every day. */
  private displayChecklists(containerEl: HTMLElement): void {
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.checklistsExpanded;
    section.createEl("summary", { text: "Checklists", cls: "dg-settings-section-summary" });
    section.addEventListener("toggle", () => {
      this.checklistsExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Every note in the checklists folder is a checklist: its task lines are the items, and everything between them "
        + "is shown as written. Working through one is a run, kept in a log of its own, so the note itself never changes.",
    });
    const settings = this.plugin.settings.checklists;
    const save = async () => {
      await this.plugin.saveSettings(false);
      this.plugin.checklists.settingsChanged();
    };

    new Setting(sectionEl)
      .setName("Checklists folder")
      .setDesc("Vault-relative folder whose notes, including those in its subfolders, are checklists.")
      .addText((text) => text.setValue(settings.directory).onChange(async (value) => {
        settings.directory = normalizeVaultPath(value) || "GTD/Checklists";
        await save();
      }));

    const notes = this.plugin.checklists.checklists();
    new Setting(sectionEl)
      .setName("Daily checklist")
      .setDesc("The Checklists icon shows a dot until a run of it is finished that day. "
        + (settings.daily && !notes.some((note) => note.path === settings.daily) ? "⚠ The chosen note is not in the checklists folder." : ""))
      .addDropdown((dropdown) => {
        dropdown.addOption("", "None");
        for (const note of notes) dropdown.addOption(note.path, note.title);
        if (settings.daily && !notes.some((note) => note.path === settings.daily)) dropdown.addOption(settings.daily, settings.daily);
        dropdown.setValue(settings.daily).onChange(async (value) => {
          settings.daily = value;
          await save();
          this.display();
        });
      });

    new Setting(sectionEl)
      .setName("Focus Reset checklist")
      .setDesc("For when your focus is scattered. The Sitting view offers it before a Sitting, and more plainly after one stopped early. "
        + (settings.focusReset && !notes.some((note) => note.path === settings.focusReset) ? "⚠ The chosen note is not in the checklists folder." : ""))
      .addDropdown((dropdown) => {
        dropdown.addOption("", "None");
        for (const note of notes) dropdown.addOption(note.path, note.title);
        if (settings.focusReset && !notes.some((note) => note.path === settings.focusReset)) dropdown.addOption(settings.focusReset, settings.focusReset);
        dropdown.setValue(settings.focusReset).onChange(async (value) => {
          settings.focusReset = value;
          await save();
          this.display();
        });
      });

    new Setting(sectionEl)
      .setName("Run log")
      .setDesc("Vault-relative JSON file holding every run. It syncs with the vault. Changes apply after reloading the plugin.")
      .addText((text) => text.setValue(settings.storePath).onChange(async (value) => {
        const path = normalizeVaultPath(value) || "GTD/checklists.json";
        if (isPathInDirectory(path, this.plugin.settings.inboxDirectory)) {
          new Notice("The run log cannot live inside the Inbox directory, where every file becomes an Inbox Item.");
          return;
        }
        settings.storePath = path;
        await this.plugin.saveSettings(false);
      }));
  }

  /**
   * Sending finished Sittings to mite. The API key lives in Obsidian's secret storage on
   * each device; the settings, which sync with the vault, hold only its name.
   */
  private displayMite(sectionEl: HTMLElement): void {
    const mite = this.plugin.settings.sitting.mite;
    const save = async () => this.plugin.saveSettings(false);
    sectionEl.createEl("h4", { text: "mite" });
    sectionEl.createEl("p", {
      text: "Sends each finished Sitting to mite as its own time entry: the focused minutes, plus the break for a completed "
        + "one. A Sitting stopped early counts only what was focused. Each is sent once, from whichever device is online. "
        + "Separately, the Sitting History can show your working time balance from mite.",
    });

    new Setting(sectionEl)
      .setName("Send Sittings to mite")
      .setDesc("Turning it on sends Sittings from today on; change the day below to send earlier ones.")
      .addToggle((toggle) => toggle.setValue(mite.enabled).onChange(async (value) => {
        if (value && !mite.enabled) mite.sendFrom = localDate();
        mite.enabled = value;
        await save();
        this.display();
      }));

    new Setting(sectionEl)
      .setName("Working time balance")
      .setDesc("Shows in the Sitting History how far ahead of or behind your working hours you are, from what you logged in mite "
        + "(every entry, not only Sittings). It only reads from mite.")
      .addToggle((toggle) => toggle.setValue(mite.balance.enabled).onChange(async (value) => {
        mite.balance.enabled = value;
        await save();
        this.plugin.mite.balanceSettingsChanged();
        this.display();
      }));
    if (!mite.enabled && !mite.balance.enabled) return;

    new Setting(sectionEl)
      .setName("Account")
      .setDesc("The name in your mite address: “acme” for acme.mite.de.")
      .addText((text) => text.setPlaceholder("acme").setValue(mite.account).onChange(async (value) => {
        mite.account = miteAccount(value);
        this.miteChoices = null;
        await save();
        this.plugin.mite.balanceSettingsChanged();
      }));

    new Setting(sectionEl)
      .setName("API key")
      .setDesc("Pick or create a secret holding the key from mite's account page (“Allow API access”). "
        + "Secrets stay on this device; on each other device, create one with the same name."
        + (mite.apiKeySecret && this.app.secretStorage.getSecret(mite.apiKeySecret) ? "" : " ⚠ Not set on this device."))
      .addComponent((el) => new SecretComponent(this.app, el).setValue(mite.apiKeySecret).onChange(async (value) => {
        mite.apiKeySecret = value ?? "";
        this.miteChoices = null;
        await save();
        this.plugin.mite.balanceSettingsChanged();
      }));

    if (mite.balance.enabled) this.displayWorkBalance(sectionEl);
    if (!mite.enabled) return;
    sectionEl.createEl("h5", { text: "Sending Sittings" });

    new Setting(sectionEl)
      .setName("Break after a Sitting")
      .setDesc("Minutes added to each completed Sitting. Stopped ones get none.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.max = "60";
        text.setValue(String(mite.breakMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 0 || minutes > 60) return;
          mite.breakMinutes = minutes;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Send Sittings from")
      .setDesc("Sittings that ended before this day are never sent.")
      .addText((text) => {
        text.inputEl.type = "date";
        text.setValue(mite.sendFrom).onChange(async (value) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
          mite.sendFrom = value;
          await save();
          this.display();
        });
      });

    const choices = this.miteChoices;
    if (!choices) {
      new Setting(sectionEl)
        .setName("Projects and services")
        .setDesc("Load them from mite to choose where each Project's Sittings go.")
        .addButton((button) => button.setButtonText("Load from mite").onClick(async () => {
          button.setDisabled(true).setButtonText("Loading…");
          try {
            const [projects, services] = await Promise.all([this.plugin.mite.projects(), this.plugin.mite.services()]);
            this.miteChoices = { projects, services };
            this.display();
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
            button.setDisabled(false).setButtonText("Load from mite");
          }
        }));
    } else {
      new Setting(sectionEl)
        .setName("Default service")
        .setDesc("The service (Leistung) an entry gets unless its Project names another.")
        .addDropdown((dropdown) => {
          dropdown.addOption("", "None");
          for (const service of choices.services) dropdown.addOption(String(service.id), service.name);
          dropdown.setValue(mite.defaultServiceId ? String(mite.defaultServiceId) : "").onChange(async (value) => {
            mite.defaultServiceId = value ? Number(value) : null;
            mite.defaultServiceLabel = choices.services.find((service) => String(service.id) === value)?.name ?? "";
            await save();
          });
        });
    }

    // Where each Project's Sittings go; sub-projects inherit it.
    const projects = this.plugin.projectList();
    const breadcrumbs = projectBreadcrumbs(projects);
    const nameOf = (projectId: string) => breadcrumbs.get(projectId) ?? projects.find((project) => project.id === projectId)?.title ?? "A deleted Project";
    const mapped = Object.entries(mite.projects).sort(([left], [right]) => nameOf(left).localeCompare(nameOf(right)));
    for (const [projectId, target] of mapped) {
      new Setting(sectionEl)
        .setName(nameOf(projectId))
        .setDesc(`→ ${target.label}. Its sub-projects too, unless they have their own.`)
        .addButton((button) => button.setButtonText("Remove").onClick(async () => {
          delete mite.projects[projectId];
          await save();
          this.display();
        }));
    }
    if (choices) {
      let projectId = "";
      let miteProject = "";
      let service = "";
      const open = projects
        .filter((project) => project.status !== "completed" && project.status !== "cancelled" && !mite.projects[project.id])
        .sort((left, right) => nameOf(left.id).localeCompare(nameOf(right.id)));
      new Setting(sectionEl)
        .setName("Add a Project")
        .addDropdown((dropdown) => {
          dropdown.addOption("", "Dragonglass Project…");
          for (const project of open) dropdown.addOption(project.id, nameOf(project.id));
          dropdown.onChange((value) => {
            projectId = value;
          });
        })
        .addDropdown((dropdown) => {
          dropdown.addOption("", "mite project…");
          for (const project of choices.projects) dropdown.addOption(String(project.id), project.name);
          dropdown.onChange((value) => {
            miteProject = value;
          });
        })
        .addDropdown((dropdown) => {
          dropdown.addOption("", "Default service");
          for (const entry of choices.services) dropdown.addOption(String(entry.id), entry.name);
          dropdown.onChange((value) => {
            service = value;
          });
        })
        .addButton((button) => button.setButtonText("Add").onClick(async () => {
          if (!projectId || !miteProject) return void new Notice("Choose a Project and a mite project.");
          const projectName = choices.projects.find((entry) => String(entry.id) === miteProject)?.name ?? miteProject;
          const serviceName = choices.services.find((entry) => String(entry.id) === service)?.name;
          mite.projects[projectId] = {
            projectId: Number(miteProject),
            serviceId: service ? Number(service) : null,
            label: serviceName ? `${projectName}, ${serviceName}` : projectName,
          };
          await save();
          this.display();
        }));
    }

    const pending = this.plugin.mite.pending();
    new Setting(sectionEl)
      .setName("Not sent yet")
      .setDesc(pending.unsent
        ? `${pending.unsent} finished Sitting${pending.unsent === 1 ? "" : "s"}`
          + (pending.unmapped ? `, ${pending.unmapped} of them for Projects without a mite project.` : ".")
        : "Every finished Sitting is in mite.")
      .addButton((button) => button.setButtonText("Send now").setDisabled(!pending.unsent).onClick(async () => {
        button.setDisabled(true).setButtonText("Sending…");
        await this.plugin.sendToMite(true);
        this.display();
      }));
  }

  /**
   * What the working time balance counts: the rules are in `src/domain/work-balance.ts`.
   * An open Sitting History shows a change at once.
   */
  private displayWorkBalance(sectionEl: HTMLElement): void {
    const balance = this.plugin.settings.sitting.mite.balance;
    const save = async () => {
      await this.plugin.saveSettings(false);
      this.plugin.mite.balanceSettingsChanged();
    };
    sectionEl.createEl("h5", { text: "Working time balance" });

    new Setting(sectionEl)
      .setName("Count from")
      .setDesc("The first day counted. Everything you logged in mite since then counts, against the hours owed since then.")
      .addText((text) => {
        text.inputEl.type = "date";
        text.setValue(balance.start).onChange(async (value) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
          balance.start = value;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Balance carried over")
      .setDesc("Hours ahead (or behind, with a minus) before that day, e.g. 12:30 or -3.5. Change both together to start a new year.")
      .addText((text) => text.setPlaceholder("0:00").setValue(balance.carriedMinutes ? formatHours(balance.carriedMinutes) : "").onChange(async (value) => {
        const minutes = value.trim() ? parseHours(value) : 0;
        if (minutes === null) return;
        balance.carriedMinutes = minutes;
        await save();
      }));

    const hours = new Setting(sectionEl).setName("Hours per week");
    const describeHours = () => {
      const daily = dailyTargetMinutes(balance);
      hours.setDesc(balance.workdays.length
        ? `Spread evenly over the workdays: ${formatHours(daily)} h a day.`
        : "Choose at least one workday below.");
    };
    describeHours();
    hours.addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = "0";
      text.inputEl.max = "100";
      text.inputEl.step = "0.5";
      text.setValue(String(balance.weeklyHours)).onChange(async (value) => {
        const weekly = Number(value);
        if (!value.trim() || !Number.isFinite(weekly) || weekly < 0 || weekly > 100) return;
        balance.weeklyHours = weekly;
        describeHours();
        await save();
      });
    });

    const workdays = new Setting(sectionEl).setName("Workdays");
    ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].forEach((name, index) => {
      const day = index + 1;
      const label = workdays.controlEl.createEl("label", { cls: "dg-workday" });
      const box = label.createEl("input", { type: "checkbox" });
      box.checked = balance.workdays.includes(day);
      label.appendText(` ${name}`);
      box.addEventListener("change", () => {
        balance.workdays = box.checked ? [...balance.workdays, day].sort() : balance.workdays.filter((other) => other !== day);
        describeHours();
        void save();
      });
    });

    new Setting(sectionEl)
      .setName("Public holidays")
      .setDesc("Nothing is owed on these. Holidays kept only in some towns, such as Mariä Himmelfahrt in Bavaria, go in days off.")
      .addDropdown((dropdown) => {
        for (const region of HOLIDAY_REGIONS) dropdown.addOption(region, HOLIDAY_REGION_NAMES[region]);
        dropdown.setValue(balance.holidays).onChange(async (value) => {
          balance.holidays = value as HolidayRegion;
          await save();
        });
      });

    const daysOff = new Setting(sectionEl).setName("Days off");
    const describeDaysOff = () => {
      const invalid = parseDaysOff(balance.daysOff).invalidLines;
      daysOff.setDesc(invalid.length
        ? `Not read: line${invalid.length === 1 ? "" : "s"} ${invalid.join(", ")}. Write a day or a range, then any note.`
        : "Leave, part-time days and the like, one per line: a day (24.12.2026) or a range (03.08.2026 .. 14.08.2026), then any note.");
    };
    describeDaysOff();
    daysOff.addTextArea((text) => {
      text.inputEl.rows = 6;
      text.setPlaceholder("24.12.2026 Heiligabend\n03.08.2026 .. 14.08.2026 Urlaub").setValue(balance.daysOff).onChange(async (value) => {
        balance.daysOff = value;
        describeDaysOff();
        await save();
      });
    });
  }

  /**
   * Delegating Project trees to an agent in a local container. The API key is not a
   * setting: it stays in the macOS Keychain and is read only when a run starts, so it
   * never lands in this plugin's data file, which syncs with the vault.
   */
  /** Agents on another machine, reached through a private repository. The token is in each device's secret storage. */
  private displayHandoff(containerEl: HTMLElement): void {
    const { handoff: settings } = this.plugin.settings;
    const save = () => this.plugin.saveSettings(false);
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.handoffExpanded;
    sectionSummary(section, "Agents on another Mac", () => (settings.repository ? onOff(true, this.plugin.handoff.ready()) : "Not set up"));
    section.addEventListener("toggle", () => {
      this.handoffExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Hand an Action or a Project's task to an agent on a Mac that never sees this vault. The message and the notes you tick travel through a private "
        + "GitHub repository, and questions and results come back the same way. Works from the phone too. The other Mac needs the helper; see agent/README.md in the repository.",
    });

    new Setting(sectionEl)
      .setName("Private repository")
      .setDesc("As owner/name. Dragonglass sends nothing to a public one.")
      .addText((text) => text.setPlaceholder("owner/name").setValue(settings.repository).onChange(async (value) => {
        settings.repository = repositoryName(value);
        await save();
      }));

    const token = new Setting(sectionEl)
      .setName("Access token")
      .setDesc("Pick or create a secret holding a fine-grained access token from GitHub. Choose “Only select repositories” with just this one. “Contents: Read and "
        + "write” is the only permission it needs. Secrets stay on this device, so every device you hand tasks over from needs it."
        + (settings.tokenSecret && this.app.secretStorage.getSecret(settings.tokenSecret) ? "" : " ⚠ Not set on this device."));
    token.descEl.createEl("br");
    token.descEl.createEl("a", { text: "Create a token on GitHub", href: HANDOFF_NEW_TOKEN });
    token.addComponent((el) => new SecretComponent(this.app, el).setValue(settings.tokenSecret).onChange(async (value) => {
      settings.tokenSecret = value ?? "";
      await save();
    }));

    const test = new Setting(sectionEl)
      .setName("Connection")
      .setDesc("Asks the repository which agents take tasks.")
      .addButton((button) => button.setButtonText("Test").onClick(async () => {
        button.setDisabled(true);
        test.setDesc("Asking GitHub…");
        try {
          const { agents } = await this.plugin.handoff.overview();
          test.setDesc(agents.length ? `Works. Agents: ${agents.map(agentLabel).join(", ")}.` : "The repository can be reached, but no Mac takes tasks from it yet.");
        } catch (error) {
          test.setDesc(`⚠ ${error instanceof Error ? error.message : "GitHub could not be asked."}`);
        }
        button.setDisabled(false);
      }));

    new Setting(sectionEl)
      .setName("Folder for results")
      .setDesc("For Actions without a Project. A Project's results go to its Project Material.")
      .addText((text) => text.setValue(settings.directory).onChange(async (value) => {
        settings.directory = normalizeVaultPath(value) || DEFAULT_HANDOFF.directory;
        await save();
      }));

    new Setting(sectionEl)
      .setName("Status file")
      .setDesc("Vault-relative JSON file that says which tasks are under way.")
      .addText((text) => text.setValue(settings.storePath).onChange(async (value) => {
        settings.storePath = normalizeVaultPath(value) || DEFAULT_HANDOFF.storePath;
        await save();
      }));
  }

  private displayAgent(containerEl: HTMLElement): void {
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.agentExpanded;
    sectionSummary(section, "Agent delegation", () => this.plugin.settings.agent.kitDirectory ? "On" : "Not set up");
    section.addEventListener("toggle", () => {
      this.agentExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Delegate a Project tree to an agent that works on a copy of it in a Docker container, with internet access "
        + "through a logging proxy. Its results are added to the Project Material. Claude runs use your Anthropic API key "
        + "and are billed per token; local and ChatGPT runs are set up below. Needs the desktop app on macOS and Docker Desktop; see agent/README.md in the repository.",
    });
    const agent = this.plugin.settings.agent;
    const save = async () => this.plugin.saveSettings(false);

    new Setting(sectionEl)
      .setName("Agent kit folder")
      .setDesc("The repository's “agent” folder, holding compose.yaml and the container images.")
      .addText((text) => text.setPlaceholder("~/Repositories/dragonglass/agent").setValue(agent.kitDirectory).onChange(async (value) => {
        agent.kitDirectory = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Runs folder")
      .setDesc("Where each run's copy of the material, results and logs are kept, outside the vault. "
        + "Empty uses ~/Library/Application Support/Dragonglass/agent-runs. A shared folder lets a server run them later.")
      .addText((text) => text.setPlaceholder("~/Library/Application Support/Dragonglass/agent-runs").setValue(agent.runsDirectory).onChange(async (value) => {
        agent.runsDirectory = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Keychain item")
      .setDesc("The macOS Keychain item holding your Anthropic API key. Add it in Terminal with: "
        + `security add-generic-password -a "$USER" -s ${agent.keychainService} -w`)
      .addText((text) => text.setValue(agent.keychainService).onChange(async (value) => {
        if (!value.trim()) return;
        agent.keychainService = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Docker")
      .setDesc("The docker program. Empty tries the usual Docker Desktop locations.")
      .addText((text) => text.setPlaceholder("/usr/local/bin/docker").setValue(agent.dockerPath).onChange(async (value) => {
        agent.dockerPath = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Default budget")
      .setDesc("US dollars a new run may spend before it is stopped. It can be changed for each run.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0.5";
        text.inputEl.step = "0.5";
        text.setValue(String(agent.defaultBudgetUsd)).onChange(async (value) => {
          const budget = Number(value);
          if (!(budget > 0)) return;
          agent.defaultBudgetUsd = budget;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Model")
      .setDesc("The Claude model runs use.")
      .addText((text) => text.setValue(agent.model).onChange(async (value) => {
        if (!value.trim()) return;
        agent.model = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Turn limit")
      .setDesc("Turns (tool round trips) a Claude run may take before it is stopped. Its budget still caps what it costs.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.setValue(String(agent.maxTurns)).onChange(async (value) => {
          const turns = Number(value);
          if (!Number.isInteger(turns) || turns < 1) return;
          agent.maxTurns = turns;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Report to the Inbox")
      .setDesc("When a run ends, add an Inbox Item with its report, or with why it stopped, to process like anything else.")
      .addToggle((toggle) => toggle.setValue(agent.reportToInbox).onChange(async (value) => {
        agent.reportToInbox = value;
        await save();
      }));

    sectionEl.createEl("h4", { text: "Local model" });
    sectionEl.createEl("p", {
      text: "Runs with a model on this Mac through LM Studio or another OpenAI-compatible server. They cost nothing, "
        + "and offline they may read the whole vault.",
    });

    new Setting(sectionEl)
      .setName("Local model")
      .setDesc("The model's id on the server. Empty uses whichever model is loaded.")
      .addText((text) => text.setPlaceholder("qwen/qwen3.8-27b").setValue(agent.localModel).onChange(async (value) => {
        agent.localModel = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Model server")
      .setDesc("As the containers see your Mac: host.docker.internal instead of localhost.")
      .addText((text) => text.setValue(agent.localModelUrl).onChange(async (value) => {
        if (!value.trim()) return;
        agent.localModelUrl = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Model server key")
      .setDesc("The Keychain item holding the server's API key, if it requires one; only the proxy gets it. Empty for none.")
      .addText((text) => text.setPlaceholder("dragonglass-lmstudio").setValue(agent.localKeychainService).onChange(async (value) => {
        agent.localKeychainService = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Longest reply")
      .setDesc("Tokens one reply may take, thinking included. Stops a model that goes in circles from holding the server for minutes.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "512";
        text.inputEl.step = "512";
        text.setValue(String(agent.localMaxReplyTokens)).onChange(async (value) => {
          const tokens = Number(value);
          if (!Number.isInteger(tokens) || tokens < 512) return;
          agent.localMaxReplyTokens = tokens;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Context length")
      .setDesc("Tokens, as set for the model in LM Studio. Agent runs need 32768 or more; the run keeps its conversation below this.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "4096";
        text.inputEl.step = "1024";
        text.setValue(String(agent.localContextTokens)).onChange(async (value) => {
          const tokens = Number(value);
          if (!Number.isInteger(tokens) || tokens < 4096) return;
          agent.localContextTokens = tokens;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Turn limit")
      .setDesc("Turns a local run may take before it is stopped. Local runs cost nothing, so this can be high; the time limit still applies.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.setValue(String(agent.localMaxTurns)).onChange(async (value) => {
          const turns = Number(value);
          if (!Number.isInteger(turns) || turns < 1) return;
          agent.localMaxTurns = turns;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Time limit")
      .setDesc("Minutes a local run may take before it is stopped.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "5";
        text.setValue(String(agent.localMaxMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 1) return;
          agent.localMaxMinutes = minutes;
          await save();
        });
      });

    sectionEl.createEl("h4", { text: "ChatGPT (Codex)" });
    sectionEl.createEl("p", {
      text: "Runs with OpenAI's Codex, signed in with your ChatGPT plan: they count against the plan's usage limits instead "
        + "of costing per token. The sign-in is kept in its own folder and mounted into the container, where the agent, "
        + "which has internet access, could read it. Sign out on chatgpt.com (Settings → Security) to end it.",
    });

    const signIn = new Setting(sectionEl).setName("ChatGPT sign-in").setDesc("Checking…");
    const showSignedIn = async () => {
      signIn.setDesc(await this.plugin.agent.codexSignedIn()
        ? `Signed in. Kept in ${this.plugin.agent.codexHome()}.`
        : "Not signed in.");
    };
    void showSignedIn();
    signIn.addButton((button) => button.setButtonText("Sign in to ChatGPT…").onClick(() => {
      new CodexLoginModal(this.app, this.plugin.agent, () => void showSignedIn()).open();
    }));

    new Setting(sectionEl)
      .setName("Sign-in folder")
      .setDesc("Where Codex keeps the sign-in. Empty uses a “codex” folder next to the runs folder. Treat it like a password.")
      .addText((text) => text.setPlaceholder("~/Library/Application Support/Dragonglass/codex").setValue(agent.codexHomeDirectory).onChange(async (value) => {
        agent.codexHomeDirectory = value.trim();
        await save();
        void showSignedIn();
      }));

    new Setting(sectionEl)
      .setName("Codex model")
      .setDesc("Empty uses Codex's default for your plan.")
      .addText((text) => text.setPlaceholder("gpt-5.5-codex").setValue(agent.codexModel).onChange(async (value) => {
        agent.codexModel = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Codex time limit")
      .setDesc("Minutes a Codex run may take before it is stopped.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "5";
        text.setValue(String(agent.codexMaxMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 1) return;
          agent.codexMaxMinutes = minutes;
          await save();
        });
      });

    this.displayCodeRuns(sectionEl);
  }

  /**
   * Code runs: which of the coding agent's repositories each Project's runs work on.
   * The repositories themselves, and every sign-in, are the coding agent's; see its README.
   */
  private displayCodeRuns(sectionEl: HTMLElement): void {
    const lamdera = this.plugin.settings.agent.lamdera;
    const save = async () => this.plugin.saveSettings(false);
    sectionEl.createEl("h4", { text: "Code repositories" });
    sectionEl.createEl("p", {
      text: "Code runs hand a Project's idea to the coding agent (lithic-coding-agent), which implements it in one of "
        + "your repositories and opens a pull request. Before every push it runs the repository's checks: lamdera check --force "
        + "for a Lamdera app, the commands listed in its repositories file for any other. Set that agent up first, as its "
        + "README describes; Dragonglass starts its “task” service and reads the result back.",
    });

    new Setting(sectionEl)
      .setName("Coding agent folder")
      .setDesc("Its checkout, holding compose.yml. Empty turns code runs off.")
      .addText((text) => text.setPlaceholder("~/Repositories/lithic-coding-agent").setValue(lamdera.kitDirectory).onChange(async (value) => {
        lamdera.kitDirectory = value.trim();
        this.codeRepositoryList = null;
        await save();
      }));
    new Setting(sectionEl)
      .setName("Compose env file")
      .setDesc("Relative to that folder. It names the agent's Compose project, whose sign-ins and checkouts runs share.")
      .addText((text) => text.setValue(lamdera.envFile).onChange(async (value) => {
        lamdera.envFile = value.trim() || "docker/.env";
        await save();
      }));
    new Setting(sectionEl)
      .setName("Repositories file")
      .setDesc("Relative to that folder. Repositories with a “name” there can be chosen below.")
      .addText((text) => text.setValue(lamdera.repositoriesFile).onChange(async (value) => {
        lamdera.repositoriesFile = value.trim() || "docker/repositories.yml";
        this.codeRepositoryList = null;
        await save();
      }));
    new Setting(sectionEl)
      .setName("Context for reviewing pull requests")
      .setDesc("A finished code run leaves a “Review PR” Next Action with this context.")
      .addText((text) => text.setValue(lamdera.reviewContext).onChange(async (value) => {
        lamdera.reviewContext = value.trim() || "Laptop";
        await save();
      }));
    if (!lamdera.kitDirectory) return;

    // Which repository each Project's code runs use; sub-projects inherit it.
    const projects = this.plugin.projectList();
    const breadcrumbs = projectBreadcrumbs(projects);
    const nameOf = (projectId: string) => breadcrumbs.get(projectId) ?? projects.find((project) => project.id === projectId)?.title ?? "A deleted Project";
    const mapped = Object.entries(lamdera.repositories).sort(([left], [right]) => nameOf(left).localeCompare(nameOf(right)));
    for (const [projectId, name] of mapped) {
      new Setting(sectionEl)
        .setName(nameOf(projectId))
        .setDesc(`→ ${name}. Its sub-projects too, unless they have their own.`)
        .addButton((button) => button.setButtonText("Remove").onClick(async () => {
          delete lamdera.repositories[projectId];
          await save();
          this.display();
        }));
    }

    const available = this.codeRepositoryList;
    if (!available) {
      new Setting(sectionEl)
        .setName("Repositories")
        .setDesc("Read the coding agent's repositories file to choose a repository for a Project.")
        .addButton((button) => button.setButtonText("Load repositories").onClick(async () => {
          button.setDisabled(true).setButtonText("Loading…");
          try {
            const loaded = await this.plugin.agent.codeRepositories();
            this.codeRepositoryList = loaded;
            if (!loaded.length) new Notice("The repositories file has no repository with a “name” yet.");
            this.display();
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
            button.setDisabled(false).setButtonText("Load repositories");
          }
        }));
      return;
    }
    let projectId = "";
    let repository = "";
    const open = projects
      .filter((project) => project.status !== "completed" && project.status !== "cancelled" && !lamdera.repositories[project.id])
      .sort((left, right) => nameOf(left.id).localeCompare(nameOf(right.id)));
    new Setting(sectionEl)
      .setName("Add a Project")
      .addDropdown((dropdown) => {
        dropdown.addOption("", "Dragonglass Project…");
        for (const project of open) dropdown.addOption(project.id, nameOf(project.id));
        dropdown.onChange((value) => {
          projectId = value;
        });
      })
      .addDropdown((dropdown) => {
        dropdown.addOption("", "Repository…");
        for (const entry of available) dropdown.addOption(entry.name, codeRepositoryLabel(entry));
        dropdown.onChange((value) => {
          repository = value;
        });
      })
      .addButton((button) => button.setButtonText("Add").onClick(async () => {
        if (!projectId || !repository) return void new Notice("Choose a Project and a repository.");
        lamdera.repositories[projectId] = repository;
        await save();
        this.display();
      }));
  }

  private displayFeeds(containerEl: HTMLElement): void {
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.feedsExpanded;
    sectionSummary(section, "RSS Feeds", () => onOff(this.plugin.settings.feeds.enabled));
    section.addEventListener("toggle", () => {
      this.feedsExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });

    sectionEl.createEl("p", {
      text: "Fetches subscribed RSS and Atom feeds for triage in the Feeds view. Feed Items are not vault files until you keep one, "
        + "which makes it an ordinary Inbox Item. Fetching contacts each feed's server directly.",
    });

    new Setting(sectionEl)
      .setName("Enable feeds")
      .setDesc("Fetch subscribed feeds on start-up and on the refresh interval.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.feeds.enabled).onChange(async (value) => {
        this.plugin.settings.feeds.enabled = value;
        await this.plugin.saveSettings(false);
        this.display();
      }));

    new Setting(sectionEl)
      .setName("Context for reading Actions")
      .setDesc("Read and Read comments in the Feeds view, and + Read on a newsletter while processing the Inbox, "
        + "make a Next Action with this context, without a Project.")
      .addText((text) => text.setValue(this.plugin.settings.feeds.readingContext).onChange(async (value) => {
        this.plugin.settings.feeds.readingContext = value.trim() || "Read/Review";
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Refresh interval")
      .setDesc("Minutes between automatic fetches. Five is the minimum.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "5";
        text.inputEl.step = "5";
        text.setValue(String(this.plugin.settings.feeds.refreshMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 5) return;
          this.plugin.settings.feeds.refreshMinutes = minutes;
          await this.plugin.saveSettings(false);
        });
      });

    new Setting(sectionEl)
      .setName("Dot times")
      .setDesc("Local times, comma-separated, at which the RSS ribbon icon gets a dot while Items are unread. "
        + "Opening the Feeds view takes it off until the next of these times.")
      .addText((text) => text.setValue(this.plugin.settings.feeds.checkTimes.join(", ")).onChange(async (value) => {
        this.plugin.settings.feeds.checkTimes = parseFeedCheckTimes(value);
        await this.plugin.saveSettings(false);
        this.plugin.scheduleFeedCheck();
      }));

    new Setting(sectionEl)
      .setName("Feed store")
      .setDesc("Vault-relative JSON file holding subscriptions and what has already been swept. It syncs with the vault, so read state follows you between devices.")
      .addText((text) => text.setValue(this.plugin.settings.feeds.storePath).onChange(async (value) => {
        const path = normalizeVaultPath(value) || "GTD/feeds.json";
        // Everything under the Inbox directory is indexed as an Inbox Item, store file included.
        if (isPathInDirectory(path, this.plugin.settings.inboxDirectory)) {
          new Notice("The feed store cannot live inside the Inbox directory, where every file becomes an Inbox Item.");
          return;
        }
        this.plugin.settings.feeds.storePath = path;
        await this.plugin.saveSettings(false);
      }));

    const feeds = this.plugin.getFeedService();
    const fetchSetting = new Setting(sectionEl)
      .setName("Subscriptions")
      .addButton((button) => button.setButtonText("Add feed").onClick(async () => {
        const url = await this.plugin.promptForFeedUrl();
        if (!url) return;
        try {
          const source = await feeds.addFeed(url);
          new Notice(`Subscribed to “${source.title}”.`);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Could not subscribe to that feed.");
        }
        this.display();
      }))
      .addButton((button) => button.setButtonText("Fetch now").setCta().onClick(async () => {
        button.setDisabled(true);
        try {
          const result = await this.plugin.fetchFeeds();
          new Notice(`Fetched ${result.added} new Feed Item${result.added === 1 ? "" : "s"}.`);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Could not fetch feeds.");
        } finally {
          button.setDisabled(false);
          this.display();
        }
      }));
    const refreshFeedStatus = () => fetchSetting.setDesc(feedStatusText(this.plugin.getFeedStatus()));
    refreshFeedStatus();
    this.unsubscribeFeedStatus = feeds.subscribe(refreshFeedStatus);

    const sources = feeds.getStore().sources;
    if (!sources.length) {
      sectionEl.createEl("p", { text: "No feeds yet." });
      return;
    }
    for (const source of sources) {
      new Setting(sectionEl)
        .setName("Title")
        .setDesc(`${source.url} · ${feeds.getStore().states[source.id]?.unread.length ?? 0} unread · The switch turns fetching this feed on or off.`)
        .addText((text) => text
          .setValue(source.title)
          .onChange(async (value) => {
            const title = value.trim();
            if (!title) return;
            await feeds.updateFeed(source.id, { title });
          }))
        .addToggle((toggle) => toggle
          .setValue(source.enabled)
          .onChange(async (value) => {
            await feeds.updateFeed(source.id, { enabled: value });
            this.display();
          }))
        .addButton((button) => button.setButtonText("Unsubscribe").setWarning().onClick(async () => {
          if (!await confirmDialog(this.app, {
            title: `Unsubscribe from “${source.title}”?`,
            message: "Its unread Items and swept history are forgotten.",
            confirmText: "Unsubscribe",
            warning: true,
          })) return;
          await feeds.removeFeed(source.id);
          new Notice(`Unsubscribed from “${source.title}”.`);
          this.display();
        }));
    }
  }

  /**
   * Linear, read only. As with mite, the key is in each device's secret storage and the settings hold its
   * name. A device without it still shows the status, from the store in the vault.
   */
  private displayLinear(containerEl: HTMLElement): void {
    const { linear: settings } = this.plugin.settings;
    const { linear } = this.plugin;
    const save = () => this.plugin.saveSettings(false);
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.linearExpanded;
    sectionSummary(section, "Linear", () => onOff(settings.enabled, Boolean(settings.apiKeySecret)));
    section.addEventListener("toggle", () => {
      this.linearExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Links a Linear issue to a Project and shows its current status there. Issues newly assigned to you come in once: as a "
        + "Project when you assigned them to yourself, else as an Inbox Item. Dragonglass only reads from Linear and never changes anything there.",
    });

    new Setting(sectionEl)
      .setName("Read from Linear")
      .setDesc("Looks when Obsidian starts and on the interval below.")
      .addToggle((toggle) => toggle.setValue(settings.enabled).onChange(async (value) => {
        settings.enabled = value;
        await save();
        this.display();
      }));
    if (!settings.enabled) return;

    new Setting(sectionEl)
      .setName("API key")
      .setDesc("Pick or create a secret holding a personal API key from Linear (Settings → Account → Security & access). “Read” is the only "
        + "permission it needs. Secrets stay on this device, and one device with the key is enough: the others show what it found."
        + (settings.apiKeySecret && this.app.secretStorage.getSecret(settings.apiKeySecret) ? "" : " ⚠ Not set on this device."))
      .addComponent((el) => new SecretComponent(this.app, el).setValue(settings.apiKeySecret).onChange(async (value) => {
        settings.apiKeySecret = value ?? "";
        await save();
      }));

    new Setting(sectionEl)
      .setName("Make Projects of issues I assign to myself")
      .setDesc("Active, or Backlog if the issue is in Linear's backlog or triage. Off, they go to the Inbox like the others.")
      .addToggle((toggle) => toggle.setValue(settings.createProjects).onChange(async (value) => {
        settings.createProjects = value;
        await save();
      }));

    new Setting(sectionEl)
      .setName("Interval")
      .setDesc("Minutes between looks. Five is the minimum.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "5";
        text.setValue(String(settings.refreshMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 5) return;
          settings.refreshMinutes = minutes;
          await save();
        });
      });

    new Setting(sectionEl)
      .setName("Status file")
      .setDesc("Vault-relative JSON file with the issues' last known status and which ones have come in.")
      .addText((text) => text.setValue(settings.storePath).onChange(async (value) => {
        settings.storePath = normalizeVaultPath(value) || DEFAULT_LINEAR.storePath;
        await save();
      }));

    const look = async (leftOut: boolean) => {
      try {
        new Notice(describeLinearSync(await linear.sync({ leftOut })), 10_000);
      } catch (error) {
        new Notice(error instanceof Error ? error.message : "Linear could not be read.");
      }
    };
    const now = new Setting(sectionEl)
      .setName("Look now")
      .addButton((button) => button.setButtonText("Look now").onClick(() => look(false)));
    const earlier = new Setting(sectionEl)
      .setName("Issues from before")
      .addButton((button) => button.setButtonText("Bring them in").onClick(() => look(true)));
    const refresh = () => {
      const status = linear.getStatus();
      now.setDesc(status.state === "syncing"
        ? "Looking…"
        : status.state === "error"
          ? `⚠ ${status.error}`
          : status.checkedAt ? `Last looked ${displayDateTime(new Date(status.checkedAt))}.` : "Not looked yet since Obsidian started.");
      const count = linear.leftOut();
      earlier.setDesc(`${count} ${count === 1 ? "issue was" : "issues were"} assigned to you when Linear was connected and stayed out. `
        + "This brings in those that are still open and yours.");
      earlier.settingEl.toggle(count > 0);
    };
    refresh();
    this.unsubscribeLinearStatus = linear.subscribe(refresh);
  }

  /** Reviews waiting on GitHub, read only. As with Linear, the token is in each device's secret storage. */
  private displayGithub(containerEl: HTMLElement): void {
    const { github: settings } = this.plugin.settings;
    const { github } = this.plugin;
    const save = () => this.plugin.saveSettings(false);
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.githubExpanded;
    sectionSummary(section, "GitHub", () => onOff(settings.enabled, Boolean(settings.tokenSecret)));
    section.addEventListener("toggle", () => {
      this.githubExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Pull requests waiting for your review become Next Actions, large ones Projects. Once you have reviewed one it is ticked off here, "
        + "and one that was merged, closed or given to somebody else is cancelled. Dragonglass only reads from GitHub and never changes anything there.",
    });

    new Setting(sectionEl)
      .setName("Read from GitHub")
      .setDesc("Looks when Obsidian starts and on the interval below.")
      .addToggle((toggle) => toggle.setValue(settings.enabled).onChange(async (value) => {
        settings.enabled = value;
        await save();
        this.display();
      }));
    if (!settings.enabled) return;

    const token = new Setting(sectionEl)
      .setName("Access token")
      .setDesc("Pick or create a secret holding a fine-grained access token from GitHub. It covers one owner, so choose the organization whose "
        + "reviews you do as its resource owner, then the repositories. “Pull requests: Read-only” is the only permission it needs. An organization may "
        + "have to approve it first; until then no private reviews show. Secrets stay on this device, and one device with the token is enough."
        + (settings.tokenSecret && this.app.secretStorage.getSecret(settings.tokenSecret) ? "" : " ⚠ Not set on this device."));
    token.descEl.createEl("br");
    token.descEl.createEl("a", { text: "Create a token on GitHub", href: GITHUB_NEW_TOKEN });
    token.addComponent((el) => new SecretComponent(this.app, el).setValue(settings.tokenSecret).onChange(async (value) => {
      settings.tokenSecret = value ?? "";
      await save();
    }));

    new Setting(sectionEl)
      .setName("Requests to my teams")
      .setDesc("Off, only reviews asked of you by name come in.")
      .addToggle((toggle) => toggle.setValue(settings.teams).onChange(async (value) => {
        settings.teams = value;
        await save();
      }));

    new Setting(sectionEl)
      .setName("Put reviews in focus")
      .setDesc("New reviews get the star, so they come before other Actions. More than five new ones at once stay without it.")
      .addToggle((toggle) => toggle.setValue(settings.focus).onChange(async (value) => {
        settings.focus = value;
        await save();
      }));

    const number = (name: string, desc: string, key: "projectLines" | "refreshMinutes", least: number) => new Setting(sectionEl)
      .setName(name)
      .setDesc(desc)
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = String(least);
        text.setValue(String(settings[key])).onChange(async (value) => {
          const typed = Number(value);
          if (!value.trim() || !Number.isInteger(typed) || typed < least) return;
          settings[key] = typed;
          await save();
        });
      });
    number("Lines that make a Project", "A pull request with at least this many changed lines becomes a Project, whose first step is an overview. "
      + "Lock files and other generated files don't count. 0 makes every review an Action.", "projectLines", 0);
    number("Interval", "Minutes between looks. Five is the minimum.", "refreshMinutes", 5);

    new Setting(sectionEl)
      .setName("Status file")
      .setDesc("Vault-relative JSON file that says which Action stands for which pull request.")
      .addText((text) => text.setValue(settings.storePath).onChange(async (value) => {
        settings.storePath = normalizeVaultPath(value) || DEFAULT_GITHUB.storePath;
        await save();
      }));

    const now = new Setting(sectionEl)
      .setName("Look now")
      .addButton((button) => button.setButtonText("Look now").onClick(async () => {
        try {
          new Notice(describeGithubSync(await github.sync()), 10_000);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "GitHub could not be read.");
        }
      }));
    const refresh = () => {
      const { state, error, checkedAt, waiting = 0 } = github.getStatus();
      now.setDesc(state === "syncing"
        ? "Looking…"
        : state === "error"
          ? `⚠ ${error}`
          : checkedAt
            ? `Last looked ${displayDateTime(new Date(checkedAt))}. ${waiting === 0 ? "No review is" : waiting === 1 ? "1 review is" : `${waiting} reviews are`} waiting for you.`
            : "Not looked yet since Obsidian started.");
    };
    refresh();
    this.unsubscribeGithubStatus = github.subscribe(refresh);
  }

  /** The person's Steam games as suggestions, read only. As with Linear, the key is in each device's secret storage. */
  private displaySteam(containerEl: HTMLElement): void {
    const { steam: settings } = this.plugin.settings;
    const { steam } = this.plugin;
    const save = () => this.plugin.saveSettings(false);
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.steamExpanded;
    sectionSummary(section, "Steam", () => onOff(settings.enabled, Boolean(settings.apiKeySecret && settings.profile)));
    section.addEventListener("toggle", () => {
      this.steamExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });
    sectionEl.createEl("p", {
      text: "Suggests games you own in What to do next?, beside your lists, and only those that fit your last check-in. After "
        + `${MOOD_HOURS} hours without a check-in there are none. Dragonglass only reads from Steam. If you ask ChatGPT there, it sees the suggested games like everything else on the list.`,
    });

    new Setting(sectionEl)
      .setName("Suggest my Steam games")
      .setDesc("Reads your library twice a day.")
      .addToggle((toggle) => toggle.setValue(settings.enabled).onChange(async (value) => {
        settings.enabled = value;
        await save();
        this.display();
      }));
    if (!settings.enabled) return;

    const key = new Setting(sectionEl)
      .setName("Web API key")
      .setDesc("Pick or create a secret holding a Steam Web API key. Steam asks for a domain name: “localhost” will do. Made with your own account, it "
        + "reads your games even when your profile is private. Secrets stay on this device, and one device with the key is enough."
        + (settings.apiKeySecret && this.app.secretStorage.getSecret(settings.apiKeySecret) ? "" : " ⚠ Not set on this device."));
    key.descEl.createEl("br");
    key.descEl.createEl("a", { text: "Get a key from Steam", href: "https://steamcommunity.com/dev/apikey" });
    key.addComponent((el) => new SecretComponent(this.app, el).setValue(settings.apiKeySecret).onChange(async (value) => {
      settings.apiKeySecret = value ?? "";
      await save();
    }));

    new Setting(sectionEl)
      .setName("Your profile")
      .setDesc("The address of your Steam profile page, or your SteamID.")
      .addText((text) => text.setPlaceholder("https://steamcommunity.com/id/…").setValue(settings.profile).onChange(async (value) => {
        // Half an address would be looked up as somebody else's name.
        if (value.trim() && !steamProfile(value)) return;
        settings.profile = value.trim();
        await save();
      }));

    new Setting(sectionEl)
      .setName("Never suggest")
      .setDesc("Games you have finished or don't want to see, one name per line.")
      .addTextArea((area) => area.setValue(settings.leftOut.join("\n")).onChange(async (value) => {
        settings.leftOut = parseLeftOut(value);
        await save();
      }));

    new Setting(sectionEl)
      .setName("Games file")
      .setDesc("Vault-relative JSON file with your games, their tags and how long you played them.")
      .addText((text) => text.setValue(settings.storePath).onChange(async (value) => {
        settings.storePath = normalizeVaultPath(value) || DEFAULT_STEAM.storePath;
        await save();
      }));

    const now = new Setting(sectionEl)
      .setName("Read now")
      .addButton((button) => button.setButtonText("Read now").onClick(() => {
        // The line beside the button says how it went.
        void steam.sync().catch(() => undefined);
      }));
    const refresh = () => {
      const { state, error } = steam.getStatus();
      const { fetched, games } = steam.library();
      const all = Object.values(games).filter((game) => !game.notAGame);
      const tagged = all.filter((game) => game.tags.length > 0).length;
      const known = fetched ? `Last read ${displayDateTime(new Date(fetched))}: ${all.length} ${all.length === 1 ? "game" : "games"}, ${tagged} with tags to match a mood.` : "Not read yet.";
      now.setDesc(state === "syncing" ? "Reading…" : state === "error" ? `⚠ ${error} ${known}` : known);
    };
    refresh();
    this.unsubscribeSteamStatus = steam.subscribe(refresh);
  }

  /**
   * Email import.
   *
   * Accounts live in the plugin's own data file, which syncs with the vault. Their app
   * passwords live in Obsidian's secret storage on each device (`MailPasswords`), so
   * they don't travel with it; each computer that syncs mail is given them once.
   */
  private displayMail(containerEl: HTMLElement): void {
    const mail = this.plugin.getMailService();
    const mailboxStateSettings: Array<{ setting: Setting; accountId: string; mailbox: string }> = [];
    const section = containerEl.createEl("details", { cls: "dg-settings-section" });
    section.open = this.mailExpanded;
    sectionSummary(section, "Email", () => onOff(this.plugin.settings.mail.enabled, this.plugin.settings.mail.accounts.length > 0));
    section.addEventListener("toggle", () => {
      this.mailExpanded = section.open;
    });
    const sectionEl = section.createDiv({ cls: "dg-settings-section-content" });

    sectionEl.createEl("p", {
      text: "Mirrors IMAP mailboxes into the Inbox: every message it accepts becomes an ordinary Inbox Item. "
        + "A mailbox's existing contents are never imported \u2014 the first sync records where to start, so only mail "
        + "arriving afterwards comes in. Desktop only; imported Items reach your other devices through vault sync.",
    });
    if (!mail.available()) {
      sectionEl.createEl("p", { text: "This device cannot open an IMAP connection, so importing is unavailable here." });
    }

    new Setting(sectionEl)
      .setName("Enable email import")
      .setDesc("Import on start-up and on the refresh interval.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.mail.enabled).onChange(async (value) => {
        this.plugin.settings.mail.enabled = value;
        await this.plugin.saveSettings(false);
        this.display();
      }));

    new Setting(sectionEl)
      .setName("Context for pull request reviews")
      .setDesc("While processing an Inbox Item that links a GitHub pull request, + Review makes a Next Action with this context, "
        + "without a Project. Reviews read from GitHub take it too. + Read on a newsletter uses the reading context of the Feeds settings.")
      .addText((text) => text.setValue(this.plugin.settings.mail.reviewContext).onChange(async (value) => {
        this.plugin.settings.mail.reviewContext = value.trim() || "Laptop";
        await this.plugin.saveSettings(false);
      }));

    new Setting(sectionEl)
      .setName("Refresh interval")
      .setDesc("Minutes between automatic imports. Five is the minimum.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "5";
        text.setValue(String(this.plugin.settings.mail.refreshMinutes)).onChange(async (value) => {
          const minutes = Number(value);
          if (!Number.isInteger(minutes) || minutes < 5) return;
          this.plugin.settings.mail.refreshMinutes = minutes;
          await this.plugin.saveSettings(false);
        });
      });

    new Setting(sectionEl)
      .setName("Messages per import")
      .setDesc("How many messages one import turns into Inbox Items. The rest wait for the next one, so a bulk arrival cannot flood the Inbox.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.setValue(String(this.plugin.settings.mail.importCap)).onChange(async (value) => {
          const cap = Number(value);
          if (!Number.isInteger(cap) || cap < 1) return;
          this.plugin.settings.mail.importCap = cap;
          await this.plugin.saveSettings(false);
        });
      });

    new Setting(sectionEl)
      .setName("Import attachments")
      .setDesc("Saves a message's attachments into the Inbox folder, each an Inbox Item of its own, and links them from the "
        + "message's Item. Only documents, images, audio and video are saved; programs, scripts, archives, web pages, "
        + `notes and Office files that can hold macros stay in the message, as does anything past ${MAX_ATTACHMENTS_PER_MESSAGE} `
        + "per message. Either way the message's Item lists every attachment.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.mail.importAttachments).onChange(async (value) => {
        this.plugin.settings.mail.importAttachments = value;
        await this.plugin.saveSettings(false);
        this.display();
      }));

    if (this.plugin.settings.mail.importAttachments) {
      new Setting(sectionEl)
        .setName("Largest attachment")
        .setDesc(`In MB, at most ${ATTACHMENT_LIMIT_MB.max}. Larger ones stay in the message. They sync with the vault, so keep this modest.`)
        .addText((text) => {
          text.inputEl.type = "number";
          text.inputEl.min = "1";
          text.inputEl.max = String(ATTACHMENT_LIMIT_MB.max);
          text.setValue(String(this.plugin.settings.mail.attachmentLimitMb)).onChange(async (value) => {
            const limit = Number(value);
            if (!Number.isInteger(limit) || limit < 1 || limit > ATTACHMENT_LIMIT_MB.max) return;
            this.plugin.settings.mail.attachmentLimitMb = limit;
            await this.plugin.saveSettings(false);
          });
        });
    }

    new Setting(sectionEl)
      .setName("Sync store")
      .setDesc("Vault-relative JSON file recording how far each mailbox has been read. It syncs, so two devices do not import the same message twice.")
      .addText((text) => text.setValue(this.plugin.settings.mail.storePath).onChange(async (value) => {
        const path = normalizeVaultPath(value) || "GTD/mail.json";
        if (isPathInDirectory(path, this.plugin.settings.inboxDirectory)) {
          new Notice("The sync store cannot live inside the Inbox directory, where every file becomes an Inbox Item.");
          return;
        }
        this.plugin.settings.mail.storePath = path;
        await this.plugin.saveSettings(false);
      }));

    const importSetting = new Setting(sectionEl)
      .setName("Accounts")
      .addButton((button) => button.setButtonText("Add account").onClick(async () => {
        this.plugin.settings.mail.accounts.push({
          id: createAccountId(),
          label: "Mail",
          host: "",
          port: 993,
          user: "",
          mailboxes: ["INBOX"],
          criterion: "ALL",
          archiveMailbox: "",
          appleMailLink: false,
          enabled: true,
        });
        await this.plugin.saveSettings(false);
        this.display();
      }))
      .addButton((button) => button.setButtonText("Import now").setCta().onClick(async () => {
        button.setDisabled(true);
        try {
          const result = await this.plugin.importMail();
          new Notice(describeImport(result, this.plugin.getMailStatus().error ?? ""), 12_000);
        } catch (error) {
          new Notice(error instanceof Error ? error.message : "Email could not be imported.");
        } finally {
          button.setDisabled(false);
          this.display();
        }
      }));
    const refreshMailStatus = () => {
      importSetting.setDesc(mailStatusText(this.plugin.getMailStatus()));
      for (const entry of mailboxStateSettings) {
        entry.setting.setDesc(describeMailboxState(mailboxState(mail.getStore(), entry.accountId, entry.mailbox)));
      }
    };
    refreshMailStatus();
    this.unsubscribeMailStatus = mail.subscribe(refreshMailStatus);

    if (!this.plugin.settings.mail.accounts.length) {
      sectionEl.createEl("p", { text: "No accounts yet." });
      return;
    }

    for (const account of this.plugin.settings.mail.accounts) {
      const save = async () => this.plugin.saveSettings(false);
      sectionEl.createEl("h4", { text: account.label || "Mail" });

      new Setting(sectionEl)
        .setName("Label")
        .setDesc("Recorded on every Inbox Item this account produces. The switch turns importing from this account on or off.")
        .addText((text) => text.setValue(account.label).onChange(async (value) => {
          account.label = value.trim() || "Mail";
          await save();
        }))
        .addToggle((toggle) => toggle.setValue(account.enabled).onChange(async (value) => {
          account.enabled = value;
          await save();
        }));

      new Setting(sectionEl)
        .setName("Server and user")
        .setDesc("IMAP host, port, and username. Only implicit TLS on 993 is offered; cleartext IMAP is not.")
        .addText((text) => text.setPlaceholder("imap.example.com").setValue(account.host).onChange(async (value) => {
          account.host = value.trim();
          await save();
        }))
        .addText((text) => {
          text.inputEl.type = "number";
          text.inputEl.style.maxWidth = "6em";
          text.setValue(String(account.port)).onChange(async (value) => {
            account.port = normalizeMailPort(value);
            await save();
          });
        })
        .addText((text) => text.setPlaceholder("you@example.com").setValue(account.user).onChange(async (value) => {
          account.user = value.trim();
          await save();
        }));

      let passwordInput: HTMLInputElement;
      new Setting(sectionEl)
        .setName("App password")
        .setDesc("Use a provider-issued app password, never your account password. It stays in this device's secret "
          + "storage and doesn't sync; enter it on each computer that imports mail."
          + (this.plugin.mailPasswords.get(account.id) ? "" : " ⚠ Not set on this device."))
        .addText((text) => {
          passwordInput = text.inputEl;
          text.inputEl.type = "password";
          text.setValue(this.plugin.mailPasswords.get(account.id)).onChange((value) => {
            this.plugin.mailPasswords.set(account.id, value);
          });
        })
        .addButton((button) => button.setButtonText("Show").onClick(() => {
          const visible = passwordInput.type === "text";
          passwordInput.type = visible ? "password" : "text";
          button.setButtonText(visible ? "Show" : "Hide");
        }))
        .addButton((button) => button.setButtonText("Test").onClick(async () => {
          button.setDisabled(true);
          try {
            const mailboxes = await mail.listMailboxes(account, this.plugin.mailPasswords.get(account.id));
            new Notice(`Connected. ${mailboxes.length} mailboxes:\n${mailboxes.slice(0, 25).join("\n")}`, 15_000);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : "Could not connect.", 10_000);
          } finally {
            button.setDisabled(false);
          }
        }));

      new Setting(sectionEl)
        .setName("Mailboxes")
        .setDesc("Comma-separated, exactly as the server spells them \u2014 use Test above to see the list. Mirror INBOX, not All Mail or Archive, which hold every message ever.")
        .addText((text) => text.setPlaceholder("INBOX").setValue(account.mailboxes.join(", ")).onChange(async (value) => {
          account.mailboxes = value.split(",").map((mailbox) => mailbox.trim()).filter(Boolean);
          await save();
        }));

      new Setting(sectionEl)
        .setName("Which messages count")
        .setDesc("An IMAP search criterion. ALL mirrors the whole mailbox; UNSEEN takes only unread mail.")
        .addText((text) => text.setPlaceholder("ALL").setValue(account.criterion).onChange(async (value) => {
          account.criterion = value.trim() || "ALL";
          await save();
        }));

      new Setting(sectionEl)
        .setName("Move imported mail to")
        .setDesc("A mailbox such as Archive, so importing drains your mail inbox and leaves you one queue instead of two. Leave empty to leave the server untouched. Messages are never deleted.")
        .addText((text) => text.setPlaceholder("(leave the server alone)").setValue(account.archiveMailbox).onChange(async (value) => {
          account.archiveMailbox = value.trim();
          await save();
        }));

      new Setting(sectionEl)
        .setName("Link to the message in Apple Mail")
        .setDesc("Adds an \u201cOpen in Apple Mail\u201d link to each imported note. It opens the message in Mail on this Mac, found by its Message-ID, so it still works after archiving. The account must be set up in Apple Mail.")
        .addToggle((toggle) => toggle.setValue(account.appleMailLink === true).onChange(async (value) => {
          account.appleMailLink = value;
          await save();
        }));

      for (const mailbox of account.mailboxes) {
        const setting = new Setting(sectionEl)
          .setName(mailbox)
          .setDesc(describeMailboxState(mailboxState(mail.getStore(), account.id, mailbox)))
          .setClass("dg-mail-mailbox-state");
        mailboxStateSettings.push({ setting, accountId: account.id, mailbox });
      }

      new Setting(sectionEl)
        .setName("Existing mail")
        .setDesc("Whatever is in these mailboxes now is skipped. Import it if you do want the backlog \u2014 subject to the per-import limit above.")
        .addButton((button) => button.setButtonText("Import backlog").onClick(async () => {
          if (!await confirmDialog(this.app, {
            title: `Import the mail already in ${account.label}?`,
            message: "Every message there becomes an Inbox Item.",
            confirmText: "Import backlog",
          })) return;
          for (const mailbox of account.mailboxes) await mail.importBacklog(account.id, mailbox);
          new Notice("The next import will take the existing mail.");
        }))
        .addButton((button) => button.setButtonText("Remove account").setWarning().onClick(async () => {
          if (!await confirmDialog(this.app, {
            title: `Remove ${account.label}?`,
            message: "Its password and sync history are forgotten; no mail is touched.",
            confirmText: "Remove account",
            warning: true,
          })) return;
          this.plugin.settings.mail.accounts = this.plugin.settings.mail.accounts.filter((entry) => entry.id !== account.id);
          delete this.plugin.settings.mail.passwords[account.id];
          this.plugin.mailPasswords.forget(account.id);
          await mail.forget(account.id);
          await this.plugin.saveSettings(false);
          this.display();
        }));
    }

    // Copies of the passwords from before they moved to secret storage, until every computer has taken them.
    const legacy = this.plugin.mailPasswords.legacyCount();
    if (legacy) {
      new Setting(sectionEl)
        .setName("Old password copies")
        .setDesc(`⚠ The settings file, which syncs with the vault, still holds ${legacy} app password${legacy === 1 ? "" : "s"} `
          + "as plain text. This device has copied them into its secret storage. Once every computer that imports mail "
          + "has started Dragonglass since this update, remove them.")
        .addButton((button) => button.setButtonText("Remove from settings file").setWarning().onClick(async () => {
          if (!await confirmDialog(this.app, {
            title: "Remove the old password copies?",
            message: "A computer that hasn't started Dragonglass since this update will then need its app passwords entered again.",
            confirmText: "Remove",
            warning: true,
          })) return;
          this.plugin.settings.mail.passwords = {};
          await this.plugin.saveSettings(false);
          this.display();
        }));
    }
  }

  hide(): void {
    this.unsubscribeCalendarStatus?.();
    this.unsubscribeCalendarStatus = undefined;
    this.unsubscribeFeedStatus?.();
    this.unsubscribeFeedStatus = undefined;
    this.unsubscribeMailStatus?.();
    this.unsubscribeMailStatus = undefined;
    this.unsubscribeLinearStatus?.();
    this.unsubscribeLinearStatus = undefined;
    this.unsubscribeGithubStatus?.();
    this.unsubscribeGithubStatus = undefined;
    this.unsubscribeSteamStatus?.();
    this.unsubscribeSteamStatus = undefined;
    super.hide();
  }
}

function mailStatusText(status: ReturnType<DragonglassGtdPlugin["getMailStatus"]>): string {
  if (status.state === "unavailable") return status.error ?? "Importing is unavailable on this device.";
  if (status.result && (status.state === "success" || status.state === "error" || status.state === "idle")) {
    const when = status.lastImport ? displayDateTime(new Date(status.lastImport)) : "completed";
    return `Last import ${when}. ${describeImport(status.result, status.error ?? "")}`;
  }
  if (status.state === "error") return status.error ?? "The last import failed.";
  if (status.state === "importing") return "Importing\u2026";
  if (status.state === "disabled") return "Email import is switched off.";
  return "Ready to import.";
}

function feedStatusText(status: ReturnType<DragonglassGtdPlugin["getFeedStatus"]>): string {
  if (status.state === "success") return `Last fetched ${status.lastFetch ? displayDateTime(new Date(status.lastFetch)) : "successfully"}.`;
  if (status.state === "error") return status.error ?? "The last fetch failed.";
  if (status.state === "fetching") return "Fetching…";
  if (status.state === "disabled") return "Feeds are switched off.";
  return "Ready to fetch.";
}

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function calendarStatusText(status: ReturnType<DragonglassGtdPlugin["getGoogleCalendarStatus"]>): string {
  if (status.state === "success") return `Last synced ${status.lastSuccess ? displayDateTime(new Date(status.lastSuccess)) : "successfully"}.`;
  if (status.state === "error") return status.error ?? "The last sync failed.";
  if (status.state === "syncing") return "Syncing…";
  if (status.state === "disabled") return "Sync is disabled.";
  return "Ready to sync.";
}

/** A list of calendar IDs, one per line. */
function calendarIdsSetting(sectionEl: HTMLElement, ids: readonly string[], save: (ids: string[]) => Promise<void>): Setting {
  return new Setting(sectionEl).addTextArea((text) => {
    text.inputEl.rows = 3;
    text.setPlaceholder("primary").setValue(ids.join("\n")).onChange((value) => save(parseCalendarIds(value)));
  });
}

/** Which app Life Atlas runs in, so the one from before can't be mistaken for it. */
function lifeAtlasStatus(part: LifeAtlasPart): string {
  const separate = part.separatePlugin();
  if (part.atlas) {
    return "Running inside Dragonglass: Oura, tags, calories, moods, the timeline and the reports."
      + (separate === "none" ? "" : separate === "off"
        ? " The old, separate Life Atlas plugin is switched off."
        : " ⚠ The old, separate Life Atlas plugin is switched on too. Switch it off under Community plugins.");
  }
  if (part.problem) return `⚠ Not running. ${part.problem}`;
  if (separate === "on") return "Switched off here. The old, separate Life Atlas plugin is running instead.";
  return "Switched off. It adds Oura, tags, calories, moods, a timeline and reports. Your data stays in the vault either way.";
}

/** "On", "Off", or "On, not set up" for a switched-on feature that still lacks something it needs. */
function onOff(enabled: boolean, ready = true): string {
  if (!enabled) return "Off";
  return ready ? "On" : "On, not set up";
}

/**
 * A folded section's heading, with the feature's state beside its name. It is read again when the
 * section is folded, since most fields save without redrawing the tab.
 */
function sectionSummary(section: HTMLDetailsElement, name: string, state: () => string): void {
  const summary = section.createEl("summary", { text: name, cls: "dg-settings-section-summary" });
  const label = summary.createSpan({ text: state(), cls: "dg-settings-section-state" });
  section.addEventListener("toggle", () => label.setText(state()));
}
