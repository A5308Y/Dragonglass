// The containers of handed-over tasks, one Compose project per task (`agent/compose.yaml`).

import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CANDIDATES = ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker", "/usr/bin/docker"];
/** Docker Desktop takes a minute to come up, so it isn't asked to more often. */
const OPEN_AGAIN_MS = 10 * 60_000;

export class Docker {
  constructor({ composeFile, log = console.log }) {
    this.composeFile = composeFile;
    this.log = log;
    this.opened = 0;
  }

  /** Whether containers can run now. On a Mac where Docker Desktop is closed, it is opened. */
  async ready() {
    try {
      await this.docker(["version", "--format", "{{.Server.Version}}"]);
      return true;
    } catch {
      if (process.platform === "darwin" && Date.now() - this.opened > OPEN_AGAIN_MS) {
        this.opened = Date.now();
        this.log("Docker isn't running; opening Docker Desktop.");
        spawn("/usr/bin/open", ["-g", "-a", "Docker"], { stdio: "ignore" }).on("error", () => undefined);
      }
      return false;
    }
  }

  async build(services) {
    await this.compose("dragonglass-handoff", ["build", ...services]);
  }

  /** Detached, so a run carries on when the helper restarts, and kept after it ends, for its output. */
  async start(id, service, environment) {
    await this.docker(["rm", "-f", container(id)]).catch(() => undefined);
    await this.compose(project(id), ["run", "-d", "--build", "--name", container(id), service], environment);
  }

  /** `running`, `missing`, or how Docker calls a container that has ended. */
  async state(id) {
    try {
      const state = (await this.docker(["inspect", "--format", "{{.State.Status}}", container(id)])).trim();
      return state === "created" || state === "restarting" ? "running" : state;
    } catch (error) {
      if (/no such (object|container)/i.test(error.message)) return "missing";
      throw error;
    }
  }

  async stop(id) {
    await this.docker(["stop", "-t", "20", container(id)]);
  }

  async logs(id) {
    return this.docker(["logs", "--tail", "2000", container(id)], {}, true).catch(() => "");
  }

  /** The container, its proxy and their networks; Docker has room for only a few dozen networks. */
  async remove(id) {
    await this.docker(["rm", "-f", container(id)]).catch(() => undefined);
    await this.compose(project(id), ["down", "--remove-orphans"]).catch(() => undefined);
  }

  // The compose file insists on RUN_DIR even for commands that mount nothing.
  compose(name, args, environment = {}) {
    return this.docker(["compose", "-f", this.composeFile, "-p", name, ...args], { RUN_DIR: os.tmpdir(), ...environment });
  }

  async docker(args, environment = {}, both = false) {
    const docker = await dockerPath();
    // A background service doesn't get the shell's PATH; Docker's helpers live next to docker itself.
    const PATH = [path.dirname(docker), "/usr/local/bin", "/opt/homebrew/bin", "/Applications/Docker.app/Contents/Resources/bin", process.env.PATH ?? ""].join(":");
    return new Promise((resolve, reject) => {
      execFile(docker, args, { env: { ...process.env, PATH, ...environment }, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || error.message).trim()));
        else resolve(both ? `${stdout}\n${stderr}` : String(stdout));
      });
    });
  }
}

export async function dockerPath() {
  for (const candidate of CANDIDATES) {
    if (await fs.access(candidate).then(() => true, () => false)) return candidate;
  }
  throw new Error("Docker was not found. Install Docker Desktop first.");
}

function container(id) {
  return `dgh-${id}-agent`;
}

function project(id) {
  return `dgh-${id}`;
}
