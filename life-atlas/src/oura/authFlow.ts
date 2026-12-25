import type * as Http from "http";
import { type App, Modal, Notice, Platform, Setting } from "obsidian";
import { buildAuthorizeUrl, parseRedirect, redirectMode, type RedirectMode } from "../domain/oauth";
import type { OuraAuth } from "./auth";

const LOOPBACK_TIMEOUT_MS = 10 * 60_000;

/**
 * One sign-in attempt: opens Oura's consent page in the browser and waits for
 * the authorization code from the loopback server, the obsidian:// handler or
 * a pasted redirect URL, whichever comes first.
 */
export class AuthorizationFlow {
  private readonly state = randomState();
  private readonly mode: RedirectMode;
  private readonly url: string;
  private server: Http.Server | null = null;
  private modal: AuthorizeModal | null = null;
  private finished = false;

  constructor(
    private readonly app: App,
    private readonly auth: OuraAuth,
    private readonly redirectUri: string,
    scopes: string,
    private readonly onDone: (connected: boolean) => void,
  ) {
    const { clientId } = auth.credentials();
    this.mode = redirectMode(redirectUri);
    this.url = buildAuthorizeUrl({ clientId, redirectUri, scopes, state: this.state });
  }

  start(): void {
    // No local server on mobile; the redirect URL can still be pasted.
    if (this.mode === "loopback" && Platform.isDesktopApp) this.startServer();
    this.modal = new AuthorizeModal(this.app, this.mode, {
      openBrowser: () => window.open(this.url),
      submit: (text) => void this.handle(text),
      closed: () => this.finish(false),
    });
    this.modal.open();
    window.open(this.url);
  }

  /** Entry point for the protocol handler and the pasted URL. */
  async handle(input: string | Record<string, string>): Promise<void> {
    if (this.finished) return;
    const result = parseRedirect(input);
    if (result === null) {
      new Notice("No authorization code found in that input.");
      return;
    }
    if (result.kind === "error") {
      new Notice(`Oura authorization failed: ${result.description ?? result.error}`);
      this.close(false);
      return;
    }
    // A bare pasted code carries no state; a URL with the wrong one is stale or forged.
    if (result.state !== null && result.state !== this.state) {
      new Notice("Oura authorization state mismatch, please try again.");
      return;
    }
    try {
      await this.auth.exchangeCode(result.code);
      new Notice("Connected to Oura.");
      this.close(true);
    } catch (e) {
      new Notice(`Could not connect to Oura: ${(e as Error).message}`, 10_000);
    }
  }

  cancel(): void {
    this.close(false);
  }

  private close(connected: boolean): void {
    this.finish(connected);
    this.modal?.close();
  }

  private finish(connected: boolean): void {
    if (this.finished) return;
    this.finished = true;
    this.server?.close();
    this.server = null;
    this.onDone(connected);
  }

  private startServer(): void {
    const redirect = new URL(this.redirectUri);
    // Loaded here rather than imported, so the plugin still loads on mobile.
    const { createServer } = require("http") as typeof Http;
    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", this.redirectUri);
      if (reqUrl.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><title>Oura</title><body style='font-family:system-ui;padding:2em'>" +
          "<h2>Received the Oura authorization.</h2><p>You can close this tab and return to Obsidian.</p>",
      );
      void this.handle(Object.fromEntries(reqUrl.searchParams));
    });
    server.on("error", (e) => {
      new Notice(`Could not listen on ${redirect.host}: ${e.message}. Paste the redirect URL instead.`, 10_000);
    });
    server.listen(Number(redirect.port), redirect.hostname.replace(/^\[|\]$/g, ""));
    setTimeout(() => server.close(), LOOPBACK_TIMEOUT_MS);
    this.server = server;
  }
}

class AuthorizeModal extends Modal {
  private pasted = "";

  constructor(
    app: App,
    private readonly mode: RedirectMode,
    private readonly actions: { openBrowser: () => void; submit: (text: string) => void; closed: () => void },
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle("Connect to Oura");
    const { contentEl } = this;
    contentEl.createEl("p", {
      text:
        this.mode === "manual"
          ? "Sign in to Oura in your browser and allow access. The browser then goes to your redirect URL; " +
            "that page may fail to load, which is fine. Copy the full address from the address bar and paste it here."
          : "Sign in to Oura in your browser and allow access. Obsidian picks up the result automatically. " +
            "If it doesn't, paste the address the browser ended up on.",
    });

    new Setting(contentEl).setName("Redirect URL or code").addText((text) =>
      text.setPlaceholder("https://…?code=…&state=…").onChange((value) => (this.pasted = value)),
    );
    new Setting(contentEl)
      .addButton((b) => b.setButtonText("Open browser again").onClick(() => this.actions.openBrowser()))
      .addButton((b) =>
        b
          .setButtonText("Connect")
          .setCta()
          .onClick(() => this.actions.submit(this.pasted)),
      );
  }

  override onClose(): void {
    this.contentEl.empty();
    this.actions.closed();
  }
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
