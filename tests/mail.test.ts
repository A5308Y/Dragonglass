import { describe, expect, it } from "vitest";
import {
  describeImport,
  describeMailboxState,
  emptyImportResult,
  openBacklog,
  emptyMailboxState,
  emptyMailStore,
  findAccount,
  forgetAccount,
  mailboxKey,
  mailboxState,
  normalizeMailPort,
  parseMailStore,
  planImport,
  recordHandled,
  reconcileValidity,
  searchFromUid,
  SEEN_MESSAGE_LIMIT,
  withMailboxState,
  withSyncError,
  type MailAccount,
  type MailboxState,
  type MailCandidate,
} from "../src/domain/mail";
import { LEGACY_ATTACHMENT_CALLOUT } from "../src/domain/mail-attachments";
import { withoutActiveMarkup } from "../src/domain/mail-safety";
import { appleMailLink, formatSender, mailItemNote, mailItemTitle, mailPreview, mailProcessingBody, type MailMessage } from "../src/domain/mail-note";

const stateWith = (changes: Partial<MailboxState> = {}): MailboxState => ({ ...emptyMailboxState(), ...changes });
const candidate = (uid: number, messageId = `id-${uid}@example.com`): MailCandidate => ({ uid, messageId });
/** A mailbox that has already been baselined, which is the ordinary steady state. */
const ready = (changes: Partial<MailboxState> = {}) => stateWith({ baselined: true, ...changes });

describe("Import reporting", () => {
  it("distinguishes an ordinary empty import from an idle configuration", () => {
    expect(describeImport(emptyImportResult())).toBe("No new mail since the last import.");
    expect(describeImport({ ...emptyImportResult(), idle: true }))
      .toBe("No enabled account has a mailbox to import from.");
  });

  it("explains the first baseline instead of reporting zero imports", () => {
    expect(describeImport({ ...emptyImportResult(), baselined: 1 })).toBe(
      "1 mailbox set to start from now — existing mail was left alone, and new mail will be imported from here",
    );
  });

  it("reports every material outcome in one description", () => {
    expect(describeImport({
      ...emptyImportResult(),
      imported: 2,
      deferred: 3,
      unarchived: 1,
      failed: 1,
    }, "Work: authentication failed")).toBe(
      "2 messages imported · 3 waiting for the next import · 1 could not be archived · 1 failed: Work: authentication failed",
    );
  });

  it("surfaces a service-level error even when no account was attempted", () => {
    expect(describeImport(emptyImportResult(), "Email can only be imported on the desktop app."))
      .toBe("Email can only be imported on the desktop app.");
  });

  it("describes untouched, healthy, and failed mailbox state", () => {
    expect(describeMailboxState(emptyMailboxState())).toBe(
      "Not yet synced — the next import records where to start and imports nothing",
    );
    expect(describeMailboxState(ready({
      lastUid: 42,
      seen: ["one@example.com", "two@example.com"],
      fetched: "2026-09-22T05:30:00.000Z",
    }))).toBe("Importing mail above UID 42 · last checked 2026-09-22 05:30 · 2 remembered");
    expect(describeMailboxState(stateWith({
      fetched: "2026-09-22T05:31:00.000Z",
      error: "The mailbox could not be opened.",
    }))).toBe(
      "Not yet synced — the next import records where to start and imports nothing · last checked 2026-09-22 05:31 · Error: The mailbox could not be opened.",
    );
  });
});

describe("The day-one baseline", () => {
  it("imports nothing the first time it sees a mailbox", () => {
    const plan = planImport(emptyMailboxState(), [candidate(1), candidate(2), candidate(3)]);
    expect(plan).toEqual({ baseline: true, selected: [], skipped: 3, deferred: 0 });
  });

  it("records where to start, so the next sync only sees new mail", () => {
    const recorded = recordHandled(emptyMailboxState(), [candidate(1), candidate(7)], { fetchedAt: "now", uidValidity: 42 });
    expect(recorded.baselined).toBe(true);
    expect(recorded.lastUid).toBe(7);
    expect(searchFromUid(recorded)).toBe(8);
  });

  it("can be reopened deliberately, for when the backlog is wanted after all", () => {
    const reopened = openBacklog(ready({ lastUid: 900, seen: ["a@example.com"] }));
    expect(reopened).toMatchObject({ lastUid: 0, seen: [] });
    // Still baselined, so the next sync imports the backlog rather than skipping it again.
    const plan = planImport(reopened, [candidate(1), candidate(2)]);
    expect(plan.baseline).toBe(false);
    expect(plan.selected).toHaveLength(2);
  });
});

