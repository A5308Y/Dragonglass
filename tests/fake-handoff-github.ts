import { createHash } from "node:crypto";
import { HandoffRepository, fromBase64, type RepositoryRequest } from "../agent/handoff/repository.mjs";

interface Commit {
  sha: string;
  tree: string;
  parent: string;
  author: string;
}

/** GitHub's side of the hand-off: one private repository, as far as `HandoffRepository` uses it. */
export class FakeHandoffGithub {
  readonly name = "andy/handoff";
  private = true;
  /** Requests are answered as this account. */
  login = "andy";
  offline = false;
  /** Runs once, right before the branch is moved: what somebody else does meanwhile. */
  beforeMove: (() => void) | null = null;
  readonly requests: string[] = [];
  private readonly blobs = new Map<string, Uint8Array>();
  private readonly trees = new Map<string, Map<string, string>>();
  private readonly commits = new Map<string, Commit>();
  private branch = "";

  constructor() {
    this.write({ "README.md": "Hand-offs\n" });
  }

  repository(): HandoffRepository {
    return new HandoffRepository({ name: this.name, token: () => "token", request: this.request, wait: () => Promise.resolve() });
  }

  /** The files on the branch, as text. */
  files(): Record<string, string> {
    return Object.fromEntries([...this.tree(this.branch)].map(([path, sha]) => [path, new TextDecoder().decode(this.blobs.get(sha))]));
  }

  /** Changes files behind everyone's back; `null` removes one. */
  write(files: Record<string, string | null>, author = this.login): void {
    const next = new Map(this.branch ? this.tree(this.branch) : []);
    for (const [path, text] of Object.entries(files)) {
      if (text === null) next.delete(path);
      else next.set(path, this.blob(new TextEncoder().encode(text)));
    }
    this.branch = this.commit(next, this.branch, author);
  }

  readonly request: RepositoryRequest = async ({ url, method, body }) => {
    if (this.offline) throw new Error("offline");
    this.requests.push(`${method} ${url}`);
    const { pathname, searchParams } = new URL(url);
    const answer = (value: unknown, status = 200) => ({ status, text: JSON.stringify(value) });
    if (pathname === "/user") return answer({ login: this.login });
    const root = `/repos/${this.name}`;
    if (!pathname.startsWith(root)) return answer({ message: "Not Found" }, 404);
    const path = pathname.slice(root.length);
    const sent = body ? JSON.parse(body) as Record<string, unknown> : {};
    if (path === "") return answer({ private: this.private, default_branch: "main" });
    if (path === "/git/ref/heads/main") return answer({ object: { sha: this.branch } });
    if (path === "/commits") {
      const author = this.changedBy(searchParams.get("path") ?? "");
      return answer(author ? [{ author: { login: author } }] : []);
    }
    if (method === "GET" && path.startsWith("/git/trees/")) {
      return answer({ truncated: false, tree: [...this.tree(path.slice("/git/trees/".length))]
        .map(([name, sha]) => ({ path: name, sha, type: "blob", size: this.blobs.get(sha)!.length })) });
    }
    if (method === "GET" && path.startsWith("/git/blobs/")) {
      const bytes = this.blobs.get(path.slice("/git/blobs/".length));
      return bytes ? answer({ content: Buffer.from(bytes).toString("base64").replace(/(.{60})/g, "$1\n") }) : answer({ message: "Not Found" }, 404);
    }
    if (path === "/git/blobs") return answer({ sha: this.blob(fromBase64(String(sent.content))) }, 201);
    if (path === "/git/trees") {
      const next = new Map(this.tree(String(sent.base_tree)));
      for (const entry of sent.tree as Array<{ path: string; sha?: string | null; content?: string }>) {
        if (entry.content !== undefined) next.set(entry.path, this.blob(new TextEncoder().encode(entry.content)));
        else if (entry.sha) next.set(entry.path, entry.sha);
        else if (!next.delete(entry.path)) return answer({ message: "GitRPC::BadObjectState" }, 422);
      }
      const sha = `tree-${this.trees.size}`;
      this.trees.set(sha, next);
      return answer({ sha }, 201);
    }
    if (path === "/git/commits") {
      return answer({ sha: this.commit(this.trees.get(String(sent.tree))!, (sent.parents as string[])[0]!, this.login) }, 201);
    }
    if (method === "PATCH" && path === "/git/refs/heads/main") {
      this.beforeMove?.();
      this.beforeMove = null;
      if (this.commits.get(String(sent.sha))!.parent !== this.branch) return answer({ message: "Update is not a fast forward" }, 422);
      this.branch = String(sent.sha);
      return answer({});
    }
    return answer({ message: `Not expected: ${method} ${path}` }, 500);
  };

  private blob(bytes: Uint8Array): string {
    const sha = createHash("sha1").update(bytes).digest("hex");
    this.blobs.set(sha, bytes);
    return sha;
  }

  private commit(files: Map<string, string>, parent: string, author: string): string {
    const tree = `tree-${this.trees.size}`;
    this.trees.set(tree, files);
    const sha = `commit-${this.commits.size}`;
    this.commits.set(sha, { sha, tree, parent, author });
    return sha;
  }

  private tree(commit: string): Map<string, string> {
    return this.trees.get(this.commits.get(commit)!.tree)!;
  }

  private changedBy(path: string): string {
    for (let sha = this.branch; sha;) {
      const { parent, author } = this.commits.get(sha)!;
      if (this.tree(sha).get(path) !== (parent ? this.tree(parent).get(path) : undefined)) return author;
      sha = parent;
    }
    return "";
  }
}
