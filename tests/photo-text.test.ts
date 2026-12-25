import { describe, expect, it } from "vitest";
import { canReadText, photoNote, photoTextBlock, readTextArgs, readTextProblem, recognizedText, textOfLines, type RecognizedLine } from "../src/domain/photo-text";

/** `text|x,y,width,height` a line, as a Mac read a made-up letter. */
function lines(page: string, slope = 0): RecognizedLine[] {
  return page.trim().split("\n").map((entry) => {
    const [text, box] = entry.split("|") as [string, string];
    const [x, y, width, height] = box.split(",").map(Number) as [number, number, number, number];
    return { text, x, y, width, height, slope };
  });
}

const LETTER = `
Stadtwerke Musterstadt GmbH|0.5922,0.0987,0.249,0.0162
Stadtwerke Musterstadt - Postfach 12 • 12345 Musterstadt|0.1451,0.1802,0.2353,0.0073
Frau|0.1451,0.2049,0.0353,0.0087
Erika Mustermann|0.1451,0.2208,0.1333,0.0133
Königsstraße 7a|0.1431,0.2366,0.1217,0.0167
12345 Musterstadt|0.1451,0.2542,0.1373,0.0133
Kundennummer|0.5922,0.1991,0.1059,0.0131
Datum|0.5941,0.2151,0.049,0.0145
Telefon|0.5941,0.2325,0.051,0.0132
4711-0815|0.7274,0.199,0.0707,0.0119
18.12.2026|0.7274,0.215,0.0765,0.0132
0123 456789|0.7294,0.2325,0.0843,0.0117
Ihre Jahresabrechnung für Strom und Gas|0.1451,0.34,0.398,0.0176
Sehr geehrte Frau Mustermann,|0.149,0.385,0.2294,0.0133
vielen Dank für Ihr Vertrauen. Für den Zeitraum vom 01.12.2025 bis zum|0.1469,0.4196,0.518,0.0176
30.11.2026 ergibt sich eine Nachzahlung von 148,72 €. Bitte überweisen Sie|0.1469,0.4379,0.5435,0.0209
den Betrag bis spätestens 15.01.2027 auf das unten genannte Konto.|0.1469,0.4588,0.4983,0.0185
Position|0.1509,0.6597,0.0589,0.0119
Strom|0.1509,0.6801,0.0472,0.0119
Gas|0.151,0.702,0.0333,0.0116
Bezahlt|0.1529,0.7207,0.057,0.0149
Nachzahlung|0.1509,0.7411,0.0982,0.015
Verbrauch|0.4,0.6568,0.0766,0.0134
2.140 kWh|0.402,0.6773,0.0784,0.0131
8.950 kWh|0.4018,0.6984,0.0788,0.0145
Betrag|0.6488,0.6551,0.0514,0.0153
792,30 €|0.6509,0.6757,0.0668,0.0135
1.004,42 €|0.6509,0.696,0.0805,0.015
1.648,00 €|0.6509,0.7178,0.0805,0.0136
148,72 €|0.6509,0.7382,0.0668,0.0148`;

/** The same letter photographed at an angle of 3°. */
const TILTED = `
Kundennummer|0.6151,0.2037,0.1092,0.0178
Datum|0.6157,0.2238,0.0471,0.0116
Telefon|0.6157,0.2398,0.049,0.0131
4711-0815|0.7529,0.2108,0.0706,0.0145
18.12.2026|0.7509,0.2279,0.0747,0.0136
0123 456789|0.751,0.2456,0.0863,0.0131
Ihre Jahresabrechnung für Strom und Gas|0.1559,0.3262,0.3999,0.0326
Position|0.1353,0.6439,0.0627,0.0131
Strom|0.1353,0.6642,0.0471,0.0131
Gas|0.1314,0.6846,0.0373,0.0131
Bezahlt|0.1275,0.7049,0.0627,0.0145
Nachzahlung|0.1293,0.7249,0.0983,0.0196
Verbrauch|0.3862,0.6537,0.0787,0.0153
2.140 kWh|0.3843,0.6743,0.0824,0.0148
8.950 kWh|0.3843,0.6946,0.0805,0.0149
Betrag|0.6352,0.6614,0.053,0.0185
792,30 €|0.6351,0.6827,0.067,0.0154
1.004,42 €|0.6333,0.7049,0.0785,0.0146
1.648,00 €|0.6314,0.7253,0.0804,0.0147
148,72 €|0.6294,0.7456,0.0686,0.016`;