describe("Planning an import", () => {
  it("takes everything new once a mailbox is baselined", () => {
    const plan = planImport(ready(), [candidate(5), candidate(6)]);
    expect(plan.baseline).toBe(false);
    expect(plan.selected.map((entry) => entry.uid)).toEqual([5, 6]);
    expect(plan).toMatchObject({ skipped: 0, deferred: 0 });
  });

  it("skips a message already turned into an Inbox Item", () => {
    const plan = planImport(ready({ seen: ["id-5@example.com"] }), [candidate(5), candidate(6)]);
    expect(plan.selected.map((entry) => entry.uid)).toEqual([6]);
    expect(plan.skipped).toBe(1);
  });

  it("works oldest first, so the watermark can never step over a deferred message", () => {
    const plan = planImport(ready(), [candidate(9), candidate(3), candidate(6)], { cap: 2 });
    expect(plan.selected.map((entry) => entry.uid)).toEqual([3, 6]);
    expect(plan.deferred).toBe(1);

    // The watermark advances only over what was imported; 9 is still ahead of it.
    const recorded = recordHandled(ready(), plan.selected, { fetchedAt: "now" });
    expect(searchFromUid(recorded)).toBe(7);
  });

  it("defers the rest of a surprise bulk move rather than importing all of it", () => {
    const many = Array.from({ length: 500 }, (_unused, index) => candidate(index + 1));
    const plan = planImport(ready(), many, { cap: 50 });
    expect(plan.selected).toHaveLength(50);
    expect(plan.deferred).toBe(450);
  });

  it("still imports a message that gave no Message-ID", () => {
    const plan = planImport(ready({ seen: [""] }), [{ uid: 4, messageId: "" }]);
    expect(plan.selected.map((entry) => entry.uid)).toEqual([4]);
  });

  it("ignores anything that is not a UID", () => {
    const plan = planImport(ready(), [{ uid: 0, messageId: "a" }, { uid: -2, messageId: "b" }, candidate(3)]);
    expect(plan.selected.map((entry) => entry.uid)).toEqual([3]);
  });
});

describe("Recording what was handled", () => {
  it("only ever moves the watermark forward", () => {
    const recorded = recordHandled(ready({ lastUid: 90 }), [candidate(5)], { fetchedAt: "now" });
    expect(recorded.lastUid).toBe(90);
  });

  it("leaves the watermark alone when nothing was handled", () => {
    expect(recordHandled(ready({ lastUid: 12 }), [], { fetchedAt: "now" }).lastUid).toBe(12);
  });

  it("clears a previous error and stamps the sync", () => {
    const recorded = recordHandled(ready({ error: "boom" }), [candidate(1)], { fetchedAt: "2026-09-22T00:00:00.000Z" });
    expect(recorded.error).toBe("");
    expect(recorded.fetched).toBe("2026-09-22T00:00:00.000Z");
  });

  it("caps remembered Message-IDs, dropping the oldest", () => {
    const seen = Array.from({ length: SEEN_MESSAGE_LIMIT }, (_unused, index) => `old-${index}@example.com`);
    const recorded = recordHandled(ready({ seen }), [candidate(1, "fresh@example.com")], { fetchedAt: "now" });
    expect(recorded.seen).toHaveLength(SEEN_MESSAGE_LIMIT);
    expect(recorded.seen).not.toContain("old-0@example.com");
    expect(recorded.seen.at(-1)).toBe("fresh@example.com");
  });

  it("keeps a sync error without disturbing the watermark", () => {
    const failed = withSyncError(ready({ lastUid: 7 }), "Connection refused.", "now");
    expect(failed).toMatchObject({ lastUid: 7, error: "Connection refused.", fetched: "now" });
  });
});

