// Builds "Test Vault/" with four weeks of made-up data, for trying the plugin
// without a real Oura account: sleep, heart rate, activity, tags, a location
// log, weather and daily notes. The data goes through the plugin's own Elm core,
// so the files have exactly the format the plugin writes.
//
// A few effects are planted so the tag report has something to find: alcohol
// costs sleep score, HRV and sleep time; late coffee and late screen time
// lengthen latency; morning daylight outside helps.
//
// Rebuilds Life Atlas/, Daily/ and GTD/ on every run, and puts the built plugin in.
// Usage: npm run test-vault
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repository = resolve(root, "..");
const vault = join(root, "Test Vault");
const DAYS = 28;
const HOME = { latitude: 51.34, longitude: 12.37 }; // Leipzig

// Compiled by `obsidian-elm build`, which `npm run test-vault` runs first.
const { Elm } = await import(join(repository, ".generated/elm-runtime.js"));
const core = Elm.Core.init();
const pending = new Map();
let nextId = 1;
core.ports.responses.subscribe(({ id, ok, error }) => pending.get(id)(error ? Promise.reject(new Error(error)) : ok));
const call = (op, payload) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    core.ports.requests.send({ id, op, payload });
  });

// Seeded, so every run makes the same vault.
let seed = 42;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (lo, hi) => lo + random() * (hi - lo);
const chance = (p) => random() < p;

