// The helper: takes the tasks Dragonglass left in the private repository, runs each one in its own
// container, and brings back questions, answers and results. It runs on the machine that has the
// agents and never sees the vault. `install.mjs` sets it up as a background service; `main.mjs` starts it.
//
// Everything it knows is in the repository and in the run folders, so it can be stopped at any time:
//   <directory>/runs/<task id>/input|outbox|exchange|answers|session|logs   see agent/README.md
//   <directory>/runs/<task id>/state.json                                    how far this task is here

import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isQuestionId, json, notesPath, runPath, safePath, taskIds, taskPath } from "./layout.mjs";
import { helperSettings, PROVIDERS } from "./providers.mjs";
import { HandoffTokenError } from "./repository.mjs";

const RUN_FOLDERS = ["input", "outbox", "exchange", "answers", "session", "logs"];
const FINAL = new Set(["finished", "failed", "stopped"]);
const MAX_RESULT_FILES = 200;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RESULT_BYTES = 40 * 1024 * 1024;
const MAX_QUESTION_BYTES = 64 * 1024;

export class Helper {
  /**
   * `docker` runs containers (`docker.mjs`), `secret` reads the Keychain, `login` is the account whose
   * tasks count, and `device` the name this machine goes by.
   */
  constructor({ repository, docker, secret, directory, device, login, log = console.log, now = () => new Date() }) {
    Object.assign(this, { repository, docker, secret, directory, device, login, log, now });
    this.seen = "";
    this.files = new Map();
    this.settings = helperSettings(null);
    this.launching = new Map();
    this.saving = Promise.resolve();
    /** Tasks that aren't this machine's to do, so they are looked at once. */
    this.passed = new Set();
  }

  /** Says in the repository that this machine takes tasks, and with which agents. */
  async introduce() {
    const providers = [];
    for (const [id, provider] of Object.entries(PROVIDERS)) {
      const secrets = await Promise.all(Object.values(provider.secrets).map((name) => this.secret(name)));
      if (secrets.every(Boolean)) providers.push({ id, name: provider.name, detail: provider.detail });
    }
    const data = json({ device: this.device, providers });
    await this.repository.commit(`${this.device} takes tasks`, async (files) => {
      const file = `helpers/${this.device}.json`;
      const before = files.get(file);
      return before && new TextDecoder().decode(await this.repository.read(before)) === data ? null : { write: [{ path: file, data }] };
    });
    this.log(`Agents here: ${providers.map(({ name }) => name).join(", ") || "none; sign one in with the installer"}.`);
  }

  /** One look at the repository and at the runs here. */
  async tick() {
    const head = await this.repository.head();
    if (head !== this.seen) {
      this.files = await this.repository.files(head);
      this.settings = helperSettings(await this.repository.readJson(this.files.get("settings.json")));
      this.seen = head;
    }
    let running = 0;
    for (const id of taskIds(this.files)) {
      if (this.passed.has(id)) continue;
      try {
        const state = await this.state(id);
        if (state?.reported) this.passed.add(id);
        else if (state) running += await this.follow(id, state) ? 1 : 0;
        else if (await this.mine(id)) {
          if (this.files.has(taskPath(id, "stop.json"))) await this.end(id, { state: "stopped" });
          else if (running < this.settings.maxRuns) running += await this.take(id) ? 1 : 0;
        } else this.passed.add(id);
      } catch (error) {
        if (error instanceof HandoffTokenError) throw error;
        // One task's trouble doesn't hold up the others; the next look tries again.
        this.log(`${id}: ${error.message}`);
      }
    }
  }

  // TAKING A TASK

  /** Whether a task is for this machine, comes from the person, and nobody has ended it. */
  async mine(id) {
    const task = await this.repository.readJson(this.files.get(taskPath(id, "task.json")));
    if (task?.device !== this.device) return false;
    // Only the person's account may start anything here, whoever else can write to the repository.
    if (await this.repository.changedBy(taskPath(id, "task.json")) !== this.login
      || await this.repository.changedBy(taskPath(id, "brief.md")) !== this.login) {
      this.log(`${id}: not from ${this.login}, so it is left alone.`);
      return false;
    }
    const status = await this.repository.readJson(this.files.get(runPath(id, "status.json")));
    return !FINAL.has(status?.state);
  }

