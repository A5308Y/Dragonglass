import { Elm, type CorePorts, type ElmApp } from "./compiled.js";

// JSON shapes exchanged with elm/src/Core.elm. Days are "YYYY-MM-DD", months "YYYY-MM".

export type OuraRecord = Record<string, unknown>;
export type CollectionName = "daily_sleep" | "sleep" | "daily_readiness" | "daily_activity" | "heartrate";

export interface DayRange {
  start: string;
  end: string;
}

export interface CoreApi {
  importPlan: {
    payload: { today: string; lastSyncDay: string | null; initialDays: number; overlapDays: number };
    result: {
      window: DayRange;
      months: string[];
      requests: { collection: CollectionName; params: Record<string, string> }[];
    };
  };
  applyMonth: {
    payload: {
      month: string;
      existing: string | null;
      window: DayRange;
      fetched: Partial<Record<CollectionName, OuraRecord[]>>;
    };
    result: { text: string; changed: boolean };
  };
}

/** The Elm core as an async function call per operation. */
export class Core {
  private readonly app: ElmApp<CorePorts> = Elm.Core.init();
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  constructor() {
    this.app.ports.responses.subscribe(({ id, ok, error }) => {
      const call = this.pending.get(id);
      if (!call) return;
      this.pending.delete(id);
      if (error !== undefined) call.reject(new Error(error));
      else call.resolve(ok);
    });
  }

  call<Op extends keyof CoreApi>(op: Op, payload: CoreApi[Op]["payload"]): Promise<CoreApi[Op]["result"]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.app.ports.requests.send({ id, op, payload });
    });
  }
}
