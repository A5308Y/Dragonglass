#!/usr/bin/env node
// Brings this checkout and the kit's beside it up to date before a deploy, so that a merged change
// isn't left out for want of a `git pull`. `npm run deploy` and `npm run deploy:reload` run it.
//
// It only ever fast-forwards `main`. On another branch it does nothing, so a branch can be deployed
// to try it. Offline, what is there is deployed, with a warning. Where main can't be
// fast-forwarded, over uncommitted changes or own commits, nothing is touched and the deploy stops.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";

const git = (folder, ...args) =>
  execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
/** What a failed command said, without Node's own words around it. */
const reason = (error) => String(error.stderr || error.message).trim();

function pullMain(folder) {
  const name = basename(folder);
  const branch = git(folder, "branch", "--show-current");
  if (branch !== "main") {
    console.log(`${name}: not on main (${branch || "no branch"}), so not pulled.`);
    return;
  }
  try {
    git(folder, "fetch", "--quiet", "origin", "main");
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
