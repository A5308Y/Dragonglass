import { describe, expect, it } from "vitest";
import { BURST_SECONDS, decoding, hexagons, waveLight } from "../src/ui/hologram";

describe("the hologram for a completed Project", () => {
  it("covers the window with hexagons, few enough to draw on a large screen", () => {
    const cells = hexagons(2560, 1440);
    expect(Math.max(...cells.map(({ x }) => x))).toBeGreaterThanOrEqual(2560);
    expect(Math.max(...cells.map(({ y }) => y))).toBeGreaterThanOrEqual(1440);
    expect(cells.length).toBeLessThan(2500);
  });

  it("runs outwards and is dark again within three seconds", () => {
    expect(waveLight(100, 0)).toBe(0);
    expect(waveLight(100, 0.43)).toBeGreaterThan(waveLight(700, 0.43));
    expect(waveLight(700, 1.2)).toBeGreaterThan(0.3);
    expect(BURST_SECONDS).toBeLessThan(3);
    for (const distance of [0, 300, 1500]) expect(waveLight(distance, BURST_SECONDS)).toBe(0);
  });

  it("decodes a number from the left and leaves its words alone", () => {
    expect(decoding("9 h 10 min", 0, () => 0.75)).toBe("7 h 77 min");
    expect(decoding("9 h 10 min", 0.5, () => 0.75)).toBe("9 h 77 min");
    expect(decoding("9 h 10 min", 1, () => 0.75)).toBe("9 h 10 min");
  });
});
