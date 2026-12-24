import type { App, Plugin } from "obsidian";
import type { GtdChange } from "../domain/usage-log";
import { changeCue, SOUND_LEVELS, soundLevel, type SoundLevel } from "./cues";
import { MenuSounds } from "./menu-sounds";
import { PLAIN_THEME, resolveAssets, themeClass, type Cue, type Theme } from "./theme";
import { THEMES } from "./themes";

/** Both per device: a phone in a pocket wants other sounds than a Mac at a desk. */
const THEME_KEY = "dragonglass-theme";
const SOUND_KEY = "dragonglass-menu-sounds";

/** Where Dragonglass draws, as opposed to the rest of Obsidian. */
const OURS = '.workspace-leaf-content[data-type^="dragonglass-"], .dg-modal-shell, .dg-button-scope';
const PRESSABLE = 'button, select, summary, [role="button"], [tabindex="0"], input[type="checkbox"], .clickable-icon, .modal-close-button';
const LEAVES = ".modal-close-button, .mod-cancel, .dg-decide-later";

/** Puts the chosen theme on every window and plays its sounds. */
export class ThemeSwitch {
  private readonly documents = new Set<Document>();
  private readonly styles = new Map<Document, HTMLStyleElement>();
  private readonly sounds = new MenuSounds();
  private theme: Theme | null;
  private css = "";
  private urls: string[] = [];
  private hovered: Element | null = null;

  constructor(private readonly app: App) {
    this.theme = this.stored();
  }

  get id(): string { return this.theme?.id ?? PLAIN_THEME.id; }

  get level(): SoundLevel { return soundLevel(this.app.loadLocalStorage(SOUND_KEY)); }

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
    let shown = this.app.workspace.getMostRecentLeaf()?.view;
    plugin.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (!leaf || leaf.view === shown) return;
      shown = leaf.view;
      if (shown.getViewType().startsWith("dragonglass-")) this.cue("open");
    }));
    plugin.register(() => {
      this.theme = null;
      this.prepare();
      for (const target of this.documents) this.dress(target);
    });
  }

  choose(id: string): void {
    this.theme = THEMES.find((theme) => theme.id === id) ?? null;
    this.app.saveLocalStorage(THEME_KEY, this.theme?.id ?? null);
    this.prepare();
    for (const target of this.documents) this.dress(target);
    this.sounds.wake();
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

  cue(cue: Cue): void { this.sounds.play(cue); }

  /** A change the repository made to a note. */
  changed(change: GtdChange): void {
    const cue = changeCue(change);
    if (cue) this.cue(cue);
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
    for (const event of ["pointerdown", "keydown"] as const) plugin.registerDomEvent(target, event, () => this.sounds.wake(), passive);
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

  private reach(target: EventTarget | null): void {
    const reached = this.sounds.on ? pressable(target) : null;
    if (reached === this.hovered) return;
    this.hovered = reached;
    if (reached) this.cue("hover");
  }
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
