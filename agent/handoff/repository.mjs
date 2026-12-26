// The private GitHub repository that carries hand-offs between Dragonglass and the machine the
// agents run on, seen as a folder of files. Dragonglass (`src/handoff/`) and the helper
// (`helper.mjs`) both use it, so it needs nothing but an HTTP function: `requestUrl` in Obsidian,
// `fetch` in Node. Its types are in `repository.d.mts`.
//
// A change is one commit, made on the state it was worked out from. When somebody else was faster,
// GitHub refuses to move the branch and the change is worked out again. That makes a commit a way to
// claim something, too: of two devices adding the same file, one sees that it is there already.

const API = "https://api.github.com";
const ATTEMPTS = 6;

/** GitHub doesn't take the token, e.g. because it expired; only the person can change that. */
export class HandoffTokenError extends Error {}

/** A repository's name as `owner/name`, also from its address; `""` when it is neither. */
export function repositoryName(value) {
  const match = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(String(value ?? "").trim());
  return match && !/^\.+$/.test(match[2]) ? `${match[1]}/${match[2]}` : "";
}

export class HandoffRepository {
  /** `request` answers `{ url, method, headers, body }` with `{ status, text }`. */
  constructor({ name, token, request, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
    this.name = repositoryName(name);
    this.token = token;
    this.request = request;
    this.wait = wait;
    this.branch = "";
  }

  /** What GitHub says about the repository. Notes go into it, so a public one is refused. */
  async check() {
    const about = await this.api("GET", "");
    if (about.private !== true) throw new Error(`${this.name} is public. Hand-offs carry your notes, so they need a private repository.`);
    this.branch = about.default_branch;
    return { branch: this.branch };
  }

  /** The account the token belongs to. */
  async login() {
    return (await this.call("GET", `${API}/user`)).login;
  }

  /** The newest commit; it changes with every change, so asking for it is all a look costs. */
  async head() {
    if (!this.branch) await this.check();
    return (await this.api("GET", `/git/ref/heads/${encodeURIComponent(this.branch)}`)).object.sha;
  }

  /** Every file at a commit, by path. */
  async files(commit) {
    const tree = await this.api("GET", `/git/trees/${commit}?recursive=1`);
    if (tree.truncated) throw new Error(`${this.name} holds more files than GitHub lists at once.`);
    return new Map(tree.tree.filter((entry) => entry.type === "blob").map(({ path, sha, size = 0 }) => [path, { sha, size }]));
  }

  async read(file) {
    const blob = await this.api("GET", `/git/blobs/${file.sha}`);
    return fromBase64(blob.content);
  }

  /** A JSON file's content, or `null` when it is missing or isn't an object. */
  async readJson(file) {
    if (!file) return null;
    try {
      const value = JSON.parse(new TextDecoder().decode(await this.read(file)));
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** Whose account last changed a file, or `""` when GitHub can't tell. */
  async changedBy(path) {
    const commits = await this.api("GET", `/commits?per_page=1&path=${encodeURIComponent(path)}`);
    return commits[0]?.author?.login ?? "";
  }

  /**
   * Makes one commit. `change` gets the files as they are and says what to write and remove, or `null`
   * to leave everything as it is; it is asked again when the branch moved meanwhile. Answers whether it
   * made a commit.
   */
  async commit(message, change) {
    for (let attempt = 1; ; attempt += 1) {
      const head = await this.head();
      const files = await this.files(head);
      const wanted = await change(files);
      if (!wanted) return false;
      const entries = (wanted.remove ?? []).filter((path) => files.has(path)).map((path) => ({ path, mode: "100644", type: "blob", sha: null }));
      for (const { path, data } of wanted.write ?? []) {
        entries.push(typeof data === "string"
          ? { path, mode: "100644", type: "blob", content: data }
          : { path, mode: "100644", type: "blob", sha: (await this.api("POST", "/git/blobs", { encoding: "base64", content: toBase64(data) })).sha });
      }
      if (!entries.length) return false;
      const tree = await this.api("POST", "/git/trees", { base_tree: head, tree: entries });
      const commit = await this.api("POST", "/git/commits", { message, tree: tree.sha, parents: [head] });
      const moved = await this.send("PATCH", `${API}/repos/${this.name}/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: commit.sha, force: false });
      if (moved.status < 300) return true;
      if (moved.status !== 409 && moved.status !== 422) throw refusal(moved);
      if (attempt >= ATTEMPTS) throw new Error("GitHub kept changing while this was saved. Try again.");
      await this.wait(200 * attempt + Math.random() * 400);
    }
  }

  api(method, path, body) {
    if (!this.name) throw new Error("Name the repository as owner/name.");
    return this.call(method, `${API}/repos/${this.name}${path}`, body);
  }

  async call(method, url, body) {
    const response = await this.send(method, url, body);
    if (response.status >= 300) throw refusal(response, this.name);
    return JSON.parse(response.text);
  }

  async send(method, url, body) {
    const token = await this.token();
    if (!token) throw new HandoffTokenError("There is no access token for the hand-off repository on this device.");
    try {
      return await this.request({
        method,
        url,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
          // GitHub lets answers be kept for a minute; a look has to see what is there now.
          "Cache-Control": "no-cache",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error("GitHub could not be reached.");
    }
  }
}

function refusal({ status, text }, name = "the repository") {
  let said = "";
  try {
    said = JSON.parse(text).message ?? "";
  } catch {
    // Not JSON: told by its status.
  }
  if (status === 401) return new HandoffTokenError("GitHub didn't accept the hand-off's access token. It may have expired.");
  if (status === 429 || /rate limit/i.test(said)) return new Error("GitHub was asked too often; the next look tries again.");
  if (status === 403) return new HandoffTokenError(`The access token may not do this in ${name}. It needs “Contents: Read and write”.`);
  // GitHub doesn't say whether a private repository is missing or only hidden from the token.
  if (status === 404) return new HandoffTokenError(`GitHub shows this token no ${name}. Check the name, and that the token covers it.`);
  return new Error(said ? `GitHub answered: ${said.slice(0, 200)}` : `GitHub answered with status ${status}.`);
}

const CHUNK = 0x8000;

export function toBase64(bytes) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += CHUNK) binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  return btoa(binary);
}

export function fromBase64(text) {
  const binary = atob(text.replace(/\s/g, ""));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
