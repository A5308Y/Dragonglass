import { Menu, type MenuItem } from "obsidian";
import type { DragonglassThemes } from "./themes";

const HORIZON = "dg-horizon";

/** `dom` and submenus are there, but Obsidian's published types don't mention them. */
const domOf = (menu: Menu) => (menu as Menu & { dom: HTMLElement }).dom;

/** A menu in the theme's look. On a Mac Obsidian leaves menus to the system, which can't be styled. */
export function themedMenu(themes: Pick<DragonglassThemes, "current"> | undefined): Menu {
  const menu = new Menu();
  return themes && themes.current !== "plain" ? dress(menu, themes.current === "shelter") : menu;
}

/** Turns an item of `menu` into a submenu with the same look. */
export function submenuOf(menu: Menu, item: MenuItem): Menu {
  const submenu = (item as MenuItem & { setSubmenu(): Menu }).setSubmenu();
  return domOf(menu).classList.contains(HORIZON) ? dress(submenu, domOf(menu).classList.contains("dg-shelter")) : submenu;
}

let openedFor: HTMLSelectElement | null = null;

/**
 * The choices of a `<select>` as a menu below it, with the current one ticked. It behaves like the system's list:
 * choosing tells the form, and the click that closes it does nothing else. That click would close the dialog behind,
 * with what was typed there, or press a button.
 */
export function selectMenu(select: HTMLSelectElement): void {
  // Obsidian has just closed the menu for this same press on its field.
  if (openedFor === select) return;
  openedFor = select;
  const doc = select.ownerDocument;
  const menu = dress(new Menu(), !!select.closest(".dg-shelter"));
  const dom = domOf(menu);
  for (const option of Array.from(select.options)) {
    menu.addItem((item) => item
      .setTitle(option.text)
      .setChecked(option.selected)
      .setDisabled(option.disabled)
      .onClick(() => {
        if (option.selected) return;
        select.value = option.value;
        for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true }));
      }));
  }
  const ignoreClick = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const press = (event: Event) => {
    if (!dom.contains(event.target as Node)) doc.addEventListener("click", ignoreClick, { capture: true, once: true });
  };
  doc.addEventListener("mousedown", press, true);
  menu.onHide(() => {
    select.focus();
    // Obsidian closes the menu before the press reaches `press`.
    window.setTimeout(() => {
      doc.removeEventListener("mousedown", press, true);
      if (openedFor === select) openedFor = null;
    });
  });
  const { left, bottom, width } = select.getBoundingClientRect();
  dom.style.minWidth = `${width}px`;
  menu.showAtPosition({ x: left, y: bottom + 4 }, doc);
}

function dress(menu: Menu, shelter: boolean): Menu {
  if (shelter) domOf(menu).classList.add("dg-shelter");
  domOf(menu).classList.add(HORIZON);
  return menu.setUseNativeMenu(false);
}