  /** Builds the run folder and starts the agent; false while that has to wait. */
  async take(id) {
    const task = await this.repository.readJson(this.files.get(taskPath(id, "task.json")));
    const provider = Object.hasOwn(PROVIDERS, task.provider) ? PROVIDERS[task.provider] : null;
    if (!provider) {
      await this.end(id, { state: "failed", error: `${this.device} doesn't know the agent “${String(task.provider).slice(0, 40)}”.` });
      return false;
    }
    const brief = this.files.get(taskPath(id, "brief.md"));
    if (!brief) throw new Error("the brief is missing.");
    if (!(await this.docker.ready())) {
      await this.report(id, { state: "blocked", note: `Docker isn't running on ${this.device}` });
      return false;
    }
    const folder = this.folder(id);
    // A folder without a state is half a copy from before a restart.
    await fs.rm(folder, { recursive: true, force: true });
    for (const name of RUN_FOLDERS) await fs.mkdir(path.join(folder, name), { recursive: true });
    const input = path.join(folder, "input");
    const missing = [];
    for (const note of Array.isArray(task.notes) ? task.notes : []) {
      const file = safePath(note) && this.files.get(`${notesPath(task.folder)}${note}`);
      if (!file) {
        missing.push(String(note));
        continue;
      }
      const target = path.join(input, "material", ...note.split("/"));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, await this.repository.read(file));
    }
    if (missing.length) this.log(`${id}: ${missing.length} of its notes are missing.`);
    await fs.writeFile(path.join(input, "brief.md"), await this.repository.read(brief));
    await fs.writeFile(path.join(input, "run.json"), json({ runId: id, projectId: task.projectId, projectTitle: task.projectTitle || task.title }));
    await this.saveState(id, { provider: task.provider, startedAt: this.now().toISOString() });
    this.log(`${id}: taken.`);
    this.launch(id, provider);
    await this.report(id, { state: "running" });
    return true;
  }

  /** Starting builds the containers the first time, which takes minutes; the looks go on meanwhile. */
  launch(id, provider) {
    const start = async () => {
      const secrets = {};
      for (const [variable, name] of Object.entries(provider.secrets)) {
        secrets[variable] = await this.secret(name);
        if (!secrets[variable]) throw new Error(`${provider.name} isn't signed in on ${this.device}.`);
      }
      await this.docker.start(id, provider.service, {
        RUN_DIR: this.folder(id),
        AGENT_MAX_MINUTES: String(this.settings.maxMinutes),
        AGENT_MAX_TURNS: String(this.settings.maxTurns),
        AGENT_ANSWER_TIMEOUT_MINUTES: String(this.settings.answerHours * 60),
        ...provider.environment(this.settings),
        ...secrets,
      });
    };
    this.launching.set(id, start().then(() => this.launching.delete(id), async (error) => {
      this.log(`${id}: could not start: ${error.message}`);
      await this.saveState(id, { failure: lastLine(error.message) }).finally(() => this.launching.delete(id));
    }));
  }

  // FOLLOWING A RUN

  /** Passes on answers, questions and the end; true while the run goes on. */
  async follow(id, state) {
    const stopped = this.files.has(taskPath(id, "stop.json"));
    if (this.launching.has(id)) return true;
    if (state.failure) {
      await this.end(id, { state: stopped ? "stopped" : "failed", error: state.failure });
      return false;
    }
    if (!(await this.docker.ready())) return true;
    const container = await this.docker.state(id);
    if (container === "missing") {
      if (stopped) await this.end(id, { state: "stopped" });
      // Cut off while it was starting, by a restart of this helper: once more.
      else if (!state.started) this.launch(id, PROVIDERS[state.provider]);
      else await this.end(id, { state: "failed", error: "Its container disappeared." });
      return !stopped && !state.started;
    }
    if (!state.started) await this.saveState(id, { started: true });
    if (container !== "running") {
      await this.finish(id);
      return false;
    }
    if (stopped) {
      await this.docker.stop(id);
      await this.finish(id);
      return false;
    }
    await this.passAnswers(id);
    const questions = await this.openQuestions(id);
    await this.report(id, questions.length ? { state: "waiting", questions } : { state: "running" });
    return true;
  }

  async passAnswers(id) {
    const prefix = taskPath(id, "answers/");
    for (const [file, blob] of this.files) {
      if (!file.startsWith(prefix) || !file.endsWith(".json")) continue;
      const question = file.slice(prefix.length, -".json".length);
      const target = path.join(this.folder(id), "answers", `${question}.json`);
      if (!isQuestionId(question) || await exists(target)) continue;
      const { answer } = await this.repository.readJson(blob) ?? {};
      if (typeof answer !== "string") continue;
      // Written aside and renamed, so the agent never reads half an answer.
      await fs.writeFile(`${target}.tmp`, json({ id: question, answer }));
      await fs.rename(`${target}.tmp`, target);
      this.log(`${id}: an answer arrived.`);
    }
  }

  async openQuestions(id) {
    const folder = path.join(this.folder(id), "exchange");
    const names = await fs.readdir(path.join(folder, "questions")).catch(() => []);
    const questions = [];
    for (const name of names.sort().slice(0, 100)) {
      const question = name.replace(/\.json$/, "");
      if (question === name || !isQuestionId(question) || await exists(path.join(this.folder(id), "answers", name))) continue;
      const text = await readInside(folder, `questions/${name}`, MAX_QUESTION_BYTES);
      const asked = text && parse(text.toString("utf8"));
      if (typeof asked?.question === "string") questions.push({ id: question, question: asked.question, askedAt: String(asked.askedAt ?? "") });
    }
    return questions;
  }

  // THE END

  /** The container has ended: its results go into the repository, then it is cleared away. */
  async finish(id) {
    const folder = this.folder(id);
    const output = await this.docker.logs(id);
    await fs.writeFile(path.join(folder, "logs", "runner.log"), output);
    const exchange = path.join(folder, "exchange");
    const result = parse((await readInside(exchange, "result.json", MAX_FILE_BYTES))?.toString("utf8") ?? "") ?? {};
    const conversation = await readInside(exchange, "conversation.jsonl", MAX_FILE_BYTES);
    const { files, left } = await collect(path.join(folder, "outbox"));
    const state = result.subtype === "success" ? "finished" : result.subtype === "interrupted" ? "stopped" : "failed";
    await this.end(id, {
      state,
      ...(typeof result.model === "string" ? { model: result.model } : {}),
      ...(state === "failed" ? { error: failure(result, output) } : {}),
      ...(left.length ? { left } : {}),
    }, [
      ...files.map(({ name, data }) => ({ path: runPath(id, `outbox/${name}`), data })),
      ...(conversation?.length ? [{ path: runPath(id, "conversation.jsonl"), data: conversation }] : []),
    ]);
    await this.docker.remove(id);
  }

  /** The last word on a task, in one commit with whatever it produced. */
  async end(id, status, files = []) {
    await this.report(id, { ...status, finishedAt: this.now().toISOString() }, files);
    await fs.mkdir(this.folder(id), { recursive: true });
    await this.saveState(id, { reported: true });
    this.log(`${id}: ${status.state}${files.length ? ` with ${files.length} files` : ""}.`);
  }

  /** Says how a task is doing, when that has changed. */
  async report(id, status, files = []) {
    const said = JSON.stringify(status);
    if (!files.length && (await this.state(id))?.said === said) return;
    const data = json({ device: this.device, ...status });
    const message = `${id}: ${status.state}`;
    await this.repository.commit(message, async (present) => {
      const before = present.get(runPath(id, "status.json"));
      const same = before && !files.length && new TextDecoder().decode(await this.repository.read(before)) === data;
      return same ? null : { write: [...files, { path: runPath(id, "status.json"), data }] };
    });
    if (await this.state(id)) await this.saveState(id, { said });
  }

  // THE RUN FOLDERS

  folder(id) {
    return path.join(this.directory, "runs", id);
  }

  async state(id) {
    return parse(await fs.readFile(path.join(this.folder(id), "state.json"), "utf8").catch(() => ""));
  }

  /** One change after the other: a start that fails writes while a look does. */
  saveState(id, changes) {
    const save = async () => {
      const file = path.join(this.folder(id), "state.json");
      await fs.writeFile(`${file}.tmp`, json({ ...await this.state(id), ...changes }));
      await fs.rename(`${file}.tmp`, file);
    };
    const saved = this.saving.then(save);
    this.saving = saved.catch(() => undefined);
    return saved;
  }
}

