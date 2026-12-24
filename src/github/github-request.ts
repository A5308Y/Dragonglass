import { requestUrl } from "obsidian";
import { GITHUB_ENDPOINT } from "../domain/github";

/** Answers a GraphQL query with its `data`. */
export type GithubRequest = (query: string, variables: Record<string, unknown>) => Promise<Record<string, unknown>>;

type Post = (request: {
  url: string;
  method: string;
  headers: Record<string, string>;
  contentType: string;
  body: string;
  throw: boolean;
}) => Promise<{ status: number; text: string }>;

/** GitHub doesn't take the token, e.g. because it expired; only the person can change that. */
export class GithubTokenError extends Error {}

/** Asks GitHub with the person's access token. */
export function githubRequest(getToken: () => string, post: Post = requestUrl as unknown as Post): GithubRequest {
  return async (query, variables) => {
    const token = getToken();
    if (!token) throw new GithubTokenError("There is no GitHub access token on this device.");
    let response: { status: number; text: string };
    try {
      response = await post({
        url: GITHUB_ENDPOINT,
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        contentType: "application/json",
        body: JSON.stringify({ query, variables }),
        throw: false,
      });
    } catch {
      throw new Error("GitHub could not be reached.");
    }
    return githubAnswer(response);
  };
}

/** GitHub names an error even when only a single pull request couldn't be read, so the data counts first. */
export function githubAnswer({ status, text }: { status: number; text: string }): Record<string, unknown> {
  let body: { data?: unknown; message?: unknown; errors?: unknown } = {};
  try {
    body = JSON.parse(text) as typeof body ?? {};
  } catch {
    // Not JSON: told below by its status.
  }
  if (status === 401) throw new GithubTokenError("GitHub didn't accept the access token. It may have expired.");
  const { data } = body;
  if (status < 400 && typeof data === "object" && data !== null && Object.values(data).some((value) => value !== null)) {
    return data as Record<string, unknown>;
  }
  const [error] = Array.isArray(body.errors) ? body.errors as { message?: unknown }[] : [];
  const said = [error?.message, body.message].find((message) => typeof message === "string" && message) as string | undefined;
  if (status === 429 || /rate limit/i.test(said ?? "")) throw new Error("GitHub was asked too often; the next look tries again.");
  throw new Error(said ? `GitHub answered: ${said.slice(0, 200)}` : `GitHub answered with status ${status}.`);
}