// Local wall-clock helpers.
const pad = (n) => String(n).padStart(2, "0");
const dayString = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (day, hours) => {
  const d = new Date(`${day}T00:00:00`);
  d.setMinutes(Math.round(hours * 60));
  return d;
};
const localIso = (d) => {
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${dayString(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
};
const utcIso = (d) => d.toISOString().replace(/\.\d{3}Z$/, "+00:00");
const addDays = (day, n) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return dayString(d);
};

const today = dayString(new Date());
const days = Array.from({ length: DAYS }, (_, i) => addDays(today, i - DAYS + 1));

// What happened on each day.
const life = Object.fromEntries(
  days.map((day) => {
    const weekend = [0, 6].includes(new Date(`${day}T12:00:00`).getDay());
    return [
      day,
      {
        weekend,
        alcohol: chance(weekend ? 0.55 : 0.15),
        lateCoffee: chance(0.25),
        tennis: chance(0.3),
        morningWalk: chance(weekend ? 0.6 : 0.35),
        lateScreen: chance(0.35),
        sunny: chance(0.45),
      },
    ];
  }),
);

// ---- Tags (the last day is left untagged, to show the "No tags" marker).
let tagsText = null;
let tags = [];
let tagNumber = 1;
const addTag = async (day, type, start, end, note = "") => {
  const result = await call("editTags", {
    disk: tagsText,
    local: tags,
    edit: { save: { id: null, type, day, start, end, note } },
    now: Date.now() + tagNumber,
    newId: `test${tagNumber++}`,
  });
  tagsText = result.text;
  tags = result.tags;
};
for (const day of days.slice(0, -1)) {
  const l = life[day];
  if (l.alcohol) await addTag(day, "alcohol", "19:30", "22:30", l.weekend ? "a few beers" : "one glass of wine");
  if (l.lateCoffee) await addTag(day, "coffee after 15:00", "16:00", null);
  if (l.tennis) await addTag(day, "tennis", "18:00", "19:00");
  if (!l.alcohol && !l.lateCoffee && !l.tennis) await addTag(day, "nothing notable", null, null);
}

// ---- Calories: three meals a day and a few snacks, logged when eaten; coffee at
// breakfast, a second one in the afternoon on late-coffee days, beer on alcohol days.
let calorieText = null;
let calorieLog = { entries: [], days: [] };
let calorieNumber = 1;
const logFood = async (day, hours, items) => {
  const result = await call("editCalories", {
    disk: calorieText,
    local: calorieLog,
    edit: {
      add: items.map(([food, grams]) => ({ day, food, grams, loggedOn: day, loggedAt: Math.round(hours * 60) })),
    },
    now: Date.now() + calorieNumber,
    newId: `meal${calorieNumber++}`,
  });
  calorieText = result.text;
  calorieLog = result.log;
};
const setDayValue = async (day, field, value) => {
  const result = await call("editCalories", {
    disk: calorieText,
    local: calorieLog,
    edit: { set: { day, field, value } },
    now: Date.now() + calorieNumber++,
    newId: "unused",
  });
  calorieText = result.text;
  calorieLog = result.log;
};
for (const day of days) {
  const l = life[day];
  await logFood(day, between(7, 8.5), [
    ["Cornflakes", Math.round(between(50, 70))],
    ["Milch 3.8% Fett", Math.round(between(200, 300))],
    ["Kaffee", 150],
  ]);
  if (day === today) continue;
  await logFood(day, between(12, 13.5), [["Dal", Math.round(between(300, 450))]]);
  if (chance(0.5)) await logFood(day, between(15, 16.5), [["Apfel", Math.round(between(120, 180))]]);
  if (l.lateCoffee) await logFood(day, 16, [["Milch 3.8% Fett", 160], ["Kaffee", 150]]);
  await logFood(day, between(18.5, 20.5), [
    ["Graubrot", Math.round(between(80, 130))],
    ["Butter", Math.round(between(10, 20))],
    ["Butterkäse", Math.round(between(30, 60))],
  ]);
  if (l.alcohol) await logFood(day, between(20.5, 22), [["Bier", Math.round(between(500, 1000))]]);
  if (chance(0.6)) await setDayValue(day, "weight", Math.round(between(71000, 72500)));
}
await setDayValue(days.at(-2), "comment", "Dinner out with friends");

// ---- Location: a weekday commute, weekend outings, morning walks.
const events = [{ time: at(addDays(days[0], -1), 21), kind: "arrive" }];
const outside = (day, from, to) => {
  events.push({ time: at(day, from), kind: "leave" }, { time: at(day, to), kind: "arrive" });
};
for (const day of days.slice(0, -1)) {
  const l = life[day];
  if (l.morningWalk) outside(day, between(7, 8), between(8.5, 9.5));
  // The commute starts after 10:00, so only morning walks count as morning daylight.
  if (!l.weekend) outside(day, between(10.2, 10.6), between(17, 18));
  else if (chance(0.7)) outside(day, between(11, 13), between(14, 17));
  if (l.tennis) outside(day, 17.75, 19.5);
}
events.sort((a, b) => a.time - b.time);
const locationLog = events.map((e) => `${e.kind} home ${localIso(e.time)}`).join("\n") + "\n";

// ---- Mac screen: pmset-style display events, so they go through the plugin's own parser.
const pmsetTime = (d) => {
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${dayString(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${sign}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
};
const pmsetLines = [`${pmsetTime(at(days[0], 0))} Assertions          \tlog starts`];
const screenOn = (day, from, to) => {
  pmsetLines.push(`${pmsetTime(at(day, from))} Notification        \tDisplay is turned on`);
  pmsetLines.push(`${pmsetTime(at(day, to))} Notification        \tDisplay is turned off`);
};
for (const day of days.slice(0, -1)) {
  const l = life[day];
  if (!l.weekend) {
    screenOn(day, between(9, 9.5), between(12, 12.8));
    screenOn(day, between(13.3, 14), between(17, 17.6));
  } else if (chance(0.5)) screenOn(day, between(10, 14), between(15, 16));
  if (l.lateScreen) screenOn(day, between(21, 21.8), between(23, 23.9));
  else if (chance(0.5)) screenOn(day, between(19.5, 20), between(20.3, 21));
}

// ---- Weather: hourly radiation, sunny or overcast days.
const weatherHours = { time: [], shortwave_radiation: [], cloud_cover: [] };
for (const day of [addDays(days[0], -1), ...days]) {
  const sunny = life[day]?.sunny ?? false;
  for (let h = 0; h < 24; h++) {
    const end = new Date(Date.parse(`${day}T00:00:00Z`) + (h + 1) * 3600000);
    const solarHour = end.getUTCHours() + 0.8; // ~local solar time in Leipzig
    const height = Math.sin(((solarHour - 6.5) / 12) * Math.PI);
    weatherHours.time.push(end.toISOString().slice(0, 16));
    weatherHours.shortwave_radiation.push(height > 0 ? Math.round((sunny ? 520 : 140) * height * between(0.85, 1.1)) : 0);
    weatherHours.cloud_cover.push(sunny ? Math.round(between(5, 30)) : Math.round(between(85, 100)));
  }
}

// ---- Oura: nights, activity, heart rate.
const records = { sleep: [], daily_sleep: [], daily_readiness: [], daily_activity: [], workout: [], session: [], heartrate: [] };
for (const day of days) {
  const before = life[addDays(day, -1)] ?? { alcohol: false, lateCoffee: false, tennis: false, morningWalk: false };
  // The night ending on `day`, after the activities of the day before.
  const latency = Math.round(between(5, 15) + (before.lateCoffee ? 18 : 0) + (before.lateScreen ? 12 : 0));
  const total = Math.round(between(400, 460) - (before.alcohol ? 35 : 0) - (before.lateCoffee ? 15 : 0) + (before.morningWalk ? 10 : 0));
  const score = Math.round(
    between(74, 84) - (before.alcohol ? 9 : 0) - (before.lateScreen ? 3 : 0) + (before.morningWalk ? 4 : 0) + (before.tennis ? 2 : 0),
  );
  const hrv = Math.round(between(38, 50) - (before.alcohol ? 9 : 0));
  const lowest = Math.round(between(50, 55) + (before.alcohol ? 4 : 0));
  const bedtime = at(addDays(day, -1), between(22.5, 23.6));
  const slots = Math.round((total + latency + 20) / 5);
  const phases = Array.from({ length: slots }, (_, i) => {
    if (i < latency / 5) return "4";
    const cycle = (i * 5) % 90;
    if (chance(0.04)) return "4";
    return cycle < 20 && i < slots * 0.5 ? "1" : cycle > 70 ? "3" : "2";
  }).join("");
  const count = (c) => [...phases].filter((x) => x === c).length * 300;
  const bedtimeEnd = new Date(bedtime.getTime() + slots * 300000);
  records.sleep.push({
    id: `sleep-${day}`,
    day,
    type: "long_sleep",
    bedtime_start: localIso(bedtime),
    bedtime_end: localIso(bedtimeEnd),
    sleep_phase_5_min: phases,
    total_sleep_duration: total * 60,
    deep_sleep_duration: count("1"),
    rem_sleep_duration: count("3"),
    light_sleep_duration: count("2"),
    awake_time: count("4"),
    latency: latency * 60,
    efficiency: Math.round((total / (slots * 5)) * 100),
    average_hrv: hrv,
    lowest_heart_rate: lowest,
    average_heart_rate: lowest + 4,
  });
  records.daily_sleep.push({ id: `ds-${day}`, day, score });
  records.daily_readiness.push({ id: `dr-${day}`, day, score: Math.round(score - 6 + between(-4, 4)) });

  // The day itself: activity from 4:00, heart rate every 5 minutes.
  if (day === today) continue;
  const l = life[day];
  const met = [];
  const classes = [];
  for (let m = 0; m < 1440; m++) {
    const h = 4 + m / 60;
    let value;
    if (h < 7.2 || h >= 23.2) value = 0.9;
    else if (l.tennis && h >= 18 && h < 19) value = between(6, 8.5);
    else if (l.morningWalk && h >= 7.5 && h < 8.6) value = between(2.5, 3.5);
    else value = chance(0.12) ? between(2, 3) : between(1.1, 1.6);
    met.push(Math.round(value * 10) / 10);
    if (m % 5 === 0) classes.push(value >= 6 ? "5" : value >= 3 ? "4" : value >= 2 ? "3" : value < 1 ? "1" : "2");
  }
  const activeSeconds = classes.filter((c) => c === "4" || c === "5").length * 300;
  records.daily_activity.push({
    id: `da-${day}`,
    day,
    timestamp: localIso(at(day, 4)),
    score: Math.round(between(70, 92)),
    steps: Math.round(between(4000, 9000) + (l.morningWalk ? 3000 : 0) + (l.tennis ? 4000 : 0)),
    active_calories: Math.round(between(250, 500) + (l.morningWalk ? 150 : 0) + (l.tennis ? 400 : 0)),
    medium_activity_time: Math.round(activeSeconds * 0.7),
    high_activity_time: Math.round(activeSeconds * 0.3),
    class_5_min: classes.join(""),
    met: { interval: 60, items: met, timestamp: localIso(at(day, 4)) },
  });
  const workout = (activity, intensity, from, to, calories, distance) => records.workout.push({
    id: `wo-${day}-${activity}`, day, activity, intensity, calories, distance, label: null, source: "confirmed",
    start_datetime: localIso(at(day, from)), end_datetime: localIso(at(day, to)),
  });
  if (l.tennis) workout("tennis", "hard", 18, 19, 430, null);
  if (l.morningWalk) workout("walking", "easy", 7.5, 8.6, 180, 5200);
  if (chance(0.4)) {
    records.session.push({
      id: `se-${day}`, day, type: chance(0.7) ? "meditation" : "breathing", mood: chance(0.6) ? "good" : "same",
      start_datetime: localIso(at(day, 21)), end_datetime: localIso(at(day, 21.25)),
    });
  }
  const gapStart = between(11, 16); // the ring off for a while, e.g. while charging
  for (let m = 7 * 60; m < 23 * 60; m += 5) {
    const h = m / 60;
    if (h >= gapStart && h < gapStart + 0.7) continue;
    const exercise = (l.tennis && h >= 18 && h < 19) || (l.morningWalk && h >= 7.5 && h < 8.6);
    records.heartrate.push({ timestamp: utcIso(at(day, h)), bpm: Math.round(between(64, 82) + (exercise ? between(30, 55) : 0)), source: "awake" });
  }
}
// Sleeping heart rate, from the sleep records.
for (const s of records.sleep) {
  for (let t = Date.parse(s.bedtime_start); t < Date.parse(s.bedtime_end); t += 300000) {
    records.heartrate.push({ timestamp: utcIso(new Date(t)), bpm: Math.round(s.lowest_heart_rate + between(0, 8)), source: "sleep" });
  }
}

// ---- Write the vault.
const guard = (path) => {
  if (!resolve(path).startsWith(vault + "/")) throw new Error(`Refusing to touch ${path}`);
  return path;
};
const write = (path, text) => {
  mkdirSync(dirname(guard(join(vault, path))), { recursive: true });
  writeFileSync(join(vault, path), text);
};
rmSync(guard(join(vault, "Oura")), { recursive: true, force: true });
rmSync(guard(join(vault, "Daily")), { recursive: true, force: true });

const window = { start: addDays(days[0], -1), end: today };
const windows = Object.fromEntries(Object.keys(records).map((name) => [name, window]));
const months = [...new Set([window.start, ...days].map((d) => d.slice(0, 7)))];
for (const month of months) {
  const data = await call("applyMonth", { month, existing: null, windows, fetched: records });
  write(`Life Atlas/data/${month}.json`, data.text);
}
const weatherMonths = [...new Set(weatherHours.time.map((t) => t.slice(0, 7)))];
for (const month of weatherMonths) {
  const weather = await call("applyWeather", { month, existing: null, responses: [{ hourly: weatherHours }] });
  write(`Life Atlas/weather/${month}.json`, weather.text);
}
// ---- Calendar: a reply as the Apps Script bridge gives it, two calendars.
const calendarEvents = { work: [], primary: [] };
for (const day of [...days, ...Array.from({ length: 14 }, (_, i) => addDays(today, i + 1))]) {
  const weekend = [0, 6].includes(new Date(`${day}T12:00:00`).getDay());
  const event = (calendar, title, from, to) =>
    calendarEvents[calendar].push({ id: `${calendar}-${day}-${Math.round(from * 60)}`, summary: title, start: localIso(at(day, from)), end: localIso(at(day, to)), allDay: false });
  if (!weekend) {
    event("work", "Stand-up", 9.5, 9.75);
    if (chance(0.5)) event("work", "Planning", between(10, 11), between(11.5, 12));
    if (chance(0.4)) event("work", "1:1", 14, 14.5);
    if (chance(0.3)) event("work", "Review", 14.25, 15);
  }
  if (life[day]?.tennis) event("primary", "Tennis", 18, 19);
  if (chance(0.15)) event("primary", "Dinner with friends", 19.5, 22);
  if (chance(0.08)) calendarEvents.primary.push({ id: `trip-${day}`, summary: "Trip", start: day, end: addDays(day, 2), allDay: true });
}
const calendarPlan = await call("calendarPlan", {
  zone: [{ start: Date.parse(`${days[0]}T00:00:00Z`) - 120 * 86_400_000, offset: -new Date().getTimezoneOffset() }],
  today,
  window,
});
const calendarResult = await call("applyCalendar", {
  zone: [{ start: Date.parse(`${days[0]}T00:00:00Z`) - 120 * 86_400_000, offset: -new Date().getTimezoneOffset() }],
  range: calendarPlan.range,
  existing: Object.fromEntries(calendarPlan.months.map((m) => [m, null])),
  response: {
    ok: true,
    calendars: [
      { calendarId: "work", calendar: "Work", events: calendarEvents.work },
      { calendarId: "primary", calendar: "Personal", events: calendarEvents.primary },
    ],
  },
});
rmSync(guard(join(vault, "Life Atlas/calendar")), { recursive: true, force: true });
for (const file of calendarResult.files) if (file.changed) write(`Life Atlas/calendar/${file.month}.json`, file.text);

write("Life Atlas/tags.json", tagsText);
write("Life Atlas/calories.json", calorieText);
const catalog = await call("calorieCatalogSeed", null);
write("Life Atlas/Foods.md", catalog.foods);
write("Life Atlas/Presets.md", catalog.presets);
write("Life Atlas/location.log", locationLog);
const screenLog = await call("mergeScreenLog", {
  existing: null,
  pmset: pmsetLines.join("\n"),
  zone: [{ start: Date.parse(`${days[0]}T00:00:00Z`) - 86_400_000, offset: -new Date().getTimezoneOffset() }],
  now: Date.now(),
});
write("Life Atlas/screen-mac.log", screenLog.text);

// ---- Dragonglass: Actions, Sittings, check-ins and a usage log in its own formats, for the day
// report. Planted: mornings get more done and reach more goals, poor nights cost both, estimated
// and short Actions get done sooner, and "What to do next?" leads to something most often.
const poorNight = (day) => (records.daily_sleep.find((s) => s.day === day)?.score ?? 78) < 78;
const pick = (list) => list[Math.floor(random() * list.length)];
const verbs = ["Call", "Write", "Fix", "Order", "Plan", "Read", "Sort", "Ask about"];
const things = ["the bike", "the tax letter", "new glasses", "the garden fence", "the slides", "a dentist", "the attic", "the trip"];
const GTD_DAYS = 90;
const gtdDays = Array.from({ length: GTD_DAYS }, (_, i) => addDays(today, i - GTD_DAYS + 1));
let gtdNumber = 1;
const gtdId = () => `01TEST${String(gtdNumber++).padStart(20, "0")}`;
const actionNotes = [];
const openActions = [];
for (const day of gtdDays) {
  for (let i = 0; i < Math.round(between(1, 5)); i++) {
    const estimate = pick([null, null, 15, 30, 60, 120]);
    const note = {
      id: gtdId(),
      title: `${pick(verbs)} ${pick(things)} ${gtdNumber}`,
      status: "next",
      created: day,
      completed: null,
      context: pick(["Laptop", "Laptop", "Phone", "Errands", "Home"]),
      mode: chance(0.5) ? pick(["focused", "light"]) : null,
      energy: pick([null, null, "low", "high"]),
      estimate,
    };
    actionNotes.push(note);
    // Some are never got round to, mostly the big and the unclear ones.
    if (chance(estimate === null ? 0.55 : estimate > 60 ? 0.4 : 0.85)) openActions.push(note);
  }
  if (day === today) continue;
  const count = Math.max(0, Math.round(between(1, 5) - (poorNight(day) ? 1.5 : 0)));
  for (let i = 0; i < count && openActions.length; i++) {
    const note = openActions.splice(Math.floor(random() * Math.min(6, openActions.length)), 1)[0];
    note.status = chance(0.08) ? "cancelled" : "done";
    note.completed = at(day, chance(0.55) ? between(9, 12) : between(12, 22)).toISOString();
  }
}
rmSync(guard(join(vault, "GTD")), { recursive: true, force: true });
const property = ([key, value]) => `${key}: ${value === null ? "" : JSON.stringify(value)}`;
for (const { estimate, ...note } of actionNotes) {
  const properties = { type: "gtd-action", ...note, estimate_minutes: estimate };
  write(`GTD/Actions/${note.title}.md`, `---\n${Object.entries(properties).map(property).join("\n")}\n---\n# ${note.title}\n`);
}

const sessions = [];
const checkIns = [];
const usageLines = {};
const usage = (time, entry) => {
  const stamp = `${dayString(time)} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
  (usageLines[stamp.slice(0, 7)] ??= []).push(JSON.stringify({ at: stamp, ...entry }));
};
const visit = (time, view, seconds, led) => {
  const change = { kind: "change", entity: "action", id: pick(actionNotes).id, change: "status", from: "next", to: "done", view };
  if (led) usage(new Date(time.getTime() + (seconds * 1000) / 2), change);
  usage(time, { kind: "visit", view, seconds });
};
for (const day of gtdDays.slice(0, -1)) {
  for (const hour of chance(0.7) ? [between(9, 11.5), between(13, 20)] : [between(9, 20)]) {
    const start = at(day, hour);
    const minutes = Math.round(between(15, 45) - (poorNight(day) ? 8 : 0));
    sessions.unshift({
      id: gtdId(),
      projectId: "",
      projectTitle: "Actions in focus",
      projectPath: "",
      inFocus: true,
      intention: "",
      focusActionIds: [],
      completedActionIds: [],
      plannedMinutes: 45,
      startedAt: start.toISOString(),
      endedAt: new Date(start.getTime() + minutes * 60000).toISOString(),
      focusedSeconds: minutes * 60,
      status: "completed",
      outcome: chance(hour < 12 ? 0.75 : 0.45) ? "achieved" : pick(["partly", "missed"]),
      reflection: "",
      external: {},
    });
  }
  if (chance(0.7)) {
    const time = at(day, between(8.5, 20));
    const low = poorNight(day) ? 1 : 0;
    const scale = (value) => Math.min(5, Math.max(1, Math.round(value)));
    const choice = (bucket) => ({ bucket, ref: "", title: "", at: new Date(time.getTime() + 40000).toISOString() });
    const chosen = chance(0.7) ? choice(pick(["actions", "actions", "actions", "body", "sitting", "Games"])) : null;
    checkIns.unshift({
      id: gtdId(),
      at: time.toISOString(),
      energy: scale(between(2.5, 4.8) - low),
      tiredness: scale(between(1.5, 3.5) + low),
      mood: scale(between(2.5, 4.8) - low * 0.6),
      stress: scale(between(1.5, 3.8)),
      available: "1h",
      hungry: false,
      thirsty: false,
      restless: false,
      mode: "",
      note: "",
      away: chance(0.25) ? [pick(["options", "options", "energy", "unclear", "leisure"])] : [],
      health: {},
      ...(chance(0.3) ? { quick: true } : {}),
      rankedBy: "rules",
      chosen,
      dismissed: chance(0.4) ? [{ bucket: pick(["actions", "body", "reading"]), ref: "", title: "" }] : [],
      finished: chosen?.bucket === "actions" && chance(0.5) ? [chosen] : [],
      updatedAt: time.toISOString(),
      deleted: false,
    });
    visit(time, "next-move", Math.round(between(20, 120)), false);
  }
  for (const [view, share, led] of [["action-board", 0.9, 0.45], ["inbox", 0.6, 0.8], ["projects", 0.5, 0.2], ["project-review", 0.1, 0.9], ["feeds", 0.5, 0.1]]) {
    if (chance(share)) visit(at(day, between(8, 21)), view, Math.round(between(20, 600)), chance(led));
  }
}
// Mood check-ins made in Life Atlas itself, in the evening, lower after a poor night. The earliest have the words from
// before the star.
const wordsFor = (mood) => ({ feelings: chance(0.8) ? [pick(mood > 3 ? ["happy", "calm", "motivated"] : ["tired", "stressed", "sad"])] : [] });
const starFor = (mood) => {
  if (chance(0.1)) return { feelings: ["gleichgültigkeit"] };
  const likely = mood > 3 ? ["freude", "zuneigung"] : ["trauer", "angst", "ärger", "niedergeschlagenheit"];
  const feelings = [...new Set([pick(likely), ...(chance(0.5) ? [pick([...likely, "scham", "abneigung"])] : [])])];
  return { feelings, strengths: Object.fromEntries(feelings.map((name) => [name, Math.round(between(2, 9))])) };
};
const moods = days.filter(() => chance(0.6)).map((day) => {
  const time = at(day, between(17, 22)).getTime();
  const mood = Math.min(5, Math.max(1, Math.round(between(2.5, 5) - (poorNight(day) ? 1 : 0))));
  return { id: `mood-${day}`, at: time, mood, ...(day < days[Math.floor(days.length / 3)] ? wordsFor(mood) : starFor(mood)), note: chance(0.3) ? pick(["Long walk", "Good talk with a friend", "Headache"]) : "", updatedAt: time, deleted: false };
}).filter((mood) => mood.at <= Date.now());
write("Life Atlas/moods.json", JSON.stringify({ schema: 1, moods }, null, 2));
write("GTD/sittings.json", JSON.stringify({ version: 1, active: null, sessions }, null, 2));
write("GTD/check-ins.json", JSON.stringify({ schema: 1, entries: checkIns }, null, 2));
for (const [month, lines] of Object.entries(usageLines)) write(`GTD/Usage/${month} desktop-test.jsonl`, `${lines.join("\n")}\n`);

for (const day of days) write(`Daily/${day}.md`, `# ${day}\n`);

write(".obsidian/community-plugins.json", JSON.stringify(["dragonglass-gtd"], null, 2));
const plugin = ".obsidian/plugins/dragonglass-gtd";
write(
  `${plugin}/life-atlas.json`,
  JSON.stringify(
    {
      enabled: true,
      homeLatitude: HOME.latitude,
      homeLongitude: HOME.longitude,
      lastSyncDay: today,
      // No network from the test vault: no Oura account, no daily sync.
      autoSync: false,
      tagReminder: false,
      // Shows the made-up screen log without mixing in this Mac's real one.
      trackScreen: false,
      // Shows the made-up calendar files; with no bridge URL, nothing is fetched.
      calendarEnabled: true,
      calendarIds: ["work", "primary"],
    },
    null,
    2,
  ),
);
write(`${plugin}/data.json`, JSON.stringify({ nextMove: { dailyNoteFolder: "Daily" } }, null, 2));
for (const file of ["main.js", "manifest.json", "styles.css"]) copyFileSync(join(repository, file), join(vault, plugin, file));

console.log(`Built ${vault}: ${days.length} days from ${days[0]} to ${today}, ${tags.filter((t) => !t.deleted).length} tags, ${calorieLog.entries.length} food entries, ${events.length} location events.`);
process.exit(0);
