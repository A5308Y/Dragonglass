#!/usr/bin/env node
// Brings this checkout and the kit's beside it up to date before a deploy, so that a merged change
// isn't left out for want of a `git pull`. `npm run deploy` and `npm run deploy:reload` run it.
//
// It only ever fast-forwards `main`. On another branch it does nothing, so a branch can be deployed
// to try it. Offline, what is there is deployed, with a warning. Where main can't be
// fast-forwarded, over uncommitted changes or own commits, nothing is touched and the deploy stops.
//
// Both repositories are public, so when the checkout's own remote refuses (an SSH key GitHub doesn't
// know, or a locked one), main is read from the web address instead, which needs no sign-in. The remote
// stays as it is, and nothing here ever asks for a password or passphrase.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";

const run = (folder, args, env = process.env) =>
  execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
const git = (folder, ...args) => run(folder, args);
/** What a failed command said, without Node's own words around it. */
const reason = (error) => String(error.stderr || error.message).trim();

/** The environment in which Git and SSH fail instead of asking, with the SSH command set up here kept. */
function withoutQuestions(folder) {
  let ssh = process.env.GIT_SSH_COMMAND;
  if (!ssh) {
    try {
      ssh = git(folder, "config", "--get", "core.sshCommand");
    } catch {
      ssh = process.env.GIT_SSH ? `"${process.env.GIT_SSH}"` : "ssh";
    }
  }
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes -o ConnectTimeout=10`,
  };
}

/** The public web address of a remote, or null if it isn't one on GitHub. A host alias from
 * `~/.ssh/config` (`git@github-kit:owner/name`) counts when it has "github" in it. */
function webAddress(remote) {
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=\/))?[/:]\/?([^/:]+\/[^/]+?)(?:\.git)?\/?$/i.exec(remote);
  return match && /github/i.test(match[1]) ? `https://github.com/${match[2]}.git` : null;
}

/** Fetches main into FETCH_HEAD: from origin, or where that fails from its public web address. */
function fetchMain(folder) {
  const env = withoutQuestions(folder);
  try {
    run(folder, ["fetch", "--quiet", "origin", "main"], env);
    return;
  } catch (error) {
    const address = webAddress(git(folder, "remote", "get-url", "origin"));
    if (!address) throw error;
    try {
      run(folder, [
        // Saved sign-ins are left out: a stale one would be refused where none is needed.
        "-c", "credential.helper=",
        // The longest match wins, so a rule that turns web addresses into SSH ones doesn't apply here.
        "-c", `url.${address}.insteadOf=${address}`,
        "fetch", "--quiet", address, "+refs/heads/main:refs/remotes/origin/main",
      ], env);
    } catch (webError) {
      throw new Error(`${reason(error)}\n${address}: ${reason(webError)}`);
    }
    console.log(`${basename(folder)}: origin refused, so main was read from ${address}.`);
  }
}

function pullMain(folder) {
  const name = basename(folder);
  const branch = git(folder, "branch", "--show-current");
  if (branch !== "main") {
    console.log(`${name}: not on main (${branch || "no branch"}), so not pulled.`);
    return;
  }
  try {
    fetchMain(folder);
  } catch (error) {
    console.warn(`${name}: could not reach GitHub, so this may not be the newest version.\n${reason(error)}`);
    return;
  }
  const before = git(folder, "rev-parse", "HEAD");
  try {
    git(folder, "merge", "--ff-only", "--no-autostash", "FETCH_HEAD");
  } catch (error) {
    console.error(`${name}: main could not be brought up to date, so nothing was deployed.\n${reason(error)}\n`
      + "To deploy it as it is: npm run build && npm run deploy:vaults");
    process.exit(1);
  }
  const after = git(folder, "rev-parse", "HEAD");
  if (before === after) {
    console.log(`${name}: already up to date.`);
    return;
  }
  console.log(`${name}: pulled ${git(folder, "rev-list", "--count", `${before}..${after}`)} new commits.`);
  if (git(folder, "diff", "--name-only", before, after, "--", "package-lock.json")) {
    console.log(`${name}: installing its changed packages.`);
    execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: folder, stdio: "inherit" });
  }
}

const root = process.cwd();
const kit = resolve(root, "../obsidian-elm-kit");
// The kit first: installing Dragonglass's packages links to it.
if (existsSync(resolve(kit, ".git"))) pullMain(kit);
pullMain(root);
