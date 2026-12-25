import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve("scripts/pull-main.mjs");

describe("the pull before a deploy", () => {
  let folder: string;
  let here: string;
  let there: string;
  const git = (at: string, ...args: string[]) =>
    execFileSync("git", ["-C", at, "-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (at: string, file: string, text: string) => {
    writeFileSync(join(at, file), text);
    git(at, "add", file);
    git(at, "commit", "-q", "-m", file);
  };
  const pull = (env: Record<string, string> = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], { cwd: here, encoding: "utf8", env: { ...process.env, ...env } });
    return { status, said: stdout + stderr, commit: git(here, "rev-parse", "HEAD") };
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "dragonglass-pull-"));
    [there, here] = [join(folder, "there"), join(folder, "here")];
    git(folder, "init", "-q", "-b", "main", there);
    commit(there, "a.txt", "1");
    git(folder, "clone", "-q", there, here);
    commit(there, "a.txt", "2");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("fast-forwards main, and keeps an uncommitted change that isn't in the way", () => {
    writeFileSync(join(here, "mine.txt"), "draft");
    expect(pull()).toMatchObject({ status: 0, commit: git(there, "rev-parse", "HEAD") });
    expect(readFileSync(join(here, "mine.txt"), "utf8")).toBe("draft");
    expect(pull().said).toContain("already up to date");
  });

  it("stops the deploy, with everything as it was, where a change or own commit is in the way", () => {
    const before = git(here, "rev-parse", "HEAD");
    writeFileSync(join(here, "a.txt"), "draft");
    expect(pull()).toMatchObject({ status: 1, commit: before });
    expect(readFileSync(join(here, "a.txt"), "utf8")).toBe("draft");
    git(here, "checkout", "-q", "a.txt");
    commit(here, "own.txt", "own");
    const own = git(here, "rev-parse", "HEAD");
    expect(pull()).toMatchObject({ status: 1, commit: own });
  });

  it("leaves another branch alone, and lets it be deployed", () => {
    git(here, "checkout", "-q", "-b", "try");
    const before = git(here, "rev-parse", "HEAD");
    expect(pull()).toMatchObject({ status: 0, commit: before });
  });

  it("goes on with what is there when GitHub can't be reached", () => {
    git(here, "remote", "set-url", "origin", join(folder, "gone"));
    const { status, said } = pull();
    expect(status).toBe(0);
    expect(said).toContain("may not be the newest version");
  });

  it.each(["git@github.com:test/kit.git", "ssh://git@github.com:22/test/kit", "git@github-kit:test/kit.git"])(
    "reads main from the public web address when SSH refuses %s, and keeps the remote",
    (remote) => {
      git(here, "remote", "set-url", "origin", remote);
      // Stands in for GitHub: a rule for the whole address, so the test needs no network.
      git(here, "config", `url.${there}.insteadOf`, "https://github.com/test/kit.git");
      const newest = git(there, "rev-parse", "HEAD");
      const { status, said, commit: now } = pull({ GIT_SSH_COMMAND: "false" });
      expect({ status, now }).toEqual({ status: 0, now: newest });
      expect(said).toContain("read from https://github.com/test/kit.git");
      expect(git(here, "rev-parse", "origin/main")).toBe(newest);
      expect(git(here, "remote", "get-url", "origin")).toBe(remote);
    },
  );
});
