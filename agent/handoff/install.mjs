// Sets up this Mac to take tasks from Dragonglass, or brings it up to date. From the repository:
//
//   npm run handoff:install                 asks for what is missing, then starts the helper
//   npm run handoff:install -- --new-keys   asks for the tokens again
//   npm run handoff:install -- --remove     stops the helper; its folder and the Keychain stay
//
// Everything goes into ~/.dragonglass-handoff: a copy of this kit (so the helper doesn't change under
// its feet when the repository does, and needs no access to Documents), its run folders and its log.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { promisify } from "node:util";
import { Docker, dockerPath } from "./docker.mjs";
import { readSecret, saveSecret } from "./keychain.mjs";
import { GITHUB_SECRET, request } from "./main.mjs";
import { PROVIDERS } from "./providers.mjs";
import { HandoffRepository, repositoryName } from "./repository.mjs";

const run = promisify(execFile);
const LABEL = "com.dragonglass.handoff";
const DIRECTORY = path.join(os.homedir(), ".dragonglass-handoff");
const PLIST = path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const KIT = path.resolve(import.meta.dirname, "..");
const DOMAIN = `gui/${process.getuid?.()}`;
const newKeys = process.argv.includes("--new-keys");

try {
  if (process.platform !== "darwin") throw new Error("The installer is for a Mac.");
  await (process.argv.includes("--remove") ? remove() : install());
} catch (error) {
  console.error(`\n⚠ ${error.message}`);
  process.exitCode = 1;
}

async function install() {
  await dockerPath();
  const config = await fs.readFile(path.join(DIRECTORY, "config.json"), "utf8").then(JSON.parse, () => ({}));

  config.repository = repositoryName(config.repository) || repositoryName(await ask("The private repository for hand-offs, as owner/name: "));
  if (!config.repository) throw new Error("That is no repository name.");
  if (newKeys || !(await readSecret(GITHUB_SECRET))) {
    console.log(`\nA GitHub token for ${config.repository} only, with “Contents: Read and write”:`);
    console.log("https://github.com/settings/personal-access-tokens/new?name=Dragonglass%20helper&expires_in=365&contents=write");
    await saveSecret(GITHUB_SECRET, await askHidden("Paste it here (it stays hidden): "));
  }
  const repository = new HandoffRepository({ name: config.repository, token: () => readSecret(GITHUB_SECRET), request });
  await repository.check();
  config.login = await repository.login();
  console.log(`✓ ${config.repository} is private and can be reached as ${config.login}.`);

  const { claude } = PROVIDERS;
  const claudeSecret = claude.secrets.CLAUDE_PLAN_TOKEN;
  if (newKeys || !(await readSecret(claudeSecret))) {
    console.log("\nClaude on your plan: run `claude setup-token` in another Terminal window, sign in, and copy the token it shows.");
    const token = await askHidden("Paste it here (it stays hidden), or press Enter to leave Claude out: ");
    if (token) await saveSecret(claudeSecret, token);
  }

  config.device ||= os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, "").replace(/[^\w-]+/g, "-") || "Mac";
  await fs.mkdir(DIRECTORY, { recursive: true, mode: 0o700 });
  const kit = path.join(DIRECTORY, "kit");
  await fs.rm(kit, { recursive: true, force: true });
  // Run folders of tasks started by hand hold material that has no business here.
  await fs.cp(KIT, kit, { recursive: true, filter: (from) => !/^(runs|node_modules|codex-home)$/.test(path.relative(KIT, from)) });
  await fs.writeFile(path.join(DIRECTORY, "config.json"), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

  const docker = new Docker({ composeFile: path.join(kit, "compose.yaml") });
  if (await docker.ready()) {
    console.log("Building the containers; the first time takes a few minutes…");
    await docker.build(["proxy", ...Object.values(PROVIDERS).map(({ service }) => service)]);
  } else console.log("Docker isn't running yet; the containers are built with the first task.");

  await fs.mkdir(path.dirname(PLIST), { recursive: true });
  await fs.writeFile(PLIST, plist(await nodePath(), path.join(kit, "handoff", "main.mjs"), path.join(DIRECTORY, "helper.log")));
  await stop();
  await run("/bin/launchctl", ["bootstrap", DOMAIN, PLIST]);
  console.log(`✓ ${config.device} takes tasks now, also after a restart once you have signed in. Its log: ${path.join(DIRECTORY, "helper.log")}`);
}

async function remove() {
  await stop();
  await fs.rm(PLIST, { force: true });
  console.log(`✓ The helper is off. ${DIRECTORY} and the tokens in the Keychain are still there.`);
}

/** launchd takes a moment to let go of the old one, and refuses the new one until then. */
async function stop() {
  await run("/bin/launchctl", ["bootout", `${DOMAIN}/${LABEL}`]).catch(() => undefined);
  for (let tries = 0; tries < 50; tries += 1) {
    if (await run("/bin/launchctl", ["print", `${DOMAIN}/${LABEL}`]).then(() => false, () => true)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Homebrew's own path carries the version and is gone after an update; its link stays. */
async function nodePath() {
  for (const link of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
    if (await fs.realpath(link).catch(() => "") === await fs.realpath(process.execPath)) return link;
  }
  return process.execPath;
}

function plist(node, script, log) {
  const text = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${text(node)}</string><string>${text(script)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${text(log)}</string>
  <key>StandardErrorPath</key><string>${text(log)}</string>
</dict>
</plist>
`;
}

async function ask(question) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(question)).trim();
  } finally {
    prompt.close();
  }
}

/** Asks without showing what is typed. */
async function askHidden(question) {
  process.stdout.write(question);
  const prompt = createInterface({ input: process.stdin, output: new Writable({ write: (_chunk, _encoding, done) => done() }), terminal: true });
  try {
    return (await prompt.question("")).trim();
  } finally {
    prompt.close();
    process.stdout.write("\n");
  }
}
