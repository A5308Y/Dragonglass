import type * as ChildProcess from "node:child_process";
import type * as FsPromises from "node:fs/promises";
import type * as NodeOs from "node:os";
import type * as NodePath from "node:path";
import { HOMEBREW_BIN } from "../domain/transcription";

/** Answers a GraphQL query with its `data`. */
export type GithubRequest = (query: string, variables: Record<string, unknown>) => Promise<Record<string, unknown>>;

interface NodeModules {
  fs: typeof FsPromises;
  path: typeof NodePath;
  os: typeof NodeOs;
  child: typeof ChildProcess;
}

function nodeModules(): NodeModules | null {
  const required = (globalThis as Record<string, unknown>).require;
  if (typeof required !== "function") return null;
  const load = required as (id: string) => unknown;
  try {
    return {
      fs: load("fs/promises") as typeof FsPromises,
      path: load("path") as typeof NodePath,
      os: load("os") as typeof NodeOs,
      child: load("child_process") as typeof ChildProcess,
    };
  } catch {
    return null;
  }
}

/** Programs can only be started on a computer. */
export function ghAvailable(): boolean {
  return nodeModules() !== null;
}

const TIMEOUT_MS = 60_000;

/**
 * Asks GitHub through the `gh` command line tool, with the account signed in there. Dragonglass never
 * sees the token, so there is nothing to keep. The query goes in on standard input, past any shell.
 */
export function ghRequest(getPath: () => string): GithubRequest {
  return async (query, variables) => {
    const node = nodeModules();
    if (!node) throw new Error("GitHub can only be read on a computer.");
    const file = await findGh(node, getPath());
    const answer = await new Promise<{ code: unknown; killed: boolean; stdout: string; stderr: string }>((resolve) => {
      const child = node.child.execFile(file, ["api", "graphql", "--hostname", "github.com", "--input", "-"], {
        timeout: TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
      }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, killed: error?.killed === true, stdout: String(stdout), stderr: String(stderr) }));
      // gh may be gone before it has read everything; its answer says why.
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(JSON.stringify({ query, variables }));
    });
    return ghAnswer(answer);
  };
}

/**
 * What gh answered. It fails as soon as GitHub names one error, even when only a single pull request
 * couldn't be read, so the data counts first.
 */
export function ghAnswer({ code, killed, stdout, stderr }: { code: unknown; killed: boolean; stdout: string; stderr: string }): Record<string, unknown> {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    // Nothing GitHub said; gh's own words tell.
  }
  const data = (body as { data?: unknown } | undefined)?.data;
  if (!killed && typeof data === "object" && data !== null && Object.values(data).some((value) => value !== null)) return data as Record<string, unknown>;
  if (killed) throw new Error("GitHub took too long to answer.");
  if (code === 4 || /HTTP 401|gh auth login|bad credentials/i.test(stderr)) {
    throw new Error("gh isn't signed in to GitHub on this computer. Run “gh auth login” in Terminal.");
  }
  if (/rate limit/i.test(stdout + stderr)) throw new Error("GitHub was asked too often; the next look tries again.");
  if (/error connecting|dial tcp|no such host|timeout/i.test(stderr)) throw new Error("GitHub could not be reached.");
  const [line = ""] = stderr.trim().split("\n");
  throw new Error(line ? `GitHub could not be read: ${line.slice(0, 200)}` : "GitHub could not be read.");
}

/** The program as set, or where it is usually installed; Obsidian doesn't get the shell's PATH. */
async function findGh(node: NodeModules, configured: string): Promise<string> {
  const set = configured.trim();
  const home = node.os.homedir();
  const candidates = set
    ? [set.startsWith("~/") ? node.path.join(home, set.slice(2)) : set]
    : [...HOMEBREW_BIN, node.path.join(home, ".local/bin"), node.path.join(home, ".local/share/mise/shims"), "/opt/local/bin", "/usr/bin"]
      .map((folder) => node.path.join(folder, "gh"));
  for (const candidate of candidates) {
    try {
      await node.fs.access(candidate);
      return candidate;
    } catch {
      // Try the next one.
    }
  }
  throw new Error(set ? `gh isn't at ${set}.` : "gh, GitHub's command line tool, wasn't found. Install it with “brew install gh”, or set where it is.");
}
