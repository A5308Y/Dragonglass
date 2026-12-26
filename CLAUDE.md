# Dragonglass — notes for agents

## obsidian-elm-kit

The Elm host (`ElmSurface`, `ElmItemView`, `ElmModal`, the command envelope), the shared
helpers (Undo, confirm, error bar, `SyncedJsonFile`, dates, ranks), the Elm modules
`Kit.Host`, `Kit.Ui`, `Kit.Picker`, `Kit.Ranking`, `Kit.Date`, `Kit.Links`, the base styles
and the build (`obsidian-elm`, configured in `obsidian-elm.config.mjs`) come from
obsidian-elm-kit (`node_modules/obsidian-elm-kit`; its `CLAUDE.md` has the rules every
plugin on it follows). The prefix here is `dg`. Fix shared code there, not here; modules
like `src/ui/undo.ts` or `src/utils/date.ts` only re-export it. `Gtd.Ui` holds only what is
Dragonglass's own; views import it and `Kit.Ui` both as `Ui`. `styles.css` is built from
the kit's `base.css` and `src/styles.css`: edit the latter.

## Styling: flat buttons use `.dg-flat-button`

Obsidian paints every `<button>` with a gray surface, border and shadow through
`button:not(.clickable-icon)`. That selector outranks a single-class rule like
`.dg-foo { background: transparent; }`, so the reset silently does nothing and
the button shows a gray background. This bug was fixed on several views, one at a
time, before the reset was centralised; don't reintroduce it.

Any button that should look like text, a link or an icon (titles, disclosures,
collapse toggles, row actions, picker options) gets the shared class in Elm:

```elm
button [ class "dg-foo dg-flat-button", onClick ... ] [ ... ]
```

- Don't repeat `background`/`border`/`box-shadow` resets in the component rule;
  `.dg-flat-button` carries them with the `!important` they need.
- A hover or selected background on a flat button must use `!important` *and* a
  more specific selector than the class, e.g.
  `.dg-foo:hover { background: var(--background-modifier-hover) !important; }`.
- Buttons meant to look like buttons (`mod-cta`, toolbar buttons, the decision
  buttons in reviews) keep Obsidian's surface and don't get the class.

## The phone's navigation bar

- On a phone Obsidian floats its bottom navigation bar over the view, so the last controls of a view (a form's
  submit button, the end of a list) can sit under it, out of reach. This has happened on the board and on
  "What to do next?". The rule at the top of `src/styles.css` pads every view by its `dragonglass-` type prefix
  with the offset Obsidian publishes, but that doesn't always clear the bar: a view whose content ends in a
  control also gets the board's extra room at the end of its scrolling area (`+ 80px`, after "On a phone
  Obsidian's navigation bar"). Check a new view's bottom on a phone.

- These rules hang on Obsidian's `view-content` class, so Elm renders into a child of `contentEl` (the kit's
  default), never into `contentEl` itself: it takes the node over and the class is lost, and with it the room for
  the title bar, the navigation bar and the status bar.
- On the desktop the status bar floats over the bottom right corner instead; a rule at the same place keeps a
  strip free below every `dragonglass-` view.

## The phone's keyboard

- The on-screen keyboard makes the view shorter only after a field got the focus, so the field ends up below the new
  edge. `keepFieldInView` (`src/ui/field-in-view.ts`, set up for every view in `GtdView`) scrolls it back.
- A bar that sticks to the bottom takes half of what is left and covers the field: on mobile let it scroll along while
  a field has the focus, as `.dg-processor-action` does.

## Spacing and chips

- Spacing comes in 4px steps (`--dg-space-1` … `--dg-space-5`), and small rounded labels share one chip shape
  (`--dg-chip-radius`, `--dg-chip-padding`, `--dg-chip-font`, `--dg-chip-line`). Both are set on `body` by the
  kit's `base.css`, and the chips that use them are in "ONE SCALE, ONE CHIP" in `src/styles.css`; new styles take
  these instead of their own numbers. Older rules still carry literal values; move them over when touching them.

## Buttons, fields and lists

- "THE SHARED LOOK" in obsidian-elm-kit's `base.css` sets Obsidian's own variables on our views and dialogs (Life
  Atlas uses it too, so change it there): a hairline on the page's background, and corners (`--dg-control-radius`) of 8px on the desktop and 10px on
  mobile, where Obsidian would make every control a pill. The user dislikes the pills; don't bring them back, and
  don't restyle single buttons. Filled accent (`mod-cta`) is the one main step on a screen, outlined everything else,
  `.dg-flat-button` minor steps. Pills are only for small labels (the chips above).
- On the desktop, views read from the top down share one page ("DESKTOP: ONE PAGE" at the end of `src/styles.css`):
  820px of content, or 1080px for graphs and columns; a panel that stands out has 12px corners and 20px of padding, its
  title is `--font-ui-large`, a section's heading `--font-ui-medium`, and its main step is 40px high and as wide as its
  words. A new view goes into those lists instead of getting its own numbers.
- A dialog built without Elm needs `dg-button-scope` on its content to get this.
- Horizon reaches our dialogs through the same classes (`OWN_DIALOG` in `src/ui/themes.ts`); a search
  (`FuzzySuggestModal`) needs `dg-prompt` on its `modalEl`. Menus come from `themedMenu` and `submenuOf` in
  `src/ui/menus.ts`, never from `new Menu()`. A `<select>` needs nothing: Horizon opens its choices as such a menu.
  Life Atlas's views call `themed(this)`; its reports are notes in Obsidian's own view, which `findReports` dresses only
  while they are shown. Colours for a dark ground go under `.theme-dark, .dg-horizon`, since Horizon is dark in light mode too.
- Narrow and wide layouts ask the pane, not the window: `@container dg-pane (max-width: 600px)`, since a view often
  sits in a side pane. Only what is about the device stays `@media` (`hover: none`) or `body.is-phone`; modals are
  outside the pane, so a rule for them can't be in a `dg-pane` query.
- Obsidian pads every button 20px at the sides on a tablet. A flat button that must line up with the text around it
  gets its padding back in "TABLET: FLAT BUTTONS" in `src/styles.css`; add new ones there.
- A delete or discard beside the main step is `dg-quiet-danger` (red words). In Feeds, the main step (`mainStep`:
  the comments later, else the article later; the user keeps Items least) and Discard stay on every row, one click
  away; what else an Item offers is on the open Item.
- A long choice in a card's menu (status, area) is a submenu: `MenuSubmenu` in `Gtd.Command.Projects`.
- On a phone the Action board and the Projects boards are flat lists ("PHONE: FLAT LISTS" in `src/styles.css`): a
  heading, then rows from edge to edge with a hairline between them, 16px from the screen's edges. Don't put a card
  in a frame there; a panel is for something that stands alone, like the suggestion in What to do next?.
- Every view has one bar (the kit's `base.css`; what each view puts in it is in "ONE BAR PER VIEW" in
  `src/styles.css`): `.dg-toolbar.dg-one-bar` holds the search, More
  (`Ui.moreToggle`, with `is-controls-open` on the view's root) and on the right the main step (`.dg-bar-end` starts
  that side, `.dg-bar-new` is the list's "new"). Everything used less often sits in `.dg-more-controls`, a second
  row under More; a new control belongs there unless it is used all the time. Obsidian names the view, so a title
  goes in a `.dg-view-title`, which is hidden. On a phone the bar keeps only the search (or the way back) and More,
  and a list's "new" is the floating `.dg-fab`.

- The Action board grouped by status with Next among its columns is "work first" (`isWorkFirst`): Next in a wide list,
  the others in `.dg-board-aside`. The aside always is in the page but is a box only from 900px on (`display: contents`
  below), so Elm asks for its width to know which layout the keys walk (`onWide`). Today's Calendar Actions are drawn
  twice, in the strip and in the Calendar list (`.dg-today-inside`), and the styles show one: a card may be in the page
  without a size, so focus goes through `focusShown`, never straight to an id.
- The Projects board has the same frame, except on a phone (`isWorkFirst` in `Projects.elm`): Active beside Backlog and
  the folded statuses. There a Project is a row (`viewProjectRowContent`), on a phone still a card
  (`viewProjectCardContent`, also used by Missing outcomes). `boardLists` is the one place that knows the order the keys
  walk; build a list's rows from `statusSections` / `areaSections`, or the two drift apart. The board shows an error as
  its own first child: a wrapper would redraw the board and lose the focused row.
- However a Project gets completed, `celebrateCompleted` (`src/ui/project-moves.ts`) gives it Undo and its moment. Its
  flourish (`confetti.ts` in Plain, `hologram.ts` in Horizon) is one canvas that takes itself off the page in under three seconds; the user
  minds effects that keep the fan running, so nothing may loop on.
- Keys on a card or row go through `Gtd.Keys`.
- A list that works from the keyboard shows its keys at its foot (`Ui.keyLegend`), takes the focus when it is opened
  (`openList` in `main.ts`), and leaves keys pressed with ⌘, Ctrl or ⌥ alone.

## No tooltips; accessible names as hidden text

- Don't use `title` attributes or Obsidian's `setTooltip`: the user finds the
  hover tooltips annoying. Put needed information in visible text instead.
- Don't use `aria-label` either: Obsidian shows a black hover tooltip for every
  element that has one. Give accessible names with the helpers in `Gtd.Ui`:
  - icon-only buttons: `button [ ... ] (Ui.iconLabel "•••" "Actions for …")`
  - controls without a visible label: `Ui.labelled "Name" (input [ ... ] [])`
    (in `Modals.elm` the control helpers take the name and do this)
  - groups: `aria-labelledby` pointing at a `Ui.srOnly`-style hidden span with an id
  - otherwise a real `label [ for id ]`.
- Focus rings use `outline` (see the end of `styles.css`). `.dg-flat-button`
  removes the box-shadow Obsidian uses for its own ring, so a flat button without
  the shared `:focus-visible` outline has no focus indicator at all.
- A focusable row or card with single-key shortcuts must ignore keys whose
  target is one of its buttons (check `target.id`, as `onRowKey` / `onCardKey`
  do), or Enter on a child button also fires the row's shortcut.
- Don't signal state by colour alone (e.g. overdue dates carry "⚠").
- Use Obsidian's font-size variables; the smallest is `--font-ui-smaller`.
- `.dg-labelled` is `display: contents`, so a CSS rule written as
  `parent > input` must also allow `parent > .dg-labelled > input`.

## Dates are shown the German way

- Shown dates read `26.11.2026` / `26.11.2026 08:30`: `Gtd.Date.display` in Elm, `displayDate` /
  `displayDateTime` in `src/utils/date.ts`. Never `toLocaleString`, which follows the system locale.
- Stored, compared and parsed dates stay ISO (frontmatter, JSON stores, file names, diary headings).
  Only what is drawn, or written as prose nothing reads back, goes through the helpers.

## ⌘/Ctrl+Enter

Obsidian binds Mod+Enter globally, and its keymap takes ⌘+Enter before an Elm
keydown handler sees it, so a keydown-based chord only works with Ctrl on a Mac.
Use `Ui.onModEnter msg` (it listens for the `dg-mod-enter` event) and pass
`{ modEnter: true }` to the view's `ElmItemView` constructor (`routeModEnter` from the kit elsewhere).

## Notices on a phone

- Notices stand at the bottom there, since at the top they covered the way to another view. They must not cover the
  controls kept at the bottom either: `keepNoticesClear` (`src/ui/notices.ts`) measures those, so a new bar or button that
  stays at the bottom of a view goes into its `BOTTOM_BARS`.
- A message for something already seen on the screen goes through `noticeUnlessSeen`, which leaves it out on a phone.
  Errors, Undo and results that are somewhere else keep their notice.

## Destructive actions: Undo first, dialogs for the rest

- A reversible single change (deleting one Inbox Item or Action, cancelling a
  Project) happens immediately and offers Undo: `showUndoNotice` /
  `trashWithUndo` in `src/ui/undo.ts`. Elm-only state (e.g. Brainstorm text) keeps
  its own set-aside copy with an Undo bar.
- Anything irreversible or touching many files (deleting Projects, settings that
  forget data) asks first with `confirmDialog` from `src/ui/confirm.ts`.
- Don't use `window.confirm`.

## Sitting and time tracking

- A Sitting is a timed stretch of focus. It was called a Pomodoro until the user dropped the name and the
  tomato theme; don't bring either back, and don't call it a "session" in visible text (Brainstorm has those).

- Session rules live in `src/domain/sitting.ts` (tested in
  `tests/sitting.test.ts`); `src/sitting/sitting-service.ts` owns the running
  session, the time-up notice and the status bar, so a session survives closing
  the view. `Sitting.elm` only renders and counts down from the times it is sent.
- The log is `GTD/sittings.json` (setting `sitting.storePath`).
- "Log a past session…" (History) files an untimed session on a Project (`logPastSitting`):
  full length, `manual: true`, refused if it isn't over or overlaps a logged or running session.
  Logged sessions count in the totals but are never sent to mite and never go to a Diary.
  It is a dialog over the Sitting view (`.dg-dialog-layer`), closed with Escape.
- The running screen shows the session tree's Support Material (its Project and the Active
  sub-projects below, as for its Actions), one folded block per Project. The panels are
  `Gtd.Support`, shared with the Project page's Support tab, and the host side is
  `src/adapter/project-detail.ts`, shared too: change both views there, not in one of them.
  A file is listed under the Project whose support folder holds it most deeply
  (`projectSupportFiles`), so a nested sub-project's folder isn't shown twice.
