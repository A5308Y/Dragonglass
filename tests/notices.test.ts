import { describe, expect, it } from "vitest";
import { clearOfBars } from "../src/ui/notices";

const bar = (top: number, bottom: number) => ({ top, bottom });

describe("where a phone's notices end", () => {
  it("is the bottom of the screen without any bar", () => {
    expect(clearOfBars(844, [])).toBe(844);
  });

  it("is above Obsidian's floating bar, and above what stands on that", () => {
    const navigation = bar(762, 810);
    expect(clearOfBars(844, [navigation])).toBe(762);
    // The board's "+" floats above the line with today's finished Actions.
    expect(clearOfBars(844, [bar(650, 702), bar(718, 762), navigation])).toBe(650);
  });

  it("is above a dialog's buttons when there is no room for a notice below them", () => {
    expect(clearOfBars(844, [bar(718, 786)])).toBe(718);
    expect(clearOfBars(844, [bar(496, 564)])).toBe(844);
  });

  it("leaves out bars that scrolled away, are hidden or stand further up", () => {
    const keyboard = 508;
    expect(clearOfBars(keyboard, [bar(520, 590), bar(0, 0), bar(200, 260)])).toBe(keyboard);
  });
});
