import { Platform, type App, type Plugin, type View } from "obsidian";
import type { GtdChange } from "../domain/usage-log";
import { isPathInDirectory } from "../utils/path";
import { SOUND_EXTENSIONS } from "../sitting/folder-sound";
import { changeCue, fileCue, SOUND_LEVELS, soundLevel, type SoundLevel } from "./cues";
import { MenuSounds } from "./menu-sounds";
import { MusicPlayer } from "./music-player";
import { moodOf } from "./shuffle";
import { PLAIN_THEME, resolveAssets, themeClass, type Cue, type Theme } from "./theme";
import { THEMES } from "./themes";

/** All per device: a phone in a pocket wants other sounds than a Mac at a desk. */
const THEME_KEY = "dragonglass-theme";
const SOUND_KEY = "dragonglass-menu-sounds";
const MUSIC_KEY = "dragonglass-theme-music";
/** How loud the music was before it was turned off, for turning it on again. */
const MUSIC_BEFORE_KEY = "dragonglass-theme-music-before";

/** Where Dragonglass draws, as opposed to the rest of Obsidian. */
const OURS = '.workspace-leaf-content[data-type^="dragonglass-"], .dg-modal-shell, .dg-button-scope';
const PRESSABLE = 'button, select, summary, [role="button"], [tabindex="0"], input[type="checkbox"], .clickable-icon, .modal-close-button';
const LEAVES = ".modal-close-button, .mod-cancel, .dg-decide-later";

/** What the music needs to know of a Sitting; `quiet` when it plays a sound of its own. */
export interface SittingState {
  running: boolean;
  quiet: boolean;
}

/** Puts the chosen theme on every window and plays its sounds and its music. */
export class ThemeSwitch {
  private readonly documents = new Set<Document>();
  private readonly styles = new Map<Document, HTMLStyleElement>();
  private readonly sounds = new MenuSounds((theme) => this.ownSounds(theme));
  private readonly music = new MusicPlayer();
  private shown: View | null = null;
  private theme: Theme | null;
  private css = "";
  private urls: string[] = [];
  private hovered: Element | null = null;

  constructor(private readonly app: App, private readonly sitting: () => SittingState) {
    this.theme = this.stored();
  }

  get id(): string { return this.theme?.id ?? PLAIN_THEME.id; }

  get level(): SoundLevel { return soundLevel(this.app.loadLocalStorage(SOUND_KEY)); }

  /** A phone starts without music: it would play out loud wherever it is opened. */
  get musicLevel(): SoundLevel { return soundLevel(this.app.loadLocalStorage(MUSIC_KEY), Platform.isMobile ? "off" : "normal"); }

  /** Where the vault can hold sounds that replace the theme's. */
  get soundFolder(): string { return this.theme ? soundFolder(this.theme) : ""; }

  get hasMusic(): boolean { return Boolean(this.theme?.music); }

  /** Whether the theme shows a report when a Sitting ends. */
  get reports(): boolean { return this.theme?.report === true; }

  /** Whether the theme sounds an Action's end itself, so that the plain chime isn't needed. */
  get soundsDone(): boolean { return this.sounds.on && Boolean(this.theme?.sounds.done); }

  start(plugin: Plugin): void {
    this.prepare();
    this.follow(plugin, document);
    plugin.app.workspace.iterateAllLeaves((leaf) => this.follow(plugin, leaf.view.containerEl.ownerDocument));
    plugin.registerEvent(this.app.workspace.on("window-open", ({ doc }) => this.follow(plugin, doc)));
    plugin.registerEvent(this.app.workspace.on("window-close", ({ doc }) => {
      this.documents.delete(doc);
      this.styles.delete(doc);
    }));
    this.shown = this.app.workspace.getMostRecentLeaf()?.view ?? null;
    plugin.registerEvent(this.app.workspace.on("active-leaf-change", () => this.showActive()));
    const changed = ({ path }: { path: string }) => {
      if (this.theme && isPathInDirectory(path, soundFolder(this.theme))) this.sounds.reload();
    };
    plugin.registerEvent(this.app.vault.on("create", changed));
    plugin.registerEvent(this.app.vault.on("modify", changed));
    plugin.registerEvent(this.app.vault.on("delete", changed));
    plugin.registerEvent(this.app.vault.on("rename", (file, path) => {
      changed(file);
      changed({ path });
    }));
    plugin.registerDomEvent(document, "visibilitychange", () => this.score());
    plugin.register(() => {
      this.theme = null;
      this.prepare();
      this.music.close();
      for (const target of this.documents) this.dress(target);
    });
  }

