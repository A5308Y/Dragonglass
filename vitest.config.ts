import { defineConfig, mergeConfig } from "vitest/config";
import { kitTestConfig } from "obsidian-elm-kit/testing/vitest";

// The kit aliases the types-only `obsidian` package to its runtime stub, which holds
// only what tests actually reach.
export default mergeConfig(kitTestConfig(), defineConfig({ test: { include: ["tests/**/*.test.ts", "life-atlas/test/**/*.test.ts"] } }));
