/** The build (obsidian-elm-kit): see the kit's README. */
export default {
  prefix: "atlas",
  name: "Life Atlas",
  entry: "src/main.ts",
  elm: {
    entries: ["elm/src/Core.elm", "elm/src/TagDialog.elm", "elm/src/MoodDialog.elm", "elm/src/TimelineView.elm", "elm/src/CaloriesView.elm"],
    // Packages come from ~/.elm, as before the kit.
    home: null,
  },
  styles: "src/styles.css",
  minify: true,
  // When this build was made, shown in the settings so two devices can be compared.
  define: { __ATLAS_BUILD__: "build-time" },
  // The same vaults as Dragonglass.
  vaults: "../.dragonglass-vaults.json",
};
