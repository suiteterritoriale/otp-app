import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "desktop/src/**/*.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["src/core/**"],
      exclude: ["src/core/**/*.test.ts"],
      // Every line and branch of the security core is exercised by a test.
      // Do not lower these: add tests, or rework unreachable code.
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
