/**
 * What an imported message becomes.
 *
 * Decided here rather than in the sync loop so that the note landing in the Inbox
 * can be tested without a mail server or a vault.
 */

import { addressLabel, parseAddress } from "./mime";
import { htmlToMarkdown } from "./html-markdown";
import { escapeVaultText, plainMarkdown } from "./text";
import { withoutActiveMarkup } from "./mail-safety";
import { displayDate, displayDateTime } from "../utils/date";
import { LEGACY_ATTACHMENT_CALLOUT } from "./mail-attachments";

export interface MailMessage {
  /** The `Message-ID`, or `""` when the sender omitted one. */
  messageId: string;
  accountId: string;
  mailbox: string;
  uid: number;
  subject: string;
  /** The raw `From` header, still to be split into a name and an address. */
  from: string;
  /** RFC 3339, or `""` when the header's date could not be read. */
  date: string;
  /** Plain text. Transfer encoding and markup are already resolved. */
  body: string;
}

/**
 * A `message:` link that opens the message in Apple Mail on the Mac, or `undefined`
 * without a `Message-ID`. Mail finds the message by that ID, so the link still works
 * after the message has been archived.
 *
 * Mail decodes only the `%3C`/`%3E` around the ID and matches the rest as written,
 * so `@`, `.`, `+`, `=` and the like must stay as they are: `abc%40example.com`
 * finds nothing (Mail reports MCMailErrorDomain error 1030). Only what would break
 * the URL or the Markdown link is encoded: the ID comes from the sender, and a `)`,
 * space or `]` must not be able to end the link it is written into.
 */
