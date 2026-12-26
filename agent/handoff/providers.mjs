// The agents a machine can offer. A new one is an entry here and a runner that keeps to the run
// folder's contract (`agent/README.md`); neither the helper nor Dragonglass knows more about it.

export const PROVIDERS = {
  claude: {
    name: "Claude",
    detail: "Claude Code, on your Claude plan",
    /** The service in `agent/compose.yaml`. */
    service: "agent-claude",
    /** What it needs from the Keychain, by the environment variable that hands it to the containers. */
    secrets: { CLAUDE_PLAN_TOKEN: "dragonglass-handoff-claude" },
    environment: ({ claude = {} }) => ({ CLAUDE_MODEL: word(claude.model), CLAUDE_EFFORT: word(claude.effort) }),
  },
};

/** What the person may set in the repository's `settings.json`, with what holds without it. */
export function helperSettings(raw) {
  const value = raw ?? {};
  const whole = (number, least, most, otherwise) => (Number.isInteger(number) && number >= least && number <= most ? number : otherwise);
  return {
    claude: value.claude && typeof value.claude === "object" ? value.claude : {},
    maxRuns: whole(value.maxRuns, 1, 8, 2),
    maxMinutes: whole(value.maxMinutes, 1, 24 * 60, 60),
    maxTurns: whole(value.maxTurns, 1, 2_000, 150),
    answerHours: whole(value.answerHours, 1, 24 * 14, 72),
  };
}

/** A model's or an effort's name, and nothing that could be more than that. */
function word(value) {
  return typeof value === "string" && /^[\w.[\]-]{1,80}$/.test(value) ? value : "";
}
