import { requestUrl } from "obsidian";
import type { CollectionName, OuraRecord } from "../elm/core";

const BASE_URL = "https://api.ouraring.com/v2/usercollection";

export class OuraApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    body: string,
  ) {
    super(`Oura API ${status} on ${path}${body ? `: ${body.slice(0, 200)}` : ""}`);
  }
}

/** Returns a valid access token; `force` asks for a refresh even if it looks fresh. */
export type TokenProvider = (force: boolean) => Promise<string>;

export class OuraApi {
  constructor(private readonly token: TokenProvider) {}

  async personalInfo(): Promise<OuraRecord> {
    return (await this.get("personal_info", {})) as OuraRecord;
  }

  /** All pages of one collection query. */
  async fetchAll(path: CollectionName, params: Record<string, string>): Promise<OuraRecord[]> {
    const records: OuraRecord[] = [];
    let nextToken: string | null = null;
    do {
      const query: Record<string, string> = nextToken ? { ...params, next_token: nextToken } : params;
      const page = (await this.get(path, query)) as { data?: unknown; next_token?: unknown };
      if (Array.isArray(page.data)) records.push(...(page.data as OuraRecord[]));
      nextToken = typeof page.next_token === "string" && page.next_token !== "" ? page.next_token : null;
    } while (nextToken !== null);
    return records;
  }

  private async get(path: string, params: Record<string, string>): Promise<unknown> {
    const url = `${BASE_URL}/${path}?${new URLSearchParams(params).toString()}`;
    let response = await this.request(url, await this.token(false));
    if (response.status === 401) response = await this.request(url, await this.token(true));
    if (response.status >= 400) throw new OuraApiError(response.status, path, response.text);
    return response.json;
  }

  private request(url: string, accessToken: string) {
    return requestUrl({
      url,
      headers: { Authorization: `Bearer ${accessToken}` },
      throw: false,
    });
  }
}
