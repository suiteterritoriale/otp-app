import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "build", "android", "ios", "node_modules"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // The app never needs these; they are common injection vectors.
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "Raw HTML is not allowed.",
        },
        {
          selector: "MemberExpression[property.name='innerHTML']",
          message: "Raw HTML is not allowed.",
        },
      ],
      "no-console": "error",
    },
  },
  {
    files: ["scripts/**/*.mjs", "tools/**/*.mjs", "*.config.{ts,mjs}", "desktop/**/*.{ts,cts}"],
    languageOptions: { globals: globals.node },
  },
  {
    // The sandboxed preload is CommonJS: `import x = require()` is the only
    // import form TypeScript allows there.
    files: ["desktop/src/preload.cts"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