- Support Material is pins, then one list by group (`arrangeSupport` in `src/domain/support-material.ts`, pure). A group
  is a folder in the support folder, never a second kind of grouping; only web links and linked files, which have no place
  there, keep theirs in the Project note (`support_link_groups`, beside `support_pinned` and `support_groups`). Write these
  through `updateSupportLayout`, and move or rename support files through the repository (`moveSupportFile`,
  `renameSupportFile`), which carries the pins along even when Obsidian doesn't update links itself.
  Every item is named by `supportItemId`; `fileKey` stays the same through a move, so an open note and its draft do too
  (`Support.follow`). The sort order is kept per device.
- "Notes" on the running screen is the reflection begun early: one text (`reflection` in
  `Sitting.elm`) that the wrap-up shows to finish. While the session runs it is kept in
  `active.notes` (`setSittingNotes`, saved a second after typing stops), so it survives closing
  the view; the filed session keeps only the reflection. Don't add a second notes field to sessions.
- A session can be spent on the Actions in focus instead of a Project or checklist ("Actions in
  focus" in the picker, `OnFocus` in `Sitting.elm`, `start-focus-sitting`): `inFocus: true`, an
  empty `projectId`, `FOCUS_SESSION_TITLE` as `projectTitle`, and the picked ones as `focusActionIds`.
  Its cards name their Project. Like checklist sessions, it is never sent to mite and never goes to a
  Diary, since it has no Project.
- A time-tracking sync should: read finished sessions from the service's store,
  convert each with `toTimeEntry` (key = session id, stable across re-syncs),
  and record what it sent in `session.external[<integration>] = { id, syncedAt }`
  so a re-run updates rather than duplicates. `parseSittingStore` keeps
  `external` links and `mergeSittingStores` merges them between devices.
- mite is the first such sync: rules in `src/domain/mite.ts`, sending in
  `src/sitting/mite-sync.ts`. One entry per session; a completed session adds the
  break minutes (setting), a stopped one doesn't. The mite project is set per
  Dragonglass Project in the settings and inherited by sub-projects; sessions of
  Projects without one are never sent. The sync only creates entries (POST): it never
  updates or deletes anything in mite, and removing a mapping leaves sent entries alone. The API key is
  in Obsidian's secret storage (`app.secretStorage`, per device); settings hold only
  the secret's name. New integrations with credentials should do the same.
- The working time balance (setting `sitting.mite.balance`, shown in the Sitting History) reads mite back:
  every entry of yours (`user_id=current`, summed by `group_by=user`), not only Sittings, from a start day
  against the hours owed since (weekly hours over chosen workdays, minus German public holidays for a region
  and typed days off), plus a carried-over balance. It counts through yesterday and shows today apart; it
  never resets by itself at a new year. Rules: `src/domain/work-balance.ts` (tested in
  `tests/work-balance.test.ts`); reading: `MiteSync.workBalance`. It only reads (GET). It replaced the
  personal-dashboard's fixed 2026 figure.
- Mail app passwords are in secret storage too (`MailPasswords`, id
  `dragonglass-mail-<account id>`). `settings.mail.passwords` only holds old copies
  that each device migrates on start; never write new passwords there.
  The Google Calendar shared secret works the same way (`CalendarSecret`).

## Progress and rewards on the Action Board

- The rules are in `src/domain/progress.ts` (tested in `tests/progress.test.ts`): counts per day, the
  streak (two rest days a week, Monday to Sunday) and the moment after an Action is done (`celebration`).
  They read only `completed` on Done Actions and `endedAt` on filed Sittings. Keep it that way: no
  progress store, no counters in settings, nothing to merge between devices.
- The board host sends `progress` on every index or Sitting change, and `celebrate` after a Done write
  from the board (`set-action-status`). Done elsewhere (Project page, Sitting) counts in the tally but
  shows no moment.
- Rewards are for finished work: a check, a note for a Project's last open Action or finishing on time,
  and now and then an inspiration image or an Action finished about a month ago. No points, badges or
  levels. The chime (`src/ui/done-chime.ts`, setting `doneSound`) is off by default.
- Completing a Project from a view (`setProjectStatus` / `moveProject`) shows its story (`src/ui/project-finished.ts`,
  rules in `src/domain/project-story.ts`): cover, days since `created`, the tree's Done Actions, finished sub-projects,
  Sitting time, first and last Action. Read from the index and the Sitting log, never stored.
- The board's foot counts today's Done Actions by context ("✓ Done today", `doneToday` in the progress event), since a
  Done card leaves its column. Pressed, it lists their full titles by context, each opening its note. Don't put titles
  on the line itself: they are long, and the user got only snippets.
- A Project's cover (`projectImageUrl` in `src/ui/image-input.ts`: its image or the default) stands beside the title on
  the Project page (on a phone it is a banner over both tabs), faint behind the running Sitting, and the thumbnail of its chat chip.
- "Create image" (`src/ui/create-project-image.ts`, prompt in `src/domain/project-image.ts`) draws the main image with
  Codex in its container (`AgentService.createImage`, `run.mjs image`), never through Chat's sign-in: OpenAI doesn't
  offer images there. Send only the title, the Desired outcome and the `projectImageStyle`
  setting. No people by default: the model drew the same made-up person every time, and the user didn't identify with them. Their own style wins over that. It must not cost anything beyond the plan, so no
  API key fallback. On the Project page the button is on the cover itself, over the muted default image, only while the
  Project has no picture of its own (`viewCover`); replacing one is under More (`newImageButton`). Not on the boards,
  where it would repeat on every card, nor on the phone, which can't create one.
- Motion only where something finishes, and never when the system asks for reduced motion: a Done card fades out,
  nothing more (the user disliked an edge, lift and shrink) (`startFinishing` / `finishDelay` in `ActionBoard.elm`, `dg-card-settle` in the styles; keep the two lengths equal)
  before it moves, and the Project page's bar (`progressBar`, on a phone `progressRing`: share of the tree's Actions done, count beside it)
  eases to its new value.
- The board's "Done, day by day" grid is sent a year (`PROGRESS_WEEKS`), shows the last 12 weeks (`recentWeeks`) and
  switches to the whole year, with month names above the columns and the year's totals. Empty days look like any
  other light day: nothing marks a gap or a "missed" day.
