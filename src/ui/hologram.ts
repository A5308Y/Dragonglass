/**
 * The flourish when a Project is completed in Horizon: two waves of light run outwards from the dialog's check
 * through a grid of hexagons, with streaks of light ahead of them, and the numbers decode. One canvas
 * behind the dialog for under three seconds, drawn at one pixel per point and then taken off the page,
 * so nothing keeps the computer busy afterwards. Nothing at all where the system asks for less motion.
 */

/** A hexagon's radius, and how fast and how wide a wave is, in points (per second). */
const HEX = 26;
const SPEED = 780;
const WIDTH = 85;
/** When the two waves set off, and when all is over, in seconds. */
const WAVES = [0.3, 0.75];
export const BURST_SECONDS = 2.5;

export interface Point { x: number; y: number }

/** The centres of a grid of hexagons that covers the window. */
export function hexagons(width: number, height: number): Point[] {
  const across = Math.sqrt(3) * HEX;
  const cells: Point[] = [];
  for (let row = 0; row * HEX * 1.5 < height + HEX; row++) {
    for (let x = row % 2 ? across / 2 : 0; x < width + across; x += across) cells.push({ x, y: row * HEX * 1.5 });
  }
  return cells;
}

/** How bright a hexagon at this distance is, from 0 to 1: lit as a wave passes, with an afterglow. */
export function waveLight(distance: number, time: number): number {
  let light = 0;
  WAVES.forEach((from, index) => {
    const behind = (time - from) * SPEED - distance;
    const pass = behind < 0 ? Math.exp(-((behind / (WIDTH * 0.3)) ** 2)) : Math.exp(-behind / WIDTH);
    if (time > from) light = Math.max(light, pass * (index ? 0.6 : 1));
  });
  // It thins out with the distance, and everything is dark by the end.
  return light * Math.exp(-distance / 1100) * Math.min(1, Math.max(0, (BURST_SECONDS - time) / 0.5));
}

function lessMotion(node: HTMLElement): boolean {
  return (node.ownerDocument.defaultView ?? window).matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Plays it in `container` behind its dialog, from the middle of `source`, and returns what ends it early. */
export function showHologram(container: HTMLElement, source: HTMLElement): () => void {
  const win = container.ownerDocument.defaultView ?? window;
  const dialog = container.querySelector(".modal");
  if (!dialog || lessMotion(container)) return () => undefined;
  const canvas = container.createEl("canvas", { cls: "dg-finish-burst is-behind", attr: { "aria-hidden": "true" } });
  container.insertBefore(canvas, dialog);
  canvas.width = win.innerWidth;
  canvas.height = win.innerHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    canvas.remove();
    return () => undefined;
  }
  // Measured without the dialog's opening, which squeezes it: its middle stays where it is.
  const box = dialog.getBoundingClientRect();
  const origin = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const cells = hexagons(canvas.width, canvas.height).map((cell) => ({ ...cell, distance: Math.hypot(cell.x - origin.x, cell.y - origin.y) }));
  const streaks = Array.from({ length: 44 }, (_, index) => ({
    angle: ((index + Math.random()) / 44) * Math.PI * 2,
    speed: 900 + Math.random() * 900,
    length: 50 + Math.random() * 130,
    delay: WAVES[0]! + Math.random() * 0.5,
  }));
  const corners = Array.from({ length: 6 }, (_, index) => {
    const angle = Math.PI / 6 + (index * Math.PI) / 3;
    return { x: Math.cos(angle) * (HEX - 2), y: Math.sin(angle) * (HEX - 2) };
  });
  let start: number | null = null;
  let colour = "";
  let frame = 0;
  const stop = () => {
    win.cancelAnimationFrame(frame);
    canvas.remove();
  };
  const draw = (now: number) => {
    if (start === null) {
      start = now;
      // Read only now: Horizon's colors reach the dialog just after it has opened.
      colour = win.getComputedStyle(source).color;
    }
    const time = (now - start) / 1000;
    if (time > BURST_SECONDS) return stop();
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = context.fillStyle = colour;
    context.lineWidth = 1.5;
    for (const { x, y, distance } of cells) {
      const light = waveLight(distance, time);
      if (light < 0.03) continue;
      context.beginPath();
      for (const corner of corners) context.lineTo(x + corner.x, y + corner.y);
      context.closePath();
      context.globalAlpha = light;
      context.stroke();
      context.globalAlpha = light * light * 0.35;
      context.fill();
    }
    context.lineWidth = 2;
    for (const { angle, speed, length, delay } of streaks) {
      const age = time - delay;
      if (age < 0 || age > 1) continue;
      const head = age * speed;
      const tail = Math.max(0, head - length);
      context.globalAlpha = (1 - age) * 0.9;
      context.beginPath();
      context.moveTo(origin.x + Math.cos(angle) * tail, origin.y + Math.sin(angle) * tail);
      context.lineTo(origin.x + Math.cos(angle) * head, origin.y + Math.sin(angle) * head);
      context.stroke();
    }
    frame = win.requestAnimationFrame(draw);
  };
  frame = win.requestAnimationFrame(draw);
  return stop;
}

/** The text part-way through decoding: digits from the left are settled, the rest still run. */
export function decoding(text: string, share: number, random: () => number): string {
  const digits = text.replace(/\D/g, "").length;
  let seen = 0;
  return text.replace(/\d/g, (digit) => (seen++ < Math.floor(share * digits) ? digit : String(Math.floor(random() * 10))));
}

/** Runs the digits in `node` until they settle on its text. Returns what settles it at once. */
export function decodeDigits(node: HTMLElement, delay: number): () => void {
  const text = node.textContent ?? "";
  if (lessMotion(node)) return () => undefined;
  const win = node.ownerDocument.defaultView ?? window;
  const steps = 16;
  let step = -Math.round(delay / 50);
  const timer = win.setInterval(() => {
    step++;
    node.textContent = step >= steps ? text : decoding(text, Math.max(0, step) / steps, Math.random);
    if (step >= steps) win.clearInterval(timer);
  }, 50);
  return () => {
    win.clearInterval(timer);
    node.textContent = text;
  };
}
