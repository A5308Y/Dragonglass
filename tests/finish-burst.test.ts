import { describe, expect, it } from "vitest";
import { burstParticles, particleAt, type BurstKind } from "../src/ui/finish-burst";

const box = { left: 400, top: 200, width: 500, height: 500 };
/** Evenly spread and the same every time. */
const steady = () => {
  let seed = 7;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
};
const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe("the flourish for a completed Project", () => {
  it.each<BurstKind>(["confetti", "embers"])("is over in under three seconds (%s)", (kind) => {
    const particles = burstParticles(kind, box, steady());
    expect(Math.max(...particles.map(({ delay, life }) => delay + life))).toBeLessThan(3);
    expect(particles.length).toBeLessThan(150);
  });

  it("throws confetti up from both sides and lets it fall", () => {
    const particles = burstParticles("confetti", box, steady());
    expect(new Set(particles.map(({ x }) => x))).toEqual(new Set([400, 900]));
    const height = (age: number) => middle(particles.map((particle) => particleAt(particle, "confetti", age).y));
    expect(height(0.6)).toBeLessThan(height(0));
    expect(height(2)).toBeGreaterThan(height(0.6));
  });

  it("lets embers only rise", () => {
    for (const particle of burstParticles("embers", box, steady())) {
      expect(particleAt(particle, "embers", 0.5).y).toBeLessThan(particle.y);
      expect(particleAt(particle, "embers", 1).y).toBeLessThan(particleAt(particle, "embers", 0.5).y);
    }
  });
});