- Empty views and columns use `Ui.emptyState` (`Gtd.Ui`): a drawing (`EmptyArt`: Calm, Searching, Seedling, Talk,
  Star; one shape each, used as a mask in the accent colour like Inbox zero's), a title and a line saying what to do.
  A one-line gap inside a section stays plain muted text.
- Quick wins draw the board's own card (`cardContent`), without dragging and card keys.
- Quick wins (`isQuickWin` in `ActionBoard.elm`): Next Actions of current work, low energy, or normal
  energy with an estimate of at most `quickWinMinutes`. The switch is per device (`dragonglass-quick-wins`).
- Missing details (`missing` in `ActionBoard.elm`, `viewMissingOutcomes` in `Projects.elm`, rules in
  `src/domain/missing-details.ts`, tested in `tests/missing-details.test.ts`; `Gtd/Detail.elm` copies them: change both
  together) stand in place of the board and never touch its saved view, filters, search or switches, so "Back to my
  view" has nothing to restore. Don't turn them into ordinary filters: a link that changes the user's view is what
  they objected to before.
- Energy "Normal" is stored as `medium`, so that choosing it differs from never having chosen. `medium` and not
  `normal`, because a device with an older version calls `normal` invalid. Filters, columns, Quick wins and the
  suggestions treat both the same (`energyKey`), and cards show no mark for either.
- On a phone the board shows no Quick Capture or Quick wins (CSS on `body.is-phone`, and the host never opens a
  phone on Quick wins), and on no mobile device, tablets included, the streak and "Done, day by day"
  (`body.is-mobile`). Above the cards is one row: saved view, the attention and focus switches as a mark and a
  number (`summaryText`; their words show with More open and on the desktop) and More, which must stay in
  sight. New Action is a round "+" (`.dg-fab`) in the corner. The user found the header taking a third of the screen.
- On the desktop that row also has search, Filter, Quick Capture and New Action. Under More: columns, sections, sort,
  Quick wins, the day's progress, Clear focus, Open Inbox and the card keys. Closing More closes the progress panel.
  Quick wins has a bar of its own without More.

## Statistics

- The view (`Statistics.elm`, host `src/adapter/elm-statistics.ts`) only shows: no commands, no port to the host. The
  numbers are in `src/domain/statistics.ts` (tested in `tests/statistics.test.ts`), read from the index, the Sitting log,
  the check-ins and the usage log. As with the board's progress: no store, no counters.
- The views' use is counted in `src/domain/view-usage.ts`. A new view gets its name in `LOGGED_VIEWS` there. The usage log
  has no change event, so the host reads it when the view is opened or come back to, not on every index change.
- It is there because the graphs are nice to look at, not to push: no streak, no rest days, no goals, and nothing marks a
  gap or a missed day. A line stops at a week without a check-in instead of guessing one.
- Quick looks (`quick`) carry the last answers over, so they don't count in the averages. Cancelled Actions carry
  `completed` too, so filter on the status.
- The day grid's words, shades and weeks are shared with the board (`src/elm/Gtd/Days.elm`).
- Graphs are plain HTML, drawn by the styles (`.dg-stat-*`); only the lines are SVG, through `VirtualDom.nodeNS`. No
  tooltips: a day or week is a button, and the line below the graph says what it held. The area colours
  (`--dg-series-1` to `4`) were checked for colour vision deficiencies in this order; further areas are added up in
  "Other", never given a fifth colour. Areas are ranked by the whole year, so they keep their colours.

## Checklists

- Every note in the checklists folder (setting `checklists.directory`) is a checklist:
  its task lines are the items, everything else is shown as written between them
  (rendered by Obsidian, so links work). The note is the template and is never written;
  a run keeps its marks (done, skipped, open) in `GTD/checklists.json`. Don't add
  anything that writes ticks into the note or copies it per run.
- Rules are in `src/domain/checklist.ts` (tested in `tests/checklist.test.ts`); the
  service is `src/checklists/checklist-service.ts`. Items are keyed by their text (a
  duplicate gets `#2`), so editing the note mid-run is fine; marks on removed items are
  kept and shown as such.
- A checklist is not a Project and not a set of Actions. Don't turn items into Actions;
  what a run turns up is captured to the Inbox (`captureFromChecklist`).
- One daily checklist (setting `checklists.daily`) puts a dot on the Checklists ribbon
  icon until a run of it is finished that day. No daily Action, no calendar entry.
- A Sitting can be spent on a checklist run instead of a Project: the session has
  `checklist: { runId, path }`, an empty `projectId`, and the checklist's title as
  `projectTitle`. Checklist sessions are never sent to mite and never go to a Diary.
- Checklists should stay short (`SHORT_CHECKLIST_ITEMS`); the view says so past that,
  and after a run names items skipped in each of the last three runs.
- The Focus Reset checklist (setting `checklists.focusReset`) is for a moment, not a
  schedule: the Sitting start screen offers it in one line, and more plainly right after
  a session stopped early. No dot, no notice. The Weekly Review keeps every checklist in
  mind instead: the Someday/Maybe Review, offered at its end, ends by listing them with their
  last run (`checklistOverview`).

## JSON stores shared between devices

- `GTD/feeds.json`, `GTD/mail.json`, `GTD/linear.json`, `GTD/github.json`, `GTD/steam.json`, `GTD/handoffs.json`, `GTD/sittings.json`, `GTD/checklists.json`, `GTD/physical-inbox.json` and `GTD/views.json` are written by every
  device through `SyncedJsonFile` (`src/state/synced-json-file.ts`): each write is a
  three-way merge of the file as last seen, this device's copy and the file now, and a
  change from sync is merged into the copy in memory. Never write these files directly.
- The merges are pure (`mergeFeedStores`, `mergeMailStores`, `mergeLinearStores`, `mergeGithubStores`, `mergeSteamStores`, `mergeHandoffStores`, `mergeSittingStores`,
  `mergeChecklistStores`, `mergeSavedViewStores`, tested in `tests/synced-stores.test.ts`): resolved and handled keys only grow, except
  where this device deliberately took them back (Undo, reopening a mail backlog).
  A new field in a store needs a rule there too, or one device's value silently wins.
- The plugin settings file is written whole by each device, so anything several devices edit
  doesn't belong there. The Action Board's saved views moved out for that reason
  (`SavedViewService`, `src/domain/saved-views.ts`); the open view is per device
  (`app.saveLocalStorage`). `settings.savedViews` / `activeSavedViewId` only mirror the
  service in memory and aren't saved.

## Action estimates

- `estimate_minutes` is optional and comes in steps (`ESTIMATE_MINUTES`: 5, 15, 30, 60, 120), so the board
  can filter and group by it; a hand-written value reads as the next step up (`estimateStep`). Like energy,
  Waiting Actions drop it. `Gtd/Estimate.elm` lists the same steps: change both together.

## Action modes

- `mode` is the inner state an Action fits (focused, creative, restless…), next to `context`, which names
  the surroundings it needs. It works like a context (free text, picker of the modes in use, board filter,
  columns and sections, card menu, Project Review capture, Sitting filter, processing partner) but is
  optional, and like energy, Waiting Actions drop it. Elm shows it with `Gtd.Mode` (◐) so it doesn't read
  as a context.

## Focus

- `focus: true` marks an Action to work on for now (`Ui.focusBadge`, ★). Set it with F on a board card,
  the card menu, the New Action / Edit dialog, or "Focus" (and F) on a Project page's Action rows.
- A Project can be in focus too (`focus_since` in its note, `src/domain/project-focus.ts`): starred and Active. There is one idea
  of focus, "the star stands on what was starred": a starred Project brings one step along at a time (`broughtAlong`; `along`
  in the snapshot), and the user chose that so that two Projects don't fill a day with twenty Actions. Don't show more of them.
  The step gets the wash of `dg-in-focus`, and `Ui.star` before the Project's name instead of the pill. Its own starred Actions
  always come before brought ones. Whose turn it is goes by the last thing done or the last Sitting in the tree (`focusedProjects`).
- "What to do next?" keeps the same order among Actions, before what is due (`inFocusFirst`); a mode picked there outweighs a star.
- The user argued against fixed calendar slots for Projects: Today suggests a Sitting instead, and nothing is reserved.
- The third star asks which Project can wait (`setProjectFocus` in `src/ui/project-focus.ts`, for every view). It is a question, no limit.
- On a phone or tablet (`body.is-mobile`) a Project page's Action rows show only Edit beside the tick box: Focus,
  Delegate and Delete crowded out the Actions (`dg-action-row-extra`). Don't add row buttons there for mobile.
  Elsewhere a row shows Focus and Edit, and "•••" holds the rest (`actionRowMenu`).
- It looks the same in every Action list: an open Action in focus gets `dg-in-focus` on its card or row
  (accent wash, hatched left edge) and `Ui.focusBadge` as a filled "★" pill on the title line, not in
  the details. Keep the stripes on the edge, never behind text, and keep accent on a card for focus alone.
- A Project page's "Actions" lists the open Actions of the whole tree, the Project and its Active
  sub-projects (`treeOpenActions`, as for a Sitting), for picking what to focus on: each row from a sub-project names it
  (Child, then Grandchild indented). They are grouped by status, Next, Waiting, Calendar; in each, those in focus come first, then
  those that need attention (`Data.needsAttention`). On a phone it is one list, "Open Actions", in focus first.
  Completed Actions stay the Project's own.
- An Action's details, wherever it is drawn: its Project below the title (`Ui.projectLines`: 📁 the top-level
  Project, each sub-project on its own line, indented and marked ↳), then one line with 📍 context, schedule,
  mode, ★ and the rest. Contexts are marked 📍 (`Ui.contextLabel`), never @. On the desktop those lists show words
  only: symbols are `aria-hidden` and hidden by the styles (`dg-project-mark` for 📁), and energy is written out.
- Actions in focus come first in every Action list, whatever the sort, then the brought steps (`Data.focusFirst`): the board's
  columns, the Project page, the Project Review and the Sitting picker. A drag on the board ranks only
  among the cards of the target's part (`Data.focusRank`) (`priorityOrder`), so the others keep their ranks. The board's "in focus" button shows only those, among what the
  view shows (the Today strip stays); that switch is per device (`app.saveLocalStorage`).
- Focus is for open Actions (`actionKeepsFocus`): Done or Cancelled takes it off in `updateAction`, and
  reopening doesn't bring it back; the board's Done Undo restores it explicitly.
- "Clear focus" leaves Projects alone. It takes it off every Action after `confirmDialog`, since it writes one file each. It also
  clears finished Actions marked before that rule, and its message counts those apart from the open ones.
- `updateAction` checks the context rule only when status or context change, so marking an Action
  that lacks a context doesn't fail.

## Steam games

- Rules in `src/domain/steam.ts` (tested in `tests/steam.test.ts`), reading in `src/steam/steam-service.ts`. The user wants only games
  they own that fit their mood: without a check-in in the last `MOOD_HOURS` there are none, and a game without tags never shows.
- They are candidates of the `list` bucket with the id `list:steam:<app id>`, so they count like the list notes (Already today, the
  day report); `isGame` in `NextMove.elm` knows them by that prefix.
- A new feeling in the check-in needs a line in `FEELINGS`, or it changes nothing. The facts name the game's tags, never the feeling:
  ChatGPT sees them, and it is promised not to get the feelings.