describe("UIDVALIDITY", () => {
  it("reopens the UID window but keeps what it has already imported", () => {
    const reconciled = reconcileValidity(ready({ uidValidity: 1, lastUid: 900, seen: ["a@example.com"] }), 2);
    expect(reconciled).toMatchObject({ uidValidity: 2, lastUid: 0, baselined: true, seen: ["a@example.com"] });
    // The Message-ID is what stops a renumbered mailbox importing itself again.
    expect(planImport(reconciled, [candidate(1, "a@example.com")]).selected).toEqual([]);
  });

  it("leaves an unchanged mailbox exactly as it was", () => {
    const state = ready({ uidValidity: 7, lastUid: 90 });
    expect(reconcileValidity(state, 7)).toBe(state);
    expect(reconcileValidity(state, 0)).toBe(state);
  });
});

describe("The store file", () => {
  it("returns an empty store for anything that is not one", () => {
    for (const raw of [null, 7, "text", [], undefined]) expect(parseMailStore(raw)).toEqual(emptyMailStore());
  });

  it("round-trips a mailbox's state", () => {
    const store = withMailboxState(emptyMailStore(), "acc1", "INBOX", ready({ lastUid: 12, seen: ["a@example.com"] }));
    const reread = parseMailStore(JSON.parse(JSON.stringify(store)));
    expect(mailboxState(reread, "acc1", "INBOX")).toMatchObject({ lastUid: 12, baselined: true, seen: ["a@example.com"] });
  });

  it("keeps state for an account this device has not been given", () => {
    // Accounts live in plugin settings, which need not have synced; the watermark must survive.
    const reread = parseMailStore({ states: { "unknown-account:INBOX": { lastUid: 5, baselined: true } } });
    expect(mailboxState(reread, "unknown-account", "INBOX").lastUid).toBe(5);
  });

  it("repairs nonsense fields rather than failing", () => {
    const reread = parseMailStore({ states: { "a:INBOX": { lastUid: -3, uidValidity: "x", seen: [1, "ok@example.com"], baselined: "yes" } } });
    expect(mailboxState(reread, "a", "INBOX")).toMatchObject({ lastUid: 0, uidValidity: 0, seen: ["ok@example.com"], baselined: false });
  });

  it("reports an untouched mailbox as empty", () => {
    expect(mailboxState(emptyMailStore(), "nobody", "INBOX")).toEqual(emptyMailboxState());
  });

  it("separates the account from a mailbox name containing a colon", () => {
    const store = withMailboxState(emptyMailStore(), "acc1", "Odd:Name", ready({ lastUid: 4 }));
    expect(Object.keys(store.states)).toEqual(["acc1:Odd:Name"]);
    expect(mailboxState(store, "acc1", "Odd:Name").lastUid).toBe(4);
    expect(mailboxKey("acc1", "INBOX")).toBe("acc1:INBOX");
  });

  it("forgets one account without touching another", () => {
    let store = withMailboxState(emptyMailStore(), "acc1", "INBOX", ready({ lastUid: 1 }));
    store = withMailboxState(store, "acc2", "INBOX", ready({ lastUid: 2 }));
    const pruned = forgetAccount(store, "acc1");
    expect(Object.keys(pruned.states)).toEqual(["acc2:INBOX"]);
  });
});

describe("Account settings", () => {
  const account = (changes: Partial<MailAccount> = {}): MailAccount => ({
    id: "acc1",
    label: "Work",
    host: "imap.example.com",
    port: 993,
    user: "ada@example.com",
    mailboxes: ["INBOX"],
    criterion: "ALL",
    archiveMailbox: "",
    enabled: true,
    ...changes,
  });

  it("finds an account by id", () => {
    expect(findAccount([account()], "acc1")?.label).toBe("Work");
    expect(findAccount([account()], "missing")).toBeUndefined();
  });

  it("refuses the cleartext IMAP port", () => {
    // 143 is unencrypted; correcting it beats sending a password in the open.
    expect(normalizeMailPort(143)).toBe(993);
  });

  it("falls back to implicit TLS for anything unusable", () => {
    for (const port of [0, -1, 70_000, 1.5, "abc", null, undefined]) expect(normalizeMailPort(port)).toBe(993);
  });

  it("keeps a deliberate non-standard port", () => {
    expect(normalizeMailPort(1993)).toBe(1993);
  });
});

