import { Elm } from "../../.generated/elm-runtime.js";
import { Modal, type App } from "obsidian";
import type { CheckInService } from "../check-ins/check-in-service";
import { AWAY_REASONS, SCALES, SCALE_MAX, feelingUse, saidScale, type CheckIn, type SaidAnswers } from "../domain/check-in";
import { localDate } from "../utils/date";

/** A check-in before this hour still belongs to the evening before, as in Life Atlas. */
const DAY_STARTS_AT = 4;

export interface CheckInModalOptions {
  /** Files what was said; the dialog closes once it is done. */
  save: (said: SaidAnswers) => Promise<unknown>;
  /** Asked from "What to do next?", which also wants to know what kept the person away from it. */
  forSuggestions?: { chatGptReads: boolean };
}

type FromElm = { save: SaidAnswers } | { remove: string };

/** The one check-in dialog (`CheckInDialog.elm`), wherever it is opened from. Nothing in it has to be answered. */
export class CheckInModal extends Modal {
  private cleanup: (() => void) | null = null;

  constructor(app: App, private readonly checkIns: CheckInService, private readonly options: CheckInModalOptions) {
    super(app);
  }

  override onOpen(): void {
    // The kit's dialog look (`ElmModal`'s classes).
    this.modalEl.addClass("dg-modal-shell", "dg-check-in-modal");
    this.contentEl.addClass("dg-modal");
    this.setTitle("How are you?");
    const { forSuggestions } = this.options;
    const elm = Elm.CheckInDialog.init({
      node: this.contentEl.createDiv(),
      flags: { ...this.entries(), away: forSuggestions !== undefined, chatGptReads: forSuggestions?.chatGptReads === true },
    });
    const send = elm.ports.checkInDialogFromHost.send;
    const fromElm = (message: unknown) => void this.handle(message as FromElm, send);
    elm.ports.checkInDialogToHost.subscribe(fromElm);
    const unsubscribe = this.checkIns.subscribe(() => send(this.entries()));
    void this.checkIns.load();
    this.cleanup = () => {
      elm.ports.checkInDialogToHost.unsubscribe(fromElm);
      unsubscribe();
    };
  }

  override onClose(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.contentEl.empty();
  }

  private async handle(message: FromElm, reply: (message: { error: string }) => void): Promise<void> {
    try {
      if ("remove" in message) return await this.checkIns.remove(message.remove);
      if (!isSaid(message.save)) throw new Error("the answers don't fit the dialog");
      await this.options.save(message.save);
      this.close();
    } catch (error) {
      reply({ error: `Could not save: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  /** What the dialog shows of the check-ins there are. */
  private entries(): object {
    return { today: this.today(), used: feelingUse(this.checkIns.getStore(), new Date()) };
  }

  /** The day's check-ins, newest first, so a slip can be taken back. */
  private today(): unknown[] {
    const dayOf = (time: number) => localDate(new Date(time - DAY_STARTS_AT * 3_600_000));
    const today = dayOf(Date.now());
    return this.checkIns.getStore().entries.filter((entry) => !entry.deleted && !entry.quick && dayOf(Date.parse(entry.at)) === today).map(row);
  }
}

function row(entry: CheckIn): object {
  const at = new Date(entry.at);
  return {
    id: entry.id,
    time: `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`,
    ...Object.fromEntries(SCALES.map((scale) => [scale, saidScale(entry, scale)])),
    feelings: entry.feelings,
    strengths: entry.strengths,
    note: entry.note,
  };
}

function isSaid(said: SaidAnswers): boolean {
  return SCALES.every((scale) => said[scale] === null || (Number.isInteger(said[scale]) && Number(said[scale]) >= 1 && Number(said[scale]) <= SCALE_MAX))
    && Array.isArray(said.feelings) && typeof said.note === "string"
    && Array.isArray(said.away) && said.away.every((reason) => AWAY_REASONS.includes(reason));
}
