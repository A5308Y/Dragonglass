import { Notice, Plugin, TFile } from "obsidian";
import { PROTOCOL_ACTION } from "./domain/oauth";
import { OuraApi } from "./oura/api";
import { OuraAuth } from "./oura/auth";
import { AuthorizationFlow } from "./oura/authFlow";
import { DEFAULT_SETTINGS, OuraSettingTab, type OuraSettings } from "./settings";
import { Core } from "./elm/core";
import { runSync } from "./sync";
import { TagStore } from "./tagStore";
import { TagModal } from "./ui/tagModal";
import { localDay } from "./vault";

export default class OuraPlugin extends Plugin {
  override settings: OuraSettings = { ...DEFAULT_SETTINGS };
  auth!: OuraAuth;
  api!: OuraApi;
  core!: Core;
  tags!: TagStore;
  private flow: AuthorizationFlow | null = null;
  private syncing = false;

  override async onload(): Promise<void> {
    await this.loadSettings();
    this.auth = new OuraAuth(this.app, () => this.settings, () => this.saveSettings());
    this.api = new OuraApi((force) => this.auth.accessToken(force));
    this.core = new Core();
    this.tags = new TagStore(this.app, this.core, () => this.settings.tagsFile);

    this.addSettingTab(new OuraSettingTab(this.app, this));
    this.registerObsidianProtocolHandler(PROTOCOL_ACTION, (params) => {
      if (this.flow) void this.flow.handle(params as Record<string, string>);
      else new Notice("No Oura sign-in in progress.");
    });

    this.addCommand({
      id: "import",
      name: "Import Oura data",
      callback: () => void this.sync(),
    });
    this.addCommand({
      id: "add-tag",
      name: "Add tag",
      callback: () => new TagModal(this.app, this.tags).open(),
    });
    this.addCommand({
      id: "connect",
      name: "Connect to Oura",
      callback: () => this.connect(),
    });

    // Tags may change on disk through file sync; merge them in when they do.
    const onFileChange = (file: unknown) => {
      if (file instanceof TFile && this.tags.isTagFile(file)) void this.loadTags();
    };
    this.app.workspace.onLayoutReady(() => {
      void this.loadTags();
      this.registerEvent(this.app.vault.on("create", onFileChange));
      this.registerEvent(this.app.vault.on("modify", onFileChange));
    });
  }

  private async loadTags(): Promise<void> {
    try {
      await this.tags.load();
    } catch (e) {
      console.error("Oura: could not read tags", e);
      new Notice(`Could not read ${this.settings.tagsFile}: ${(e as Error).message}`, 10_000);
    }
  }

  override onunload(): void {
    this.flow?.cancel();
  }

  connect(onDone?: () => void): void {
    this.flow?.cancel();
    try {
      this.flow = new AuthorizationFlow(this.app, this.auth, this.settings.redirectUri, this.settings.scopes, () => {
        this.flow = null;
        onDone?.();
      });
    } catch (e) {
      new Notice((e as Error).message);
      return;
    }
    this.flow.start();
  }

  async sync(): Promise<void> {
    if (this.syncing) {
      new Notice("Oura import is already running.");
      return;
    }
    if (!this.auth.isConnected()) {
      new Notice("Not connected to Oura yet. Connect in the plugin settings.");
      return;
    }
    this.syncing = true;
    const progress = new Notice("Importing Oura data…", 0);
    try {
      const result = await runSync(this.app, this.core, this.api, this.settings, localDay());
      await this.saveSettings();
      const counts = Object.entries(result.counts)
        .map(([name, n]) => `${name}: ${n}`)
        .join(", ");
      const failed = result.failed.map((f) => `\n${f.collection} failed: ${f.message}`).join("");
      new Notice(
        `Oura ${result.window.start} → ${result.window.end}\n${counts}\n` +
          `${result.filesWritten} file(s) updated.${failed}`,
        failed ? 15_000 : 6_000,
      );
    } catch (e) {
      console.error("Oura import failed", e);
      new Notice(`Oura import failed: ${(e as Error).message}`, 10_000);
    } finally {
      progress.hide();
      this.syncing = false;
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<OuraSettings> | null) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
