/**
 * The flourish when a Project is completed: paper confetti in Plain, rising embers in Horizon.
 * One canvas over the dialog for under three seconds, drawn at one pixel per point and then taken
 * off the page, so nothing keeps the computer busy afterwards. Nothing at all where the system
 * asks for less motion.
 */

export type BurstKind = "confetti" | "embers";

export interface Particle {
  x: number;
  y: number;
  /** Points per second. */
  dx: number;
  dy: number;
  size: number;
  colour: number;
  spin: number;
  /** Seconds after the start at which it sets off, and how long it lasts. */
  delay: number;
  life: number;
}

const CONFETTI = ["--color-red", "--color-orange", "--color-yellow", "--color-green", "--color-cyan", "--color-blue", "--color-purple", "--color-pink"];
const EMBERS = ["#ffd98a", "#ffb866", "#fff1cf", "#a7e8f4"];
const FALL = { confetti: 900, embers: -30 };
/** How fast the air slows a particle, per second. */
const DRAG = { confetti: 1.7, embers: 1.1 };

/** Where everything starts: confetti from both lower corners of the dialog, embers along its foot. */
export function burstParticles(kind: BurstKind, box: { left: number; top: number; width: number; height: number }, random: () => number): Particle[] {
  const between = (from: number, to: number) => from + random() * (to - from);
  if (kind === "embers") {
    return Array.from({ length: 120 }, () => ({
      x: box.left + between(-0.15, 1.15) * box.width,
      y: box.top + between(0.75, 1.05) * box.height,
      dx: between(-50, 50),
      dy: between(-620, -180),
      size: between(4, 12),
      colour: Math.floor(random() * EMBERS.length),
      spin: between(1, 5),
      delay: between(0, 0.8),
      life: between(1.1, 1.9),
    }));
  }
  return Array.from({ length: 130 }, (_, index) => {
    const left = index % 2 === 0;
    const angle = between(0.95, 1.5);
    const speed = between(700, 1650);
    return {
      x: left ? box.left : box.left + box.width,
      y: box.top + box.height * 0.8,
      dx: Math.cos(angle) * speed * (left ? -0.5 : 0.5) + between(-1, 1) * speed * 0.35,
      dy: -Math.sin(angle) * speed,
      size: between(6, 11),
      colour: Math.floor(random() * CONFETTI.length),
      spin: between(-9, 9),
      delay: between(0, 0.15),
      life: between(1.9, 2.6),
    };
  });
}

/** Where a particle is `age` seconds after it set off. */
export function particleAt(particle: Particle, kind: BurstKind, age: number): { x: number; y: number } {
  const drag = DRAG[kind];
  const eased = (1 - Math.exp(-drag * age)) / drag;
  const terminal = FALL[kind] / drag;
  return { x: particle.x + particle.dx * eased, y: particle.y + (particle.dy - terminal) * eased + terminal * age };
}

/** Plays it over the dialog in `container` and returns what ends it early. */
export function finishBurst(container: HTMLElement, kind: BurstKind): () => void {
  const win = container.ownerDocument.defaultView ?? window;
  const dialog = container.querySelector(".modal");
  if (!dialog || win.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => undefined;
  const canvas = container.createEl("canvas", { cls: "dg-finish-burst", attr: { "aria-hidden": "true" } });
  canvas.width = win.innerWidth;
  canvas.height = win.innerHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    canvas.remove();
    return () => undefined;
  }
  const styles = win.getComputedStyle(container);
  const colours = kind === "embers" ? EMBERS : CONFETTI.map((name) => styles.getPropertyValue(name).trim() || "#e0a030");
  const glows = kind === "embers" ? colours.map((colour) => glow(container, colour)) : [];
  const particles = burstParticles(kind, dialog.getBoundingClientRect(), Math.random);
  const end = Math.max(...particles.map(({ delay, life }) => delay + life));
  let start: number | null = null;
  let frame = 0;
  const stop = () => {
    win.cancelAnimationFrame(frame);
    canvas.remove();
  };
  const draw = (now: number) => {
    start ??= now;
    const time = (now - start) / 1000;
    if (time > end) return stop();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const particle of particles) {
      const age = time - particle.delay;
      if (age < 0 || age > particle.life) continue;
      const { x, y } = particleAt(particle, kind, age);
      const left = 1 - age / particle.life;
      if (kind === "embers") {
        // They flicker as they rise, and are drawn from a picture of a glow: cheaper than a blur each.
        context.globalAlpha = Math.min(1, left * 1.6) * (0.75 + 0.25 * Math.sin(age * particle.spin * 6));
        const size = particle.size * 3;
        context.drawImage(glows[particle.colour]!, x - size / 2, y - size / 2, size, size);
      } else {
        // Paper turning over: its height follows the turn.
        const turn = particle.spin * age;
        context.globalAlpha = Math.min(1, left * 3);
        context.fillStyle = colours[particle.colour]!;
        context.setTransform(Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), x, y);
        const height = particle.size * 0.6 * Math.abs(Math.cos(turn * 1.7)) + 1;
        context.fillRect(-particle.size / 2, -height / 2, particle.size, height);
      }
    }
    frame = win.requestAnimationFrame(draw);
  };
  frame = win.requestAnimationFrame(draw);
  return stop;
}

function glow(container: HTMLElement, colour: string): HTMLCanvasElement {
  const canvas = container.ownerDocument.createElement("canvas");
  canvas.width = canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const light = context.createRadialGradient(16, 16, 0, 16, 16, 16);
  light.addColorStop(0, "#fff");
  light.addColorStop(0.25, colour);
  light.addColorStop(1, `${colour}00`);
  context.fillStyle = light;
  context.fillRect(0, 0, 32, 32);
  return canvas;
}
