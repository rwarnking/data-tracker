import js from "@eslint/js";
import typescript from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import node from "eslint-plugin-n";
import globals from "globals";

export default defineConfig([
  {
    files: ["**/*.ts", "**/*.cts", "**/*.mts", "**/*.tsx"],
    extends: [js.configs.recommended, node.configs["flat/recommended-module"]],
    plugins: { "@typescript-eslint": typescript },
    languageOptions: {
      parser,
      globals: { ...globals.browser, ...globals.node },
    },
    settings: { n: { version: ">=20.19.0" } },
    rules: {
      ...typescript.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
      "no-undef": "off",
      // TypeScript's bundler resolution is checked by vue-tsc instead.
      "n/no-missing-import": "off",
    },
  },
  {
    files: ["src/**/*.ts", "tests/**/*.ts"],
    rules: {
      // Browser APIs are not Node.js built-ins in application and DOM test code.
      "n/no-unsupported-features/node-builtins": "off",
    },
  },
]);
