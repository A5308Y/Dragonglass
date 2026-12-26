# Life Atlas

Brings Oura Ring data, a calorie log, tags, daylight and Mac screen time together in the vault: a timeline, daily note properties, a sleep report and a day report. Oura data comes from the Oura Cloud API v2 and is stored as monthly JSON files.

Life Atlas is a part of Dragonglass. **Use Life Atlas** in the Dragonglass settings switches it on and off. Switched off, it imports nothing and adds no commands, icons or views, and the data stays in the vault. If something in it fails, the settings say what, and the rest of Dragonglass goes on working.

## Setup

1. In the Oura developer portal, set your app's redirect URI to `http://localhost:8723/callback`.
   Other options:
   - `obsidian://oura-auth`, if Oura accepts custom schemes.
   - Any other URL. In that case you paste the address the browser lands on, even if that page doesn't load.
2. In the Dragonglass settings, turn on **Use Life Atlas** and unfold **Oura**:
   - Pick or create secrets for **Client ID** and **Client secret**.
   - Make sure **Redirect URI** matches the one in the portal.
   - Click **Connect**.
3. Run the command **Dragonglass GTD: Import Oura data**.

## Coming from the separate plugin

Until version 0.2.0, Life Atlas was a plugin of its own. The first time the new Dragonglass starts in a vault that has it:

- It switches the separate plugin off and says so. The plugin stays installed, with its settings as they were. The two never run together: if you switch the separate one on while Life Atlas runs here, it is switched off again within seconds.
- It copies the settings into `life-atlas.json` in Dragonglass's plugin folder. The calendar bridge and the place of the daily notes are now asked for once, for all of Dragonglass. Where both had a bridge, Dragonglass's counts.
- The files in the vault stay where they are, and so does the sign-in to Oura on each device. Hotkeys come along. Icons you had hidden in the ribbon show up again, and Life Atlas's commands in the phone's toolbar have to be added again.

**Which one is running?** The Dragonglass settings say so under **Use Life Atlas**, and show Dragonglass's version and build at the top. In the command palette, the commands start with "Dragonglass GTD:" instead of "Life Atlas:".

**Going back:** switch off **Use Life Atlas** first, then enable the separate Life Atlas plugin under Community plugins. It reads the same data files, and its settings are the ones from before the move.

## What it does

- Fetches `daily_sleep`, `sleep`, `daily_readiness`, `daily_activity`, `workout`, `session` and `heartrate`.
  - The first run fetches the last 30 days.
  - Later runs re-fetch from 7 days before the last import, because Oura revises recent nights.
  - Workouts and sessions came later: their first import goes back to the first month already stored. They need the scopes `workout` and `session` (in the default list). Without them the import still counts as done, and a manual one says what isn't shared; **Connect** again allows it.
- Writes `Life Atlas/data/YYYY-MM.json`, one record per line. Within the fetched window, the cache is replaced, so records Oura removed disappear as well.
- Stores tokens in Obsidian's secret storage (`oura-access-token`, `oura-refresh-token`). Refreshes them automatically.
- If one collection fails, the others are still written. The last-import day doesn't move, so the next run looks back over the week again.
- Imports on its own (setting **Sync automatically**, on by default), together with the calendar:
  - when Obsidian starts and when you come back to it, unless the last import is under 10 minutes old
  - every hour while Obsidian is open
  - every 15 minutes from 4:00 to 12:00, until last night's sleep score is there
  - after a failed import, again after 5, 15, 30 and then 60 minutes, or as soon as the network is back

  The first import of a day looks back over the week, the later ones only fetch yesterday and today. Weather is fetched every three hours. Failures show in the timeline; a notice comes after three in a row, or when you have to connect to Oura again.

Heart-rate samples are filed by their UTC date. Everything else uses Oura's `day` field.

## Tags

Command **Dragonglass GTD: Add tag** (bind it to a hotkey) opens a small dialog:

