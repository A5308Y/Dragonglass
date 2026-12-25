import { readFileSync } from "node:fs";

const artwork = (name) => "data:image/webp;base64," +
  readFileSync(new URL(`./examples/today/assets/${name}.webp`, import.meta.url)).toString("base64");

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
      "src/elm/Feeds.elm",
      "src/elm/Checklists.elm",
      "src/elm/Chat.elm",
      "src/elm/NextMove.elm",
      "src/elm/Statistics.elm",
      "src/elm/Today.elm",
      "life-atlas/elm/src/Core.elm",
      "life-atlas/elm/src/TagDialog.elm",
      "life-atlas/elm/src/MoodDialog.elm",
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
  },
  vaults: ".dragonglass-vaults.json",
};
