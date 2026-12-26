import { MarkdownView, Notice, Platform, setIcon, type ItemView, type Plugin } from "obsidian";
import { VIEW_GUIDE, type ViewLinkName } from "../domain/view-links";
import type { SittingService } from "../sitting/sitting-service";
import { HorizonAudio, type HorizonSound, type ShelterAudioFiles } from "./horizon-audio";
import { musicScene } from "./horizon-music";
import { selectMenu, themedMenu } from "./menus";

declare const __DRAGONGLASS_HORIZON__: string;
declare const __DRAGONGLASS_SUNRISE__: string;
declare const __DRAGONGLASS_SHELTER__: string;
declare const __DRAGONGLASS_SHELTER_CLEAR__: string;
declare const __DRAGONGLASS_SHELTER_AUDIO__: ShelterAudioFiles;
const STORAGE_KEY = "dragonglass-theme";
const DEMO_KEY = "dragonglass-horizon-demo";
export const THEMES = { plain: "Plain", horizon: "Horizon", shelter: "Shelter" } as const;
export type Theme = keyof typeof THEMES;
const nextTheme: Record<Theme, Theme> = { plain: "horizon", horizon: "shelter", shelter: "plain" };

export function themeFrom(value: unknown): Theme {
  return value === "horizon" || value === "shelter" ? value : "plain";
}
/** What tells Dragonglass's own dialogs from Obsidian's and other plugins': the kit's two classes, and ours for a search. */
const OWN_DIALOG = ".dg-modal-shell, .dg-button-scope, .dg-prompt";
const NOTICES = "dg-horizon-notices";
const primary = ["today", "inbox", "board", "projects", "review"] as const;
const destinations = new Map<ViewLinkName, string>([["today", "Today"], ["next", "What to do next?"]]);
for (const group of VIEW_GUIDE) for (const entry of group.views) destinations.set(entry.view, entry.name);

type Pane = { type: string; refresh: () => void; switcher?: HTMLElement | undefined; bar?: HTMLElement; observer?: MutationObserver };

/** What Life Atlas adds, for as long as it is switched on. */
export interface ThemedExtras {
  views: () => readonly { type: string; name: string; open: () => void }[];
  /** Opens the check-in, which is asked in every view. */
  checkIn: () => void;
  /** Whether a note is one of its reports, which are drawn by Obsidian but belong to us. */
  isReport: (path: string) => boolean;
}

/** The dialog or search in what Obsidian just put on, or took off, the page. */
function dialogIn(node: Node): HTMLElement | null {
  return node.instanceOf(HTMLElement) ? node.querySelector<HTMLElement>(":scope > :is(.modal, .prompt)") : null;
}

/** A sibling of the Elm root. Changing presentation never replaces an editor or its draft. */
export class DragonglassThemes {
  private panes = new Map<HTMLElement, Pane>();
  private audio: HorizonAudio;
  private selected: Theme;
  private reports = new Map<HTMLElement, () => void>();
  private modals = new Map<HTMLElement, () => void>();
  private timer?: number;
  private sittingId: string | undefined;

  constructor(
    private readonly plugin: Plugin,
    private readonly types: Record<ViewLinkName, string>,
    private readonly open: (name: ViewLinkName) => void,
    private readonly capture: () => void,
    private readonly sitting: Pick<SittingService, "getStore" | "subscribe">,
    private readonly extras: ThemedExtras = { views: () => [], checkIn: () => undefined, isReport: () => false },
  ) {
    const { app } = plugin;
    // Retain a previous demo choice until the first explicit theme selection.
    const stored = app.loadLocalStorage(STORAGE_KEY);
    this.selected = stored == null && app.loadLocalStorage(DEMO_KEY) === true ? "horizon" : themeFrom(stored);
    this.audio = this.createAudio();
    plugin.registerEvent(app.workspace.on("active-leaf-change", this.sync));
    plugin.registerEvent(app.workspace.on("layout-change", this.sync));
    plugin.registerEvent(app.workspace.on("file-open", this.sync));
    plugin.registerDomEvent(document, "visibilitychange", this.sync);
    for (const type of ["click", "keydown"] as const) {
      plugin.registerDomEvent(document, type, () => this.audio.touched(), { capture: true });
    }
    this.watch(document);
    plugin.registerEvent(app.workspace.on("window-open", (_, win) => this.watch(win.document)));
    plugin.register(sitting.subscribe(this.sync));
    plugin.register(() => {
      window.clearInterval(this.timer);
      for (const [root, pane] of this.panes) this.clear(root, pane);
      this.panes.clear();
      this.reports.clear();
      for (const modal of this.modals.keys()) this.dress(modal, "plain");
      this.modals.clear();
      document.body.classList.remove(NOTICES);
      document.body.classList.remove("dg-shelter-notices");
      this.audio.destroy();
    });
    this.update();
  }