  choose(id: string): void {
    this.theme = THEMES.find((theme) => theme.id === id) ?? null;
    this.app.saveLocalStorage(THEME_KEY, this.theme?.id ?? null);
    this.prepare();
    for (const target of this.documents) this.dress(target);
    this.sounds.wake();
    this.score();
  }

  /** For the command: the next theme in the list, and Dragonglass's own look after the last. Returns its name. */
  next(): string {
    const all = [PLAIN_THEME, ...THEMES];
    const next = all[(all.findIndex(({ id }) => id === this.id) + 1) % all.length]!;
    this.choose(next.id);
    return next.name;
  }

  chooseLevel(level: SoundLevel): void {
    this.app.saveLocalStorage(SOUND_KEY, level);
    this.sounds.use(this.theme, SOUND_LEVELS[level].gain);
    this.sounds.wake();
    this.cue("select");
  }

  /**
   * Takes note of the view in front. Obsidian doesn't report an open tab that is only revealed (see `UsageLog.showActive`),
   * so whoever reveals one calls this.
   */
  showActive(): void {
    const view = this.app.workspace.getMostRecentLeaf()?.view ?? null;
    if (view === this.shown) return;
    this.shown = view;
    if (view?.getViewType().startsWith("dragonglass-")) this.cue("view");
    this.score();
  }

  chooseMusicLevel(level: SoundLevel): void {
    if (level === "off" && this.musicLevel !== "off") this.app.saveLocalStorage(MUSIC_BEFORE_KEY, this.musicLevel);
    this.app.saveLocalStorage(MUSIC_KEY, level);
    this.music.use(this.theme?.music ?? null, SOUND_LEVELS[level].gain);
    this.music.wake();
    this.score();
  }

  /** For the command: turns the music off, or on again as loud as it was. Returns what to tell the person. */
  toggleMusic(): string {
    const on = this.musicLevel === "off";
    this.chooseMusicLevel(on ? soundLevel(this.app.loadLocalStorage(MUSIC_BEFORE_KEY)) : "off");
    return on ? "Music on" : "Music off";
  }

  /** For the command: the next music track. Returns what to tell the person. */
  async nextTrack(): Promise<string> {
    if (this.musicLevel === "off") return "The music is off on this device. The command “Stop or start music” turns it on.";
    const name = await this.music.skip();
    return name ? `Now playing: ${name}` : "Music plays while a Dragonglass view is in front, and not over a Sitting's own sound.";
  }

  cue(cue: Cue, step?: number): void { this.sounds.play(cue, step); }

  /** Music plays while a Dragonglass view is in front; which mix depends on the view and on a running Sitting. */
  score(): void {
    this.music.want(document.hidden ? null : moodOf(this.shown?.getViewType() ?? null, this.sitting()));
  }

