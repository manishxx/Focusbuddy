import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"],
    exclude: ["node_modules/**", "dist/**", "spikes/**", "prototypes/**"],
    testTimeout: 60_000,
    coverage: {
      provider: "v8",
      // src/shell/adapters/chrome.ts (thin chrome wrappers) and src/shell/sw.ts (wiring) are
      // covered by the e2e tests only.
      include: [
        "src/core/**/*.ts",
        "src/core/parser/**/*.ts",
        "src/shell/storage/**/*.ts",
        "src/shell/engine/**/*.ts",
        "src/shell/messaging/**/*.ts",
        "src/shell/observation/**/*.ts",
        "src/shell/adapters/chromeVersion.ts",
        // m12: the two adapters with real logic in them (a port wrapper and the
        // injection guards). The `chrome*` factories inside them are e2e-only.
        "src/shell/adapters/tabs.ts",
        "src/shell/adapters/inject.ts",
        "src/shell/boot.ts",
        // m13: the side panel. main.tsx and shared/mount.tsx are the mount wiring and
        // shared/product.ts is one constant; they are covered by the e2e smoke test only.
        "src/ui/shared/snapshot.ts",
        "src/ui/shared/client.ts",
        "src/ui/shared/minutes.ts",
        "src/ui/shared/text.ts",
        "src/ui/sidepanel/App.tsx",
        "src/ui/sidepanel/parts.tsx",
        "src/ui/sidepanel/Session.tsx",
        "src/ui/sidepanel/SetUp.tsx",
      ],
      exclude: ["src/core/**/*.json"],
      reporter: [["text", { skipFull: false }], "text-summary"],
      // Per file, so one well-tested module cannot hide an untested one.
      thresholds: { lines: 80, perFile: true },
    },
  },
});
