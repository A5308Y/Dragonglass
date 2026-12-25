import { describe, expect, it } from "vitest";
import { confettiPieces, particleAt } from "../src/ui/confetti";

const box = { left: 400, top: 200, width: 500, height: 500 };
/** Evenly spread and the same every time. */
const steady = () => {
  let seed = 7;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
};
const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe("the confetti for a completed Project", () => {
  it("is over in under three seconds", () => {
    const particles = confettiPieces(box, steady());
    expect(Math.max(...particles.map(({ delay, life }) => delay + life))).toBeLessThan(3);
    expect(particles.length).toBeLessThan(150);
  });

  it("throws confetti up from both sides and lets it fall", () => {
    const particles = confettiPieces(box, steady());
    expect(new Set(particles.map(({ x }) => x))).toEqual(new Set([400, 900]));
    const height = (age: number) => middle(particles.map((particle) => particleAt(particle, age).y));
    expect(height(0.6)).toBeLessThan(height(0));
    expect(height(2)).toBeGreaterThan(height(0.6));
  });
});
