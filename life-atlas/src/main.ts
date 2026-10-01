import { Notice, Plugin } from "obsidian";
import { PROTOCOL_ACTION } from "./domain/oauth";
import { OuraApi } from "./oura/api";
import { OuraAuth } from "./oura/auth";
import { AuthorizationFlow } from "./oura/authFlow";
import { DEFAULT_SETTINGS, OuraSettingTab, type OuraSettings } from "./settings";
import { Core } from "./elm/core";
import { runSync } from "./sync";
import { localDay } from "./vault";

export default class OuraPlugin extends Plugin {
  override settings: OuraSettings = { ...DEFAULT_SETTINGS };
  auth!: OuraAuth;
  api!: OuraApi;
  core!: Core;
  private flow: AuthorizationFlow | null = null;
  private syncing = false;

  override async onload(): Promise<void> {
    await this.loadSettings();
    this.auth = new OuraAuth(this.app, () => this.settings, () => this.saveSettings());
    this.api = new OuraApi((force) => this.auth.accessToken(force));
    this.core = new Core();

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
      id: "connect",
      name: "Connect to Oura",
      callback: () => this.connect(),
    });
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
