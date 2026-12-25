import { defineConfig, mergeConfig } from "vitest/config";
import { kitTestConfig } from "obsidian-elm-kit/testing/vitest";

// The kit aliases the types-only `obsidian` package to its runtime stub.
export default mergeConfig(kitTestConfig(), defineConfig({ test: { include: ["test/**/*.test.ts"] } }));