  /** A Sitting begins: the gate closes on what was there and opens again, with its intention in between. */
  launch(intention: string): void {
    this.cue("launch");
    const { theme } = this;
    if (!theme?.gate || activeWindow.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = activeDocument;
    const gate = target.createElement("div");
    gate.className = "dg-theme-gate";
    gate.setAttribute("aria-hidden", "true");
    const title = target.createElement("p");
    title.textContent = intention;
    gate.append(title);
    target.body.append(gate);
    window.setTimeout(() => gate.remove(), theme.gate);
  }

  /** A change the repository made to a note. */
  changed(change: GtdChange): void {
    const cue = changeCue(change);
    if (cue) this.cue(cue);
  }

  /** Sounds the person put in the vault for a theme, by the moment their names say. */
  private async ownSounds(theme: Theme): Promise<Map<Cue, ArrayBuffer[]>> {
    const folder = soundFolder(theme);
    const sounds = new Map<Cue, ArrayBuffer[]>();
    const files = this.app.vault.getFiles()
      .filter((file) => SOUND_EXTENSIONS.has(file.extension.toLowerCase()) && isPathInDirectory(file.path, folder))
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    for (const file of files) {
      const cue = fileCue(file.basename);
      if (cue) sounds.set(cue, [...sounds.get(cue) ?? [], await this.app.vault.readBinary(file)]);
    }
    return sounds;
  }

  private stored(): Theme | null {
    const id = this.app.loadLocalStorage(THEME_KEY) as unknown;
    return THEMES.find((theme) => theme.id === id) ?? null;
  }

  /** Builds the theme's stylesheet and takes back the files of the one before. */
  private prepare(): void {
    const old = this.urls;
    this.urls = [];
    const { theme } = this;
    this.css = theme ? resolveAssets(theme.css, (name) => {
      const file = theme.files[name];
      if (!file) return undefined;
      const url = URL.createObjectURL(new Blob([file.bytes], { type: file.type }));
      this.urls.push(url);
      return url;
    }) : "";
    for (const url of old) URL.revokeObjectURL(url);
    this.sounds.use(theme, SOUND_LEVELS[this.level].gain);
    this.music.use(theme?.music ?? null, SOUND_LEVELS[this.musicLevel].gain);
  }

  private dress(target: Document): void {
    this.styles.get(target)?.remove();
    this.styles.delete(target);
    for (const { id } of THEMES) target.body.classList.toggle(themeClass(id), id === this.theme?.id);
    if (!this.theme) return;
    const style = target.createElement("style");
    style.textContent = this.css;
    target.head.append(style);
    this.styles.set(target, style);
  }

  private follow(plugin: Plugin, target: Document): void {
    if (this.documents.has(target)) return;
    this.documents.add(target);
    this.dress(target);
    const passive = { capture: true, passive: true };
    for (const event of ["pointerdown", "keydown"] as const) plugin.registerDomEvent(target, event, () => this.wake(), passive);
    plugin.registerDomEvent(target, "pointerover", (event) => {
      if (event.pointerType !== "touch") this.reach(event.target);
    }, passive);
    plugin.registerDomEvent(target, "focusin", (event) => {
      if ((event.target as Element).matches(":focus-visible")) this.reach(event.target);
    }, passive);
    plugin.registerDomEvent(target, "click", (event) => {
      const pressed = this.sounds.on ? pressable(event.target) : null;
      if (pressed) this.cue(pressed.matches(LEAVES) ? "back" : "select");
    }, passive);
    // Obsidian adds a dialog to the body and tells nobody.
    const dialogs = new MutationObserver((records) => {
      if (!this.sounds.on) return;
      for (const { addedNodes, removedNodes } of records) {
        const opened = dialogIn(addedNodes);
        if (opened) this.cue(opened.querySelector(".mod-warning") ? "alert" : "open");
        else if (dialogIn(removedNodes)) this.cue("back");
      }
    });
    dialogs.observe(target.body, { childList: true });
    plugin.register(() => dialogs.disconnect());
  }

  private wake(): void {
    this.sounds.wake();
    this.music.wake();
  }

  private reach(target: EventTarget | null): void {
    const reached = this.sounds.on ? pressable(target) : null;
    if (reached === this.hovered) return;
    this.hovered = reached;
    if (reached) this.cue("hover");
  }
}

/** Where someone's own sounds for a theme are: in the vault, since not every licence allows them in the repository. */
function soundFolder(theme: { name: string }): string {
  return `Dragonglass/Menu Sounds/${theme.name}`;
}

function pressable(target: EventTarget | null): Element | null {
  const element = (target as Element | null)?.closest?.(PRESSABLE) ?? null;
  return element?.closest(OURS) && !element.matches(":disabled") ? element : null;
}

function dialogIn(nodes: NodeList): Element | null {
  for (const node of Array.from(nodes)) {
    if (node.nodeType !== 1) continue;
    const dialog = (node as Element).querySelector(".dg-modal-shell, .dg-button-scope");
    if (dialog) return dialog;
  }
  return null;
}