- **Tag:** free text, autocompleted from the tags you have used. Stored lower-case.
- **Day:** the day the activity happened. It is compared with the night after it.
- **Time:** `now`, `19:00`, `19-22`, `22:00 to 1:00` (past midnight) or empty for all day.
- **Note:** optional.

Under **Maybe** it suggests up to five tags for the day, each with a time and the reason; a tap fills in tag and time. They come from, in this order:

- **The day itself:** a tag you have used before that a calendar event, an Oura workout or session, or a check-in names. "Sauna with Tom" suggests `sauna`, at the event's time.
- **Earlier days like it:** tags that days with the same event, a word from its title, the same workout or the same feeling usually got. It looks at the 90 days before, and a tag needs at least three such days, 60% of them, and 1.5 times the share it has on other days. Days without any tag don't count, since they may just not have been looked at.
- **Habits:** tags from at least two of the last eight same weekdays, or three of the last 28 days.

Events that haven't started yet are left out, and nothing is saved until you press **Add tag**. All of this happens in the vault, with the data already imported.

The dialog also lists that day's tags, with edit and delete buttons. On a day where nothing notable happened, the **Nothing notable** button marks it as reviewed with an all-day check-in tag (`nothing notable`; adjustable in the settings). That tag counts as a tagged day but gets no row in the report.

**Daily reminder:** each morning from 09:00 (adjustable, or off), if yesterday has no tag, a notice in Obsidian and a system notification remind you. They name up to three of the suggested tags. Clicking either opens the tag dialog for yesterday. If Obsidian isn't open at 09:00, the reminder comes when you open it later that day.

Tags are saved to `Life Atlas/tags.json`. Every change is merged with what is on disk, keeping the newest version of each tag. Deleted tags are kept as tombstones, so editing on two devices through file sync neither loses tags nor brings deleted ones back.

## Calorie log

**Dragonglass GTD: Open calorie log** (or the utensils icon in the ribbon) opens the calorie log, carried over from the Lamdera app (`calories`). It works on the phone as well as on the Mac.

The bar at the top switches between **Log** and **Analysis**. Next to it are the day's arrows in the log, and **30 days / 6 months** in the analysis.

- **Log:** search a food and enter grams, or pick a meal preset (with a quantity) or a favorite. The amount field does sums: `3×15+20`. For **Manueller Eintrag** the field holds calories, e.g. `150×2.38` for 150 g at 238 kcal per 100 g.
- **Day:** what's left of the 1500 kcal target, what was eaten minus active calories, weight and a comment. **Save** appears once you have typed a weight or active calories. The arrows go back through earlier days, and **Today** comes back.
- **Active calories:** Oura's `active_calories` from the imported daily activity. Where the vault has none for a day, you can enter them by hand.
- **Analysis:** the last 30 days against the calorie bands, the weight trend and an estimate of your basal burn, or six months of weight against the goal.

The log is saved to `Life Atlas/calories.json` (setting **Calorie log**). Like the tags file it is merged on every change, keeping the newest version of each entry and of each day's weight, active calories and comment, with deleted entries kept as tombstones. That way, logging on the phone and on the Mac through iCloud neither loses entries nor brings deleted ones back.

### Foods and presets

Foods and presets are two notes in the vault, so you can change them in Obsidian, on the phone too. The first time the calorie log opens, it creates both from the lists the Lamdera app had built in. The calorie log picks up changes as soon as a note is saved.

- **`Life Atlas/Foods.md`** (setting **Foods**): a table with one food per row, `| Food | kcal per 100 g | Categories |`. Drinks are weighed too, in grams. Categories are optional and comma-separated:
  - `caffeine` and `alcohol` are there for the sleep analysis to come.
  - `manual` marks a food whose amount is entered in kcal (**Manueller Eintrag**).
