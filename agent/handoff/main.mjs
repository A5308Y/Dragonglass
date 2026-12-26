// Starts the helper and keeps it looking. Run by launchd (see `install.mjs`), or by hand with
//   node main.mjs

import fs from "node:fs/promises";
import path from "node:path";
import { Docker } from "./docker.mjs";
import { Helper } from "./helper.mjs";
import { readSecret } from "./keychain.mjs";
import { HandoffRepository, HandoffTokenError } from "./repository.mjs";

export const GITHUB_SECRET = "dragonglass-handoff-github";
const LOOK_MS = 30_000;
/** After a refused token there is nothing to do until the person has changed it. */
const REFUSED_MS = 10 * 60_000;

/** How Node asks GitHub; the repository's own code is shared with Obsidian, which asks differently. */
export async function request({ url, method, headers, body }) {
  const response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(60_000) });
  return { status: response.status, text: await response.text() };
}

async function main() {
  const log = (text) => console.log(`${new Date().toISOString()} ${text}`);
  const directory = path.resolve(import.meta.dirname, "../..");
  const { repository: name, device, login } = JSON.parse(await fs.readFile(path.join(directory, "config.json"), "utf8"));
  const repository = new HandoffRepository({ name, token: () => readSecret(GITHUB_SECRET), request });
  const docker = new Docker({ composeFile: path.join(directory, "kit", "compose.yaml"), log });
  const helper = new Helper({ repository, docker, secret: readSecret, directory, device, login, log });

  let introduced = false;
  let trouble = "";
  for (;;) {
    let pause = LOOK_MS;
    try {
      // Asked again on every start: a repository can be made public later, and must not get notes then.
      if (!introduced) {
        await repository.check();
        await helper.introduce();
        introduced = true;
      }
      await helper.tick();
      if (trouble) log("Looking again.");
      trouble = "";
    } catch (error) {
      if (error.message !== trouble) log(error.message);
      trouble = error.message;
      if (error instanceof HandoffTokenError) pause = REFUSED_MS;
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

if (process.argv[1] === import.meta.filename) await main();
