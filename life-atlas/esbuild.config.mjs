import esbuild from "esbuild";
import builtins from "builtin-modules";
import { watch } from "node:fs";
import { buildElm } from "./scripts/build-elm.mjs";

const prod = process.argv[2] === "production";

buildElm({ optimize: prod });

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...builtins],
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  minify: prod,
  outfile: "main.js",
});

if (prod) {
  await ctx.rebuild();
  await ctx.dispose();
} else {
  // Recompile Elm on change; esbuild picks up the regenerated module.
  let timer;
  watch("elm/src", { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        buildElm({ optimize: false });
      } catch {
        // elm make already printed the error.
      }
    }, 100);
  });
  await ctx.watch();
}