- **`Life Atlas/Presets.md`** (setting **Presets**): one `## Heading` per preset, with its foods below as `- Food: 150 g`. `#favorite` in the heading makes the preset a one-tap favorite. Favorites appear in the order they have in the note.

Picking a preset logs each of its foods as an ordinary entry, so editing a preset never changes what's already logged. Entries refer to foods by name. If you rename a food, its earlier entries keep their grams but lose their calories until the old name is back in the table.

Lines that can't be read are skipped, and so are duplicate names (the first one counts). The calorie log lists them under **problems with the foods or presets**, together with preset items and logged entries whose food isn't in the table.

The built-in lists gained a **Kaffee** food (2 kcal per 100 g, `caffeine`), which the **Milchkaffee** preset now includes. Without it, a milk coffee would have been logged as milk only.

### Food in the timeline, notes and report

What you log feeds the analysis:

- **Times:** an entry's time is when it was logged. Entries logged on the day they're filed under count as eaten then. An entry added later for an earlier day has no time. A day with such entries is left out of every question about times, rather than guessed at. Its calories still count.
- **Evenings until 4:00:** like Oura's activity day, a snack at 0:30 belongs to the evening before, the one followed by that night.
- **Meals:** entries less than 45 minutes apart form one meal. Under 250 kcal is a snack, 250–699 kcal a meal, and 700 kcal or more a large meal. The "last meal" ignores anything under 100 kcal, so a coffee with milk isn't dinner.

Where it shows up:

- **Timeline:** a **Food** track with one bar per meal, as tall as its size. Caffeine and alcohol get a tick of their own colour. The readout lists what was in the meal under the pointer (on a phone: where you tapped). Tiles show the day's calories, last meal and last caffeine, and the table has a **Food** column with kcal per hour.
- **Daily notes:** `atlas_kcal`, `atlas_last_meal` and `atlas_last_caffeine` (see the table above).
- **Sleep report:** six rows, analysed like tags:
  - **caffeine after 14:00**
  - **alcohol** (at any time; needs no times)
  - **large meal after 19:00**
  - **eating after 21:00**
  - **last meal within 3h of bed** (against the bedtime Oura recorded that night)
  - **calories above median**

**Moving over from the Lamdera app:** its settings page has **Daten exportieren**, which downloads `calories-export.json`. Run **Dragonglass GTD: Import calories from the Lamdera export** and pick that file. Importing it again changes nothing, and entries you've since edited or deleted stay that way.

## Daily notes

After each import, and whenever you change a tag or log food, the plugin writes a few properties into the daily note: `oura_*` for values from Oura, `atlas_*` for the rest:

| Property | Meaning |
|---|---|
| `oura_sleep_score`, `oura_readiness` | Oura's scores |
| `oura_hrv`, `oura_lowest_hr` | Average HRV (ms) and lowest heart rate (bpm) of the main sleep |
| `oura_sleep_total`, `oura_sleep_deep`, `oura_sleep_rem`, `oura_sleep_latency` | Minutes |
| `oura_bedtime` | When the main sleep started, as `HH:MM` |
| `oura_activity`, `oura_steps` | Activity score and steps for the day |
| `oura_workout`, `oura_meditation` | Minutes of workouts, and of meditation, breathing and relaxation sessions, on days with any |
| `atlas_tags` | Tag types of the day |
| `atlas_feelings` | The feelings from the day's check-ins |
| `atlas_outside`, `atlas_daylight_outside` | Minutes away from home that day, and how many of them were between sunrise and sunset (see Location) |
| `atlas_first_daylight_outside` | When you were first outside in daylight, as `HH:MM` |
| `atlas_outdoor_light` | Estimated light from time outside, in kilolux-hours (see Weather) |
| `atlas_screen_mac`, `atlas_screen_after_21`, `atlas_screen_before_bed` | Minutes this Mac's display was on: all day, after 21:00 (until 4:00), and in the hour before bed (see Mac screen time) |
| `atlas_kcal` | Calories eaten that day, from the calorie log |
| `atlas_last_meal`, `atlas_last_caffeine` | When the last meal (100 kcal or more) and the last caffeine were, as `HH:MM`, on days where the times are known (see Calorie log) |
| `atlas_energy`, `atlas_tiredness`, `atlas_mood`, `atlas_stress` | The day's average of the check-ins (1–5, one decimal; see Check-ins) |

