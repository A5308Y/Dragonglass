/**
 * The UTC offsets in effect between two instants, for elm/src/Atlas/Zone.elm:
 * one entry per offset, starting at the minute it takes effect.
 */
export function zoneEras(from: number, to: number): { start: number; offset: number }[] {
  const offsetAt = (ms: number) => -new Date(ms).getTimezoneOffset();
  const hour = 3_600_000;
  const eras = [{ start: from, offset: offsetAt(from) }];
  for (let t = from + hour; t <= to + hour; t += hour) {
    const current = eras[eras.length - 1]!.offset;
    if (offsetAt(t) === current) continue;
    // Narrow the change down to the minute.
    let lo = t - hour;
    let hi = t;
    while (hi - lo > 60_000) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (offsetAt(mid) === current) lo = mid;
      else hi = mid;
    }
    eras.push({ start: hi, offset: offsetAt(hi) });
  }
  return eras;
}
