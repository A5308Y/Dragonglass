/**
 * A soft two-note chime for an Action ticked off, made with the Web Audio API rather
 * than shipped as a sound file. A bigger finish (a Project's last open Action, or on
 * time) adds a third, higher note. Quietly does nothing where audio isn't available.
 */
export class DoneChime {
  private context: AudioContext | null = null;

  play(big: boolean): void {
    this.sound((big ? [659.25, 830.61, 987.77] : [659.25, 987.77]).map((frequency, index) => ({ frequency, at: index * 0.09, length: 0.45 })));
  }

  /** For a whole Project: the same bells climbing an octave into a chord that rings out. */
  playFinale(): void {
    const climb = [329.63, 415.3, 493.88].map((frequency, index) => ({ frequency, at: index * 0.1, length: 0.5 }));
    const chord = [659.25, 830.61, 987.77, 1318.51].map((frequency, index) => ({ frequency, at: 0.34 + index * 0.02, length: 1.9 }));
    this.sound([...climb, ...chord]);
  }

  private sound(notes: { frequency: number; at: number; length: number }[]): void {
    const context = this.audio();
    if (!context) return;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    const start = context.currentTime + 0.01;
    for (const { frequency, at: offset, length } of notes) {
      const at = start + offset;
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(notes.length > 3 ? 0.07 : 0.12, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + length + 0.05);
    }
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
