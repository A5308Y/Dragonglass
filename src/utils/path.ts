import { normalizeVaultPath, safeName } from "obsidian-elm-kit";

// The generic path helpers live in obsidian-elm-kit; the GTD-specific ones are below.
export { baseName, isPathInDirectory, normalizeVaultPath, parentPath, safeName } from "obsidian-elm-kit";

/** The folder names this plugin generates for a Project, in the order it tries them. */
export function generatedFolderNames(title: string, id: string): [string, string] {
  const clean = safeName(title);
  return [clean, `${clean} - ${id.slice(-4)}`];
}

export function rawInboxId(path: string): string {
  let hash = 2_166_136_261;
  for (const character of normalizeVaultPath(path)) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return `RAW-${(hash >>> 0).toString(36).toUpperCase().padStart(7, "0")}`;
}
