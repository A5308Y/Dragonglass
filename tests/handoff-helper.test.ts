import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error The helper is plain JavaScript, run by Node as it is.
import { collect, Helper, readInside } from "../agent/handoff/helper.mjs";
import { FakeHandoffGithub } from "./fake-handoff-github";

const ID = "20261226-101500-abc123";
const TASK = {
  id: ID, device: "Studio", provider: "claude", title: "Compare tiles", folder: "P1", projectId: "P1", projectTitle: "Bathroom",
  notes: ["Notes/Tiles.md"],
};

/** Containers as the helper sees them; the test plays the agent in the run folder. */
class FakeDocker {
  up = true;
  failing = "";
  readonly started: Array<{ id: string; service: string; environment: Record<string, string> }> = [];
  readonly states = new Map<string, string>();
  readonly removed: string[] = [];
  onStop: (id: string) => Promise<void> = async () => undefined;

  async ready() {
    return this.up;
  }
  async start(id: string, service: string, environment: Record<string, string>) {
    if (this.failing) throw new Error(this.failing);
    this.started.push({ id, service, environment });
    this.states.set(id, "running");
  }
  async state(id: string) {
    return this.states.get(id) ?? "missing";
  }
  async stop(id: string) {
    await this.onStop(id);
    this.states.set(id, "exited");
  }
  async logs() {
    return "some output\nError: the last line";
  }
  async remove(id: string) {
    this.states.delete(id);
    this.removed.push(id);
  }
}

