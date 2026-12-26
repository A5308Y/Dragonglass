import type { RepositoryFiles } from "./repository.mjs";

export function newTaskId(now?: Date, random?: () => number): string;
export function isTaskId(value: unknown): value is string;
export function taskIds(files: RepositoryFiles): string[];
export function taskPath(taskId: string, name: string): string;
export function runPath(taskId: string, name: string): string;
export function notesPath(folderId: string): string;
export function safePath(path: unknown): string | null;
export function isQuestionId(value: unknown): value is string;
export function json(value: unknown): string;
