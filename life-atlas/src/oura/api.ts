import { requestUrl } from "obsidian";
import { addDays, chunk, type DayRange } from "../domain/dates";
import type { CollectionName, OuraRecord } from "../domain/store";

const BASE_URL = "https://api.ouraring.com/v2/usercollection";

// Oura limits heart-rate queries to a 30-day span; stay well below it.
const HEARTRATE_CHUNK_DAYS = 7;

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

  async fetchCollection(collection: CollectionName, range: DayRange): Promise<OuraRecord[]> {
    if (collection === "heartrate") {
      const records: OuraRecord[] = [];
      for (const part of chunk(range, HEARTRATE_CHUNK_DAYS)) {
        records.push(
          ...(await this.fetchAll("heartrate", {
            start_datetime: `${part.start}T00:00:00+00:00`,
            end_datetime: `${addDays(part.end, 1)}T00:00:00+00:00`,
          })),
        );
      }
      return records;
    }
    // end_date is treated as exclusive by some endpoints; ask for one more
    // day. Extra records are still correct data and get stored as such.
    return this.fetchAll(collection, {
      start_date: range.start,
      end_date: addDays(range.end, 1),
    });
  }

  async personalInfo(): Promise<OuraRecord> {
    return (await this.get("personal_info", {})) as OuraRecord;
  }

  private async fetchAll(path: string, params: Record<string, string>): Promise<OuraRecord[]> {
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