describe("What an imported message becomes", () => {
  const message = (changes: Partial<MailMessage> = {}): MailMessage => ({
    messageId: "abc123@example.com",
    accountId: "acc1",
    mailbox: "INBOX",
    uid: 42,
    subject: "Heat pump quote",
    from: "Ada Lovelace <ada@example.com>",
    // Local time, so the expected text holds in any time zone.
    date: new Date(2026, 8, 14, 8, 30).toISOString(),
    body: "Attached is the quote you asked for.",
    ...changes,
  });

  it("leads with the sender and records the way back to the original", () => {
    expect(mailItemNote(message(), "Work")).toBe(
      "From: Ada Lovelace <ada@example.com>\n"
      + "Date: 14.09.2026 08:30\n"
      + "Mailbox: Work · INBOX\n"
      + "\n"
      + "> Attached is the quote you asked for.",
    );
  });

  it("sets the attachments apart between the header and the text", () => {
    expect(mailItemNote(message(), "Work", undefined, "> [!dg-attachments] 1 attachment\n> - quote.pdf")).toBe(
      "From: Ada Lovelace <ada@example.com>\n"
      + "Date: 14.09.2026 08:30\n"
      + "Mailbox: Work · INBOX\n"
      + "\n"
      + "> [!dg-attachments] 1 attachment\n> - quote.pdf\n"
      + "\n"
      + "> Attached is the quote you asked for.",
    );
  });

  it("dates a message by the local day it was sent, not the UTC one", () => {
    expect(mailItemNote(message({ date: new Date(2026, 8, 14, 0, 30).toISOString() }), "Work")).toContain("Date: 14.09.2026 00:30\n");
    expect(mailItemNote(message({ date: "" }), "Work")).not.toContain("Date:");
  });

  it("links to the message in Apple Mail when asked, encoding what the sender wrote", () => {
    // Mail matches the ID as written, so the usual characters of a Message-ID stay as they are.
    expect(appleMailLink("abc123@example.com")).toBe("message://%3Cabc123@example.com%3E");
    expect(appleMailLink("CA+x=y_z.1-2@mail.gmail.com")).toBe("message://%3CCA+x=y_z.1-2@mail.gmail.com%3E");
    // Parentheses, brackets and spaces would end the Markdown link early.
    expect(appleMailLink("a(b)c@example.com")).toBe("message://%3Ca%28b%29c@example.com%3E");
    expect(appleMailLink("a b]c@example.com")).toBe("message://%3Ca%20b%5Dc@example.com%3E");
    expect(appleMailLink("")).toBeUndefined();
    expect(mailItemNote(message(), "Work", appleMailLink("abc123@example.com")))
      .toContain("Original: [Open in Apple Mail](message://%3Cabc123@example.com%3E)\n");
  });

  it("omits what a message does not carry", () => {
    expect(mailItemNote(message({ from: "", date: "", messageId: "", body: "" }), ""))
      .toBe("Mailbox: INBOX");
  });

  it("titles an Item by its subject, and says so when there is none", () => {
    expect(mailItemTitle(message())).toBe("Heat pump quote");
    expect(mailItemTitle(message({ subject: "   " }))).toBe("(No subject)");
  });

  it("keeps a sender from writing into the vault graph", () => {
    const hostile = message({
      subject: "hi",
      from: '"[[Replace heating system]]" <spam@example.com>',
      body: "See [[Secret Project]] and #urgent",
    });
    const note = mailItemNote(hostile, "Work");
    expect(note).toContain("\\[\\[Replace heating system\\]\\]");
    expect(note).toContain("\\[\\[Secret Project\\]\\]");
    expect(note).toContain("\\#urgent");
  });

  it("keeps the structure of an HTML body as quoted Markdown", () => {
    expect(mailItemNote(message({ body: "<p>Quote <b>attached</b></p><ul><li>One</li><li>Two</li></ul>" }), "Work"))
      .toContain("> Quote **attached**\n>\n> - One\n> - Two");
  });

  it("keeps the complete message and its line breaks in the Inbox note", () => {
    const longBody = `${"A".repeat(700)}\r\nSecond line`;
    const note = mailItemNote(message({ body: longBody }), "Work");
    expect(note).toContain(`> ${"A".repeat(700)}\n> Second line`);
    expect(note).not.toContain("Message-ID:");
  });

  it("keeps a sender's raw tags and image links as text when older mail is rendered", () => {
    expect(mailProcessingBody("From: a\n\n> <img src=https://t.example/p.gif> ![x](https://t.example/q.gif) \\<kept"))
      .toBe("a\n\n> \\<img src=https://t.example/p.gif> !\\[x](https://t.example/q.gif) \\<kept");
  });

  it("shows a callout, link, comment, image or code block a sender typed as text", () => {
    const body = [
      "[!dg-attachments] 1 attachment", "[Process](obsidian://dragonglass?capture=x) [Shop](https://shop.example/a)",
      "a %%hidden%% b", "![x](https://t.example/p.png)", "```dataviewjs", "run()", "```", "~~~query", "[x]: obsidian://y", "<obsidian://z>",
    ].join("\n");
    const safe = [
      "\\[!dg-attachments] 1 attachment", "[Process\\](obsidian://dragonglass?capture=x) [Shop](https://shop.example/a)",
      "a \\%%hidden\\%% b", "!\\[x](https://t.example/p.png)", "\\`\\`\\`dataviewjs", "run()", "\\`\\`\\`", "\\~~~query", "[x\\]: obsidian://y", "\\<obsidian://z>",
    ].map((line) => `> ${line}`).join("\n");
    const note = mailItemNote(message({ body }), "Work");
    expect(note.endsWith(`\n\n${safe}`)).toBe(true);
    // An older note holds it unescaped; a newer one isn't escaped twice.
    const older = `From: a\n\n${body.split("\n").map((line) => `> ${line}`).join("\n")}`;
    expect(mailProcessingBody(older).endsWith(`\n\n${safe}`)).toBe(true);
    expect(mailProcessingBody(note).endsWith(`\n\n${safe}`)).toBe(true);
  });

  it("isn't fooled by a sender's own backslashes, and keeps web addresses working", () => {
    expect(withoutActiveMarkup("[a\\\\](obsidian://x) [b\\](obsidian://x)")).toBe("[a\\\\\\](obsidian://x) [b\\](obsidian://x)");
    expect(withoutActiveMarkup("https://a.example/?q=$1&r=a%20b ($5)")).toBe("https://a.example/?q=%241&r=a%20b (\\$5)");
  });

  it("keeps the attachments callout Dragonglass wrote", () => {
    const callout = "> [!dg-attachments] 1 attachment, an Inbox Item of its own\n> - [[GTD/Inbox/a.pdf|a.pdf]] · 3 KB";
    expect(mailProcessingBody(mailItemNote(message(), "Work", undefined, callout))).toContain(callout);
  });

  it("keeps a subject or a sender's name from loading or linking", () => {
    expect(mailItemTitle(message({ subject: "Re: ![x](https://t.example/p.png) <img src=y> [Go](obsidian://z) [DG-ABCDEFGH]" })))
      .toBe("Re: ! [x](https://t.example/p.png) < img src=y> [Go] (obsidian://z) [DG-ABCDEFGH]");
    expect(mailItemNote(message({ from: '"![x](https://t.example/p.png)" <a@example.com>' }), "Work"))
      .toContain("From: !\\[x](https://t.example/p.png) <a@example.com>\n");
  });

  it("shows only the sender and the date of the lines above the text, whatever the note's age", () => {
    const note = mailItemNote(message(), "Work", appleMailLink("abc123@example.com"));
    expect(mailProcessingBody(note)).toBe("Ada Lovelace · ada@example.com · 14.09.2026 08:30\n\n> Attached is the quote you asked for.");
    const oldNote = "From: Ada\nDate: 2026-09-24\nMailbox: Work · INBOX\nMessage-ID: abc123@example.com\n"
      + "Original: [Open in Apple Mail](message://%3Cabc123@example.com%3E)\n\n> Message-ID: part of the email\n>\n> From: Bob";
    expect(mailProcessingBody(oldNote)).toBe("Ada · 24.09.2026\n\n> Message-ID: part of the email\n>\n> From: Bob");
  });

  it("keeps the line about a delegated Action, and a note that is only its lines", () => {
    expect(mailProcessingBody("Reply about the delegated Action [[A|A]]\nFrom: ada@example.com\nMailbox: INBOX\n\n> Done"))
      .toBe("ada@example.com\n\nReply about the delegated Action [[A|A]]\n\n> Done");
    expect(mailProcessingBody("From: ada@example.com\nMailbox: INBOX")).toBe("ada@example.com");
    expect(mailProcessingBody("Mailbox: INBOX")).toBe("");
  });

  it("keeps a sender's name from linking in that line", () => {
    const note = mailItemNote(message({ from: '"[Process](obsidian://dragonglass?capture=x) *PayPal*" <spam@example.com>' }), "Work");
    expect(mailProcessingBody(note)).toContain("\\[Process\\](obsidian://dragonglass?capture=x) \\*PayPal\\* · spam@example.com");
  });

  it("previews an email as its sender and its own words, without its subject or Markdown", () => {
    const note = mailItemNote(message({
      subject: "Receipt for your payment", from: "PayPal <service@paypal.example>",
      body: "Receipt for your payment Kim Example, you sent *12,99 €* [today] to a_b. See https://www.paypal.example/a/b?c=d.",
    }), "Posteo", appleMailLink("D9.C1@ccg14"));
    expect(mailPreview(note, "Receipt for your payment")).toEqual({
      from: "PayPal · service@paypal.example · 14.09.2026 08:30",
      text: "Kim Example, you sent 12,99 € [today] to a_b. See paypal.example",
    });
    const html = mailItemNote(message({ body: "<h2>Hi</h2><p>One &lt;two&gt; <a href='https://a.example/x'>three</a> <b>four</b></p><ul><li>five</li></ul>" }), "Work", undefined,
      "> [!dg-attachments] 2 attachments, each an Inbox Item of its own\n> - [[a.pdf|a.pdf]] · 3 KB\n> - b.pdf");
    expect(mailPreview(html, "Heat pump quote")).toEqual({
      from: "Ada Lovelace · ada@example.com · 14.09.2026 08:30 · 2 attachments", text: "Hi One <two> three four five",
    });
  });

  it("previews an email that says nothing but its subject, or nothing", () => {
    expect(mailPreview("From: Ada\nMessage-ID: x\n\n> Lunch?", "Re: Lunch?")).toEqual({ from: "Ada", text: "Lunch?" });
    expect(mailPreview("From: Ada\n\n> Lunchtime is over", "Lunch").text).toBe("Lunchtime is over");
    expect(mailPreview("Mailbox: INBOX", "Lunch")).toEqual({ from: "", text: "" });
  });

  it("shows an older note's bare \"Attachments: yes\" as the callout", () => {
    const oldNote = "From: Ada\nAttachments: yes\n\n> Attachments: yes, in the text";
    expect(mailProcessingBody(oldNote)).toBe(`Ada\n\n${LEGACY_ATTACHMENT_CALLOUT}\n\n> Attachments: yes, in the text`);
  });
});

describe("Naming a sender", () => {
  it("shows the name and the address together, since a display name is chosen by the sender", () => {
    expect(formatSender("Ada Lovelace <ada@example.com>")).toBe("Ada Lovelace <ada@example.com>");
  });

  it("falls back to whichever half it has", () => {
    expect(formatSender("ada@example.com")).toBe("ada@example.com");
    expect(formatSender("Mailer Daemon")).toBe("Mailer Daemon");
    expect(formatSender("")).toBe("");
  });
});
