/**
 * Keeps what a sender wrote from acting in a note or in the processor.
 *
 * `escapeVaultText` stops an email from joining your graph, but text is still rendered as
 * Markdown, and Markdown can do more: draw a callout that looks like Dragonglass's own,
 * link to `obsidian://dragonglass` (which can capture to the Inbox), load a remote image
 * that tells the sender you looked, hide words in a comment or a definition, or hold a
 * code block that another plugin runs. All of that is made plain text here; links to the
 * web and to mail addresses stay links.
 */

const WEB_ADDRESS = /https?:\/\/[^\s<>()[\]"'\\]*/gi;

/** What can act, each to be escaped where it stands unless it already is. */
const ACTIVE = new RegExp([
  "<", // HTML, and `<obsidian://…>`
  "`", // code, inline and fenced, `dataviewjs` and `query` among it
  "\\$", // math, which can hold links
  "~(?=~~)", // the other code fence
  "%(?=%)", // comments
  "\\[(?=!)", // callouts
  "(?<=!)\\[", // images
  "\\](?=:)", // link definitions and footnotes, which are not shown
  "\\](?=\\((?!\\s*(?:https?:|mailto:)))", // links to anything but the web and mail
].join("|"), "gi");

/** Safe to run again on text that is already escaped, as an older note's is. */
export function withoutActiveMarkup(text: string): string {
  return text
    // An address can't hold escapes, so there the same characters are percent-encoded.
    .replace(WEB_ADDRESS, (url) => url.replace(/%(?=%)|[`$]/g, encodeURIComponent))
    .replace(ACTIVE, (character, index: number, whole: string) => (isEscaped(whole, index) ? character : `\\${character}`));
}

/** Whether the character is escaped: an even number of backslashes only escape each other. */
function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  while (text[index - 1 - backslashes] === "\\") backslashes += 1;
  return backslashes % 2 === 1;
}
