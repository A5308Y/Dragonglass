export class HandoffTokenError extends Error {}

export function repositoryName(value: unknown): string;

export interface RepositoryFile {
  sha: string;
  size: number;
}

export type RepositoryFiles = ReadonlyMap<string, RepositoryFile>;

export interface RepositoryChange {
  write?: ReadonlyArray<{ path: string; data: string | Uint8Array }>;
  remove?: readonly string[];
}

export type RepositoryRequest = (request: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}) => Promise<{ status: number; text: string }>;

export class HandoffRepository {
  constructor(options: {
    name: string;
    token: () => string | Promise<string>;
    request: RepositoryRequest;
    wait?: (ms: number) => Promise<unknown>;
  });
  readonly name: string;
  check(): Promise<{ branch: string }>;
  login(): Promise<string>;
  head(): Promise<string>;
  files(commit: string): Promise<RepositoryFiles>;
  read(file: RepositoryFile): Promise<Uint8Array>;
  readJson(file: RepositoryFile | undefined): Promise<Record<string, unknown> | null>;
  changedBy(path: string): Promise<string>;
  commit(message: string, change: (files: RepositoryFiles) => RepositoryChange | null | Promise<RepositoryChange | null>): Promise<boolean>;
}

export function toBase64(bytes: Uint8Array): string;
export function fromBase64(text: string): Uint8Array;