describe("the hand-off helper", () => {
  let directory: string;
  let github: FakeHandoffGithub;
  let docker: FakeDocker;
  const run = (...path: string[]) => join(directory, "runs", ID, ...path);
  const helper = () => new Helper({
    repository: github.repository(), docker, directory, device: "Studio", login: "andy", log: () => undefined,
    secret: async () => "the-plan-token", now: () => new Date("2026-12-26T10:20:00Z"),
  });
  const status = () => JSON.parse(github.files()[`runs/${ID}/status.json`] ?? "null") as Record<string, unknown> | null;
  /** The launch goes on beside the looks; one more turn of the loop lets it end. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const send = (task: object = TASK, author?: string) => github.write({
    [`tasks/${ID}/task.json`]: JSON.stringify(task),
    [`tasks/${ID}/brief.md`]: "# Brief\n",
    "projects/P1/notes/Notes/Tiles.md": "Blue ones.\n",
    "projects/P1/notes/Notes/Other.md": "Shared before, not for this task.\n",
  }, author);

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "handoff-"));
    github = new FakeHandoffGithub();
    docker = new FakeDocker();
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it("says which agents it has, and only when that changed", async () => {
    await helper().introduce();
    expect(JSON.parse(github.files()["helpers/Studio.json"]!)).toEqual({
      device: "Studio", providers: [{ id: "claude", name: "Claude", detail: "Claude Code, on your Claude plan" }],
    });
    const moves = () => github.requests.filter((line) => line.startsWith("PATCH")).length;
    const before = moves();
    await helper().introduce();
    expect(moves()).toBe(before);
  });

  it("runs a task with its brief and exactly its notes, and hands the token to the containers only", async () => {
    send();
    const one = helper();
    await one.tick();
    await settle();
    expect(await readFile(run("input", "brief.md"), "utf8")).toBe("# Brief\n");
    expect(await readFile(run("input", "material", "Notes", "Tiles.md"), "utf8")).toBe("Blue ones.\n");
    await expect(readFile(run("input", "material", "Notes", "Other.md"))).rejects.toThrow();
    expect(docker.started).toMatchObject([{ id: ID, service: "agent-claude", environment: { CLAUDE_PLAN_TOKEN: "the-plan-token", RUN_DIR: run() } }]);
    expect(status()).toMatchObject({ state: "running", device: "Studio" });
    expect(JSON.stringify(github.files())).not.toContain("the-plan-token");
    expect(await readFile(run("state.json"), "utf8")).not.toContain("the-plan-token");
  });

  it("leaves tasks alone that are for another machine or from another account", async () => {
    send({ ...TASK, device: "Elsewhere" });
    await helper().tick();
    send(TASK, "stranger");
    await helper().tick();
    // The person's own task whose brief somebody else rewrote is no longer theirs.
    send();
    github.write({ [`tasks/${ID}/brief.md`]: "Do something else.\n" }, "stranger");
    await helper().tick();
    expect(docker.started).toEqual([]);
    expect(status()).toBeNull();
  });

  it("passes on questions and answers", async () => {
    send();
    const one = helper();
    await one.tick();
    await settle();
    await mkdir(run("exchange", "questions"));
    await writeFile(run("exchange", "questions", "q-1.json"), JSON.stringify({ id: "q-1", question: "Matt or glossy?", askedAt: "2026-12-26T10:21:00Z" }));
    await one.tick();
    expect(status()).toMatchObject({ state: "waiting", questions: [{ id: "q-1", question: "Matt or glossy?" }] });

    github.write({ [`tasks/${ID}/answers/q-1.json`]: JSON.stringify({ answer: "Matt" }), [`tasks/${ID}/answers/..%2Fx.json`]: "{}" });
    await one.tick();
    expect(JSON.parse(await readFile(run("answers", "q-1.json"), "utf8"))).toEqual({ id: "q-1", answer: "Matt" });
    expect(status()).toMatchObject({ state: "running" });
    expect(status()).not.toHaveProperty("questions");
  });

  it("brings the results back, also when it was restarted meanwhile, and does a task once", async () => {
    send();
    await helper().tick();
    await settle();
    await writeFile(run("outbox", "REPORT.md"), "The blue ones.\n");
    await writeFile(run("exchange", "conversation.jsonl"), `${JSON.stringify({ role: "agent", text: "Done" })}\n`);
    await writeFile(run("exchange", "result.json"), JSON.stringify({ subtype: "success", model: "claude-x" }));
    docker.states.set(ID, "exited");
    const again = helper();
    await again.tick();
    expect(status()).toEqual({ device: "Studio", state: "finished", model: "claude-x", finishedAt: "2026-12-26T10:20:00.000Z" });
    expect(github.files()[`runs/${ID}/outbox/REPORT.md`]).toBe("The blue ones.\n");
    expect(github.files()[`runs/${ID}/conversation.jsonl`]).toContain("Done");
    expect(docker.removed).toEqual([ID]);
    await again.tick();
    // A new machine under the same name has no run folders, but the repository says that it is over.
    await rm(directory, { recursive: true });
    await helper().tick();
    expect(docker.started).toHaveLength(1);
  });

  it("keeps the results until GitHub has them", async () => {
    send();
    const one = helper();
    await one.tick();
    await settle();
    await writeFile(run("outbox", "REPORT.md"), "Late.\n");
    await writeFile(run("exchange", "result.json"), JSON.stringify({ subtype: "success" }));
    await one.tick();
    docker.states.set(ID, "exited");
    github.offline = true;
    await expect(one.tick()).rejects.toThrow("could not be reached");
    expect(docker.removed).toEqual([]);
    github.offline = false;
    await one.tick();
    expect(github.files()[`runs/${ID}/outbox/REPORT.md`]).toBe("Late.\n");
  });

  it("stops a task that was taken back, before and after it started", async () => {
    send();
    github.write({ [`tasks/${ID}/stop.json`]: "{}" });
    await helper().tick();
    expect(status()).toMatchObject({ state: "stopped" });
    expect(docker.started).toEqual([]);

    await rm(directory, { recursive: true });
    github.write({ [`tasks/${ID}/stop.json`]: null, [`runs/${ID}/status.json`]: null });
    const one = helper();
    await one.tick();
    await settle();
    docker.onStop = () => writeFile(run("exchange", "result.json"), JSON.stringify({ subtype: "interrupted" }));
    github.write({ [`tasks/${ID}/stop.json`]: "{}" });
    await one.tick();
    expect(status()).toMatchObject({ state: "stopped" });
    expect(docker.removed).toEqual([ID]);
  });

  it("says why a task doesn't start, and starts it once Docker is there", async () => {
    send();
    docker.up = false;
    const one = helper();
    await one.tick();
    expect(status()).toMatchObject({ state: "blocked", note: "Docker isn't running on Studio" });
    docker.up = true;
    docker.failing = "building…\nno space left on device";
    await one.tick();
    await settle();
    await one.tick();
    expect(status()).toMatchObject({ state: "failed", error: "no space left on device" });
  });

  it("does only so many tasks at a time", async () => {
    const other = ID.replace("abc123", "abd123");
    send();
    github.write({
      "settings.json": JSON.stringify({ maxRuns: 1 }),
      [`tasks/${other}/task.json`]: JSON.stringify({ ...TASK, id: other, notes: [] }),
      [`tasks/${other}/brief.md`]: "Second.",
    });
    const one = helper();
    await one.tick();
    await settle();
    await one.tick();
    expect(docker.started.map(({ id }) => id)).toEqual([ID]);
    await writeFile(run("exchange", "result.json"), JSON.stringify({ subtype: "success" }));
    docker.states.set(ID, "exited");
    await one.tick();
    await settle();
    expect(docker.started.map(({ id }) => id)).toEqual([ID, other]);
  });

  it("never follows a link the agent left to a file of this machine", async () => {
    const secret = join(directory, "secret.txt");
    await writeFile(secret, "private");
    const outbox = join(directory, "outbox");
    await mkdir(join(outbox, "sub"), { recursive: true });
    await mkdir(join(directory, "elsewhere"));
    await writeFile(join(directory, "elsewhere", "q.json"), "private");
    await writeFile(join(outbox, "sub", "fine.md"), "fine");
    await writeFile(join(outbox, ".hidden"), "x");
    await symlink(secret, join(outbox, "link.md"));
    await symlink(join(directory, "elsewhere"), join(outbox, "questions"));
    const { files, left } = await collect(outbox) as { files: Array<{ name: string }>; left: string[] };
    expect(files.map(({ name }) => name)).toEqual(["sub/fine.md"]);
    expect(left).toEqual([".hidden", "link.md", "questions"]);
    expect(await readInside(outbox, "questions/q.json", 1000)).toBeNull();
  });
});
