/**
 * Stimuli for a Brainstorm session that the host supplies: random words from a bank of groups, and
 * short excerpts from notes in the vault. Brainstorming is about the number of ideas, and different
 * stimuli lead to different ones. The questions and the crossover with another Project are Elm's
 * (`Brainstorm.elm`), since they need nothing from the host.
 */

/** The word bank, in groups, so that each shuffle mixes kinds of words. */
export const WORD_GROUPS: Readonly<Record<string, readonly string[]>> = {
  ideas: [
    "alignment", "ambiguity", "attention", "boundary", "breakthrough", "calm", "challenge", "clarity", "coherence", "constraint",
    "contrast", "curiosity", "decision", "empathy", "friction", "generosity", "momentum", "possibility", "question", "simplicity",
    "habit", "ritual", "trust", "patience", "rhythm", "tension", "surprise", "play", "silence", "abundance",
    "scarcity", "freedom", "routine", "detour", "threshold", "legacy", "promise", "secret", "gift", "mistake",
    "luck", "debt", "ownership", "permission", "invitation", "apology", "celebration", "deadline", "home", "journey",
    "reward", "rule", "exception", "default", "habitat", "signal", "noise", "shortcut", "pause", "beginning",
  ],
  verbs: [
    "absorb", "accelerate", "adapt", "align", "amplify", "anchor", "assemble", "balance", "blend", "branch",
    "bridge", "build", "calibrate", "capture", "carve", "cascade", "clarify", "combine", "compress", "connect",
    "borrow", "brew", "dissolve", "drift", "echo", "fold", "forget", "gather", "hide", "invert",
    "juggle", "knit", "lend", "melt", "imitate", "nest", "orbit", "peel", "plant", "polish",
    "prune", "repair", "rewind", "scatter", "shrink", "sketch", "slow", "split", "stack", "steer",
    "stretch", "swap", "teach", "translate", "trim", "unlock", "weave", "whisper", "wrap", "zoom",
  ],
  nature: [
    "algae", "aquifer", "archipelago", "aurora", "avalanche", "bark", "basalt", "blossom", "boulder", "canopy",
    "canyon", "cave", "cedar", "current", "delta", "forest", "glacier", "horizon", "island", "river",
    "beehive", "coral", "dune", "eclipse", "fern", "fog", "geyser", "hedgehog", "lagoon", "lichen",
    "meadow", "migration", "moss", "mushroom", "octopus", "orchard", "owl", "pebble", "pollen", "puddle",
    "rainbow", "reef", "root", "seed", "shell", "snowflake", "spider web", "spring", "storm", "swamp",
    "thunder", "tide", "tundra", "volcano", "waterfall", "whale", "wildfire", "willow", "wind", "wolf",
  ],
  things: [
    "hammock", "antenna", "anvil", "arcade", "arrow", "atrium", "axle", "balcony", "beacon", "bellows",
    "blade", "tunnel", "compass", "hinge", "key", "lens", "mirror", "pulley", "sieve", "window",
    "backpack", "ballot", "bicycle", "blanket", "bookshelf", "bottle", "calendar", "candle", "chessboard", "clock",
    "cookbook", "crane", "dice", "door", "elevator", "envelope", "ferry", "flashlight", "garden hose", "kite",
    "ladder", "lantern", "library", "lighthouse", "map", "marketplace", "microscope", "museum", "notebook", "orchestra",
    "parachute", "passport", "puzzle", "radio", "recipe", "suitcase", "telescope", "toolbox", "train station", "umbrella",
  ],
  qualities: [
    "airy", "amber", "aromatic", "azure", "bitter", "blurred", "bold", "braided", "brittle", "briny",
    "crisp", "dappled", "echoing", "glowing", "grainy", "luminous", "muted", "rough", "silken", "warm",
    "ancient", "backwards", "borrowed", "broken", "childlike", "clumsy", "cold", "crowded", "curious", "dangerous",
    "empty", "endless", "fragile", "frozen", "generous", "giant", "hidden", "honest", "invisible", "lazy",
    "loud", "magnetic", "miniature", "nocturnal", "noisy", "playful", "portable", "quiet", "secondhand", "shared",
    "sleepy", "sticky", "tangled", "temporary", "tiny", "upside-down", "weightless", "wild", "wobbly", "young",
  ],
};

/** How many words a shuffle draws from each group: ten in all. */
const PER_GROUP = 2;

/** Ten words, two from each group, in a mixed order. `random` returns a number in [0, 1). */
export function pickWords(random: () => number = Math.random): string[] {
  const words = Object.values(WORD_GROUPS).flatMap((group) => pickRandom(group, PER_GROUP, random));
  return pickRandom(words, words.length, random);
}

export function pickRandom<T>(items: readonly T[], count: number, random: () => number = Math.random): T[] {
  const pool = [...items];
  const result: T[] = [];
  while (pool.length && result.length < count) result.push(...pool.splice(Math.floor(random() * pool.length), 1));
  return result;
}

/** The longest excerpt shown, in characters. */
export const EXCERPT_LENGTH = 320;

/** Shorter than this, an excerpt says too little to spark anything. */
const SHORTEST_EXCERPT = 40;

/**
 * A note's opening prose as plain text, for a session to read as a stimulus: without frontmatter,
 * headings, code, tables, embeds and Markdown marks, cut at a word near `max` characters. Empty when
 * the note has too little prose.
 */
export function noteExcerpt(markdown: string, max = EXCERPT_LENGTH): string {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines: string[] = [];
  let inCode = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode || !line || line.startsWith("#") || line.startsWith("|") || line.startsWith("![[") || /^[-*_]{3,}$/.test(line)) continue;
    lines.push(plainText(line));
    if (lines.join(" ").length > max) break;
  }
  const text = lines.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (text.length < SHORTEST_EXCERPT) return "";
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, "")}…`;
}

function plainText(line: string): string {
  return line
    .replace(/^>\s*(\[![^\]]*\][+-]?\s*)?/, "")
    .replace(/^([-*+]|\d+\.)\s+(\[.\]\s+)?/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, (_, target: string) => target.split("#")[0]!.split("/").pop()!)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|`|==|~~)/g, "")
    .replace(/(^|\s)#[\w/-]+/g, "$1")
    .trim();
}
