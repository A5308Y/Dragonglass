import { describe, expect, it } from "vitest";
import { emptyPhysicalInboxStore, mergePhysicalInboxStores, parsePhysicalInboxStore, physicalInboxState, type PhysicalInboxStore } from "../src/domain/physical-inbox";

const answered = (at: Date, empty = true): PhysicalInboxStore => ({ version: 1, answer: { at: at.toISOString(), empty } });

describe("the physical inbox", () => {
  it("asks once a day, by the local day", () => {
    expect(physicalInboxState(emptyPhysicalInboxStore(), "2026-12-24")).toBe("ask");
    const lateEvening = new Date(2026, 11, 23, 23, 59);
    expect(physicalInboxState(answered(lateEvening), "2026-12-23")).toBe("empty");
    expect(physicalInboxState(answered(lateEvening, false), "2026-12-23")).toBe("later");
    expect(physicalInboxState(answered(lateEvening), "2026-12-24")).toBe("ask");
    expect(physicalInboxState(answered(new Date(2026, 11, 24, 0, 1)), "2026-12-24")).toBe("empty");
  });

  it("goes by the latest answer of any device", () => {
    const none = emptyPhysicalInboxStore();
    const morning = answered(new Date(2026, 11, 24, 8), false);
    const evening = answered(new Date(2026, 11, 24, 19));
    expect(mergePhysicalInboxStores(none, morning, evening)).toEqual(evening);
    expect(mergePhysicalInboxStores(none, evening, morning)).toEqual(evening);
    expect(mergePhysicalInboxStores(none, none, morning)).toEqual(morning);
    expect(mergePhysicalInboxStores(none, morning, none)).toEqual(morning);
  });

  it("reads a file without trusting it", () => {
    const evening = answered(new Date(2026, 11, 24, 19));
    expect(parsePhysicalInboxStore(JSON.parse(JSON.stringify(evening)))).toEqual(evening);
    for (const raw of [null, "x", {}, { answer: { at: "soon", empty: true } }, { answer: { at: "2026-12-24T10:00:00Z", empty: "yes" } }]) {
      expect(parsePhysicalInboxStore(raw)).toEqual(emptyPhysicalInboxStore());
    }
  });
});