Sleep values are for the night *before* the day, as in the Oura app. Activity and tags are for the day itself.

- By default, only existing notes are updated. In the settings you can switch this off, or have missing notes created.
- `Life Atlas/Today.md` always holds today's values under the same names, also when there is no daily note yet or daily notes are off. Dragonglass reads the sleep score from it. Life Atlas overwrites it.
- The folder and file-name format come from the core Daily notes plugin, unless you set them in the settings.
- **Dragonglass GTD: Update daily notes from Oura data** backfills every day with data or tags.
- Notes are only written when a value changed. Other properties are left alone.

## Timeline

**Dragonglass GTD: Open personal timeline** (or the pulse icon in the ribbon) shows one day. When the active note is a daily note, it opens at that note's day.

- **Date:** click or tap it to pick any day.
- **Bar:** the date with its arrows, **Today**, the zoom and **Add tag**. On a phone **+** adds a tag, and **More** holds Today, the zoom and a line on the gestures.
- **Tiles:** sleep score, readiness, HRV, lowest heart rate, total and deep sleep for the night before the day, and the day's own numbers. On a phone they start with the six main ones; **All numbers** shows the rest and **Fewer numbers** hides them again (on the desktop too).
- **Chart:** from 18:00 the evening before until midnight. It has a tag track, the sleep stages (hypnogram) and the heart-rate line, all in local time, DST included.
- **Activity:** Oura's movement data, separate from heart rate: one bar per 5 minutes, as tall as the MET (metabolic equivalent) above resting, up to 8 MET. The readout adds Oura's class (rest, inactive, low, medium, high); hours without the ring stay empty. The table has an **Avg MET** column.
- **Sessions:** workouts and sessions (meditation, breathing, naps) from the Oura app, as bars with their names. The readout adds a workout's intensity, calories and distance, or how a session felt; tiles show the day's minutes, and the table has a **Sessions** column. Oura adds some workouts by itself, a longer walk for example. The track is there once the months around the day have any.
- **Scrolling:** the mouse wheel or trackpad moves the chart through time, across days; on a phone, swipe sideways. The header follows the day in the middle of the chart. The day buttons jump back to a day's own window.
- **Zoom:** **Day / 12h / 6h** in the bar (on a phone under **More**), ⌘- or Ctrl-scroll or a trackpad pinch on the desktop, a two-finger pinch on a phone. Zoomed in, the day buttons keep the time of day.
- **How fresh the data is:** the line under the numbers, such as "Oura 08:10, last night included · Calendar 08:10". It also says what failed, why, and when it is tried again. A calendar that doesn't answer properly is asked a second time first. Each device shows its own imports.
- **Sync** and **Sleep report:** the arrows and moon icons in the view's header. Sync imports new data, like **Dragonglass GTD: Import Oura data** (the arrows turn while it runs); the sleep report is regenerated and opens in a new tab.
- **Tagging:** drag across the chart to tag a span, or click to tag a moment. On a phone, press and hold to tag a moment, hold and drag for a span. Click or tap a tag to edit it. Past days without any tag show a **No tags · add** marker in the Tags track.
- **Calendar:** Google Calendar events in their own track, when turned on (see [Google Calendar](#google-calendar)).
- **Check-in:** your check-ins, when there are any (see [Check-ins](#check-ins)): a bar as tall as the energy and a dot at the height of the mood, or a ring when neither was answered. The readout gives the values, the feelings, the note, hungry/thirsty/restless and what was chosen next.
- **Readout:** the strip above the chart shows heart rate, sleep stage, tags, calendar events and the other tracks at the pointer (on a phone: where you tapped). It stays at the top while you scroll.
- **Folding tracks:** click or tap a track's name (Calendar, Place, Sky, Screen, Food, Check-in, Sessions, Activity, the sleep stages, HR) to fold it to a thin dotted row, and again to bring it back. Folded tracks are left out of the readout as well. The timeline remembers them per device.
- **Keys** (after clicking into the timeline): ← → move through time, `[` `]` previous and next day, `+` `−` zoom, `0` the whole day, `T` today, `N` add a tag.
- **Table:** **Per hour** under the chart unfolds what the chart shows as numbers per hour, for the visible stretch. The hour under the crosshair is highlighted. On a phone it's a list, one line per hour with only what that hour has.
- **Location log status:** what the log holds is in the line under the tiles when all numbers are shown. Under the chart it only shows up when there's a problem: lines that weren't understood, or no home coordinates.

## Check-ins

**Check in** on [Today](../README.md#today-and-decide) (or **Dragonglass GTD: Check in**, or the smile icon in the ribbon, in the bar of Horizon and Shelter and in the timeline's header) asks how you are right now. It is the same dialog as in [What to do next?](../README.md#what-to-do-next). Nothing in it has to be answered: one tap and **Save** is a whole check-in, and what you leave out counts nowhere.

- **Mood** from 1 (low) to 5 (good), and below it **Stress** from 1 (calm) to 5 (tense).
- Stavemann's **Gefühlsstern**, for what the number can't say: eight rays for Trauer, Scham, Freude, Zuneigung, Niedergeschlagenheit, Abneigung, Ärger and Angst. A tap on a ray sets the feeling and, by the distance from the middle, its strength from 1 to 10. Tap again elsewhere on the ray to correct it, or tap the feeling below the star to take it off. Several can go together. A tap in the middle (Gleichgültigkeit) means that nothing much is going on. With the keyboard, Tab goes from ray to ray and the arrow keys set the strength.
- **Words** for what the star has no ray for, half of them pleasant (ruhig, stolz, dankbar…) and half not (gestresst, erschöpft, einsam…). Tap as many as fit; a second tap takes one back. A word you miss can be typed under **Another word…** and stays in the cloud while you use it. The more often you picked a word in the last 90 days, the larger it is, but each keeps its place. Words have no strength.
- **Energy** and **Tiredness** from 1 to 5, **Hungry**, **Thirsty**, **Restless** and a note. A second tap takes an answer back.

It counts for the moment you save it. The dialog lists the day's check-ins below, where a slip can be deleted. Check-ins are saved to `GTD/check-ins.json` (**Check-in file** under **What to do next?** in the settings). From there they go to:

- **Timeline:** a **Check-in** track (see Timeline).
- **Daily notes:** `atlas_energy`, `atlas_tiredness`, `atlas_mood` and `atlas_stress`, the day's averages, and `atlas_feelings`, the day's feelings. They are updated for today and yesterday whenever the file changes; **Update daily notes from Oura data** fills in earlier days. If you change the time or energy in **What to do next?** instead of checking in, the mood is carried over from the check-in before, so it only counts on days without any other.
- **Day report:** energy, mood and stress by time of day, by weekday and after a good or a poor night, and under **How you felt** how often each feeling came up, how strong it was, at what time of day, and how strong it was after a good or a poor night. The feelings aren't part of the copied numbers.
- **Days:** like meals, a check-in before 4:00 counts for the evening before.

### Reminders

Dragonglass asks how you are at 10:00, 15:00 and 20:00 (**Check-in reminders** under **What to do next?** in the settings; empty never asks). It leaves one out when you checked in within the hour before, on any device, and waits for a running Sitting to end. After two hours it lets it go.

- **On a Mac,** a system notification and a notice in Obsidian, while Obsidian is open. macOS has to allow notifications from Obsidian (System Settings › Notifications).
- **On an iPhone,** Obsidian can't send notifications, so a Shortcut does. Inside the open app there is a short notice.

For the iPhone, make a shortcut in Apple's Shortcuts app with the one action **Open URLs** and `obsidian://dragonglass?view=check-in`, and give it a **Time of Day** automation for each time. Have it ask before running (**Confirm Before Run** in iOS 27, **Run After Confirmation** before that): then a notification comes at that time, and tapping it opens the check-in.

**Earlier check-ins** all stay and count together with the new ones. The mood check-ins from Life Atlas's own dialog are in `Life Atlas/moods.json` (setting **Earlier moods file**), which is only read now, never written. The oldest keep the words they were saved with (happy, calm…), which have no strength.


## Location

An iPhone Shortcuts automation logs when you leave and arrive home, and the plugin turns that into time at home vs. outside, and outside in daylight.

1. In Shortcuts, add two personal automations, **Leave** and **Arrive** at your home address, both set to **Run Immediately**. Each one runs **Append to Text File** with:
   - **Folder:** iCloud Drive › Obsidian › your vault
   - **File path:** `Life Atlas/location.log`
   - **Text:** `Current Date` (Date Format **ISO 8601**, with time), a space, then `leave home` or `arrive home`
   - **Make New Line:** on
2. In the plugin settings under **Location**, enter your **Home coordinates** (e.g. `52.52, 13.405`). They're only used for sunrise and sunset, so a few kilometres off doesn't matter.

How the log is read:
- After leaving you're outside until the next arrival, and vice versa.
- Two departures or two arrivals in a row mean an event was missed (phone off, geofence glitch), so that stretch counts as unknown rather than guessed.
- A day only gets location values when the whole day is known.

What you get:
- **Timeline:** a **Place** track (bar: outside, thin line: home, empty: unknown), night shaded between sunset and sunrise, tiles with the day's outside, daylight-outside and first-daylight-outside values, and an **Outside** column in the table.
- **Daily notes:** `atlas_outside`, `atlas_daylight_outside`, `atlas_first_daylight_outside`.
- **Sleep report:** three extra rows analysed like tags, on days with a complete log: **outside 2h+**, **daylight outside 1h+** and **morning daylight outside** (before 10:00).

The log may put the time before or after the action (`leave home 2026-10-04T17:29:42+02:00` works too). Under the chart, a status line says how many events were read and points out lines it couldn't read.

Geofence events can come a few minutes late, and "outside" means away from home, which includes offices and trains. So "daylight outside" is time away from home while the sun is up, not measured light.

## Weather and light

With home coordinates set, each import also fetches hourly solar radiation and cloud cover for home from [Open-Meteo](https://open-meteo.com) (free, no account) and stores them in `Life Atlas/weather/YYYY-MM.json`. Only the coordinates, rounded to two decimals (about a kilometre), are sent. Recent days come from the forecast API, anything older than about 80 days from the archive. If the weather fetch fails, the Oura import still counts as done.

Light is estimated as about 110 lux per W/m² of radiation: an overcast noon (~150 W/m²) is about 16 klx, full summer sun (~850 W/m²) about 95 klx. Each minute outside counts with its hour's value, giving a daily dose in **kilolux-hours** (klx·h).

- **Timeline:** a **Sky** track with the estimated outdoor light per hour, an **Outdoor light** tile for the day, and the value and cloud cover in the readout.
- **Daily notes:** `atlas_outdoor_light`.
- **Sleep report:** **outdoor light above median**, which compares days above and below your own median dose.

It is an upper estimate. It assumes open sky, uses the weather at home even when you're elsewhere, and doesn't count indoor or window light.

## Google Calendar

The timeline can show your Google Calendar events. They come through the Google Apps Script bridge that Dragonglass deploys ([integrations/google-calendar](../integrations/google-calendar/README.md)). It runs as your own Google account, so Life Atlas never gets a Google token.

1. Update the bridge to the version with the read-only `list` operation: paste the current `Code.gs` into the Apps Script project, then **Deploy → Manage deployments → Edit → New version**. Saving alone doesn't update the `/exec` deployment.
2. Under **Google Calendar** in the settings, fill in the bridge's URL and shared secret, if they aren't there yet for the rest of Dragonglass, and turn on **Events in the timeline**. The timeline shows the calendars listed there, unless you give it others.
3. Use **Test** to check it: it reads today's events and reports how many there are, plus any calendar that couldn't be read.

How it works:
- **When it fetches:** each import fetches the import's days, at most 90 back, plus two weeks ahead. The events go into `Life Atlas/calendar/YYYY-MM.json`, so the timeline works offline and on other devices.
- **Updates:** an import replaces every stored event of a calendar it could read in that span. Events deleted or moved in Google go away, and a calendar that failed keeps its stored events.
- **What's left out:** recurring events are expanded. Events marked *free* and invitations you declined are skipped.
- **On a failure:** if the calendar fetch fails, the Oura import still counts as done, and the notice says why.

What you get:
- **Timeline:** a **Calendar** track under the tags with each event as a bar with its title, one color per calendar and overlapping events in separate lanes. All-day events go in the **All day** row. The readout shows the event, its time and its calendar, and the table gets a **Calendar** column.

The calendar is only fetched as part of the Oura import, so it needs an Oura connection. Keep the bridge URL and secret private: with both, anyone can read every calendar your Google account can see and change Dragonglass's events.

## Mac screen time

On a Mac, the plugin reads when the display was on from macOS's power log (`pmset -g log`), which needs no special permissions. It runs when Obsidian starts, on each sync and when the timeline opens, at most once an hour except at startup and on sync. Reading it takes a few seconds, so the sleep report uses the log as it is.

- macOS keeps only about a week, so the plugin copies the display events into `Life Atlas/screen-mac.log`. That log also records which periods it is complete for. A stretch the plugin never saw (Obsidian not running for more than a week) counts as unknown, not as "screen off".
- **Timeline:** a **Screen** track (bars while the display was on), tiles for the day (total, after 21:00, hour before bed), and a **Screen** column in the table.
- **Daily notes:** see the table above.
- **Sleep report:** **screen after 22:00 (Mac)** and **screen in the hour before bed (Mac)**, each meaning at least 15 minutes.

It only knows that the display was on, not which apps or whether you were there. A display that switches off by itself after the display-sleep timer counts as on until then; locking or closing the lid ends a session at once. Turn it off under **Mac screen time** in the settings; an existing log is still shown.

## Sleep report

**Dragonglass GTD: Create sleep report** writes `Life Atlas/Sleep report.md` and opens it.

For each tag type, every night metric is compared on nights after a tagged day vs. nights after untagged days. The report shows:
- both averages, with the number of nights on each side
- the difference, with a rough 95% interval
- the effect size (Cohen's d)
- the difference one night later

The overview always lists the sleep score and total sleep differences for each tag, next to its clearest difference. Differences whose interval leaves out zero are shown in bold. Tags with fewer days than the minimum (8 by default) get a warning.

Activity is compared the same way, as three extra rows from Oura's daily activity, on days the ring recorded it:
- **steps above median:** more steps than your median day.
- **active 30m+:** at least 30 minutes of medium or high activity.
- **evening activity:** at least 15 minutes of medium or high activity after 19:00.

Workouts and sessions add three more, on the same days, once there are any:
- **workout 20m+:** at least 20 minutes of workouts Oura calls moderate or hard.
- **evening workout:** such a workout that ended after 19:00.
- **meditation:** any meditation, breathing or relaxation session.

The day of the week is compared too, as seven rows (**Monday (weekday)** to **Sunday (weekday)**): the night after that day against all other nights. **Friday (weekday)** is the night from Friday to Saturday.

Settings:
- **Context tags** (e.g. `sick, travel`): days with these tags are left out of every other tag's comparison.
- **Compare only with tagged days**: days without any tag are dropped from the comparison, so days you forgot to tag don't count as "nothing happened". Works best with the check-in tag on uneventful days.

## Day report

**Dragonglass GTD: Create day report** writes `Life Atlas/Day report.md` from what Dragonglass keeps in the vault, set against the nights, and opens it. The list icon in the timeline's header does the same in a new tab.

- **What stands out:** the few findings with enough data behind them.
- **When things get done:** finished Actions, Sittings, reached goals, energy and mood by time of day and by weekday.
- **After a good or a poor night:** Actions done, focused time, energy, mood and stress on the day after a night in the poorer half of your nights against the better half, by sleep score and by time asleep. Compared as in the sleep report.
- **How you felt:** the feelings from your check-ins (see [Check-ins](#check-ins)).
- **Which Actions get done:** the share done within two weeks, by size, energy, context and mode, and the ten that have been open the longest.
- **What gets picked in "What to do next?"**, and what kept you away from the system.
- **Which views help:** visits, their length, and how many led to something. This needs Dragonglass's usage log.

Quick looks count for what was picked, not for how you felt, since they carry the last answers over. Rows with fewer days or Actions than the sleep report's minimum number of days are marked ⚠︎.

**Dragonglass GTD: Copy the day report's numbers** copies a version to hand to someone else: totals and averages, with no titles, contexts, modes, notes or single days. Nothing is sent anywhere.

The rules are in `elm/src/Atlas/DayReport.elm`; `Dragonglass.elm` beside it reads Dragonglass's files and has to follow their format.

## Development

The plugin is Elm with a thin TypeScript host:

- `elm/src/` holds the rules (dates, the import plan, merging month files) and, later, the views. They are tested with `elm-test` in `tests/`.
- `elm/src/Core.elm` is a headless Elm program. The host sends it `{ id, op, payload }` through a port and gets `{ id, ok }` or `{ id, error }` back. `src/elm/core.ts` wraps this as typed async calls.
- `src/` (TypeScript) does only what needs Obsidian, Node or the network: the part's start and stop, settings, vault files, Oura HTTP calls and OAuth.
- `elm/src/CaloriesView.elm` and `elm/src/Calories/` are the calorie log's view, ported from the Lamdera app. `Calories/Log.elm` replaces its backend.
- The plugin also runs on mobile. Node modules (`child_process` for the Mac screen time, `http` for the sign-in callback) are only loaded on desktop, inside the functions that use them; keep it that way.

The commands are the ones in the root: `npm run dev`, `npm run build`, `npm test` and `npm run deploy` (see the main README). `../src/life-atlas-part.ts` starts this part and keeps its settings.

The views use the look they share with Dragonglass: the bar, buttons, fields and corners come from the kit's `css/base.css` and `Kit.Ui`. What is Life Atlas's own is at the end of `../src/styles.css`, so change a shared control in the kit. There are no hover tooltips, and dates read 21.12.2026 (`Kit.Date`).

The compiled Elm is in `../.generated/elm-runtime.js`, together with Dragonglass's; `src/elm/compiled.ts` gives its ports their message types.

- `npm run test-vault`: builds `Test Vault/` (gitignored) with four weeks of made-up data and puts the plugin there. Open it in Obsidian with **Open folder as vault**. It has no Oura account and no network access. A few effects are planted (alcohol, late coffee, morning walks) so the report has something to find. It also gets three months of Actions, Sittings, check-ins and a usage log as Dragonglass writes them, for the day report. Re-running rebuilds the data and updates the plugin.
- `npm run test:elm`: only the Elm tests. They need Elm 0.19.2 on the `PATH`.
