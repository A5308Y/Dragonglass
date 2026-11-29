/**
 * A soft two-note chime for an Action ticked off, made with the Web Audio API rather
 * than shipped as a sound file. A bigger finish (a Project's last open Action, or on
 * time) adds a third, higher note. Quietly does nothing where audio isn't available.
 */
export class DoneChime {
  private context: AudioContext | null = null;

  play(big: boolean): void {
    const context = this.audio();
    if (!context) return;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    const notes = big ? [659.25, 830.61, 987.77] : [659.25, 987.77];
    const start = context.currentTime + 0.01;
    notes.forEach((frequency, index) => {
      const at = start + index * 0.09;
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.5);
    });
  }

  close(): void {
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }

  private audio(): AudioContext | null {
    if (this.context) return this.context;
    try {
      this.context = new AudioContext();
    } catch {
      return null;
    }
    return this.context;
  }
}