export function appleMailLink(messageId: string): string | undefined {
  if (!messageId) return undefined;
  const encoded = messageId.replace(
    /[^A-Za-z0-9@._\-+=$!&'*\/:;,~]/g,
    (character) => encodeURIComponent(character).replace(/[()'!*]/g, (reserved) => `%${reserved.charCodeAt(0).toString(16).toUpperCase()}`),
  );
  return `message://%3C${encoded}%3E`;
}

/**
 * The Inbox Item title an imported message takes. It is also the note's heading and shown
 * as it is in the lists, so a space, not a backslash, keeps a subject from loading an
 * image or linking anywhere but the web.
 */
export function mailItemTitle(message: Pick<MailMessage, "subject">): string {
  return message.subject
    .replace(/!\[/g, "! [")
    .replace(/<(?=[a-z/!?])/gi, "< ")
    .replace(/\]\((?!\s*(?:https?:|mailto:))/gi, "] (")
    .trim() || "(No subject)";
}

/**
 * The note body an imported message becomes.
 *
 * The sender comes first, because who it is from decides what to do with it more
 * often than what it says does. The date is when it was sent, in local time on the
 * device that imported it: the time matters for a message to answer the same day. The `Message-ID` stays in frontmatter so the
 * processor can open the original message without displaying its raw identifier.
 *
 * Everything a sender wrote is escaped. Mail is an adversarial channel: left alone,
 * a subject line could add itself to your Project graph.
 *
 * `attachments` is the callout from `attachmentCallout`, set apart between the header
 * lines and the text so a message with files can't be mistaken for one without.
 */
export function mailItemNote(message: MailMessage, accountLabel: string, mailLink?: string, attachments = ""): string {
  const lines: string[] = [];
  const sender = formatSender(message.from);
  if (sender) lines.push(`From: ${safeSender(sender)}`);
  if (message.date) lines.push(`Date: ${displayDateTime(new Date(message.date))}`);

  const location = [accountLabel.trim(), message.mailbox.trim()].filter(Boolean).join(" · ");
  if (location) lines.push(`Mailbox: ${escapeVaultText(location)}`);
  if (mailLink) lines.push(`Original: [Open in Apple Mail](${mailLink})`);
  if (attachments) lines.push("", attachments);

  // HTML keeps its structure as Markdown, which escapes everything else itself.
  const body = /<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>/i.test(message.body)
    ? htmlToMarkdown(message.body.replace(/\r\n?/g, "\n"))
    : withoutActiveMarkup(escapeVaultText(message.body.replace(/\r\n?/g, "\n").trim()));
  if (body) lines.push("", ...body.split("\n").map((line) => (line ? `> ${line}` : ">")));
  return lines.join("\n");
}

/** The lines `mailItemNote` writes above the text, now or in older versions. */
const HEADER_LINE = /^(From|Date|Mailbox|Message-ID|Original|Attachments):[ \t]*(.*)$/;

/**
 * An imported note as the processor shows it. Of the lines above the text, only what helps
 * to decide is left, on one line: who sent it and when. The mailbox, the `Message-ID` and
 * the link to the original stay in the note, and "Open in Mail" is a button. An older
 * note's bare `Attachments: yes` becomes the callout newer notes have.
 */
export function mailProcessingBody(body: string): string {
  const { from, date, others, attachments, rest } = mailParts(body);
  const sent = [senderLabel(from), date].filter(Boolean).join(" · ");
  return withoutRemoteMarkup([sent, others, attachments, rest].filter(Boolean).join("\n\n"));
}

/** An imported note's lines above the text, read, and what follows them. */
function mailParts(body: string): { from: string; date: string; others: string; attachments: string; rest: string } {
  const headerEnd = body.search(/\r?\n\r?\n/);
  const header = new Map<string, string>();
  const others: string[] = [];
  for (const line of (headerEnd < 0 ? body : body.slice(0, headerEnd)).split(/\r?\n/)) {
    const match = HEADER_LINE.exec(line);
    if (match) header.set(match[1]!, match[2]!.trim());
    else others.push(line);
  }
  return {
    from: header.get("From") ?? "",
    date: displayDate(header.get("Date") ?? ""),
    others: others.join("\n").trim(),
    attachments: header.get("Attachments") === "yes" ? LEGACY_ATTACHMENT_CALLOUT : "",
    rest: headerEnd < 0 ? "" : body.slice(headerEnd).trim(),
  };
}

export interface NotePreview {
  /** For an email who sent it, when, and how many attachments it has; empty for any other note. */
  from: string;
  /** The note's words without Markdown. */
  text: string;
}

/**
 * An imported note in a few words, for deciding on it at a glance: plain text, where
 * `mailProcessingBody` is Markdown. Many emails repeat their subject first, which already
 * stands above as the title.
 */
export function mailPreview(body: string, title: string): NotePreview {
  const { from, date, others, attachments, rest } = mailParts(body);
  const [, callout, message] = /^(> \[!dg-attachments\][^\n]*(?:\n> - [^\n]*)+)?([\s\S]*)$/.exec(rest)!;
  const files = callout ? /\d+ attachments?/.exec(callout)?.[0] ?? "" : attachments ? "attachments" : "";
  const text = plainMarkdown(message!);
  const subject = plainMarkdown(title).replace(/^(?:(?:re|fwd?|aw|wg)\s*:\s*)+/i, "");
  const repeats = subject.length > 0 && text.toLowerCase().startsWith(subject.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(text.slice(subject.length));
  const own = repeats ? text.slice(subject.length).replace(/^[\s.,:;|–—-]+/, "") : text;
  return {
    from: [plainMarkdown(senderLabel(from)), date, files].filter(Boolean).join(" · "),
    text: [plainMarkdown(others), own || text].filter(Boolean).join(" "),
  };
}

/**
 * The `From` line's value as `Name · address`, with the address still there because the name
 * is the sender's own choice. The name can't bring a link or emphasis into this line.
 */
function senderLabel(from: string): string {
  const match = /^(.*?)\s*<([^<>]*)>$/.exec(from);
  const parts = match ? [match[1]!, match[2]!] : [from];
  return parts.filter(Boolean).map((part) => part.replace(/(?<!\\)[[\]*`]/g, "\\$&")).join(" · ");
}

/**
 * The processor renders an Item as Markdown. Mail imported by an older version may hold a
 * sender's live markup, so its quoted text is made harmless again here; newer imports are
 * already escaped, and an escaped character stays as it is. The attachments callout is
 * Dragonglass's own: its list tells it from one a sender typed, whose `- ` the import escapes.
 */
function withoutRemoteMarkup(body: string): string {
  return body
    .split(/(^>.*(?:\n>.*)*)/m)
    .map((part) => {
      if (/^> \[!dg-attachments\][^\n]*\n> - /.test(part) || part === LEGACY_ATTACHMENT_CALLOUT) return part;
      if (part.startsWith(">")) return withoutActiveMarkup(part);
      return part.replace(/(?<!\\)</g, "\\<").replace(/(?<!\\)!\[/g, "!\\[");
    })
    .join("");
}

/** The sender for the note: the name made harmless, the address left as mail programs write it. */
function safeSender(sender: string): string {
  const [, name, address] = /^(.*?)( <[^<>:\s]+@[^<>:\s]+>)?$/s.exec(sender)!;
  return withoutActiveMarkup(escapeVaultText(name!)) + (address ?? "");
}

/**
 * How a sender reads in a note: the name and the address when both are known.
 *
 * Both, rather than just the display name, because a display name is chosen by the
 * sender and is the first thing a phishing attempt gets right.
 */
export function formatSender(from: string): string {
  const parsed = parseAddress(from);
  if (parsed.name && parsed.address) return `${parsed.name} <${parsed.address}>`;
  return parsed.address || parsed.name || addressLabel(from);
}
