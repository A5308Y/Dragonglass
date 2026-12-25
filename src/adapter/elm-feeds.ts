import { Notice } from "obsidian";
import { showUndoNotice } from "../ui/undo";
import { openWebLink } from "../ui/open-link";
import { openDragonglassSettings } from "../ui/open-settings";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import { findSource, type FeedItem } from "../domain/feed";
import { feedItemNote, feedItemTitle, readingActionTitle } from "../domain/feed-triage";
import { plainTitle } from "../domain/text";
import type { FeedService } from "../feeds/feed-service";
import type { GtdServices } from "../ui/services";
import { assertNever } from "./elm-host";
import { elmFeeds, parseFeedsCommand, type ElmFeedsCommand, type ElmFeedsEvent, type ElmFeedsDto } from "./protocol";
import { noticeUnlessSeen } from "../ui/notices";

export class ElmFeedsHost extends ElmSurface<ElmFeedsEvent> {
  constructor(node: HTMLElement, private readonly services: GtdServices, private readonly feeds: FeedService) {
    super("Feeds");
    const app = Elm.Feeds.init({ node, flags: { feeds: this.payload() } });
    this.connect({
      fromHost: app.ports.feedsFromHost,
      toHost: app.ports.feedsToHost,
      commands: {
        parse: parseFeedsCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Feeds operation failed.",
      },
    });
    this.listen(feeds.subscribe(() => this.send({ type: "feeds", feeds: this.payload() })));
    // Opening the view before the plugin finished starting should still show the store.
    void feeds.load();
  }

  refresh(): void {
    this.send({ type: "feeds", feeds: this.payload() });
  }

  /** For the keyboard: the selected Item has the focus, so the list's keys work at once. */
  focusList(): void {
    this.send({ type: "focus-list" });
  }

  private payload(): ElmFeedsDto {
    const status = this.feeds.getStatus();
    return elmFeeds(this.feeds.getStore(), status, {
      enabled: this.services.getSettings().feeds.enabled,
      undoCount: this.feeds.undoSize(),
    });
  }

  private async execute(command: ElmFeedsCommand): Promise<unknown> {
    switch (command.type) {
      case "refresh-feeds": {
        const result = await this.feeds.fetchAll();
        new Notice(result.added ? `Fetched ${result.added} new Feed Item${result.added === 1 ? "" : "s"}.` : "No new Feed Items.");
        return;
      }
      case "add-feed": {
        const url = await this.services.promptForText("Subscribe to a feed", "https://example.com/feed.xml");
        if (!url) return;
        const source = await this.feeds.addFeed(url);
        new Notice(`Subscribed to “${source.title}”.`);
        return;
      }
      case "open-settings":
        return openDragonglassSettings(this.services.app);
      case "read-feed-item":
        return this.addReadingAction(command.key, command.comments);
      case "keep-feed-items": {
        const kept = await this.keep(command.keys);
        noticeUnlessSeen(`Kept ${kept} Feed Item${kept === 1 ? "" : "s"} in the Inbox.`);
        return;
      }
      case "discard-feed-items": {
        const discarded = await this.feeds.discard(command.keys);
        // Discarding is state, not deletion: Undo puts the Items back on the list.
        if (discarded.length) {
          showUndoNotice(`Discarded ${discarded.length} Feed Item${discarded.length === 1 ? "" : "s"}.`, async () => {
            await this.feeds.restore(discarded);
          });
        }
        return;
      }
      case "undo-feed-discard": {
        const restored = await this.feeds.undoLastSweep();
        if (restored) noticeUnlessSeen(`Put ${restored} Feed Item${restored === 1 ? "" : "s"} back.`);
        return;
      }
      case "open-link":
        openWebLink(command.url);
        return;
      case "open-inbox":
        this.services.openInbox();
        return;
    }
    return assertNever(command);
  }

  /**
   * Promotes Feed Items to Inbox Items.
   *
   * Items are written one at a time and only then resolved, so a failure part way
   * through leaves the rest of the sweep on the list rather than losing it.
   */
  private async keep(keys: readonly string[]): Promise<number> {
    const items = keys.map((key) => this.feeds.findItem(key)).filter((item): item is FeedItem => Boolean(item));
    const consumed: string[] = [];
    try {
      for (const item of items) {
        await this.createInboxItem(item);
        consumed.push(item.key);
      }
    } finally {
      if (consumed.length) await this.feeds.consume(consumed);
    }
    return consumed.length;
  }

  /**
   * Makes a Next Action to read the Item's article or its comments, skipping the Inbox:
   * deciding to read it is the clarifying. The Item leaves the list, as when kept.
   */
  private async addReadingAction(key: string, comments: boolean): Promise<void> {
    const item = this.feeds.findItem(key);
    if (!item) throw new Error("This Feed Item is no longer on the list.");
    const title = readingActionTitle(item, comments);
    if (!title) throw new Error(comments ? "This Item has no comments link." : "This Item has no web link.");
    const context = this.services.getSettings().feeds.readingContext.trim() || "Read/Review";
    await this.services.repository.createAction({ title, status: "next", context });
    await this.feeds.consume([item.key]);
    noticeUnlessSeen(`Added the Next Action “${plainTitle(title)}” (📍 ${context}).`);
  }

  /** Returns the new Inbox Item's ID. */
  private async createInboxItem(item: FeedItem): Promise<string> {
    const feedTitle = findSource(this.feeds.getStore(), item.feedId)?.title ?? "";
    const created = await this.services.repository.createIdentifiedInboxItem(feedItemTitle(item), feedItemNote(item, feedTitle));
    return created.id;
  }
}
