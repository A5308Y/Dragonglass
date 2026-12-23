import { normalizePath, type App, type TFile } from "obsidian";

/**
 * Remembers a note as it is, to put it back byte for byte at its old path however it was
 * changed, renamed or trashed since. Call `changed` once the change is written: a note edited
 * again after that is left alone rather than overwritten.
 */
export async function rememberNote(app: App, file: TFile): Promise<{ changed(): Promise<void>; restore(): Promise<void> }> {
  const path = file.path;
  const before = await app.vault.readBinary(file);
  let after: ArrayBuffer | null = null;
  const current = () => app.vault.getAbstractFileByPath(file.path) === file;
  return {
    async changed() {
      after = current() ? await app.vault.readBinary(file) : null;
    },
    async restore() {
      if (current()) {
        if (after && !sameBytes(after, await app.vault.readBinary(file))) throw new Error(`“${file.basename}” was edited since.`);
        await app.vault.modifyBinary(file, before);
        if (file.path !== path) await app.fileManager.renameFile(file, path);
        return;
      }
      if (app.vault.getAbstractFileByPath(path)) throw new Error(`“${path}” exists again.`);
      const folder = path.includes("/") ? normalizePath(path.slice(0, path.lastIndexOf("/"))) : "";
      if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
      await app.vault.createBinary(path, before);
    },
  };
}

function sameBytes(left: ArrayBuffer, right: ArrayBuffer): boolean {
  if (left.byteLength !== right.byteLength) return false;
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  return a.every((byte, index) => byte === b[index]);
}
