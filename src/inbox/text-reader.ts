import type { App, TFile } from "obsidian";
import { canReadText, readTextArgs, readTextProblem, recognizedText } from "../domain/photo-text";
import { inTemporaryFolder, nodeModules, run } from "./local-program";

const OSASCRIPT = "/usr/bin/osascript";
/** A page takes a few seconds, the first one after a restart longer. */
const TIMEOUT_MS = 60_000;

/** Reads the text in a photo with macOS's own text recognition (see `src/domain/photo-text.ts`). */
export class TextReader {
  constructor(private readonly app: App) {}

  async read(file: TFile): Promise<string> {
    const node = nodeModules();
    if (!node) throw new Error("Reading a photo needs the desktop app on a Mac.");
    if (!canReadText(file.extension)) throw new Error("This Inbox Item isn't a photo.");
    return inTemporaryFolder(node, "dragonglass-read-text-", async (folder) => {
      const photo = node.path.join(folder, `photo.${file.extension}`);
      await node.fs.writeFile(photo, new Uint8Array(await this.app.vault.readBinary(file)));
      const text = recognizedText(await run(node, OSASCRIPT, readTextArgs(photo), TIMEOUT_MS, "Your Mac couldn't read this photo", readTextProblem));
      if (!text) throw new Error("Your Mac found no text in this photo.");
      return text;
    });
  }
}
