/**
 * Reading the text in a photo while its Inbox Item is decided, with the text recognition macOS brings (the Vision
 * framework). `osascript` reaches it from a script, so nothing has to be installed, and the photo never leaves the Mac.
 *
 * The text goes where the photo goes: into the note of the Action made of it, or into a note beside the photo when that
 * is filed. Obsidian searches notes, not pictures.
 */
import { IMAGE_EXTENSIONS } from "./pictures";
import { withoutActiveMarkup } from "./mail-safety";
import { escapeVaultText } from "./text";

/** The languages letters come in, the likeliest first: the first one settles doubtful words. */
const LANGUAGES = ["de-DE", "en-US"];

/** A line as Vision found it. The box is in fractions of the picture, from its top left corner. */
export interface RecognizedLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** How far the line sinks from left to right on a tilted photo, as a share of its width. */
  slope: number;
}

/** Prints the lines of the photo at the first argument as JSON; the other arguments are languages. */
const READ_TEXT_SCRIPT = `
ObjC.import("Foundation");
ObjC.import("Vision");
function run(argv) {
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0; // accurate, not fast
  request.usesLanguageCorrection = true;
  request.recognitionLanguages = $(argv.slice(1));
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(argv[0]), $({}));
  // Asking for the reason, with a Ref() instead of null, crashes osascript.
  if (!handler.performRequestsError($([request]), null)) throw new Error("the photo can't be read");
  const lines = [];
  const found = request.results;
  for (let index = 0; index < found.count; index += 1) {
    const line = found.objectAtIndex(index);
    const best = line.topCandidates(1);
    if (!best.count) continue;
    const box = line.boundingBox;
    const left = line.topLeft;
    const right = line.topRight;
    lines.push({
      text: ObjC.unwrap(best.objectAtIndex(0).string),
      x: box.origin.x, y: 1 - box.origin.y - box.size.height, width: box.size.width, height: box.size.height,
      slope: (left.y - right.y) / Math.max(right.x - left.x, 0.001),
    });
  }
  return JSON.stringify(lines);
}`;

/** Whether the text of such a file can be read; `canReadText` in `Inbox.elm` says the same. */
export function canReadText(extension: string): boolean {
  return IMAGE_EXTENSIONS.has(extension.toLowerCase()) && extension.toLowerCase() !== "svg";
}

export function readTextArgs(photo: string): string[] {
  return ["-l", "JavaScript", "-e", READ_TEXT_SCRIPT, photo, ...LANGUAGES];
}

/** The script's own failure in plain words; anything else that went wrong is told as it is. */
export function readTextProblem(errors: string): string | null {
  return errors.includes("the photo can't be read") ? "Your Mac couldn't read this photo." : null;
}

export function recognizedText(output: string): string {
  return textOfLines(JSON.parse(output) as RecognizedLine[]);
}

/** Cells of a table are no wider than this and no further apart; columns of text and separate parts of a letter are. */
const CELL_WIDTH = 0.25;
const CELL_GAP = 0.25;

interface Row { text: string; middle: number; height: number; right: number }
interface Block { rows: Row[]; left: number; right: number; widest: number }

/**
 * The lines as text. Vision reads a page block by block, and a table column by column: lines that stand below each
 * other are a block, and a column's cells go back into the rows they stand in, so that an amount follows its label.
 * An empty line stands where the page leaves room or a new part starts.
 */
export function textOfLines(lines: readonly RecognizedLine[]): string {
  // The longest line shows how the photo is tilted; Vision gives short ones as level or worse.
  const slope = lines.filter((line) => line.width > 0.2).sort((left, right) => right.width - left.width)[0]?.slope ?? 0;
  const blocks: Block[] = [];
  for (const line of lines) {
    const right = line.x + line.width;
    const row = { text: line.text.trim(), middle: line.y + line.height / 2 - slope * (line.x + line.width / 2), height: line.height - Math.abs(slope) * line.width, right };
    const block = blocks.at(-1);
    if (block && follows(block.rows.at(-1)!, row) && Math.abs(line.x - block.left) < 0.03) {
      block.rows.push(row);
      block.right = Math.max(block.right, right);
      block.widest = Math.max(block.widest, line.width);
    } else blocks.push({ rows: [row], left: line.x, right, widest: line.width });
  }
  const parts: Block[] = [];
  for (const block of blocks) {
    const before = parts.at(-1);
    if (!before || !joinColumn(before, block)) parts.push(block);
  }
  return parts
    .map((part, index) => {
      const above = parts[index - 1]?.rows.at(-1);
      return `${above && !follows(above, part.rows[0]!) ? "\n" : ""}${part.rows.map((row) => row.text).join("\n")}`;
    })
    .join("\n");
}

/** Whether the row is the next one below, without room for an empty line between them. */
function follows(above: Row, row: Row): boolean {
  const step = row.middle - above.middle;
  return step > Math.min(above.height, row.height) / 2 && step < (above.height + row.height) * 1.1;
}

/** Puts the column's cells at the ends of the rows they stand in, if it is the next column of a table. */
function joinColumn(table: Block, column: Block): boolean {
  const gap = column.left - table.right;
  if (gap < 0 || gap > CELL_GAP || table.widest > CELL_WIDTH || column.widest > CELL_WIDTH) return false;
  const rows = column.rows.map((cell) => table.rows.find((row) => Math.abs(row.middle - cell.middle) < Math.min(row.height, cell.height) / 2));
  if (rows.some((row) => !row) || new Set(rows).size < rows.length) return false;
  column.rows.forEach((cell, index) => {
    rows[index]!.text += ` ${cell.text}`;
  });
  table.right = column.right;
  return true;
}

/**
 * The text as it stands in a note: a folded callout, so that a long letter doesn't push the rest away. It is somebody
 * else's words, so nothing in it acts as Markdown, a link or a tag. Empty without any text.
 */
export function photoTextBlock(text: string, fold: "+" | "-" = "-"): string {
  const words = text.replace(/\r\n?/g, "\n").trim();
  if (!words) return "";
  return [`> [!quote]${fold} Text in the photo`, ...withoutActiveMarkup(escapeVaultText(words)).split("\n").map((line) => `> ${line}`.trimEnd())].join("\n");
}

/** The note beside a filed photo: the photo, then its text. */
export function photoNote(photoPath: string, text: string): string {
  return `![[${photoPath}]]\n\n${photoTextBlock(text, "+")}\n`;
}