  private createAudio(): HorizonAudio {
    const { app, manifest } = this.plugin;
    const shelter = this.current === "shelter";
    const key = shelter ? "dragonglass-shelter-sound" : "dragonglass-horizon-sound";
    const stored = app.loadLocalStorage(key) as Partial<HorizonSound> | null;
    const sound: HorizonSound = { music: stored?.music === true, effects: stored?.effects === true };
    if (shelter) sound.rain = stored?.rain === true;
    const dir = manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`;
    return new HorizonAudio(app.vault.adapter, dir + "/" + this.current, message => new Notice(message),
      undefined, undefined, sound, value => app.saveLocalStorage(key, value),
      shelter ? __DRAGONGLASS_SHELTER_AUDIO__ : undefined);
  }

  get current(): Theme { return this.selected; }

  /** The bright backdrop for All clear and finished Projects. */
  get sunrise(): string {
    return this.current === "shelter" ? __DRAGONGLASS_SHELTER_CLEAR__ : __DRAGONGLASS_SUNRISE__;
  }

  private dress(element: HTMLElement, theme: Theme): void {
    element.classList.toggle("dg-horizon", theme !== "plain");
    element.classList.toggle("dg-shelter", theme === "shelter");
  }

  playFinish(): boolean {
    if (this.current === "plain") return false;
    if (this.audio.projectFinished()) return true;
    if (!this.audio.effects) return false;
    this.audio.cue("confirm");
    return true;
  }

  toggle(): void {
    this.select(nextTheme[this.current]);
  }

  select(theme: Theme): void {
    if (theme === this.current) return;
    this.plugin.app.saveLocalStorage(STORAGE_KEY, theme);
    this.audio.destroy();
    this.selected = theme;
    this.audio = this.createAudio();
    this.update();
    for (const modal of this.modals.keys()) this.dress(modal, theme);
    for (const [root, pane] of this.panes) {
      this.decorate(root, pane);
      if (pane.type === this.types.today) pane.refresh();
    }
  }

  private update(): void {
    window.clearInterval(this.timer);
    if (this.current !== "plain") {
      const name = THEMES[this.current];
      void this.audio.load().catch(() => new Notice(`Could not read ${name} audio.`));
      this.timer = window.setInterval(() => {
        for (const { bar } of this.panes.values()) {
          const time = bar?.querySelector("time");
          if (time) time.textContent = this.date();
        }
      }, 30_000);
    }
    this.sync();
  }

  /** Goes by what is open now; also for the plugin to call once Life Atlas is there or gone. */
  readonly sync = (): void => {
    this.findReports();
    const leaf = this.plugin.app.workspace.activeLeaf;
    const type = leaf?.view.getViewType();
    const inView = leaf && type && (Object.values(this.types).includes(type) || this.panes.has((leaf.view as ItemView).contentEl));
    const themed = Boolean(this.current !== "plain" && inView);
    // Everyone's notices share one place and carry no name, so they go by what is behind them.
    document.body.classList.toggle(NOTICES, themed);
    document.body.classList.toggle("dg-shelter-notices", themed && this.current === "shelter");
    const { active, sessions } = this.sitting.getStore();
    const returned = this.sittingId && !active && sessions.some(session => session.id === this.sittingId);
    this.sittingId = active?.id;
    if (!themed || document.hidden) return this.audio.setActive(false);
    if (active) return this.audio.setActive(false, "sitting");
    const projects = type === this.types.projects || type === this.types.review || type === this.types.someday;
    const state = leaf?.view.containerEl?.querySelector<HTMLElement>(".dg-day-view, .dg-inbox-view")?.dataset;
    this.audio.sceneChanged(musicScene(projects, state));
    if (returned) this.audio.setActive(true, "return");
    else this.audio.setActive(true);
  };

  /** A report is a note in Obsidian's own view, which shows another note a moment later: the theme comes and goes with it. */
  private findReports(): void {
    const open = new Set<HTMLElement>();
    for (const { view } of this.plugin.app.workspace.getLeavesOfType("markdown")) {
      if (!(view instanceof MarkdownView) || !view.file || !this.extras.isReport(view.file.path)) continue;
      open.add(view.contentEl);
      if (this.reports.has(view.contentEl)) continue;
      const pane: Pane = { type: "markdown", refresh: () => undefined };
      this.panes.set(view.contentEl, pane);
      this.reports.set(view.contentEl, () => this.unmount(view.contentEl, pane));
      this.decorate(view.contentEl, pane);
    }
    for (const [root, unmount] of this.reports) {
      if (open.has(root)) continue;
      this.reports.delete(root);
      unmount();
    }
  }

  /**
   * Dialogs open outside our views, some from the kit, so they are met where Obsidian puts them: every one of ours
   * gets the theme without having to ask for it. Dropdowns are drawn by the system, so Horizon shows a menu instead.
   */
  private watch(doc: Document): void {
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of Array.from(change.addedNodes)) {
          const dialog = dialogIn(node);
          if (dialog && (dialog.matches(OWN_DIALOG) || dialog.querySelector(OWN_DIALOG))) this.mountModal(dialog);
        }
        for (const node of Array.from(change.removedNodes)) {
          const dialog = dialogIn(node);
          if (dialog) this.modals.get(dialog)?.();
        }
      }
    });
    observer.observe(doc.body, { childList: true });
    this.plugin.register(() => observer.disconnect());
    // A phone or tablet has its own picker for these, made for fingers.
    if (Platform.isMobile) return;
    this.plugin.registerDomEvent(doc, "mousedown", (event) => {
      if (event.button === 0) this.openSelect(event);
    });
    this.plugin.registerDomEvent(doc, "keydown", (event) => {
      if ([" ", "ArrowDown", "ArrowUp"].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) this.openSelect(event);
    });
  }

  private openSelect(event: Event): void {
    const select = (event.target as Element | null)?.closest?.<HTMLSelectElement>("select");
    if (!select || select.disabled || !select.closest(".dg-horizon")) return;
    event.preventDefault();
    select.focus();
    selectMenu(select);
  }

  mountModal(modal: HTMLElement): () => void {
    const unmount = () => { this.modals.delete(modal); };
    this.modals.set(modal, unmount);
    this.dress(modal, this.current);
    return unmount;
  }

  /** Life Atlas's views, which have nothing to draw anew. A phone's title bar has no room for one more icon. */
  mountView(view: ItemView): void {
    const switcher = Platform.isPhone ? undefined : view.addAction("palette", "Switch Dragonglass theme", () => this.toggle());
    view.register(this.mount(view.contentEl, view.getViewType(), switcher, () => undefined));
  }

  mount(root: HTMLElement, type: string, switcher: HTMLElement | undefined, refresh: () => void): () => void {
    const pane: Pane = { type, switcher, refresh };
    this.panes.set(root, pane);
    this.decorate(root, pane);
    this.sync();
    return () => this.unmount(root, pane);
  }

  private unmount(root: HTMLElement, pane: Pane): void {
    this.clear(root, pane);
    this.panes.delete(root);
    if (!this.panes.size) this.audio.setActive(false);
  }

  private clear(root: HTMLElement, pane: Pane): void {
    pane.observer?.disconnect();
    delete pane.observer;
    pane.bar?.remove();
    delete pane.bar;
    this.dress(root, "plain");
    root.style.removeProperty("--dg-horizon-art");
    root.style.removeProperty("--dg-horizon-sunrise");
    root.removeEventListener("click", this.onClick, true);
  }

  private onClick = (event: MouseEvent): void => {
    const target = (event.target as Element | null)?.closest("button");
    if (!target || target.disabled || target.closest(".dg-horizon-bar")) return;
    this.audio.cue(target.matches(".mod-cta, .dg-day-decide") ? "confirm" : "select");
  };

  private date(): string {
    return new Date().toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  private decorate(root: HTMLElement, pane: Pane): void {
    const next = THEMES[nextTheme[this.current]];
    pane.switcher?.setAttribute("aria-label", `Switch to ${next} theme`);
    if (pane.bar) this.clear(root, pane);
    if (this.current === "plain") return;
    this.dress(root, this.current);
    // Elm owns these two values, including the exact rule for sunrise. Observe
    // just the attributes, so typing and one-second timer updates cost nothing.
    if (pane.type === this.types.today || pane.type === this.types.inbox) {
      pane.observer = new MutationObserver(changes => {
        const view = this.plugin.app.workspace.activeLeaf?.view;
        if (!view?.containerEl.contains(root)) return;
        this.sync();
        // A tab can retain "sunrise" all day. Score the actual change only.
        if (changes.some(change => change.attributeName === "data-dg-clear"
          && (change.target as HTMLElement).dataset.dgClear === "sunrise")) this.audio.sunrise();
      });
      pane.observer.observe(root, { subtree: true, attributeFilter: ["data-dg-decisions", "data-dg-clear"] });
    }
    const art = this.current === "shelter" ? __DRAGONGLASS_SHELTER__ : __DRAGONGLASS_HORIZON__;
    root.style.setProperty("--dg-horizon-art", `url("${art}")`);
    if (pane.type === this.types.today) root.style.setProperty("--dg-horizon-sunrise", `url("${this.sunrise}")`);
    root.addEventListener("click", this.onClick, true);
    const bar = pane.bar = root.createEl("nav", { cls: "dg-horizon-bar", attr: { "aria-label": "Dragonglass" } });
    root.prepend(bar);
    bar.createSpan({ cls: "dg-horizon-brand", text: "Dragonglass" });
    const button = (text: string, run: (event: MouseEvent) => void, icon?: string) => {
      const el = bar.createEl("button", { cls: "dg-flat-button", attr: { "aria-label": text, title: text } });
      if (icon) setIcon(el, icon);
      else el.textContent = text;
      el.addEventListener("click", run);
      return el;
    };
    const go = (key: ViewLinkName) => {
      this.audio.cue("open");
      this.open(key);
    };
    for (const key of primary) {
      const el = button(key === "review" ? "Review" : destinations.get(key)!, () => go(key));
      el.dataset.view = key;
      if (this.types[key] === pane.type) el.setAttribute("aria-current", "page");
    }
    button("All views", event => {
      const menu = themedMenu(this);
      for (const [key, name] of destinations) {
        menu.addItem(item => item.setTitle(name).setChecked(pane.type === this.types[key]).onClick(() => go(key)));
      }
      const extras = this.extras.views();
      if (extras.length) menu.addSeparator();
      for (const { type, name, open } of extras) {
        menu.addItem(item => item.setTitle(name).setChecked(pane.type === type).onClick(() => {
          this.audio.cue("open");
          open();
        }));
      }
      menu.showAtMouseEvent(event);
    }, "layout-grid");
    bar.createEl("time", { text: this.date() });
    button("Check in", () => { this.audio.cue("open"); this.extras.checkIn(); }, "smile");
    button("Quick Capture", () => { this.audio.cue("open"); this.capture(); }, "plus");
    button(`${THEMES[this.current]} sound and theme options`, event => {
      const menu = themedMenu(this)
        .addItem(item => item.setTitle("Background music").setChecked(this.audio.music).onClick(() => this.audio.toggle("music")));
      if (this.current === "shelter") {
        menu.addItem(item => item.setTitle("Rain ambience").setChecked(this.audio.rain).onClick(() => this.audio.toggle("rain")));
      }
      menu.addItem(item => item.setTitle("Sound effects").setChecked(this.audio.effects).onClick(() => this.audio.toggle("effects")));
      if (this.current === "horizon") {
        menu.addItem(item => item.setTitle("Import Horizon audio…").onClick(() => this.importAudio(root.ownerDocument)));
      }
      menu.addSeparator();
      for (const key of Object.keys(THEMES) as Theme[]) {
        if (key !== this.current) menu.addItem(item =>
          item.setTitle(`Switch to ${THEMES[key]} theme`).setIcon("palette").onClick(() => this.select(key)));
      }
      menu.showAtMouseEvent(event);
    }, "audio-lines");
  }

  private importAudio(doc: Document): void {
    const audio = this.audio;
    const input = doc.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".wav";
    input.hidden = true;
    doc.body.append(input);
    input.oncancel = () => input.remove();
    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      input.remove();
      void audio.import(files).catch(() => new Notice("Could not save Horizon audio in the plugin folder."));
    };
    input.click();
  }
}