const TABLE = "Position Verbrauch Betrag\nStrom 2.140 kWh 792,30 €\nGas 8.950 kWh 1.004,42 €\nBezahlt 1.648,00 €\nNachzahlung 148,72 €";
const DETAILS = "Kundennummer 4711-0815\nDatum 18.12.2026\nTelefon 0123 456789";

describe("the text in a photo", () => {
  it("keeps the parts of a letter apart and puts a table back into rows", () => {
    expect(textOfLines(lines(LETTER)).split("\n\n")).toEqual([
      "Stadtwerke Musterstadt GmbH",
      "Stadtwerke Musterstadt - Postfach 12 • 12345 Musterstadt",
      "Frau\nErika Mustermann\nKönigsstraße 7a\n12345 Musterstadt",
      DETAILS,
      "Ihre Jahresabrechnung für Strom und Gas",
      "Sehr geehrte Frau Mustermann,",
      "vielen Dank für Ihr Vertrauen. Für den Zeitraum vom 01.12.2025 bis zum\n30.11.2026 ergibt sich eine Nachzahlung von 148,72 €. Bitte überweisen Sie\nden Betrag bis spätestens 15.01.2027 auf das unten genannte Konto.",
      TABLE,
    ]);
  });

  it("finds the rows on a tilted photo too", () => {
    expect(textOfLines(lines(TILTED, 0.039)).split("\n\n")).toEqual([DETAILS, "Ihre Jahresabrechnung für Strom und Gas", TABLE]);
  });

  it("doesn't mix two columns of running text", () => {
    const columns = "One goes on|0.05,0.1,0.4,0.02\nand on.|0.05,0.13,0.2,0.02\nTwo is|0.52,0.1,0.4,0.02\nbeside it.|0.52,0.13,0.2,0.02";
    expect(textOfLines(lines(columns))).toBe("One goes on\nand on.\n\nTwo is\nbeside it.");
  });

  it("is empty when nothing was found", () => {
    expect(recognizedText("[]\n")).toBe("");
    expect(photoTextBlock(" \n ")).toBe("");
  });

  it("reads pictures, but no drawings or recordings", () => {
    expect(["jpg", "PNG", "webp"].every(canReadText)).toBe(true);
    expect(["svg", "m4a", "md", "pdf"].some(canReadText)).toBe(false);
  });

  it("hands the photo's path over as an argument, never as part of the script", () => {
    const args = readTextArgs("/tmp/a \"b\".jpg");
    expect(args.slice(4)).toEqual(["/tmp/a \"b\".jpg", "de-DE", "en-US"]);
    expect(args[3]).not.toContain("/tmp");
  });

  it("says its own failure plainly and leaves others as they are", () => {
    expect(readTextProblem("execution error: Error: Error: the photo can't be read (-2700)")).toBe("Your Mac couldn't read this photo.");
    expect(readTextProblem("osascript: not allowed")).toBeNull();
  });

  it("stands in a note as plain words", () => {
    expect(photoTextBlock("Rate #urgent\n\n## Done when\n[[Taxes]] <b>$1$</b>"))
      .toBe("> [!quote]- Text in the photo\n> Rate \\#urgent\n>\n> ## Done when\n> \\[\\[Taxes\\]\\] \\<b>\\$1\\$\\</b>");
    expect(photoNote("Reference/Letter.jpg", "Hello")).toBe("![[Reference/Letter.jpg]]\n\n> [!quote]+ Text in the photo\n> Hello\n");
  });
});
