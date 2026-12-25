import type * as ChildProcess from "node:child_process";
import type * as FsPromises from "node:fs/promises";
import type * as NodeOs from "node:os";
import type * as NodePath from "node:path";

/** Running a program of this computer on a file of the vault, as reading a recording or a photo does. */
export interface NodeModules {
  fs: typeof FsPromises;
  path: typeof NodePath;
  os: typeof NodeOs;
  child: typeof ChildProcess;
}

/** Node's modules, or `null` where there is no Node (on a phone or tablet). */
export function nodeModules(): NodeModules | null {
  const required = (globalThis as Record<string, unknown>).require;
  if (typeof required !== "function") return null;
  const load = required as (id: string) => unknown;
  return {
    fs: load("fs/promises") as typeof FsPromises,
    path: load("path") as typeof NodePath,
    os: load("os") as typeof NodeOs,
    child: load("child_process") as typeof ChildProcess,
  };
}

/** Gives a temporary folder of its own, which is gone afterwards whatever happens. */
export async function inTemporaryFolder<Result>(node: NodeModules, prefix: string, use: (folder: string) => Promise<Result>): Promise<Result> {
  const folder = await node.fs.mkdtemp(node.path.join(node.os.tmpdir(), prefix));
  try {
    return await use(folder);
  } finally {
    await node.fs.rm(folder, { recursive: true, force: true });
  }
}

/** What the program printed; a failure says why, from the last lines of its errors or from `explain`. */
export function run(
  node: NodeModules,
  file: string,
  args: string[],
  timeout: number,
  failure: string,
  explain: (errors: string) => string | null = () => null,
): Promise<string> {
  return new Promise((resolve, reject) => {
    node.child.execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) {
        resolve(String(stdout));
        return;
      }
      const known = explain(String(stderr));
      if (known && !error.killed) {
        reject(new Error(known));
        return;
      }
      // The last line is often only the consequence ("Error opening output files"); the cause comes before it.
      const detail = String(stderr).trim().split("\n").map((line) => line.trim()).filter(Boolean).slice(-4).join(" · ");
      reject(new Error(error.killed ? `${failure}: it took too long.` : `${failure}${detail ? `: ${detail}` : "."}`));
    });
  });
}
