/**
 * What an Action was like before it was given to somebody, a person or an agent. Waiting Actions keep
 * neither context nor energy, so taking one back needs them from here.
 */

import type { Action, ActionChanges } from "./types";

export type ActionBefore = Pick<Action, "status"> & Partial<Pick<Action,
  "context" | "mode" | "focus" | "energy" | "estimate" | "followUp" | "waitingSince" | "delegatedTo" | "scheduledStart" | "durationMinutes">>;

const KEPT = ["context", "mode", "focus", "energy", "estimate", "followUp", "waitingSince", "delegatedTo", "scheduledStart", "durationMinutes"] as const;

export function beforeDelegation(action: Action): ActionBefore {
  const kept = Object.fromEntries(KEPT.flatMap((key) => (action[key] === undefined ? [] : [[key, action[key]]])));
  return { status: action.status, ...kept };
}

/** The change that puts the Action back. */
export function takeBack({ status, ...before }: ActionBefore): ActionChanges {
  return { ...before, status, followUp: before.followUp ?? "", delegatedTo: before.delegatedTo ?? "" };
}
