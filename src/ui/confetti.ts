/**
 * The flourish when a Project is completed in Plain: paper confetti (Horizon has `hologram.ts`).
 * One canvas over the dialog for under three seconds, drawn at one pixel per point and then taken
 * off the page, so nothing keeps the computer busy afterwards. Nothing at all where the system
 * asks for less motion.
 */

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

const COLOURS = ["--color-red", "--color-orange", "--color-yellow", "--color-green", "--color-cyan", "--color-blue", "--color-purple", "--color-pink"];
const FALL = 900;
/** How fast the air slows a particle, per second. */
const DRAG = 1.7;

/** Where everything starts: both lower corners of the dialog. */
export function confettiPieces(box: { left: number; top: number; width: number; height: number }, random: () => number): Particle[] {
  const between = (from: number, to: number) => from + random() * (to - from);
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
      colour: Math.floor(random() * COLOURS.length),
      spin: between(-9, 9),
      delay: between(0, 0.15),
      life: between(1.9, 2.6),
    };
  });
}

/** Where a particle is `age` seconds after it set off. */
export function particleAt(particle: Particle, age: number): { x: number; y: number } {
  const eased = (1 - Math.exp(-DRAG * age)) / DRAG;
  const terminal = FALL / DRAG;
  return { x: particle.x + particle.dx * eased, y: particle.y + (particle.dy - terminal) * eased + terminal * age };
}

/** Plays it over the dialog in `container` and returns what ends it early. */
export function throwConfetti(container: HTMLElement): () => void {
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
  const colours = COLOURS.map((name) => styles.getPropertyValue(name).trim() || "#e0a030");
  const particles = confettiPieces(dialog.getBoundingClientRect(), Math.random);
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
      const { x, y } = particleAt(particle, age);
      const left = 1 - age / particle.life;
      // Paper turning over: its height follows the turn.
      const turn = particle.spin * age;
      context.globalAlpha = Math.min(1, left * 3);
      context.fillStyle = colours[particle.colour]!;
      context.setTransform(Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), x, y);
      const height = particle.size * 0.6 * Math.abs(Math.cos(turn * 1.7)) + 1;
      context.fillRect(-particle.size / 2, -height / 2, particle.size, height);
    }
    frame = win.requestAnimationFrame(draw);
  };
  frame = win.requestAnimationFrame(draw);
  return stop;
}
