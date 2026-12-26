import { readFileSync } from "node:fs";

const artwork = (name) => "data:image/webp;base64," +
  readFileSync(new URL(`./examples/today/assets/${name}.webp`, import.meta.url)).toString("base64");
const track = (name) => readFileSync(new URL(`./src/audio/${name}.mp3`, import.meta.url)).toString("base64");

/** The build (obsidian-elm-kit): see the kit's README. */
export default {
  prefix: "dg",
  name: "Dragonglass",
  entry: "src/main.ts",
  elm: {
    entries: [
      "src/elm/ActionBoard.elm",
      "src/elm/Inbox.elm",
      "src/elm/Projects.elm",
      "src/elm/ProjectReview.elm",
      "src/elm/SomedayReview.elm",
      "src/elm/Sitting.elm",
      "src/elm/Brainstorm.elm",
      "src/elm/Modals.elm",
      "src/elm/CheckInDialog.elm",
      "src/elm/Feeds.elm",
      "src/elm/Checklists.elm",
      "src/elm/Chat.elm",
      "src/elm/NextMove.elm",
      "src/elm/Statistics.elm",
      "src/elm/Today.elm",
      "life-atlas/elm/src/Core.elm",
      "life-atlas/elm/src/TagDialog.elm",
      "life-atlas/elm/src/TimelineView.elm",
      "life-atlas/elm/src/CaloriesView.elm",
    ],
  },
  styles: "src/styles.css",
  // When this build was made, shown in the settings so two devices can be compared.
  define: {
    __DRAGONGLASS_BUILD__: "build-time",
    __DRAGONGLASS_HORIZON__: artwork("horizon"),
    __DRAGONGLASS_SUNRISE__: artwork("horizon-sunrise"),
    __DRAGONGLASS_SHELTER__: artwork("shelter"),
    __DRAGONGLASS_SHELTER_CLEAR__: artwork("shelter-clear"),
    __DRAGONGLASS_SHELTER_AUDIO__: {
      score: track("shelter/lamplight"), projects: track("shelter/timber"),
      lake: track("shelter/rain"), pulse: track("pulse"), resolution: track("shelter/hearth"),
      effects: { open: track("shelter/open"), select: track("shelter/select"), confirm: track("shelter/confirm") },
    },
    __DRAGONGLASS_MUSIC__: {
      score: track("horizon"), projects: track("under-the-ice"),
      lake: track("lake"), pulse: track("pulse"), resolution: track("resolution"),
    },
  },
  vaults: ".dragonglass-vaults.json",
};
