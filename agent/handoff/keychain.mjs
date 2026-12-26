// The helper's secrets, in the macOS Keychain and nowhere else.

import { execFile } from "node:child_process";
import os from "node:os";

const SECURITY = "/usr/bin/security";

/** A secret, or `""` when there is none under that name. */
export function readSecret(name) {
  return new Promise((resolve) => {
    execFile(SECURITY, ["find-generic-password", "-s", name, "-w"], (error, stdout) => resolve(error ? "" : String(stdout).trim()));
  });
}

/** Stores a token. It goes in through standard input: other programs can see a command's arguments. */
export function saveSecret(name, token) {
  if (!/^[\w.-]{20,1000}$/.test(token)) throw new Error("That doesn't look like a token.");
  return new Promise((resolve, reject) => {
    const child = execFile(SECURITY, ["-i"], (error, _stdout, stderr) => {
      if (error || stderr.trim()) reject(new Error(`The Keychain refused it: ${stderr.trim() || "no reason given"}`));
      else resolve();
    });
    child.stdin.end(`add-generic-password -U -a "${os.userInfo().username}" -s "${name}" -w "${token}"\n`);
  });
}