- The library comes from a documented call; the tags come from the store page's own calls (`IStoreBrowseService/GetItems`,
  `IStoreService/GetTagList`), which aren't documented and may change.

## The reading list

- Read in the Feeds view and + Read on a newsletter while processing make a Next Action without a Project in
  the reading context (setting `feeds.readingContext`, default "Read/Review"); the board gets it as
  `settings.readingContext`.
- "Keep newest 5" (on that context's column or section heading once it holds more, and the command "Keep
  the newest 5 on the reading list") cancels its Next Actions past the newest five, by `created` and then
  ULID, after `confirmDialog`, with one Undo. Actions in focus, Scheduled or Waiting stay and don't count.
  Rules: `src/domain/reading-list.ts` (tested in `tests/reading-list.test.ts`); `readingListKeep` in
  `ActionBoard.elm` copies `READING_LIST_KEEP`: change both together.
- One at a time: open reading cards have a small "Skip" button (Cancelled) next to their menu; other cards don't, so
  the button isn't hit by accident elsewhere. `x` on any selected card cancels it too and selects the
  next card. Cancelling from the board, like Done, happens at once with Undo (status and focus back).

## Delegating Actions by email

- "Delegate by email…" (Action Board menu, "•••" on the Project page's Action rows) makes the Action
  Waiting with `delegated_to` and a follow-up, then opens the message in the mail app via `mailto:`.
  Dragonglass never sends mail itself, so it needs no SMTP account and works on the phone.
- The subject carries `[DG-XXXXXXXX]` (the end of the Action's ULID, `delegationKey`). The mail import
  starts a reply's Inbox Item with a link to that Action (`replyAboutLine`). A reply never changes the
  Action: mail is an open channel. Rules: `src/domain/email-delegation.ts`, dialog `src/ui/delegate-action.ts`.

## Linear

- Read only: `LINEAR_QUERIES` (`src/domain/linear.ts`) holds every request there is, and a test checks that none is a
  mutation. The user asked for read only, and for an issue linked to a Project, not to an Action.
- An issue's status is shown and never acts: it doesn't complete, park or activate the Project.
- The status's symbol is drawn in CSS (`.dg-linear-icon`) after Linear's, by the status's kind and color; how full a started one is
  (`startedParts`) follows its place among the team's started statuses, since Linear's API doesn't give it.
- Who assigned it comes from the issue's history (`selfAssigned`); anything uncertain goes to the Inbox.
- `linear_issue_id` is Linear's own id, since `ENG-123` changes when an issue moves to another team. One issue, one Project.
- The store (`GTD/linear.json`) is written only when something changed, or every look would make the vault sync. The note is
  written before the store says it was handled, as with mail.
- Titles and descriptions are other people's text: they go through `issueTitle` and `issueNote`.

## GitHub reviews

- Read only: `GITHUB_QUERIES` (`src/domain/github.ts`) holds every request there is, and a test checks that none is a mutation.
- It signs in with an access token from secret storage (`src/github/github-request.ts`) and nothing else. It used `gh` first, but the
  Mac with the user's vault doesn't have it, and the user chose the token as the only way. A refused token is told once, since
  tokens expire and reviews would stay away unnoticed.
- A review is an Action, from `projectLines` changed lines on a Project whose first step is an overview; none waiting shows nothing.
  A request GitHub no longer lists is settled only when it says why (`reviewEnd`): reviewed is Done, merged, closed or withdrawn is Cancelled.
- `GTD/github.json` says which Action stands for which pull request, and nothing in the notes does. An open Action that links the
  pull request (from GitHub's email, + Review) is taken over instead of made twice. Ticked off here by hand, it stays so until a new round.
- A Project with other open Actions isn't completed with the review. New reviews never bring a third Project into focus.

## Reading the text in a photo

- "Read text" beside a photo in the Inbox processor and in Decide (`Gtd.PhotoText` for both) uses macOS's own recognition
  through `osascript` (`src/domain/photo-text.ts`, `src/inbox/text-reader.ts`): nothing to install, and the photo stays on the
  Mac. So it isn't sent to the processing partner either. Other devices don't show the button.
- It takes 8 to 10 seconds on an Intel Mac, a picture without text included, and no option of the recognition made it
  faster. So it runs on request, never for every photo by itself.
- The text is kept in `repository.photoTexts` in memory until the Item is decided. The repository then puts it where the photo
  goes: into the Action's note (`photoTextBlock`, a folded callout), or into a note beside a photo that is filed (`photoNote`).
  A new way to process an Item gets it by going through `photoText` or `moveInboxItemTo`.
- Vision reads tables column by column; `textOfLines` puts the cells back into rows.

## Mail attachments

- An imported message's attachments are saved into the Inbox folder, each an Inbox Item of its own (a raw
  file, like a recording), before the message's Item, which lists every attachment in a `[!dg-attachments]`
  callout: saved ones linked, the others with the reason they stayed in the message. Older notes'
  `Attachments: yes` is shown as that callout in the processor (`mailProcessingBody`).
- Rules are in `src/domain/mail-attachments.ts` (tested in `tests/mail-attachments.test.ts`): an allowlist of
  extensions (never notes, Canvas/Bases, HTML/SVG, archives, programs, scripts or macro-capable Office files;
  files Dragonglass writes carry no quarantine mark), judged by the sanitized name it is saved under; a size
  limit (setting `mail.attachmentLimitMb`, at most 25) and `MAX_ATTACHMENTS_PER_MESSAGE`. Small images
  embedded in the HTML (logos) aren't attachments. Widening the allowlist is a deliberate change.
- Settings: `mail.importAttachments` (off: only listed). `MAX_LITERAL_BYTES` must stay above the largest
  limit as base64, or a fetch fails the whole mailbox.

## What a sender wrote

- Mail text is rendered as Markdown, so `withoutActiveMarkup` (`src/domain/mail-safety.ts`, tested in `tests/mail.test.ts`)
  makes callouts, images, comments, code blocks and links other than web and mail ones plain text, on import and again in
  the processor for older notes. Anything new that renders or runs from Markdown belongs in its list.

## Exporting a Project tree for reading

- "Export for reading…" (Project menus, command "Export Project tree for reading…") writes one self-contained
  HTML file into `Exports` next to the Actions folder: the tree as for delegation, without cancelled Projects
  and Actions, finished ones only on request, support notes optionally. It's a snapshot, never updated.
- Rules and the page are pure (`src/domain/project-export.ts`), and everything typed in the vault is escaped
  there. Notes are rendered by Obsidian and cut down in `src/ui/export-project.ts` (no images, scripts,
  attributes or vault links), so the page loads nothing and links only to the web or mail.

## Checking this device's copy

- The vault syncs through iCloud, which can leave a device showing an old state. "Check this
  device's copy" (`src/ui/check-device-copy.ts`, rules in `src/domain/device-copy.ts`) reads every
  note on the device and names what differs from what Obsidian shows: stale cached properties, files
  Obsidian missed or lists but are gone, iCloud placeholders (`.<name>.icloud`), and the newest change
  that did arrive. It shows what it finds rather than fixing it quietly.
- Notes whose cached properties are wrong are read from the file by the index
  (`GtdIndex.useFileProperties`) until Obsidian reads them again.

## Life Atlas

- `life-atlas/` holds the health part (Oura, calories, moods, the timeline and the day report), a plugin of its own
  until 0.2.0. It is in the same `main.js`, Elm bundle and settings page, but nothing in it may stop the GTD views:
  `src/life-atlas-part.ts` starts and stops it (**Use Life Atlas**), catches what goes wrong and never runs it beside
  the separate plugin. Everything it registers in Obsidian it must also take back in `onunload`.
- Its settings are in `life-atlas.json` beside `data.json`, so an import never rewrites the GTD settings. What both need
  (the calendar bridge, where daily notes are) is asked for once and reaches it as `SharedSettings`.
- Shared looks use the kit's `dg-` classes; its own classes and command ids start with `atlas-`. Its Elm
  modules must not share a name with Dragonglass's. The two
  read each other only through files in the vault (`src/next-move/day-context.ts`, `life-atlas/src/checkIns.ts`,
  `life-atlas/src/dayReport.ts`). Its `README.md` describes it.
- `life-atlas/elm.json` is only for `elm-test`; the build uses the root's, so add an Elm package to both.

## Building and deploying

- `npm run build` compiles Elm, writes `styles.css`, type-checks and bundles `main.js`. `npm run dev` watches.
- `npm run deploy` first fast-forwards `main` here and in the kit beside it (`scripts/pull-main.mjs`; another
  branch is deployed as it is), then builds and copies the plugin into `Test Vault/` and the vaults in
  `.dragonglass-vaults.json`; `npm run deploy:vaults` only copies the existing `main.js`,
  `manifest.json` and `styles.css`. `npm run deploy:reload` also reloads it in those
  vaults, through Obsidian's command line tool.
- One of the user's Macs has SSH keys only and no `gh`, so nothing in the deploy may need either: where `origin` refuses,
  the script reads `main` from the repository's public web address and leaves the remote alone.
- `npm test` compiles Elm (for its generated types), type-checks the TypeScript and runs the vitest suite (`tests/` and
  `life-atlas/test/`) and Life Atlas's Elm tests.
  `npm run typecheck` does only the type check; vitest itself never checks types.

## Elm views that keep time

- Elm can't stop a program: when a view's tab closes, its program keeps running unseen,
  and any `Time.every` goes on ticking and redrawing until Obsidian quits. So each host
  sends `{ type: "closed" }` in `destroy()` (the kit's `ElmSurface` does), every program's
  host-event decoding accepts it, and each view with a timer checks
  `Host.isClosing` in its `GotHost` branch, sets `closed`, and returns `Sub.none` from
  `subscriptions` once closed. A new view with a timer must do the same.
- Don't empty a view's `contentEl` in `onClose`: Elm renders into it, and the redraw that
  "closed" (or a last tick) queues then fails on the missing nodes. A failed Elm draw
  retries on every animation frame, so one such error floods the console for good.
  Obsidian removes the tab's DOM itself.

## Index updates and speed

- `GtdIndex.getSnapshot()` is current as soon as a vault event is read, but listeners are
  told once per burst (40 ms after the last change, at most 250 ms late). Code that has
  to see its own write must read `getSnapshot()` or wait for a listener; don't assume a
  listener call per event.
- Every listener run redraws every open view, so work done per change must stay cheap
  (e.g. `projectSupportFileCounts` walks each file's folders, not every Project), and a
  write should be one file operation where it can: new Actions are written directly
  (`createAction`), not as an Inbox Item that is then converted.

## Brainstorm topics

- The Brainstorm view opens on a list: the open Actions with "brainstorm" in their title (`candidates` in
  `Brainstorm.elm`), each one tap from its session, "🎲 Surprise me" for a random one, and a topic of one's own
  below. The user wanted to choose rather than be dealt a random topic, so don't start a session by itself.
- Actions in a Someday/Maybe Project, or below one, aren't offered (`inSomeday`): that work isn't taken on yet.
- "Change topic" goes back to the list and sets the session's ideas aside with Undo; a brainstormed Action (saved,
  so done) returns to the list too, never straight on to the next one.
- The rule is `isBrainstormTopic` (`src/domain/brainstorm-topics.ts`, tested in `tests/brainstorm-topics.test.ts`);
  `candidates` / `inSomeday` in Elm copy it: change both together. Opening such an Action anywhere (board card,
  Project page row, "What to do next?") starts its session in the Brainstorm view instead of opening the note:
  `openFile` in `main.ts` routes it, so views keep sending `open-file`. The Edit dialog still reaches the Action.
- A session is about the number of ideas, and different stimuli bring different ones: the image, a question that changes the angle (`questions`), another Active Project to combine with, an
  excerpt from a note, and ten words from a bank of 300 in five groups (`WORD_GROUPS`, `pickWords` in
  `src/domain/brainstorm-stimuli.ts`). After `stallSeconds` without writing, the question, Project, image and
  words change by themselves. "Your ideas" counts lines against a soft aim (20, then the next ten); nothing is kept.
- The ideas box is the centre of a session: large in the middle, with the stimuli on both sides
  (`.dg-brainstorm-stage`), the partner below it, and Project material below that. In a Project's session Purpose
  comes first in the middle, then Desired outcome, then the ideas (`whyView`). The user asked for this, so put nothing
  else above the ideas. Under 900px it is one column in that order; without a Project one question stands above the ideas.
- Purpose and Desired outcome each say their question ("Why does it matter?", "What is true once it is done?") and an
  example: the user couldn't tell them apart. Keep the same questions in Organise (`Plan.elm`).
- The cursor starts in the first of Purpose, Desired outcome and ideas that is empty (`focusFirstMissing`).
- The vault's material (`brainstorm-material`, `ElmBrainstormHost.material`) is read only: a Project's cover and
  support-folder images go before the inspiration folder's, and the excerpt (`noteExcerpt`) comes from its support
  notes, else from a note untouched for 30 days outside Dragonglass's own folders. It is never sent to the partner.
- Every row of tappable buttons needs `justify-content: flex-start`: Obsidian centres a button's content, which
  left the topic rows ragged.

## Planning a Project

- "Plan…" (Project page header and menus) starts a Brainstorm session on the Project (`ProjectSession` in
  `Brainstorm.elm`, `GtdBrainstormView.plan`): Purpose, Desired outcome and ideas, with the timer, prompts,
  partner and Support Material as usual. Don't build a separate planning UI; the Brainstorm view is it.
- Any session can go on to a plan, in two more steps of the same view (`src/elm/Gtd/Plan.elm`, shown by `Page` in
  `Brainstorm.elm`). Organise gives each idea its place with one key: a step of a part (a part is a sub-project), an
  Action directly in the Project, a support note, Someday/Maybe, or gone. Next Actions picks what can start now and
  asks for its context. Nothing is written until "Create the Project" / "Add to the Project" (`save-plan`).
- Only what starts now reaches the board. Later steps wait in order under `## Next steps` in the part's plan note; the
  Project page offers the first once no Next Action is left ("Later in the plan", and a stuck sub-project's "Add Action").
- For an existing Project a plan only adds: its Active and Backlog sub-projects are parts already, what is there shows in
  grey, and nothing is moved or changes status (a new part that starts now makes the Project Active, and the footer says so).
  Purpose and Desired outcome are the exception, and the Action brainstormed, which is done afterwards.
- `GtdRepository.savePlan` checks everything first, creates what is new, throws that away again if a write fails, and
  changes existing notes last. Tests: `tests/project-plan-save.test.ts` and `tests/brainstorm-plan.test.ts`.
- ⌘↵ in the ideas saves them as before (in a Project's plan it goes on to Organise); ⌘⇧↵ plans. The idea's single keys
  count only while the idea itself has the focus.
- "Save for later" (`saveProjectBrainstorm`) writes `## Purpose` (before `## Desired outcome`, `setProjectPurpose`)
  and the outcome into the Project note, and the ideas as open boxes into a plan note in its support
  folder, marked `dragonglass: plan` in its frontmatter. Then the Project page opens.
- Ideas not decided yet are organised on the Project page: "Ideas to organise" lists the open boxes (`planIdeas`), each one click
  from an Action or Sub-project (the usual dialogs, prefilled; the box is ticked once saved), a Someday
  Sub-project, or ✓. Everything else (order, blockers, Next Actions) is the page as it is. The plan's state
  is that Markdown task list, so it can be fixed by hand. Rules: `src/domain/project-plan.ts`, tested in
  `tests/project-plan.test.ts`.
- Brainstorming an Action in a Project shows and saves the Purpose too.
- The five minutes start with the first thing written or "Start five minutes", never by themselves: the view
  also opens on its own after a restart.

## The Project page

- `viewPageDetail` in `Projects.elm` draws it everywhere but on a phone, which has its own (`viewPhoneDetail`, chosen by
  the `isPhone` flag); rows, ideas, diary entries and agent runs are shared. "A PROJECT'S PAGE" in `src/styles.css` has the styles.
- The order is what the user works with: Actions must be on the first screen. The title, outcome, purpose and cover share one
  low header, then two columns: Actions, ideas and sub-projects, and beside them the diary and the first of the support
  material (`Support.summary`). Below 960px of pane the second column goes under the first.
- Its lists are one outlined box each (`.dg-list`) with hairlines and a band per status. No cards or grey panels in them.
  "Agent runs" follows this too: a row per run, its steps as quiet words (Stop and Delete in red), a waiting run marked
  by an accent edge.
- Plan…, Chat… and both imports are under More.
- A stuck sub-project says so on its own row, with "Add Action"; the strip on top is for an issue no row shows.

## Project trees

- An Active Project's parent, and every Project above it, is Active too. The rule
  lives in `src/domain/project-tree.ts` and `GtdRepository.updateProject` /
  `createProjectRecord` enforce it: activating activates the Projects above,
  parking or cancelling a Project with Active sub-projects is refused, and
  completing is refused while any sub-project is Active or in the Backlog.
- Status changes from views go through `setProjectStatus` / `moveProject` in
  `src/ui/project-moves.ts`, which ask before reopening a finished parent
  (`reopenAncestors`) and offer one Undo for the cascade. Undo writes with
  `restoring`, which skips the rules to put the earlier state back exactly.
- Writes that nobody was asked about report instead: creating an Active
  sub-project calls `repository.onParentsActivated` (a notice from `main.ts`), and
  scheduled activation reopens finished parents and names them in its notice.
- An open Action (Next, Waiting or Scheduled) added to a Completed or Cancelled Project (created,
  imported, processed, moved there, or opened again) reopens it and the Projects above it that aren't
  Active (`projectsReopenedByOpenAction`, `GtdRepository.reopenForOpenAction`), reported by
  `onProjectsReopened`.
- A typed "Parent > Name" in processing creates a sub-project only if the parent resolves (full
  breadcrumb, or a title only one Project has); otherwise it is refused, never saved as a title
  with ">" in it. The rule is in both `Hierarchy.typedPath` (Elm) and `parseProjectPath` (host):
  change both together.
- Active Projects below an inactive one ("stranded") count as parked for the
  missing-Action rule and show up as index issues until fixed by hand.

## Processing partner

- While processing, "Ask partner" (beside the Item's title) asks a model what the Item could become and judges
  the Action in the form: small enough for one sitting, and progress, not "open the file". Rules and
  prompt: `src/domain/processing-partner.ts` (tested in `tests/processing-partner.test.ts`); the call:
  `src/inbox/processing-partner.ts` over `src/ai/chat-model.ts`, which the Brainstorm partner shares.
- It sees only the processing page: the Item, the form, and the names of the Projects (not finished
  ones), contexts and modes the pickers search. It suggests a mode only from those in use. `partnerRequest` in `Inbox.elm` builds that from what the view
  shows. It only suggests; "Use" fills the form, and nothing is written until the person processes.
- It is off for every Item until asked, asks only then and on "Check again", and `openForm` drops
  it (with a new generation, so a late reply is ignored), so the next Item starts without it.
- Providers (`settings.processingPartner`): the local model server (this Mac only), Codex on the ChatGPT
  plan, or OpenAI's API. Codex is asked in its container (`AgentService.askCodex`, `run.mjs ask`): one
  question at a time, refused while a Codex run works (they share the sign-in), with only the prompt and
  the answer's schema (`PROCESSING_SCHEMA`), an empty folder, its read-only sandbox, no approvals, no web
  search. Never run Codex with the sign-in outside the container to make it faster. The
  OpenAI key is in secret storage like mite's; settings hold the secret's name. An empty model uses
  `agent.codexModel` (`partnerOpenAiModel`), but never the Codex sign-in, which stays in its container. OpenAI is allowed
  without the sandbox because the partner sees the page and nothing more and can't act; giving it
  more to read means the sandbox.

## Chat

- The Chat view replaces the AI providers' chat apps: conversations with ChatGPT on the user's ChatGPT plan
  ("Sign in with ChatGPT" for locally hosted apps), never an API account. Only providers that let the user spend
  a subscription belong here; Claude is out for now (its plan only works in the unmodified Claude Code binary).
- Each conversation is a note in the chat folder (setting `chat.directory`), frontmatter `dragonglass: chat`;
  `## You` / `## ChatGPT · model` lines outside code blocks start turns, and headings in a turn are moved two
  levels down when saved. The note is the conversation: it is read again before every reply, so hand edits count.
  Rules: `src/domain/chat.ts` (tested in `tests/chat.test.ts`); notes: `src/chat/chat-service.ts`.
- The sign-in (`src/ai/chatgpt-plan.ts`) registers a client per device on the first sign-in, keeps it, the host
  id and the tokens in secret storage, and renews the hour-long access token one renewal at a time. Signing in
  needs a loopback listener, and replies stream over Node's `https`, so the view works on the desktop app only.
- Requests send `store: false`, `stream: true` and `instructions` (no system message), as the plan's preview
  requires. A failed reply is dropped so the question can be asked again; a stopped one keeps what arrived.
- Notes are attached to a chat through its `attached` property (wiki links; "context" is taken by Actions). They are
  read fresh for every reply and sent after the `instructions`, never written into the conversation; the view shows
  them as chips with a rough token count, since every reply resends them (`store: false`). A new chat holds them in
  the host until its note is written. Attaching never happens behind the person's back: no link in a question is
  attached by itself.
- Thinking effort (`chat.effort`: empty, `low`, `medium`, `high`; `CHAT_EFFORTS`) is chosen in the header like the
  model, sent as `reasoning.effort` (left out for the default), and recorded in the note's `effort` property with the
  model. The route takes it (tested Dec 2026); the default thought not at all in that test.
- Pictures (png, jpeg, webp, gif; at most `MAX_CHAT_IMAGE_BYTES` each) can be attached themselves, and those embedded
  in an attached note go with it. They are sent as `input_image` data URLs in one user message before the turns
  (`responsesInput`), again with every reply; the plan's route takes them (tested Dec 2026, `IMAGE=` in the test script).
  Their token count on the chips is a rough `IMAGE_TOKEN_ESTIMATE`, since the picture's size isn't read for it.
- "Chat…" on a Project page (and "Chat about Project…" in its menus) starts a chat with the Project's note attached,
  saved in its support folder (the user chose that over the chat folder). An attached Project note is sent as the
  Project, not as its text: Purpose, Desired outcome, open Actions and open sub-projects (`exportTree` without finished
  work, `projectBriefText`, read by `src/chat/project-brief.ts` from the index for every reply). Conversations are
  found by `dragonglass: chat` anywhere in the vault, so these show in the Chat view too.
- "Move to Project…" in the chat header does the same after the fact: picks a Project (not cancelled), moves the
  note into its support folder (`ChatService.moveTo`, refused while a reply is written) and attaches the Project
  unless it already is. One Undo moves it back and takes off only the attachment the move added.
- The view follows the open chat's note when it moves (vault `rename`), and never forgets the chat shown just because
  its note is missing for a moment. Chat notes in Support Material carry `chat: true` and get "💬 Open in Chat"
  (`show-chat`, a Support command, so the Project page, the Sitting and Brainstorm all have it).
- The view is drawn without waiting for the plan's model list (`knownModels`); the first list is asked in the
  background and the picker fills when it arrives. Don't put network calls back in front of the first draw.
- The plan route tells apps nothing about the remaining usage: no header, field or endpoint (checked against a
  real reply in Dec 2026; `scripts/siwc-test.mjs` prints the headers and unknown stream events). The view links
  to ChatGPT's settings instead, and a limit error, before or during a reply, says where to look.

## What to do next?

- The view (`NextMove.elm`, host `src/adapter/elm-next-move.ts`, compass ribbon icon, command "What to do next?",
  link `obsidian://dragonglass?view=next`) opens on a quick look: the rules' suggestions at once, from the last recent
  check-in's answers (or the middle), with energy (Low / Normal / High, `QUICK_ENERGY`), time, mode and contexts as words
  of one sentence. Something worth doing is on screen before anything is asked; keep it that way.
- There is one check-in dialog (`CheckInDialog.elm`, `src/ui/check-in-modal.ts`): from "Check in" in the view, the ribbon,
  the command `atlas-check-in-mood` (the id is from Life Atlas's old dialog, so hotkeys survive) and Life Atlas's
  timeline. Don't add a second one. Mood, the star's feelings, the word cloud, energy, tiredness, stress, the body, a note: nothing is
  preselected or required. Time, mode and contexts are only asked in the sentence.
- A scale nobody answered is in the check-in's `unsaid`; its stored value is carried over for the rules only. Read a
  scale with `saidScale` wherever it is shown, averaged or sent. `moment: true` marks a check-in made outside "What to do
  next?": no suggestions followed, so it isn't among the past picks. The view starts from it, and an untouched view
  takes it on at once (`checkInsChanged`).
- The cloud's words (`Atlas.Words`) are feelings without a strength in the same `feelings` list, since the star has only two
  pleasant rays. Stored check-ins and suggestions know them by name, so add words but don't rename any. Typed words need no
  store: the cloud reads them from the last 90 days' check-ins (`feelingUse`). A word's size may change, its place not.
- The reminder (`src/check-ins/check-in-reminder.ts`, rules in `src/domain/check-in-reminder.ts`) asks at `checkInReminders`,
  never during a Sitting, and never says that one was missed. Obsidian gives plugins no system notifications on a phone; an
  iPhone Shortcut opens `obsidian://dragonglass?view=check-in` instead (`CHECK_IN_LINK`, a dialog, so not in `VIEW_LINK_NAMES`).
- Feelings are never sent to the model, and neither is the note of a check-in made outside the view.
- A quick look is recorded (`quick: true`) only once something is taken or set aside, and ChatGPT is asked about it
  only on "Ask ChatGPT", since the view can open by itself on every start; a check-in asks by itself. Reopening
  the view gathers a quick look nobody acted on again once it is older than a recent check-in (`freshen`).
- The view works on the phone too: only ChatGPT's picks need the desktop app, and there the column stays away.
- "Already today" (the chips on top, titles on request, `src/domain/already-today.ts`, tested in `tests/already-today.test.ts`) counts
  wider than Done: Actions done, Actions let go of (Cancelled), Sittings, finished checklist runs, the Weekly Review,
  time chosen for the body or a list, and then a clear Inbox. Read from the index, the Sitting log, the runs, the
  settings' `lastWeeklyReview` and the check-ins, like the board's progress: no store. An empty day shows nothing,
  never a line about what didn't happen. Processed Inbox Items aren't counted: nothing records them.
- An Action's `completed` is when it ended, Done or Cancelled (`updateAction`); progress and the Project story read
  it only on Done Actions.
- "Fill in details" (`fillInFor`) is one quiet card below the suggestions, never one of them: one detail a day in turn,
  from `FILL_IN_AT_LEAST` gaps, gone for the day per device (`dragonglass-fill-in`) once opened or dismissed, and hidden
  in "Too much?". It opens the board's missing-details list.
- "Too much?" (`calmRank`, `CALM_COUNT`) replaces the rules' suggestions with three small things: Focus Reset first
  (even when the check-in didn't call for it), one for the body, the lightest of the rest. ChatGPT's picks and "All
  options" hide meanwhile; pressing again ("Show all") brings the rules' order back unchanged.
- In the view, the dialog also asks, folded, what kept the person away (`AWAY_REASONS`, `away` on the check-in; `awayReasons`
  in `CheckInDialog.elm` copies the texts: change both together). Recorded for Life Atlas and sent to the model with the
  check-in; the rules don't act on it.
- "Open on start" (settings, per device in `app.saveLocalStorage`, `START_VIEW_KEY`) opens Today, it, the board or the Inbox
  once the index is ready; a running Sitting opens instead (Today shows it itself). iOS Shortcuts / automations and launchers use the link.
- Check-ins are data of their own: `GTD/check-ins.json` (setting `nextMove.checkInPath`), through `CheckInService`
  and `SyncedJsonFile`; rules in `src/domain/check-in.ts` (tested in `tests/check-in.test.ts`, merge in
  `tests/synced-stores.test.ts`). Each copies the health values it was made with, and records what was chosen and set
  aside. `Life Atlas/moods.json` holds the moods from Life Atlas's old dialog: read beside them (`Atlas.CheckIns`), never
  written or migrated. Life Atlas's convention: `schema`, `updatedAt` (later copy wins), `deleted` tombstones, so it can read the file.
- Health values come only from the properties Life Atlas writes into today's daily note (`HEALTH_PROPERTIES`:
  `oura_*`, `atlas_*`), and where that is missing, into `Life Atlas/Today.md` (only when its `day` is today), never guessed and never from Oura directly. They are sent to the model only with
  `nextMove.sendHealth`.
- The time there is ends at the next commitment (`src/domain/commitments.ts`, tested in `tests/commitments.test.ts`): timed
  Calendar Actions, and Google events read by `CalendarReader` through the bridge's `list` operation (`nextMove.calendarIds`).
  The calendar only shortens the time carried over, never lengthens it, and a time the person picks wins (`TimeSource`). The
  view shows a clock time ("until 14:00"), which stays true while it is open, not a countdown. Never wait for the bridge
  before drawing. Google events stay in memory, and the model hears when the next one starts, never its title.
- Calendar Actions are candidates once their time has come (`calendarCandidates`), whatever the energy or time left.
- `answers.mode` is one of the modes in use (`modesInUse`), asked in the sentence. It moves Actions up
  or down (`modeScore`) and never hides one; an Action without a mode is left where it is.
- `answers.contexts` are the contexts possible now (`contextsInUse`, without the reading list's), several at once, so their
  choices stay open in the sentence. A context is a limit, not a taste, so Actions that need another one are left out
  (`possibleHere`), also from a Sitting's count. Those without a context, Calendar Actions, the reading list and the
  started Action stay.
- Suggestions come from fixed buckets by rules (`candidates` in `src/domain/next-move.ts`, tested in
  `tests/next-move.test.ts`): Actions (capped at `ACTION_LIMIT`), processing (Inbox, feeds), a Sitting with its length,
  checklists (daily, Focus Reset), the body (walk, food, drink, break, nap, wind down), the reading list, and list notes
  in `nextMove.listsDirectory` (each open list line one suggestion; frontmatter `minutes`, `energy`, `when`). List notes
  are read, never written, like checklists. A new kind of list is a new note, not code.
- The layout is one answer, not a list (the user found the earlier columns of equal cards too much text): what was
  done today as one line of chips on top, then the quick look as a sentence ("I have [an hour] and [normal] energy",
  each word opens its choices), then the rules' first suggestion as a large card (icon, title, one details line,
  "Start", "Something else" to set it aside), its Project's cover faint behind it like the running Sitting's, and the
  rules' next four as plain rows (icon, title, minutes) that a tap takes. Kinds are shown by icon (`bucketGlyph`),
  not by name. "Too much?" is a chip in the header.
- The rules' order (`ruleRank`, no bucket more than three of the first five) is drawn at once and never reordered
  while the session is shown; "ChatGPT suggests" fills in below it when the plan answers, its first pick with the
  reason and the rest on request (`src/domain/next-move-ranking.ts`, `src/next-move/ranker.ts`). It sits below, not
  beside or above, so nothing on screen moves when it answers. The user found one list that reorders itself a few
  seconds in confusing, so don't merge the model's order into the rules'. The model sees candidates by short
  ids (`c1`…), picks up to five with a reason each, suggests a time slice, and may add one wildcard; unknown ids are
  dropped. "Ask again" asks only the model; the rules' order changes only with a new check-in. Don't put the model
  call before the first draw.
- An Action is started and finished in the view: "Start" (or a tap on a row) records the choice and makes it the large card
  (`startedAction` in `NextMove.elm`), "✓ Done" writes it with Undo and adds it to the check-in's `finished`, since `chosen`
  holds only the last pick. The started one stays though it no longer fits the time left (`startedActionId`), and the view
  goes on with it when opened again within `STARTED_HOURS` (`startedCheckIn`). "Done" stands where "Start" was, so a tap
  within `DOUBLE_TAP_MS` is ignored. The host's behaviour is tested in `tests/next-move-host.test.ts`.
- "Open Project" / "Show on the board" (`openAction`) lead to Dragonglass's views, never the plain note. Starting one to
  brainstorm opens Brainstorm, and starting anything else opens what it points at: the Sitting view, the Inbox processor,
  the feeds, a checklist run. Only list notes open as notes, since they have no view. Body suggestions only record it.

## Processing the Inbox

- The list and the decision (`.dg-processor`) are one screen in a pane of 900px or more; from 1500px the Item's text
  gets a column of its own. A narrower pane or a phone shows one of the two, by `processing` (`.is-processing`).
  A click or the arrows select the Item to decide; after each decision the next one opens by itself.
- The outcome comes first (`Outcome`, ⌥1 to ⌥7, Next is preselected), and `decisionForm` shows only what that one
  needs. The footer says what Process will make and what is missing (`disposition`). Every decision stays the
  person's: suggestions are offered as chips or in a list, never preselected.
- `settle` runs after every message: when another Item is shown than before, its form is opened and the one left is
  kept in `drafts`, so a draft also survives a write that fails. Only what the outcome asks for is sent
  (`processingInput`).
- Of the lines the import writes above an email's text, the processor shows only the sender and the date sent, as one
  quiet line (`mailProcessingBody`), and no import date. The user found the block of From, Date, Mailbox, Message-ID and
  link weird there. The note keeps them all, so a new line in `mailItemNote` belongs in `HEADER_LINE` too.
- `Gtd.Suggest` offers the contexts used most and the open Projects that share distinctive words with the Item (its
  title before its text), and then the Project last filed into. It only compares words in the view; no model is asked.
- `@context` and `+Project` in the Action's line are chosen with Enter, move to their fields and leave the text.
- Project and Action both start empty, with "Use title" (⌥T) beside each. Don't prefill the Project from the Item's
  title again: every processed Item then made a Project of that name, "Voice memo.wav" included. An Item that is
  a file (not a note) gets no "Use title" for the Project, and parking it needs a typed name.
- Several Items (two or more picked): "Make one Action" (`combine-inbox-items`: the note holds every Item's text) or
  "Decide for each" (`process-inbox-items`: Action, idea, note or delete, all in one Project or none). Nothing is
  processed while one is undecided. Parked without an Action, the notes stay as the Project's support material.
- The keyboard alone must be enough, with as few keys as the mouse has clicks (`tests/inbox-view.test.ts`):
  - Tab stops once per field. Chips, "Use title" and the unchosen outcomes are `tabindex -1`, since the field's own
    list, ⌥T and the arrows or ⌥1 to ⌥7 do the same. The list of Items is one stop too.
  - Enter goes on: from the Action to the next field, and after choosing a context to the Project. ⌘↵ processes from
    anywhere, or goes to the first thing missing (`missingFieldId`). ⌥↓ and ⌥↑ go to another Item, Esc to the list.
  - A new shortcut is shown on its button (`keyHint`), in the keys below the list (`shortcutLegend`) and in
    `aria-keyshortcuts`. Read ⌥ keys by `code`: on a Mac they type other characters. Avoid ⌥E, I, N, U and `, which
    start an accent there.
  - Elm keeps one handler per event and element, so two `keydown` attributes on one element silently drop the first.

## Transcribing voice memos

- A recording in the Inbox processor gets "Transcribe": whisper.cpp on this Mac (`src/inbox/transcriber.ts`,
  rules in `src/domain/transcription.ts`, tested in `tests/transcription.test.ts`). The recording is copied to
  a temporary folder, converted by ffmpeg to 16 kHz mono WAV and transcribed; nothing leaves the Mac.
- The transcript is only shown: `transcripts` in `Inbox.elm` keeps it until the view closes. It is never
  written to the Item, the vault or any store, and fills no field; the user asked for exactly that. The
  processing partner reads it as the memo's text, since it is on the page.
- Settings (`settings.transcription`): the model file (empty turns it off), a language or `auto`, and the
  `whisper-cli` / `ffmpeg` paths (empty: Homebrew's folders). Desktop only; one recording at a time.

## Agent delegation

- `agent/` holds the sandbox (compose file, runner, proxy); `agent/README.md` explains it.
  `src/agent/agent-service.ts` builds run folders outside the vault, starts runs
  detached with `docker compose run -d`, and reads everything back from the folders and
  `docker ps`, so runs survive Obsidian restarts. Scope, brief, status and costs are
  pure functions in `src/domain/delegation.ts` (tested in `tests/delegation.test.ts`).
- The scope is the Project, every Project below it, their Actions, their Project
  Material and each Project's `linked_files`, one hop. Widening it is a deliberate change.
  The Waiting Actions of earlier runs are left out: they are bookkeeping, and an agent
  took them for its task list.
- A local model (`agent/runner-local`, our own loop against LM Studio) may instead read
  the whole vault, but only offline: the proxy then passes nothing but the model route.
  The rule is "the more it sees, the less it can reach"; Claude runs never get the vault.
- An ended run leaves an Inbox Item (`runReportInboxItem`; setting `agent.reportToInbox`):
  the report's start is escaped like mail and quoted, since agents copy text from the web.
- Deleting a run removes its folder (after asking; it has no trash) but appends it to
  `deleted-runs.jsonl` in the runs folder, so its cost still counts and its Waiting
  Action stays out of later runs' material.
- The Brainstorm view's local partner is not a run: `src/brainstorm/local-partner.ts` asks
  the local model server directly (rules in `src/domain/brainstorm-partner.ts`), with only
  the session's topic, desired outcome and ideas, and only a server on this Mac
  (`localChatEndpoint` refuses other hosts). Give it more to read, or a remote server, and
  it needs the sandbox like the runs do. The Inbox's processing partner is the one exception
  (see below).
- Local runs have three harnesses behind the same contract: our loop (`agent/runner-local`),
  smolagents' CodeAgent (`agent/runner-smol`) and Qwen-Agent (`agent/runner-qwen`), both
  pinned. `run.json` records `harness`; `localHarnessService` picks the compose service.
- Local runs are queued: only one holds the local model at a time (starting, working or
  waiting for an answer); the scan starts the oldest queued run once it is free. A queued
  run builds its environment and reads its keys only when it launches.
- Each run creates a Waiting Action in the delegated Project ("Agent: …"), renamed to
  "Agent asks: …" with a follow-up of today while a question is open, and done when the
  run ends. Its id lives in the run's `host.json`; once someone changes it by hand
  (not Waiting any more, or deleted), the service leaves it alone.
- The API key stays in the macOS Keychain and is read only when a run starts; never
  put it in settings, which sync with the vault. Results come back only as new files,
  and a note carrying a Project's or Action's frontmatter (agents copy it from the
  material) is imported without it (`withoutEntityFrontmatter`), or it would clash with
  the original's id.

## Code runs

- The `lamdera` runtime hands a Project's idea to the coding agent, a separate repository
  (`lithic-coding-agent`). Dragonglass only writes the run folder and starts that agent's `task`
  service (`--profile dragonglass`, its own env file, so its own Compose project, sign-ins and checkouts);
  `AgentService.delegateCode` / `launch`. Never `compose down` that project: its Linear daemon may run there.
- The agent owns Git: Codex only edits files; the runner formats, commits, runs `lamdera check --force`
  before every push, merges the base branch, pushes without force and opens the PR. Don't move any of
  that into Dragonglass or the brief.
- The brief is the Project's own words (`codeTaskBrief`), no vault files. The repository is a name from the
  agent's `repositories.yml`, mapped per Project in the settings and inherited by sub-projects
  (`nearestMapped`); the agent resolves it from its config, never from task text.
- `codeTaskIdentifier` is stable per Project, so every run on it shares the branch and PR; "Follow up…"
  continues with the earlier runs as the conversation. A successful run leaves a "Review PR" Next Action
  (its id in the run's `host.json` as `reviewActionId`).
- Update runs (`mode: "update"` in `run.json`, `AgentService.updateCode`) only merge the base branch into the
  Project's open PR, with one Codex attempt at a conflict or failing checks, then check and push; no Waiting
  Action, no new Review Action, an Inbox report only on failure. They start from "Update branch" on the newest
  run whose Review Action is open (`updatableCodeRunId`), and automatically: once a Review Action is done,
  the other Projects on that repository with an open one get one each (`projectsToUpdate`, `settleReviews`).
  All code runs share one lane, so updates queue behind the run under way.
- Repositories have a stack in the agent's `repositories.yml`: `lamdera` (`lamdera check --force`,
  Evergreen, preview) or `commands` (its `checks` argument lists, optional `format`, no preview; e.g.
  Obsidian plugins). The checks live in that file, not in the repository or the brief, so the agent
  can't weaken its own gate. A new kind of repository is a new stack there (`Stacks` in the Ruby
  agent), not a second agent. The runtime id stays `lamdera` and the settings key `agent.lamdera`,
  so stored runs and settings keep working; user-facing text says "code"/"Code repositories".

## Ranking cards

- Board order is an integer rank (`order` on Projects, `priority` on Actions).
  `ranksForOrder` (the kit's `src/utils/ranking.ts`) keeps every rank that still fits and
  gives moved cards a rank between their neighbours, so a drop writes one file.
- The kit's `Kit.Ranking` is a step-for-step copy: the Projects view and the
  Actions board use it to show a drop before the host writes it and to recognise
  the confirming snapshot.
  Change both together, or dropped cards flicker until the next snapshot.

## Handing over to another Mac

- Agents on a Mac that never sees the vault get tasks through a private GitHub repository. Dragonglass's side is
  `src/domain/handoff.ts` (pure), `src/handoff/handoff-service.ts` and `src/ui/handoff.ts`; the other Mac's is `agent/handoff/`,
  plain Node without packages. `agent/README.md` explains the set-up. Both share `layout.mjs` and `repository.mjs`, whose types are
  in `.d.mts` files beside them. Every file in the repository has one writer, so the two sides never conflict; keep it that way.
- Nothing leaves the vault but the message, which the dialog shows, and the notes the person ticks. Notes stay in the repository
  for the Project's next task, already ticked; sending without one removes it. `send` refuses a public repository every time.
- The agent never holds a credential. The proxy puts the plan's token in place of a placeholder. The helper takes only tasks that
  the account of its own token committed.
- An Action handed over is Waiting with `delegated_to` “Claude on <device>”. `before` keeps what Waiting drops, and a failed or
  stopped task puts it back; a finished one is Done and leaves its report in the Inbox. A Project's task gets an “Agent: …” Action like
  a run here. An Action the person changed meanwhile is left alone.
- Every device with the token looks, once a minute and only while something is under way. The one whose `received.json` is
  committed first brings the results in, so they arrive once. What comes back is untrusted: `resultPath` keeps names inside the results' folder.
- The settings and the token stay out of this public repository, as do the names of the person's machines: the helper says its own.

## Agent runtimes

- `AgentRuntime` is `claude` | `local` | `codex`; parse stored runs with
  `agentRuntime()` so a new runtime isn't read back as Claude. The compose
  service per runtime is chosen in `AgentService.launch`.
- Local and Codex runs are lanes of one run each (`laneBusy`); more wait queued.
- Only Claude runs have a budget; only local runs may read the whole vault, and
  then offline.
- The Codex container holds the user's ChatGPT sign-in (`codexHome()`, mounted
  as `/codex`). The user accepted that risk; keep it out of settings and logs,
  and never mount the user's own `~/.codex`.

## Usage log

- `UsageLog` (`src/usage/usage-log.ts`, rules in `src/domain/usage-log.ts`) appends one JSON line per visit to a view and
  per change to `GTD/Usage/<month> <device>.jsonl`; the Statistics view and Life Atlas's day
  report read these files, so change the format there too. Each device writes only its own file, so there is nothing to merge: no `SyncedJsonFile`.
- Ids and times only: never a title, a context or a text.
- Obsidian fires no `active-leaf-change` when a tab that was open already is only revealed (`revealLeaf`), so
  `activateView` tells the log itself (`showActive`); without it the time goes to the view left behind.
- A visit ends when another view opens, the window is hidden or nothing was touched for five minutes (`VisitClock`).
- Changes come from `GtdRepository.onChange`, not from index diffs, so notes edited by hand or synced from another
  device aren't counted. A new method there that writes a note calls `this.changed(...)`, and one that runs without
  anyone asking (an import, an agent, a schedule) passes `automatic`, which puts it down to no view.
- A failing log is said once in the console and never in a notice.

## Today and Decide

- One view (`Today.elm`, host `src/adapter/elm-today.ts`), two screens. The rules are in `src/domain/decisions.ts`, tested in
  `tests/decisions.test.ts`; the host is tested in `tests/today-host.test.ts`.
- "All clear" is a promise about the whole system, so anything new that needs a decision belongs in `decisions`, and
  something put off says "Enough decided for now" instead. Its picture (`dg-day-picture`, drawn in `src/styles.css`, no
  people in it) shows whole only then, so seeing it means the same as the words. While anything is open, desktop shows it
  under mist that thins with every answer (`mist`), never quite gone; a phone shows nothing until it is all clear.
  In the Horizon theme the backdrop itself is the picture: at "All clear" the lake shows with the sun up
  (`horizon-sunrise.webp`, the same scene as `horizon.webp`, so replace them together), rising slowly only when
  the last thing was settled while Today was open (`justCleared`).
  No points, streaks or confetti there: Andy saw them drawn and chose this. The age of an Action is no decision (see below).
- Projects due for a look keep "All clear" away too, by the Project Review's own rule and its own "Not now"
  (`dueReviews`, `readPutOff`). They are one calm line and a button, not decisions: Decide never asks about them.
  Before the vault is read (`read`), Today claims nothing.
- The physical inbox is the last question before "All clear", asked only when nothing else is left: once a day, every
  day (Andy's choice), so no setting. The answer is one for all devices (`PhysicalInboxService`, `GTD/physical-inbox.json`;
  rules in `src/domain/physical-inbox.ts`). "Not today" says "Clear, except your physical inbox", never "All clear".
  Going through it (`trayScreen`) only sorts, and never asks for a decision: what needs one is photographed with the phone's
  own camera, and all photos are added at once. Andy chose that over a camera button, so as not to get sidetracked; don't
  add a tap per item.
- Each photo is an Inbox Item of its own (`src/ui/photos.ts` makes it smaller; a file over 5 MB may not sync). It has no
  name until something is made of it, so Decide shows the picture and starts from no words. As a Next Action it isn't
  consumed: the paper may be gone, so it moves to the reference folder and the Action's note embeds it.
- Every answer must settle its question: what it writes may not leave the same thing asking again at once.
- Decide has its own Undo, in the page, one decision at a time: the notice of `showUndoNotice` would cover the next
  question and takes back a whole run. `rememberNote` (`src/ui/note-restore.ts`) puts a note back byte for byte and
  refuses when it was edited since.
- The host hides a decided question itself (`settling`) until the index has read the write. A new question takes no
  answer for a moment (`ready`), so a double tap can't answer two.
- A preview that can't render Markdown (Decide's note, an Item folded among several) comes from
  `repository.readInboxPreview`, never from `readInboxBody` with its line breaks taken out: an email's From, Mailbox and
  link lines then ran together with the text and its marks.
- "Not now" is kept per device (`src/state/put-off.ts`, in `app.saveLocalStorage`).
- Today suggests a Sitting and one other thing, right below the headline (`todaySuggestions` in `src/domain/next-move.ts`).
  What stops the user from starting is deciding what a Sitting is about, so the Action is the intention and "Start" runs it
  at once: don't put a form, a choice or another view before it. In focus comes first, then the Project in focus whose turn it is; with nothing in focus the rules pick.
  Less than `LEAST_SITTING_MINUTES` before the next commitment, there is no Sitting. The other one is easy (`isEasy`), or what was
  started, or a break after long focus. The Sitting stays on top, also when the check-in calls for something easy: Andy doesn't
  always want to warm up first.
- There is always something easy (Andy's wish): without such an Action, `upkeepStep` (`src/domain/upkeep.ts`) offers one piece of
  upkeep, at last writing an easy step. One small thing each, never a whole list. Don't fall back to a
  long Action there.
- Every few days the easy one is a spot to clean (`src/domain/cleanup.ts`, Andy's wish: "If in doubt, clean a drawer"). It takes the
  easy line instead of adding a third suggestion, is one small spot and five minutes (Andy: "Smaller is better", so never a whole
  room), never piles up and never holds back "All clear". The tray question is something else: don't merge the two.
- Which easy Action it is, is chance (`variedPick`), kept per device until it is done or set aside, so that reloading isn't a way to
  look for a nicer one. The Sitting has no chance in it, and Today doesn't ask what is in the way of one: Andy decided against that.
- A tap on either opens "What to do next?" with it first (`lead`). `NextMoveSource` (`src/next-move/next-move-source.ts`)
  gathers for both views; change what goes into the suggestions there, never in one of the hosts.
- A running Sitting stands in place of the rest of Today, with "Show the rest of Today" as the way out. One on a single Action
  is finished here ("Done" also marks the Action done, "Not yet" files it as partly achieved); any other in the Sitting view.
- There is one `mod-cta` on the screen: "Decide now" is plain while a Sitting can be started, or a full Inbox would be the
  loudest thing every morning.
- Today is also the one list of all other views, `VIEW_GUIDE` in `src/domain/view-links.ts`: a new view gets a line there.
- CSS classes are `dg-day-*` and `dg-decide-*`; `dg-today-*` is the board's Today strip.
- A context opens the board through `show-context` (`here` in `ActionBoard.elm`), which sets the view's filters and
  switches aside and brings them back with "Show all"; nothing is saved.

## Project Review

- A look lasts seven days per Project tree (`src/domain/weekly-review.ts`); there is no review day and no setting. A
  Project never reviewed counts from its `created` date. The longest unseen comes first (`projectReviewQueue`).
- One question per tree, "Still right" as the one answer that stands out; everything else is behind "Sub-projects,
  Diary, files". No clocks, and nothing that holds up the review: "Not now" always goes on, without marking the
  Project reviewed. It is kept per device until tomorrow (`src/state/put-off.ts`, in `app.saveLocalStorage`).
- A click on an Action opens it for editing, never its note: Andy finds landing on the note unhelpful there.
- The weekly overview (`src/domain/overview.ts`, `viewOverview`) is a page of this view, not a view of its own. It has
  its own seven days (setting `lastOverview`), sets no dot, doesn't touch "All clear" and never needs the review done
  first. It moves whole trees, bottom up, and its Undo restores them (`parkTree`). CSS classes are `dg-overview-*`.
- It ends. The Someday/Maybe Review is offered there and never opens by itself.
- CSS classes are `dg-look-*`; the details still use the `dg-review-*` panels.

## The age of an Action

- Next Actions open for four weeks or more say so ("Open for 6 weeks") on cards and in rows, and the Project Review
  adds a suggestion (`src/domain/action-age.ts`; the host puts both in the snapshot). In "What to do next?" it is a
  fact, without changing the score.
- It is a hint and must stay one: no dot, no colour, no filter, no question to answer. Andy doesn't want anything
  added that could hold up the Weekly Review.
