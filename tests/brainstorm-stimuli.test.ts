import { describe, expect, it } from "vitest";
import { noteExcerpt, pickWords, WORD_GROUPS } from "../src/domain/brainstorm-stimuli";

describe("pickWords", () => {
  it("draws ten words, two from each group", () => {
    const words = pickWords();
    expect(words).toHaveLength(10);
    expect(new Set(words).size).toBe(10);
    for (const group of Object.values(WORD_GROUPS)) {
      expect(words.filter((word) => group.includes(word)).length).toBeGreaterThanOrEqual(2);
    }
  });

  it("has a bank of some hundreds, each word in one group", () => {
    const all = Object.values(WORD_GROUPS).flat();
    expect(all.length).toBeGreaterThanOrEqual(300);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("noteExcerpt", () => {
  it("keeps the prose and drops frontmatter, headings, code and marks", () => {
    const note = [
      "---", "tags: [x]", "---", "# Title", "",
      "The **garden** needs a [[Plans/Water plan|watering plan]] before [summer](https://example.com).",
      "```", "code here", "```",
      "- [ ] Buy a hose for the [[Shed]]",
    ].join("\n");
    expect(noteExcerpt(note)).toBe("The garden needs a watering plan before summer. Buy a hose for the Shed");
  });

  it("cuts long prose at a word", () => {
    const excerpt = noteExcerpt("word ".repeat(200), 50);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(51);
    expect(excerpt).not.toContain("wor…");
  });

  it("is empty for a note with too little prose", () => {
    expect(noteExcerpt("# Heading\n\n![[image.png]]\n\nShort.")).toBe("");
  });
});
