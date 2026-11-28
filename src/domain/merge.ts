/**
 * Three-way merging for the JSON stores that several devices write (see
 * `SyncedJsonFile` in obsidian-elm-kit). `base` is what this device last read or wrote,
 * `mine` what it has now, `theirs` what the file holds now. The generic helpers live in
 * the kit.
 */
export { byKey, mergeKeyed, recordMap, same } from "obsidian-elm-kit";

/** Of two states, the one fetched or synced last; ISO timestamps compare as strings. */
export function later<V extends { fetched: string }>(mine: V, theirs: V): V {
  return mine.fetched >= theirs.fetched ? mine : theirs;
}
