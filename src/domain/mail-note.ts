/**
 * What an imported message becomes.
 *
 * Decided here rather than in the sync loop so that the note landing in the Inbox
 * can be tested without a mail server or a vault.
 */

import { addressLabel, parseAddress } from "./mime";
import { htmlToMarkdown } from "./html-markdown";
import { escapeVaultText } from "./text";
import { displayDateTime } from "../utils/date";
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

/** The Inbox Item title an imported message takes. */
export function mailItemTitle(message: Pick<MailMessage, "subject">): string {
  return message.subject.trim() || "(No subject)";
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
  if (sender) lines.push(`From: ${escapeVaultText(sender)}`);
  if (message.date) lines.push(`Date: ${displayDateTime(new Date(message.date))}`);

  const location = [accountLabel.trim(), message.mailbox.trim()].filter(Boolean).join(" · ");
  if (location) lines.push(`Mailbox: ${escapeVaultText(location)}`);
  if (mailLink) lines.push(`Original: [Open in Apple Mail](${mailLink})`);
  if (attachments) lines.push("", attachments);

  // HTML keeps its structure as Markdown, which escapes everything else itself.
  const body = /<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>/i.test(message.body)
    ? htmlToMarkdown(message.body.replace(/\r\n?/g, "\n"))
    : escapeVaultText(message.body.replace(/\r\n?/g, "\n").trim());
  if (body) lines.push("", ...body.split("\n").map((line) => (line ? `> ${line}` : ">")));
  return lines.join("\n");
}

/**
 * Hide the identifier in the processor for notes imported before it was removed, and
 * show their bare `Attachments: yes` as the callout newer notes have.
 */
export function mailProcessingBody(body: string): string {
  const headerEnd = body.search(/\r?\n\r?\n/);
  let metadata = headerEnd < 0 ? body : body.slice(0, headerEnd);
  const rest = headerEnd < 0 ? "" : body.slice(headerEnd);
  metadata = metadata.replace(/^Message-ID:[^\r\n]*(?:\r?\n|$)/m, "");
  const legacyAttachments = /^Attachments: yes[ \t]*(?:\r?\n|$)/m;
  if (legacyAttachments.test(metadata)) {
    metadata = `${metadata.replace(legacyAttachments, "").trimEnd()}\n\n${LEGACY_ATTACHMENT_CALLOUT}`;
  }
  return withoutRemoteMarkup((metadata + rest).trim());
}

/**
 * The processor renders an Item as Markdown. Mail imported before bodies were
 * converted to escaped Markdown may hold a sender's raw tag or image link as text,
 * which would render and load; escaping them keeps such notes text. Newer imports
 * are already escaped, and an escaped character stays as it is.
 */
function withoutRemoteMarkup(body: string): string {
  return body.replace(/(?<!\\)</g, "\\<").replace(/(?<!\\)!\[/g, "!\\[");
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