/**
 * A file the agent wrote, or `null`. The agent can put links to this machine's own files into its
 * folders, and swap them while they are read; so the file that was opened has to be the one that is
 * really inside.
 */
export async function readInside(root, name, limit) {
  let file;
  try {
    const wanted = path.join(root, ...name.split("/"));
    file = await fs.open(wanted, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = await file.stat();
    const real = await fs.realpath(wanted);
    const inside = real.startsWith(`${await fs.realpath(root)}${path.sep}`);
    const there = await fs.lstat(real);
    if (!inside || !opened.isFile() || opened.size > limit || there.ino !== opened.ino || there.dev !== opened.dev) return null;
    return await file.readFile();
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

/** The results, without links, hidden files and what is too large; `left` names what stays behind. */
export async function collect(outbox) {
  const files = [];
  const left = [];
  let bytes = 0;
  const walk = async (prefix) => {
    const entries = await fs.readdir(path.join(outbox, prefix), { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((one, other) => one.name.localeCompare(other.name))) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory() && safePath(name)) await walk(name);
      else {
        const data = safePath(name) && files.length < MAX_RESULT_FILES ? await readInside(outbox, name, MAX_FILE_BYTES) : null;
        if (data && bytes + data.length <= MAX_RESULT_BYTES) {
          bytes += data.length;
          files.push({ name, data });
        } else if (left.length < 50) left.push(name.slice(0, 200));
      }
    }
  };
  await walk("");
  return { files, left };
}

const ENDINGS = {
  error_max_turns: "It stopped at its turn limit.",
  error_max_time: "It stopped at its time limit.",
};

function failure(result, output) {
  if (ENDINGS[result.subtype]) return ENDINGS[result.subtype];
  return typeof result.error === "string" && result.error ? result.error : lastLine(output) || "It ended without a result.";
}

/** What went wrong, from a crash: Node ends its own with a stack and its version, which say nothing. */
function lastLine(text) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return (lines.findLast((line) => /^\w*Error\b/.test(line)) ?? lines.at(-1) ?? "").slice(0, 500);
}

function parse(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function exists(file) {
  return fs.access(file).then(() => true, () => false);
}
