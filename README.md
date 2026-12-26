# Dragonglass GTD

Dragonglass GTD is a file-first GTD board for Obsidian. Projects and Actions are ordinary Markdown files, while the Inbox accepts any normal vault file; the plugin keeps only a disposable in-memory index and view configuration.

**[Life Atlas](life-atlas/README.md)**, in `life-atlas/`, is the part of Dragonglass for health and daily life: Oura Ring data, calories, moods, a timeline and a day report. It is off until you turn on **Use Life Atlas** in the settings, and Dragonglass works without it. It used to be a plugin of its own; [Coming from the separate plugin](life-atlas/README.md#coming-from-the-separate-plugin) says what changes and how to go back.

## Development installation

Requires Obsidian 1.13 or newer. Development uses Node.js 24 LTS (pinned in `mise.toml`) and Elm 0.19.2; Node.js 22.12 or newer is the supported tooling minimum. The build checks the Elm compiler version before compiling the Elm surfaces.

1. Run `mise install`; both Node and Elm are pinned by `mise.toml`.
2. Run `mise exec -- npm install` and `mise exec -- npm run build`.
3. Create `.obsidian/plugins/dragonglass-gtd` in a dedicated test vault.
4. Copy `main.js`, `manifest.json`, and `styles.css` into that folder.
5. Reload Obsidian and enable **Dragonglass GTD** under Community plugins.

Do not first develop or test file-writing plugins against your only copy of an important vault.

### Repository test vault

The repository includes `Test Vault`. Running `mise exec -- npm run build` produces the production bundle and automatically copies `main.js`, `manifest.json`, and `styles.css` into `Test Vault/.obsidian/plugins/dragonglass-gtd`. Reload Obsidian after building to load the new code.

To deploy every build into additional local vaults, copy `.dragonglass-vaults.example.json` to `.dragonglass-vaults.json` and replace the example with absolute vault paths:

```json
{
  "vaults": [
    "/Users/you/Documents/Main Vault"
  ]
}
```

The local configuration is ignored by Git. `mise exec -- npm run deploy` pulls the newest `main` of Dragonglass and of the kit beside it, builds, and copies the plugin into those vaults. It stops without changing anything if `main` can't be fast-forwarded, and deploys another branch as it is. Each build copies real plugin files into every configured vault's `.obsidian/plugins/dragonglass-gtd` directory, so Obsidian Sync can carry the plugin to mobile. After the first build, enable **Dragonglass GTD** in that vault; after later builds, reload Obsidian to load the update. `mise exec -- npm run deploy:vaults` redeploys existing build artifacts without rebuilding. `mise exec -- npm run deploy:reload` pulls, builds, deploys and reloads the plugin in those vaults; it needs Obsidian's command line tool (Settings → General → Command line interface).

## Dragonglass themes

Click the **palette icon** in any Dragonglass tab to cycle through **Plain**, **Horizon** and **Shelter**. You can also choose **Settings → Dragonglass GTD → Theme (this device)** or assign a hotkey to **Cycle through Plain, Horizon and Shelter themes**. The choice applies immediately to all Dragonglass tabs in this vault on this device. Switching keeps your edits and any running Sitting. It leaves Obsidian’s global theme alone.

**Plain** is the default and follows Obsidian’s appearance. If you enabled the earlier Horizon demo, that choice carries over. Switching to Plain removes the navigation bar, background and timeline and silences theme audio. Imported files are kept.

**Horizon** adds a lake backdrop and a navigation bar. With Life Atlas switched on, it covers the personal timeline, the calorie log and the two reports as well; other notes keep Obsidian's look. When Today is **All clear**, the sun comes up over the mountain. The grid opens the complete view list, **+** captures an item, and the waveform menu includes **Switch to Plain theme**. Today shows decision counts and a timeline built from scheduled Actions and calendar events. Gaps open **What to do next?**. If the calendar reports a problem, the timeline omits free-time estimates. To try the original mockups with fictional data, open the [standalone concept study](examples/today/index.html).

### Shelter

Choose **Shelter** in the theme setting or from Horizon’s waveform menu. Shelter uses the same navigation, Today timeline and Life Atlas views as Horizon, with a rainy cabin, mint controls and warm lamplight. When Today is **All clear**, sunlight breaks through the trees.

Open the waveform menu to choose any combination of three sounds. They work offline, start off and are remembered separately from Horizon on this device.

- **Background music** plays *Lamplight* on Today and the board, crossfades to *Timber* for Projects and reviews, and adds a soft rhythm while processing decisions. The music rests periodically and when the queue clears. A short chord marks the return from a Sitting and a longer one marks a finished Project.
- **Rain ambience** plays on its own or underneath the music. The rain comes forward when the music rests.
- **Sound effects** adds soft wooden taps for navigation, selection and confirmation. No imports are needed.

Starting a Sitting fades the mix to silence. Leaving Dragonglass, hiding the app or switching themes stops Shelter playback. Horizon’s imported WAVs stay with Horizon.

### Horizon music

Open the waveform menu and turn on **Background music**. The soundtrack comes with the plugin and works offline. Music and **Sound effects** start off. Each device remembers both choices separately. A phone may wait for the first tap.

- **Today** and the Action board play *Horizon*. Projects, Project Review and Someday/Maybe Review crossfade to *Under the Ice*. Switching views keeps both tracks in place.
- **Inbox** and **Decide** add a quiet rhythm as the number of decisions falls. It recedes after 24 seconds without progress. At zero, the lake takes over.
- **Sittings** fade the music to silence. Filing a Sitting brings it back with a brief musical cue. Completing a Project plays a longer phrase.
- **All clear** sounds a chord as the sun rises, then leaves just the lake. Opening an already clear day skips the chord. Elsewhere, the music gives way to 30–90 seconds of lake ambience every few minutes.

Only the active pane controls the soundtrack. Leaving Dragonglass, hiding the window or switching to Plain pauses Horizon audio. Sitting sounds have their own settings.

**Import Horizon audio…** still accepts the original filenames and `score.wav`, `open.wav`, `select.wav` and `confirm.wav`. Import copies recognised files into the plugin’s `horizon/` subfolder and replaces previous copies for those slots. These files can sync with the plugin folder. An imported score takes precedence over *Horizon* and leaves *Under the Ice* available for Projects. Sound effects use the imported short WAVs.

## Files are the database

New files use these default destinations:

```text
GTD/Inbox/
GTD/Actions/
GTD/Projects/
Project Support Material/<root project>/<sub-project>/
General Reference/
```

The Inbox, Action, Project, and Reference destinations, default Action status, and default Project image are configurable. Existing entities are discovered anywhere in the vault by their `type` property, so moving or renaming a file does not break it. Every file beneath the configured Inbox directory is indexed as an Inbox Item even when it has no frontmatter or is not Markdown.

Quick Capture creates an Inbox Item, not an Action:

```yaml
type: gtd-inbox-item
id: 01K5INBOX1234567890123456
title: Look into heating options
created: 2026-09-18
```

Inbox Items have no status. Processing a captured Dragonglass note transforms that Markdown file into an Action, moves it to the Actions directory, and preserves its stable ID and note body. A plain Markdown file dropped into Inbox receives a new ULID when converted. Binary files cannot become Markdown Actions, so Dragonglass creates the Action separately and preserves the source file in Project Support Material or General Reference. The original capture date is retained as `captured`; the Action receives its own `created` date. `inbox` is not a valid Action status.

Supported Action statuses are `next`, `waiting`, `scheduled`, `done`, and `cancelled`. Someday/Maybe is represented by a Project status, never an Action status. Legacy Actions with `status: someday` are migrated to `next` when the plugin starts.

The Inbox shows its list and, beside it, the Item to decide. First comes what the Item is: **Next**, **Waiting**, **Calendar**, **Did it** (something finished on the spot), **Someday/Maybe**, **Backlog** or **Reference**; then only the fields that outcome needs. Project and Context support fuzzy matching while still accepting new names. Deleting sends the source note to Obsidian's trash, with Undo. There is no follow-up modal after a decision; the next Item opens by itself.

For compatibility, legacy files with `type: gtd-action` and `status: inbox` appear in the dedicated Inbox view rather than on the Action board. Processing them rewrites them into the current Action format.

An Action contains clean YAML such as:

```yaml
type: gtd-action
id: 01K5XYZABC1234567890123456
title: Compare heat pump installers
status: scheduled
project_id: 01K5ABCDEF1234567890123456
project: "[[GTD/Projects/Replace heating system|Replace heating system]]"
context: computer
energy: high
due: 2026-09-23
waiting_since:
follow_up:
scheduled_start: 2026-09-22T12:00:00.000Z
duration_minutes: 45
created: 2026-09-18
completed:
```

`project_id` is authoritative. The `project` link is only a human- and Bases-friendly convenience.

`energy` is optional: `low`, `medium` (shown as Normal) or `high`; a hand-written `normal` reads as `medium`, and any other value makes the Action invalid metadata. An Action without one is treated as normal everywhere, but counts as missing its energy level (see **Missing details**). Action cards and rows show 🪫 for low and ⚡ for high. It can be set in the Action editor and while processing an Inbox Item, and the board filters and groups by it: low, normal, high.

Calendar Actions (status `scheduled`) are for what must happen on a particular day or at a particular time. They use `scheduled_start` as an absolute RFC3339 timestamp and `duration_minutes` as a positive whole number. `due` remains a deadline rather than a calendar time. Moving an Action to Calendar asks for these values when they are missing.

Next and Calendar Actions require a `context`; Done and Cancelled Actions may omit it, and Waiting Actions have none: a Waiting Action is someone else's to move, so its `context` and `energy` are cleared when it starts waiting (values left in older files are ignored), and the editors hide both fields. Moving an Action without a context to Next or Calendar on the board opens the Action editor with that status chosen, so the context can be added first. Waiting Actions always carry a `waiting_since` date. Moving an Action to Waiting stamps today unless the editor supplies another date, re-editing a Waiting Action keeps the date it is already waiting since, and leaving Waiting clears it so no date outlives the wait it recorded. The Action editor shows the field only while the status is Waiting, and both the board card and the Action row read `Waiting since <date>`. Actions that were already Waiting before the field existed are stamped with the date Dragonglass first loaded the vault after this change.

A Waiting Action may also carry a `follow_up` date: the day to chase it up. From that day on its board card is marked `⚑ Follow up since <date>`. The date is optional, the editor shows it only while the status is Waiting, and leaving Waiting clears it.

Actions cannot be deferred. Something that cannot start yet belongs in a Someday/Maybe Project or sub-project with an `activate_at` date, and something that must happen on a particular day is a Calendar Action. A `defer_until` key left in older files is ignored.

A Project has `type`, ULID `id`, `title`, `status`, `created`, and optional `area`, `reviewed`, `activate_at`, `completed`, `image`, `tags`, `order`, `focus_since`, `blocked_by_project_ids`, `support_path`, `support_pinned`, `support_groups`, and `support_link_groups`. Only top-level Projects carry an `area`; sub-projects share their top-level Project's area, a value left on a sub-project is ignored and cleared the next time it is saved, and a Project that becomes a sub-project loses its own. The `image` value is a vault-relative image path selected in the Project editor; when absent, the configured default Project image is used. `tags` supplies custom board filters, `order` persists board priority, `focus_since` is the day an Active Project was put in focus (it goes when the Project is no longer Active), and `blocked_by_project_ids` records stable-ID dependencies. Supported Project statuses are `active`, `backlog`, `someday`, `completed`, and `cancelled`; the UI labels `someday` as Someday/Maybe. A Someday/Maybe Project can carry an `activate_at` date; Dragonglass adds that date to its calendar feed and changes the Project to Active when the day arrives. Normal notes, PDFs, and other files can live beneath that support path. Generated support folders mirror the full Project hierarchy, for example `Project Support Material/Dragonglass/Project Board`. `support_pinned` (wikilinks and web links), `support_groups` (folders inside the support folder, in order) and `support_link_groups` (the web links and linked files shown in each group) hold how the Support material tab is laid out; an entry there that makes no sense is skipped.

Sub-projects use the same Project files and add an optional stable-ID relationship:

```yaml
parent_project_id: 01K5ABCDEF1234567890123456
parent_project: "[[GTD/Projects/Replace heating system|Replace heating system]]"
```

`parent_project_id` is authoritative; the wiki-link is a convenience. Project pickers fuzzy-search and display the complete hierarchy as `Project > Sub-project > Sub-sub-project`. The Project editor can change or clear a parent, and Project cards and details provide quick sub-project creation. Cycles are rejected and malformed manual relationships appear in diagnostics.

## Commands

- **GTD: Open Action Board**
- **GTD: Open Inbox**
- **GTD: Open Projects**
- **GTD: Open Project** (fuzzy Project picker; Cmd/Ctrl+Shift+O by default)
- **GTD: Start Project Review**
- **GTD: Open Brainstorm**
- **GTD: Open RSS Feeds**
- **GTD: Fetch RSS Feeds**
- **GTD: Import Email**
- **GTD: Sync Linear**
- **GTD: Sync GitHub reviews**
- **GTD: Quick Capture Inbox Item** (Cmd/Ctrl+Shift+C by default)
- **GTD: New Action**
- **GTD: New Project**

Assign any command to an Obsidian hotkey. A plugin's default hotkey is only a suggestion: when it collides with a command that already owns that chord, Obsidian flags the conflict in Settings → Hotkeys and the binding does nothing. Check there after install if a default appears not to fire. Quick Capture asks only for a title and immediately creates an Inbox Item. New Action provides a lightweight Title, fuzzy Project, fuzzy Context, and Status form. It is also available from the Actions header, Projects header, each Project card menu, and Project detail; Project-specific entry points preselect that Project.

## Links to views

A link to `obsidian://dragonglass?view=<name>` opens a Dragonglass view, from any note, a checklist, or outside Obsidian (a calendar event, another app). The names are `today`, `inbox`, `board`, `projects`, `review`, `someday`, `brainstorm`, `sitting`, `feeds`, `checklists`, `next`, `statistics` and `chat`, and `check-in` opens the check-in dialog. For example, a checklist item can read `- [ ] [Process the Inbox](obsidian://dragonglass?view=inbox)`.

## Ribbon dots

Every view has an icon in the ribbon. Which of them you see is Obsidian's setting, for each vault and device: right-click the ribbon to hide some. A hidden view still opens from the list at the foot of Today, by command or by link, and that list marks what is waiting.

A ribbon icon carries a dot while its view has something to do: the Inbox while it holds Items, the Action Board for overdue Actions, Waiting Actions due for follow-up and Calendar Actions from earlier days that were never ticked off (today's are in the board's Today strip instead), Projects while an active Project has an issue, the Project Review while a Project hasn't been looked at for seven days, and RSS Feeds while there are unread Items. The dots follow every change to the vault or the feeds and are rechecked hourly for a new day. On the Action Board the same dot marks where the ribbon dot points: each card that needs attention, a count in each column header, and a header summary such as "3 need attention · 1 not in this view" when filters or hidden columns leave some out. The summary is a button: pressed, the board shows only the Actions that need attention, whatever the view filters or hides, and pressed again (or choosing another saved view) returns to the view.

A Next Action that has been open for four weeks or more says so on its card and in its row ("Open for 6 weeks"); the Project Review adds a suggestion, such as "maybe a smaller first step?". It is only a hint: it sets no dot and asks for nothing.

## Today and Decide

**Today** (the sun in the ribbon, **GTD: Open Today**, or `obsidian://dragonglass?view=today`) says where things stand. When nothing waits for a decision it says **All clear**, under a picture of a quiet lake (by day in the light theme, by night in the dark one): nothing is overdue, no follow-up is due, every Active Project has something to do next, the Inbox is empty, every Active Project was looked at within the last seven days and your physical inbox is empty. With only Projects left to look at, it says how many, and **Look at Projects** opens the Project Review. Otherwise it says how many things there are to decide, and roughly how long that takes. Below stands what to do next: one Action for a Sitting, from what is in focus or else what fits best, and [something easy](#something-easy). With [Projects in focus](#projects-in-focus) and no Action in focus, the Sitting is on the next step of the one you haven't worked on for longest. **Start 25 minutes** (the length set for new Sittings) runs the Sitting at once, on that Action; the box ticks off the easy one; a tap on either Action opens **What to do next?** on it. With less than 25 minutes before the next appointment only the easy one is suggested. While a Sitting runs, Today shows only that, and asks at the end whether the Action is done; **Show the rest of Today** brings back the rest. Then come the other Actions meant for today (in focus, the next step of a Project in focus, due today, or on the calendar for the whole day), what has a fixed time, the contexts with the number of Next Actions in each (a tap opens the Action board with only that context, until **Show all**), how far the Project Review is, and when you last saw all Projects in the weekly overview. At the foot stands every other view with what it is for. The field at the bottom captures to the Inbox.

Dragonglass can't see the tray on your desk, so once a day, when everything else is done, Today asks **Is your physical inbox empty?** before it says All clear. **Yes, it's empty** is all it takes. **Go through it** only sorts the tray. What needs no thinking you throw away, file or do right away. Of everything else you take a photo with your phone's camera, and at the end of the pile **Add photos** puts them all in the Inbox at once, each an Item of its own; a few words do for things that don't photograph well. Decide shows the photo, and a tap opens it. Made into a Next Action, the photo moves to the reference folder and stands in the Action's note. On a Mac, **Read text** beside a photo, here and while processing the Inbox, reads what stands in it with macOS's own text recognition. That takes about ten seconds and nothing leaves the Mac. You can correct the text; once you decide, it is saved in the Action's note, or in a note beside the photo when you file that, so Obsidian's search finds it. **Not today** asks again tomorrow; until then Today says **Clear, except your physical inbox**. One answer counts on all your devices (`GTD/physical-inbox.json`).

**Decide now** asks one thing at a time, each answered with one tap: Projects in focus without a next step, Actions whose day has passed, Waiting Actions due for follow-up, Active Projects without anything to do next, then the Inbox, oldest first. Each button says what it does. A Next Action also asks for its words and its context. **More choices** opens the Inbox processor on the Item, for a Project, Waiting, the Calendar or reference. **Not now** asks again tomorrow; that is remembered on the device where you tapped it. **Undo** takes back the decisions one by one, unless a note was edited since.

On the desktop, the lake lies in mist while anything is still open. The mist thins with every answer, and only **All clear** shows the picture whole. Actions whose Project (or one above it) has an image show it on Today and in the wide list of the Action board.

### Something easy

The second suggestion is always something light to start with, if you want that. It is an Action of at most 15 minutes that doesn't need high energy, or one with low energy and no estimate. After a check-in with little energy or much stress, it is one with low energy if there is any, and Today says that it fits.

Which of them it is, is left to chance, so that it isn't the same one every time. It then stays until you do it or set it aside with **Something else** in **What to do next?**; opening Today again doesn't bring another. The Sitting is never left to chance.

When no such Action is open, there is one small piece of upkeep instead, the first of these:

1. The first thing **Decide now** would ask.
2. A look at one Project that is due.
3. Three or more Actions that don't say how much energy or time they need: some of them may be easy.
4. Writing one easy step, for the Project in focus whose turn it is, or for another Active Project each day. The form starts at low energy and 5 minutes.

Every other day it is one small spot at home to clean instead, such as the kitchen counter, a drawer or one surface in your room, never a whole room: about five minutes, away from the screen. The box marks it done, **Already fine** moves on to the next spot and **Not today** asks again tomorrow. Once it is done or left for tomorrow, the easy Action is back. Dragonglass can’t see what needs cleaning, so the spot left alone for longest comes first, and Today says when you last cleaned it. It has nothing to do with **All clear**. Under **What to do next?** in the settings you can write your own spots and choose how many days lie between two of them, or 0 for never. One answer counts on all your devices (`GTD/cleanup.json`).

An appointment, an Action you started and a break after long focus take its place while they last.

A phone opens Today when Obsidian starts, unless **Open on start** in its settings says otherwise.

## Projects in focus

Once a week, pick the two Projects that come first and star them: ☆ in the weekly overview, `F` or the card menu on the Projects board, or **☆ Focus** on the Project's page. From then on each brings its next step along, one at a time: under **For today** on Today, on the Action board, in the Sitting picker and in **What to do next?**. When that step is done, the one after it moves up by itself. The next step is the one due soonest, then by the board's order; sub-projects count too.

- The star stands on what you starred. A step that a Project brings has the ★ before the Project's name; an Action you starred yourself has its own, and comes first.
- An Action loses its star when it's done. A Project keeps it until you take it off or it is no longer Active.
- **What to do next?** puts Actions in focus first, then these steps, and then what is overdue or due today. If you pick a mode there, Actions for another mode aren't put first.
- Starring a third Project asks which one can wait. **Keep all three** is fine too.
- A Project in focus that can't move says why at the end of **For today**: it needs a next step (**Add a step**), or it waits for someone or for a day. If its next step needs another place, a later one that is possible where you are is suggested instead.

## What to do next?

The view suggests one thing to do, large, with a few alternatives below. An Action is done right there: **Start** (or a tap on a row) makes it the large card, links in its title open, and **✓ Done** marks it done, with Undo, and shows the next suggestion. **✓ Done already** finishes one without starting it. An Action started there is still on the card when the view is opened again within four hours.

**Open Project** on a started Action opens its Project page. An Action without a Project has **Show on the board** instead, which opens the Action board with its card above the columns (**Picked in What to do next?**), whatever the view filters or hides. It stays there until it is finished or dismissed with ×, and the view itself doesn't change.

**Check in** opens the same check-in as the smile icon in the ribbon ([Check-ins](life-atlas/README.md#check-ins)), and works without Life Atlas too. Its energy, tiredness, stress and what your body needs change the suggestions, and everything is optional. A check-in from the last 45 minutes counts already when the view opens. If you use ChatGPT here, it gets the answers and the note, but never the feelings, nor the note of a check-in made elsewhere.

The sentence on top says what the suggestions are based on, for example "I have until 14:00 and normal energy, in focused mode and Laptop or Phone context". Each word can be changed:

- **Time** ends at the next event on your calendar, if that is sooner than the time you would have otherwise. Actions with a longer estimate are left out. Picking a time by hand overrides the calendar. All-day events don't count.
- **Energy** starts at low after a poor night: when Life Atlas has brought a sleep score under 70 for last night, with or without a daily note, light Actions gain and heavy ones come last, on Today too, and a line says why. They stay on the list, while picking low energy yourself leaves them out. It is only a guess, so once a check-in today says normal or high energy, it is over for the day. **Poor night** in the view's settings sets the score, and 0 switches it off.
- **Mode** is one of the modes your Next Actions have. Actions with that mode come first and those with another mode later; Actions without one stay where they are. The word is only there once an Action has a mode. **Restless** in the check-in also favors Actions with the mode "restless".
- **Context** is where you are and what you have at hand. Several can be chosen, for example Home and Laptop. Actions that need another context are left out; Actions without one stay, and so do Calendar Actions, the reading list and an Action you already started. The word is only there once a Next Action has a context. The choice is kept for the next look within 45 minutes, then starts at "any" again.

Calendar Actions are suggested from 15 minutes before their start, all day when they have no time, and afterwards until they are ticked off. Events from Google Calendar are read through the [calendar bridge](integrations/google-calendar/README.md) while Google Calendar sync is on; **Calendars** in the view's settings lists which ones (your main calendar by default, empty for none). ChatGPT, if you use it there, is told when the next event starts, never what it is.

## Board behavior

On a wide board grouped by status, **Next** is one wide list, a row per Action with its Project and details on one line and the due date at the end. **Calendar**, **Waiting** and **Done** stand beside it; Done holds everything ever finished, so it is one line there until you open it. In a narrow pane, on a phone, and with other columns (Project, context, energy) the columns stand next to or below each other as before.

Today's open Calendar Actions are listed in a **Today** strip above the columns, whatever the saved view filters, hides or searches for: all-day ones first, then by start time, one per line across the board on a lightly shaded strip. They are left out of the columns so they don't show twice. Where Calendar stands beside Next, it lists them itself, under **Today**, and the strip is gone. From an hour before its start an Action reads "In 25 min", then "Now · until 15:00" while it runs, with an accent-coloured edge rather than a warning colour; once it is over it reads "Earlier" and stays marked until it is ticked off or moved.

Links written in an Action's title are clickable on the board, in the Today strip and in Project detail: a web address (`https://…`, shown without its scheme and shortened when long), a Markdown link (`[text](https://…)`, followed by the site it goes to, since titles can come from email subjects) and a note link (`[[Note]]` or `[[Note|shown text]]`). Web links open in the browser, only for `http` and `https`; note links open in Obsidian.

The default board has a column per status. **Columns** picks what the columns are (status, Project, context or energy), and **Sections** can split each column by another of them, for example status columns sectioned by Project; both are kept in saved views. It supports Project (including its sub-projects at any depth), status, context, energy, area (the area of the Action's top-level Project), and due-date filters. Filters on different fields must all match; adding a second value to a field that already has a filter with the same "is" or "is not" widens that filter instead, so **Context is @Home or @Laptop or @Obsidian** shows what any of them allows; manual/created/due/title/Project sorting; title and Project search; and named saved views.

On desktop, drag an Action between status columns. Dropping a card onto another card ranks it there; that ranking is the **Manual** sort, and reordering by hand switches the view to it, starting from the order that was on screen. Every other sort field ignores the ranking. On mobile, or whenever drag-and-drop is inconvenient, open the card's menu to change its status or context; the Project is changed in the Action editor. A failed write rolls the optimistic card move back and displays an Obsidian Notice.

The board works from the keyboard: opening it (command or ribbon) puts the focus on the first card, and the keys are listed at its foot. `↑`/`↓` move through the cards, `←`/`→` to the list beside, back to the card you left there. `/` searches; `Enter`, `↓` or `Esc` leads back to the cards. On a card, `D` marks it done, `N`, `W`, `C` and `X` make it Next, Waiting, Calendar or Cancelled, `F` puts it in focus, `E` or `Enter` edits it and `P` opens its Project. When a card leaves its list, the focus goes on to the next one there.

The options of a saved view (save changes, save as a new view, delete) are under **More**.

Marking an Action done writes `status: done` and an ISO completion timestamp. Reopening through the quick action sets `status: next` and clears `completed`. Action dates never change Action statuses automatically.

### Progress, streaks and quick wins

The board's header says what got done today, for example "✓ 4 done today · 2 Sittings · 9-day streak". It counts Done Actions by their `completed` day and Sittings by the day they ended, so nothing new is stored. Pressed, it opens a grid of the last twelve weeks, one column a week from Monday down, each day shaded by how much got done; picking a day says what it held. A day with something done adds to the streak. Up to two days a week with nothing done are rest days and don't end it; the third does. Today doesn't count against it until it is over.

A line at the foot of the board counts the Actions done today by context, for example "✓ Done today · 9: computer 4, phone 2". Pressed, it lists their full titles; each opens its note.

Ticking an Action off on the board (a card, the Today strip, the card menu or a quick win) shows a moment at the bottom of the board: a check and how many are done today. The last open Action of a Project, or one done on its planned day or by its due date, gets a bigger check that says so. Now and then the moment also shows an image from the Brainstorm inspiration folder, or something finished about a month ago. **Sound when something is done** (off by default) adds a soft chime. Undo works as before, from the notice.

**Quick wins** in the header swaps the columns for one list: Next Actions of current work that need low energy (🪫), or, at normal energy, are estimated at 15 minutes or less. High-energy Actions never count. The list ignores the saved view's filters, puts Actions in focus first and then the shortest, and can be narrowed to one context. Each has a large ✓ to finish it in one tap. The switch is kept per device, so a phone can open on the list.

### Missing details

**Missing details**, under **More** on the Action board, lists the Next Actions of current work without an energy level, a mode or an estimate, one of the three at a time. Each card has the choices below it, so one tap fills the gap in, with Undo. Actions on the reading list don't count. **Missing outcomes**, under **More** on the Projects board, does the same for Active Projects and sub-projects without a Desired outcome; **Write outcome** opens the Project page with the field ready to type in.

Both lists show everything that lacks the detail, whatever the board's own view filters or hides, and **← Back to my view** returns to that view as it was.

**What to do next?** offers one of these lists in a small **Fill in details** card, for example "12 Actions have no energy level". It names one detail a day, only when at least three are missing, and is gone for the day on that device once opened or dismissed with ×.

## Feeds

Feeds are an optional RSS and Atom reader whose only job is to decide what deserves the Inbox. It is off by default; enable it in settings, then subscribe from the Feeds view or the settings tab.

A Feed Item is not a vault file. It is a row in one JSON store until you keep it, and keeping it creates an ordinary Inbox Item that goes through the normal Inbox Processing Workflow unchanged. That split is the whole point: the Inbox clarifies one capture at a time against a two-minute budget because everything in it was put there deliberately, while a feed sends far more than it is owed and most of it earns one verdict. Routing feed Items into the Inbox directly would make Inbox zero meaningless, and a "mark all as read" would mean hundreds of files in Obsidian's trash.

**Read comments later** (shortcut T; **Comments later** on a row) and **Read later** (shortcut R) skip the Inbox: deciding to read something is already the clarifying. They make a Next Action without a Project, titled "Read [the Item's title](its address)" or "Read the comments on [the Item's title](their address)", which the Action board shows as a link. Its context is set in the RSS Feeds settings (**Context for reading Actions**, "Read/Review" by default). The Item then leaves the list, as a kept one does. File names of Actions leave out the link syntax, so the file is named after the text.

Because nothing is written until an Item is kept, discarding is cheap and reversible. **Undo** in the bar (or `U`) puts the last discard back in full.

The list is the surface rather than a way into a processor. Items are grouped by feed in collapsible sections, each with a count and its own **Discard** button, and every Item has its main step and **Discard** on its row. The main step is **Comments later** where the feed names a discussion page, else **Read later**, else **Keep**. In a pane of 900px or more the selected Item stands beside the list with its summary and what else it offers: **Open** (the article, in a browser), **Comments**, **Read later** and **Keep**. After each decision the next Item opens. In a narrower pane and on a phone, clicking an Item's title opens the same in its row. A feed is renamed or unsubscribed from the settings tab, which lists every subscription whether or not it currently has unread Items.

Two dispositions, both immediate. **Keep** sends one Item straight to the Inbox — no marking, no confirmation, no follow-up modal — to be clarified there later by the ordinary Inbox Processing Workflow. Everything else is noise a feed sent that you did not ask for, so discarding is deliberately coarser: a feed's **Discard** button clears every Item currently shown in that feed, and the bar's **Discard all** clears every Item in every open section at once, which is the global "mark all as read". Both buttons state exactly how many Items they cover and are disabled once there is nothing left to discard; collapsing a feed protects it from **Discard all** without needing to keep anything in it.

Rows are keyboard-operable, which is where a list-heavy triage pass actually gets fast. Opening the view puts the focus in the list. Up and Down move between rows, `T` makes the Action to read the comments of the selected one, `R` the Action to read its article, `D` discards it, `K` keeps it, `O` opens its article, `C` opens its discussion page, `S` discards its whole section, and `U` takes the last discard back; Enter opens it in its row where the pane is narrow. The keys are shown below the list and also work while one of the open Item's buttons has the focus. Focus lands on whichever row takes the place of one that leaves.

**Comments** opens the discussion page a feed names separately from its article — RSS's `<comments>` element or Atom's `rel="replies"` link. Hacker News's feed is the common example: its `<link>` is the linked article, and `<comments>` is the Hacker News thread. It only appears when a feed actually provides one, and a kept Item's note records it alongside its source link.

Subscriptions and triage state live in a single JSON file in the vault, `GTD/feeds.json` by default, so which Items you have already swept travels with ordinary vault sync rather than with plugin settings. Each feed remembers the keys it has resolved, capped so the file cannot grow without bound; a feed that keeps serving the same window therefore does not refill a list you have already swept. The file is disposable in the sense that a lost one costs only unread Items, but deleting it does forget what was discarded.

Fetching is a direct request to each feed's server, on start-up and on a configurable interval of at least five minutes. Feed documents are parsed into plain values and never into DOM nodes, so nothing a feed publishes becomes markup: summaries are flattened to text, only `http` and `https` links are kept, and text written into a kept Item's note has wikilinks, embeds, and tags escaped so a feed cannot add itself to your graph.

## Email

Email import is an optional IMAP mirror: chosen mailboxes are drained into the Inbox, and every message it accepts becomes an ordinary Inbox Item that goes through the normal Inbox Processing Workflow. It is off by default, takes one account per IMAP server, and is configured entirely in settings.

There is no mail reader here and there is not meant to be one. Your mail client already triages better than anything Dragonglass would build, and it can do the thing IMAP cannot: reply. So importing is the only decision Dragonglass makes about a message — after that it is a capture like any other.

**Nothing that is already in a mailbox is ever imported.** The first sync of a mailbox records where to start and imports none of it, so connecting an account with four thousand messages in it produces four thousand Inbox Items exactly never. Only mail arriving afterwards comes in. **Import backlog**, per account, is the deliberate way to ask for the existing mail if you do want it.

Three guards sit behind that, in the order they bite. A mailbox is baselined on first contact, as above. A watermark then records the point below which everything has been considered, so an ordinary import asks the server about new mail only. And a per-import limit — fifty by default — caps how many messages become Inbox Items at once, so someone bulk-moving five hundred messages into your inbox costs you fifty Items and a note that the rest are waiting. Messages are also recognised by their `Message-ID`, so a mailbox whose UIDs the server has renumbered does not import itself again, and two devices syncing the same mailbox do not both import it.

Point it at `INBOX`, not at Gmail's `[Gmail]/All Mail` or a provider's Archive. Those hold every message you have ever received regardless of whether your inbox is empty, and mirroring one is how an import turns into a flood. **Test** lists the mailboxes exactly as your server spells them, which matters: a German account calls its drafts `Entwürfe`, and IMAP sends that over the wire as `Entw&APw-rfe`.

Set **Move imported mail to** — `Archive`, say — and importing drains your mail inbox as it goes, leaving one queue instead of two. The message moves only after its Inbox Item exists, and messages are never deleted: where a server has no `MOVE`, Dragonglass copies and flags rather than expunging. Left empty, the import is strictly read-only and your mail client sees nothing change.

Reading is read-only regardless: mailboxes are opened with `EXAMINE` and bodies fetched with `BODY.PEEK`, so importing never marks your mail as read. Only the part of a message that carries text is fetched, not its attachments, and a note records the sender, the date, the mailbox, and the `Message-ID` — which is the way back to the original once it has been archived, and is searchable on Gmail as `rfc822msgid:`.

Items imported from email record their `message_id` and carry an **✉ Open in Mail** button in the Inbox list and while processing, which opens the message in Apple Mail. Each account can also add an **Open in Apple Mail** link to its notes (setting "Link to the message in Apple Mail"). It is a `message:` link built from the `Message-ID`, so it opens that exact message in Mail on the Mac even after the import has archived it; the account must be set up in Apple Mail. The ID is URL-encoded, so a sender cannot use it to smuggle anything into the note.

Use a provider-issued **app password**, never your account password. It is revocable, it is scoped to mail, and it is stored as plain text in the plugin's data file — which is also why account credentials are kept out of the vault file the watermarks live in, since that one syncs between devices. Only implicit TLS on port 993 is offered, certificate validation cannot be switched off, and cleartext IMAP on 143 is corrected rather than used.

Everything a sender wrote is treated as hostile. Bodies are flattened to text and never rendered as markup, remote images are never loaded, and wikilinks, embeds, and tags are escaped on the way into a note so that a subject line cannot add itself to your Project graph.

Importing needs the desktop app: Obsidian on mobile cannot open an IMAP connection at all. That costs less than it sounds like — imported messages are ordinary Inbox Items, so they reach your phone through vault sync, and the sync watermarks travel with them so no device re-imports what another already took.


While processing, an Item that links a GitHub pull request (`github.com/owner/repo/pull/123`, as GitHub's notification emails do) offers **+ Review repo#123** above the buttons. It makes a Next Action "Review [repo#123: title](link)" without a Project, titled from the email subject without GitHub's decoration, with the context set in the Email settings (**Context for pull request reviews**, "Laptop" by default), and deletes the Item with Undo. GitHub sends an email for every review request, comment and push; when an open Action already links the pull request, no second one is made and only the email goes. Undo brings the Item back but leaves a review Action it made.

## Linear

Reads your [Linear](https://linear.app) issues; it never changes anything there. Off by default. Turn it on in the settings under **Linear** and pick a secret holding a personal API key (in Linear: Settings → Account → Security & access). The key only needs the **Read** permission. If you can't create one, your workspace's admin has to allow member API keys.

One issue belongs to one Project, never to an Action. The Project is run like any other, and shows the issue's number, status with Linear's symbol and color, priority, due day and, if it isn't you, who has it: under its title on its page, and with the status on the Projects board. The number opens the issue. A status changed in Linear only shows; it never completes or moves the Project.

Each issue newly assigned to you comes in once:

- **You assigned it to yourself:** it becomes a Project, Active, or Backlog if the issue is in Linear's backlog or triage. Its first step is yours to choose; **Today** asks for it. Settings can send these to the Inbox too.
- **Someone else did, or Linear doesn't say who:** it becomes an Inbox Item. **+ Project ENG-123** above the decision buttons makes the linked Project in one press. A new Project made from the Item in the usual way is linked too; an existing one isn't.

What was already assigned when you connected stays out; **Bring them in** in the settings adds it. **Link Linear issue…** under **More** on a Project's page links an existing Project by the issue's address or number. **Change…** beside the issue links another one, and **Unlink** under **More** ends the link.

It looks when Obsidian starts, every ten minutes, and with **GTD: Sync Linear**. The status is kept in `GTD/linear.json`, so one device with the key is enough and the others show what it found. In the Project's note, `linear_issue_id` is what counts and `linear_issue` is the link for you and Bases.

## GitHub

Puts pull requests waiting for your review on your list; it never changes anything on GitHub. Off by default. Turn it on in the settings under **GitHub**. Pick a secret holding a fine-grained personal access token; the settings link to GitHub's page for one, with the only permission it needs (**Pull requests: Read-only**) filled in. Such a token covers one owner, so choose the organization whose reviews you do as **Resource owner**, and its repositories. The organization may have to approve it first, and until then private reviews don't show. For reviews in several organizations, a classic token with the `repo` scope works too, but it would also allow writing, which Dragonglass never does. When the token expires, Dragonglass says so.

The token stays in the device's secret storage. One device with it is enough; the others get the Actions through vault sync.

- **A review** becomes the Next Action "Review [repo#123: title](link)", in focus, with an estimate from its size and the context set in the Email settings.
- **A large one,** 500 changed lines or more without lock files and other generated ones, becomes a Project in focus. Its first step is an overview, and its notes say in which folders the changes are. When two Projects are in focus already, only that first step gets the star.
- **Once you have reviewed it on GitHub,** the Action is Done and the Project Completed. If the pull request was merged or closed, or somebody else reviews it now, they are Cancelled. A Project with other open Actions stays open.
- **Asked again later,** it comes back as a new Action.

Drafts wait until they are ready. Requests to your teams count too; the settings can leave them out, change the size, or leave out the focus. An open Action that already links the pull request, such as one made with **+ Review** from GitHub's email, is used instead of a second one.

It looks when Obsidian starts, every ten minutes, and with **GTD: Sync GitHub reviews**. `GTD/github.json` keeps which Action stands for which pull request.

## Steam

Suggests games you own in **What to do next?**, beside your lists, and only those that fit your last check-in. It never changes anything on Steam. Off by default. Turn it on in the settings under **Steam**, pick a secret holding a [Steam Web API key](https://steamcommunity.com/dev/apikey) and enter your profile's address. The key stays in the device's secret storage; one device with it is enough, since the games are kept in `GTD/steam.json`.

- **When:** for three hours after a check-in that says something about your mood, feelings, stress, energy or restlessness. Without one there are no games. You need at least half an hour, and during working hours games come last.
- **Which:** what the tags of Steam's players say about a game is compared with the check-in. With stress or Angst, for example, there is nothing tagged Horror, Difficult or Competitive, and the calm, light and cheerful ones come up. A low mood leaves out the grim ones, high energy brings the demanding ones in. The tags that made a game fit stand below its name. A game without tags is never suggested.
- **In what order:** what you played in the last two weeks, then what fits best. Which of equally good ones you see changes daily.
- **Never suggest** in the settings takes out games you have finished. One that is on a list of yours already isn't shown twice.

**Start** opens the game's page in Steam, where you press Play, or on a phone its page in the store. The library is read twice a day. If you ask ChatGPT for its picks, it sees the suggested games like the rest of the list, but not your feelings.

## Google Calendar

Google Calendar integration is an optional one-way mirror for Calendar Actions and scheduled Project activations. **What to do next?** also reads your events through it, to know how much time you have; they are kept in memory and never written to the vault. It uses a user-owned Apps Script bridge and a dedicated calendar, so Dragonglass never stores a Google OAuth refresh token. Configure the bridge using [the setup guide](integrations/google-calendar/README.md), then enter its deployment URL and shared secret in plugin settings.

Each valid Calendar Action becomes a busy calendar event containing its title, Project breadcrumb, Context, and an Obsidian deep link. A Project activation becomes an all-day event with its Project breadcrumb and deep link. Every managed event carries an alarm, replacing the calendar's default reminders: one hour before the start for an Action with a time of day, and 09:00 the preceding day for an all-day event.

A Calendar Action need not have a time of day. Writing `scheduled_start` as a plain date, which the **All day** toggle in the Action editor does, makes the Action an all-day event on that date and drops its duration, since a whole day has no length to reserve. Google measures an all-day event's alarm back from midnight on its date, so the 09:00-the-day-before alarm is sent as 900 minutes. Actions with a time of day still require a positive `duration_minutes`.

Leaving Calendar or deleting the Action removes its managed event. Calendar-side changes are overwritten by the next reconciliation; unrelated calendar events are never touched. Sync runs after local index changes, at startup, every five minutes, and through **Sync now** in settings. The bridge URL and shared secret are stored as plain text in the plugin data file.

## Projects

On a computer or tablet the Projects board is work first: **Active** is one wide list, a row per Project with its cover across the left end, its tags, what happens next (its Next Action, else what is on the Calendar, or "Only waiting: …" and "Blocked by …"), and how much of it is done. A Project that has nothing left to do says so below its row, with **Add Action** for the sub-project that is stuck. **Backlog** stands beside it, and **Someday/Maybe**, with its **Review**, and **Completed** are one line each until opened; in a narrow pane they go below. **N needs attention** in the bar shows only the Projects with an issue. With an area per column, the cover is a banner across the top of the Project. The number of files, sub-projects and the last review are on the Project page. A phone shows a card per Project, column below column.

**Completing a Project** is one press: the green ✓ on its row or card, or **✓ Complete Project** on its page. Once every Action in it is done and no sub-project is still Active or in the Backlog, the row says **✓ Complete Project** in words and the page makes it the main step. Its moment then shows the cover, how many days, Actions and Sittings it took, and a flourish of under three seconds: confetti in Plain; in Horizon the dialog opens like a hologram, with a scan line, numbers that decode and waves of light through a grid of hexagons. Nothing moves when the system asks for less motion. Horizon plays a musical resolution when music is running, otherwise its confirmation sound when effects are on. The usual **Sound when something is done** chime is the fallback. **Undo** takes a slip back. A Project with unfinished sub-projects isn't completed; a message names them. Actions still open leave the Action board with the Project and come back if it is reopened.

The Projects board works from the keyboard like the Action board, and lists its keys at its foot: opening it puts the focus on the first Project, `↑`/`↓` and `←`/`→` move, `/` searches, `Enter` opens the Project (**← Projects** comes back to its row), `N` adds an Action, `S` starts a Sitting, `F` puts it in focus or takes it out, `B` and `A` move it to Backlog or Active, and `M` opens its menu, which works with the arrow keys. While selecting, `Space` or `Enter` ticks a Project.

The Projects board uses the same words as the Action board. **Columns: Status** gives Active, Backlog, Someday/Maybe, and Completed columns, and **Sections: Area** splits the lists by area (beside Active the rows name the area instead). **Columns: Area** gives one column per area, with a "No area" column last; there the status picker (**Show statuses**) decides which statuses appear, **Sections: Status** splits each area column by status, and dropping a top-level Project on another column moves it to that area (sub-projects share their top-level Project's area). Both choices are remembered; the earlier "Group by area" setting carries over as Sections: Area. Its Columns control hides or restores individual columns and remembers that choice; at least one column remains visible. Projects move between columns by desktop drag-and-drop or the card menu on touch devices. Project `waiting` is not a supported status; legacy Projects using it are migrated to `active`. The Active column header shows an issue count derived from the warnings on its visible Project cards. On a phone, cards display the Project image, tags, hierarchy breadcrumbs, counts of open Actions, Active sub-projects at any depth, and support-material files, review or scheduled-activation dates, and warnings for active Projects with no open or Next Actions. A Next, Calendar, or Waiting Action satisfies the Next Action warning. Board-card file counts attribute each file to its deepest owning Project, so nested files never inflate an ancestor's count. Project detail is intentionally broader: its support material covers every file in the full subtree, including nested sub-project material. Project detail has two tabs: **Overview** (image, desired outcome, Actions, sub-projects and the Diary) and **Support material**. The latter shows the pinned items as cards with their first lines (while nothing is pinned, the three notes changed last), and below them one list by group. A group is a folder in the support folder, so moving a file to a group, by dragging its row or with **Move to** in its menu, moves the file; for a web link or linked file only the group is remembered, in the Project note. What is in no group comes first, and each sub-project's material is a folded group at the end. Pinned items and groups are dragged into the order you want; within a group the newest comes first, or the list goes by name. A long group shows five rows until asked for more, and a Project without groups gets one plain list. Moving, deleting, unlinking and removing offer Undo. One field adds a note by its title or a web link by its address. **External links** are web pages, stored in the Project's `external_links` property as `[Title](https://…)` or a bare URL; only http and https links are kept and opened. **Linked files** are vault files chosen with the fuzzy search behind **Link file…**, each stored as a wikilink in the Project's `linked_files` property, which Obsidian keeps current when the file moves. Linked files stay where they are, so deleting the Project never touches them. A group can be a relative path such as `Archive/2025`. Project detail also shows a larger version of the image and provides a complete board for immediate sub-projects. A sub-project's header carries a second back button, left of ← Projects, that walks one level up the hierarchy, so a deep tree can be climbed without returning to the board. That board supports status changes, persistent priority ordering, multi-tag filtering, cycle-checked `blocked by` relationships, and list import for immediate children; checked imported items become Done and hashtags become Project tags. Completed or cancelled blockers are treated as satisfied. Project detail reads the Desired outcome from the Project note and edits it in place: Edit swaps the rendered Markdown for a textarea, ⌘/Ctrl+Enter saves, Escape cancels, and a reload triggered by the save never overwrites text still being typed. The Project editor modal no longer carries the field. Project detail also resolves live Actions without duplicating Action data into the Project note. A Markdown support file opens beside the list and is edited there, images have previews, and other files remain normal openable vault files.

The Select control turns the board into a batch editor. Cards gain a checkbox, card clicks toggle selection instead of opening the Project, and dragging is suspended. Select all shown picks every card the current search and column filters leave visible, while the selection itself survives changing that search, so several passes can build one batch. Selected Projects can be tagged, re-parented, or deleted together. Adding tags keeps the tags a Project already carries and skips Projects that have them all. Setting a parent excludes the selection and its descendants from the search and rejects any move that would create a hierarchy cycle; clearing the field makes the selection top-level. Batch edits are written one Project at a time, so a single failure neither abandons the rest nor hides its reason.

**Create image** on a Project's page, in the place of its picture (**Create a new image** under **More** once it has one), has ChatGPT draw its main image from the title and the Desired outcome. The picture is asked to show places and objects rather than people, unless you want them: **Settings → Image style** takes the look you want in your own words, or a description of a person, and goes along with every image. Nothing else is sent. It uses the Codex sign-in under **Settings → Agent delegation**, so it needs the desktop app on a Mac, Docker running and a ChatGPT plan whose Codex can create images (Plus or Pro, not Free). An image counts toward the plan's usage limits, more than a question does, and costs nothing beyond the plan unless paid credits are switched on at ChatGPT. It takes a minute or more; the page can be left meanwhile. The picture is saved in `Dragonglass/Project Images`, so it also shows on the phone, and Undo puts the earlier image back. Earlier pictures stay in that folder.

Deleting a Project from its card menu moves its Project note, directly linked Action files, and complete configured support-material folder to Obsidian's trash. A Project with sub-projects cannot be deleted until those children are moved or deleted; a batch delete satisfies that itself by deleting deepest sub-projects first, and keeps any Project whose children stay behind. Batch deletion confirms once, listing what goes to the trash. Dragonglass also refuses deletion when the support folder contains unrelated GTD entities.

When an Action is edited from Project Details, it can be converted into an Active sub-project of its selected Project. The Action title becomes the Project title, its Markdown body is retained in Project Notes, and the original Action is moved to Obsidian's trash only after the new Project is created.

## Agents on another Mac

**Delegate to agent…** in an Action's menu, and on a Project's page, hands a task to an agent on a second Mac that never sees the vault, also from the phone. You choose which notes it may read, and **Show the message** shows what else it is told. Everything travels through a private GitHub repository of yours. The Action waits for the agent; when it has a question, the Action asks for a follow-up and its menu opens the question with room for the answer. In the end the Action is done, a report is in the Inbox, and the results and the conversation are in the Project Material under `Agent runs`, or in `Agent results` for an Action without a Project. If the task fails or you stop it, the Action is yours again as it was.

The second Mac runs the agent in a container on your Claude plan. [agent/README.md](agent/README.md) has the set-up.

## Statistics

**Open Statistics** (the bar chart in the ribbon, or `obsidian://dragonglass?view=statistics`) draws what got done, to look at:

- **Totals of the last year**: Actions done, days with something done, hours focused in Sittings and Projects completed.
- **Done, day by day**: the year as a grid, one column a week, each day shaded by its Actions done and Sittings. A narrow pane and the phone show the last 20 weeks.
- **Added and finished**: the Actions created and done in each of the last twelve weeks.
- **Focus time by area**: hours in Sittings a week, by the Project's area (a sub-project's is its top-level Project's). The four areas with the most time in the year have a colour; the rest is added up.
- **Where things get done**: the year's Actions done by context.
- **Energy and mood**: weekly averages of your check-ins. Answers you left out don't count, and neither does a changed word in **What to do next?**, which repeats the rest from before.
- **Which views you use**: how long each Dragonglass view was open in the last twelve weeks, how often, and how many changes were made from it, with the views you didn't open named below.
- **Time in Dragonglass**: the hours in all its views a week.

Pick a day or a week to read its numbers below the graph; a picked week is picked in every graph. Everything is read from your Actions, Projects, Sittings and check-ins as they are, so the past is there from the start and nothing new is stored. The last two graphs read the usage log (see below) of all your devices, so they begin on the day the log did.

## Processing, review, and brainstorming

**Process Inbox** works through indexed Inbox Item files in capture order, with a two-minute decision timer and session progress. In a wide pane the list stays beside the decision, and in a very wide one the Item's text gets its own column; a narrow pane or a phone shows the list or one Item. An Inbox Item that is an audio file — a voice memo dropped in from a recording device — gets inline transport controls in place of the note preview, so it can be played and paused without opening it in a separate view. The inline form resolves an existing Project by fuzzy selection or exact title, creates an Active Project for an unmatched name when needed, and accepts existing or new Context values.

An unmatched name may also be a path into the hierarchy. Typing `Heating > Heat pump` creates `Heat pump` as a sub-project of an existing `Heating`, using the same breadcrumb format the Project picker displays. Typing `>` right after a Project (chosen, named exactly, or highlighted in the list) fills in its full breadcrumb, so only the new name is typed. The prefix matches a full breadcrumb, or a bare title when only one Project carries it. Only the segment after the final separator is ever created. A prefix that names no Project, or several, is refused: the field says so and offers likely parents, and nothing is created until it's fixed, so a mistyped parent never turns into a Project called `Heatng > Heat pump`.

Under the field, the chosen Project is shown in its place in the tree: the Projects above it and its open sub-projects, each one click away, and "+ New sub-project of …", which starts a path below it.

**Backlog** and **Someday/Maybe** park the Project rather than activating it: an existing Project moves there, and without one the Item's own title names the new Project. **Also keep the note as reference** decides what becomes of the capture. Left off, the capture is consumed: a Markdown Inbox Item is rewritten into the `gtd-action` itself, and any other captured file, a voice memo or a photo, is moved to Obsidian's trash once its Action exists. A parked capture has nothing to absorb it, so its text goes to the trash too, and the line above the buttons says so. Switched on, the capture survives in Project support material or General Reference with its Dragonglass metadata removed, and any Next Action becomes a separate Action file. **Reference** files the capture without an Action.

The most used contexts, and up to three open Projects that share words with the Item, are one click away. They are only offered, never chosen for you. In the Action's line, `@phone` and `+heating` choose a context and a Project.

**Several Items** can be decided together: pick them with ⌘-click, Shift-click or Space (on a phone with **Select**). **Make one Action** puts the text of all of them into that Action's note. **Decide for each** makes every Item an Action, an idea or support note, or deletes it, all in one Project if you name one. Nothing is processed until every Item has a decision.

The whole view works from the keyboard, and the keys are shown below the list and on the buttons:

| Key | Does |
| --- | --- |
| ↑ ↓, Enter, Space, ⌫, O | In the list: move, decide, pick several, delete, open the file |
| ⌥1 to ⌥7 | What the Item is |
| ⌥T | Use the Item's title |
| `@`, `+` in the Action | Context, Project |
| Enter | On to the next field |
| ⌘↵ | Process, or go to what is still missing |
| ⌥↓, ⌥↑ | Another Item |
| ⌘⇧⌫ | Delete |
| Esc | Back to the list |
| ⌥A, ⌥D, then A, I, S or R, D | Several Items: one Action, or decide for each |

On Windows and Linux ⌘ is Ctrl and ⌥ is Alt.

The Inbox counts as Inbox zero only when no Active Project is stuck either. While processing, a **⚑ N Project issues** link opens the Projects board with only the Projects that need attention; an empty Inbox with Projects still lacking a next step says so and offers the same link instead of the Inbox zero picture.

**Project Review** shows one active Project at a time, with all its sub-projects, and asks one question: is this still right? You see the Desired outcome, what got done since you last looked, and what happens next. **Still right** marks the whole tree reviewed and goes on. A click on an Action opens it for editing, over the review. **Change the next step** shows the Actions with their buttons (**Note** opens an Action's note) and a field for a new one, which can go to any Project in the tree. When a Project in the tree has nothing planned, the field is there at once, and adding a step for each completes the look. **Someday/Maybe** and **Completed** settle the Project instead. **Not now** goes on to the next one and leaves the Project unreviewed; it asks again tomorrow, which is remembered on the device where you tapped it. Sub-projects, Diary and files are one tap away at the bottom.

A look lasts seven days for each Project, so there is no fixed review day: every look counts, whenever you do it, and a new Project first comes up a week after it was made. The Project you haven't looked at for longest comes first, so stopping halfway never leaves out the same ones. **Enough for now** ends early. When no Project is left, the review says so and offers the Someday/Maybe Review as a choice; Actions without a Project are listed there too. There is no review-session database or JSON file: the only record is the `reviewed` date on every active member of the tree.

**The weekly overview** puts all active Projects on one page, because one at a time says nothing about how much there is. It asks whether this is all of it, whether it is too much, and what comes first: the number is at the top, and each Project has one row with its image and what happens next, by area. Where nothing got done for five weeks or more, the row says that instead. **Someday** moves a Project with its sub-projects to Someday/Maybe at once; its row stays, with **Undo**. The ☆ in a row puts the Project [in focus](#projects-in-focus). **Is something missing?** adds to the Inbox. **That's all of it** ends it for seven days. It comes at the end of the Project Review when a week has passed, and Today opens it at any time; not every Project has to be reviewed first, and it sets no dot.

**Brainstorm** chooses among open Actions whose title contains `brainstorm`, provides a five-minute timer and an offline random-word prompt bank, and edits the related Project's Desired outcome. Saving completes the source Action and writes a normal Markdown note into the Project's support folder. If the Action has no Project, the result becomes a new Inbox Item. When no matching Action exists, a standalone session can be started from a typed topic and its result is captured to the Inbox. The workflow deliberately makes no network requests for inspiration images: it shows your own. Put images into the inspiration folder (setting **Brainstorm inspiration folder**, `Dragonglass/Brainstorm Inspiration` by default) and a session shows one of them at a time, starting at a random one and moving to the next every three minutes; **Next image** skips ahead. Images added to the folder turn up without reopening the view.

**Plan a Project from the ideas**: instead of only saving them, choose **Plan a Project from these** (⌘⇧↵), or **Plan…** on a Project page for one that exists. **Organise** shows one idea after the other, and a single key gives each its place: `1`–`9` into a part of the Project, `P` a new part, `A` an Action directly in the Project, `S` a support note, `M` Someday/Maybe, `D` delete. Parts become sub-projects, and a part can start after another. **Next Actions** then asks what happens first in each part, and in which context. **Create the Project** writes everything at once. Only what can start now reaches your board. The later steps wait in the plan, and the Project page offers the next one when nothing is left to do. Ideas you did not decide about wait there under **Ideas to organise**. In an existing Project the plan only adds: its sub-projects are parts already, and its Actions stay as they are.

On the desktop, **Start local partner** brings in the local model from the agent settings (Agent delegation → Local model) as a brainstorming partner. While the five minutes run it is asked whenever you pause after writing something new, and at least every 45 seconds; **More** asks at once and **Stop** ends it. Its new ideas and its things to consider (other perspectives, questions, assumptions, risks) wait below your ideas, newest first; **+ Add** puts one into your ideas and × dismisses it. Only what you add is saved. It is not an agent run: the plugin asks the model server directly and sends it only the topic, the desired outcome and your ideas, and only to a server on this Mac. A server address in the settings that points anywhere else is refused.

Actions captured during Project Review pass through the same Inbox Item-to-Action transformation as normal processing and retain a `captured` date; the plugin has no separate “floating actions” store.

## Bases

Ready-to-copy examples are in [GTD Inbox.base](examples/GTD%20Inbox.base), [GTD Actions.base](examples/GTD%20Actions.base), and [GTD Projects.base](examples/GTD%20Projects.base). They contain views for:

- Inbox Items
- All Actions
- Next Actions
- Actions by Project
- Waiting
- Due Soon
- Active Projects
- Projects without Next Actions

The last view uses `file.backlinks` and the convenience `project` wiki-link. Obsidian documents backlink formulas as comparatively expensive and not always immediately refreshed, so use the plugin's Projects view for authoritative live counts.

## Data safety

- Frontmatter changes use Obsidian's file APIs and preserve unknown properties and note bodies.
- Stable IDs, not filenames, define identity and relationships.
- Duplicate IDs and malformed GTD metadata are not silently mutated.
- The in-memory index can always be rebuilt from Markdown files.
- The plugin uses no external database, Electron API, telemetry, or custom synchronization.
- The usage log (`GTD/Usage/`, one file per device and month) notes which Dragonglass view was open and for how long, and which note was created, changed or reviewed from it. It holds ids and times, no titles or text, and is never sent anywhere; The Statistics view and Life Atlas's day report read it. Settings → Usage log switches it off or moves it.
- Network access is confined to the optional integrations you configure yourself: the Google Calendar bridge, Feeds, Email, Linear, GitHub, and Life Atlas (Oura, and the weather from Open-Meteo). All are off by default, and none sends vault content anywhere a feed, your mail server, or your own Apps Script deployment does not already require. Linear is only asked for issues, and GitHub only for reviews waiting for you.
- Email import is the one feature that uses a Node API, because IMAP needs a TLS socket and Obsidian's own API offers no way to open one. It is reached for lazily and only on desktop, so mobile is unaffected rather than broken.

## Scope

This version intentionally excludes AI integration, Obsidian Tasks migration, bulk migration, recurring Actions, manual card ranking, body full-text indexing, and a dedicated diagnostics view. The old `gtd-processor` Express server, embedded checkbox-task storage, floating-actions file, and review-session JSON are not part of Dragonglass.
