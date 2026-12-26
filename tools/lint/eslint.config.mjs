/**
 * Статический анализ JS: modules, scripts, server-pack/scripts. Запуск из корня репозитория:
 *   (cd tools/lint && npm ci) && tools/lint/node_modules/.bin/eslint --config tools/lint/eslint.config.mjs
 * Правила — рекомендованный набор ESLint (no-undef, no-unused-vars и др.), строгое сравнение и запрет затенения.
 */
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import js from "@eslint/js";
import globals from "globals";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export default [
  {
    basePath: ROOT,
    ignores: ["**/node_modules/**", "agent/**", "app/**", "rust/**", "logs/**", "server-pack/.cache/**", "server-pack/paper-plugin/build/**", "tools/lint/node_modules/**"],
  },
  {
    basePath: ROOT,
    files: ["modules/**/*.{js,mjs}", "scripts/**/*.{js,mjs}", "server-pack/scripts/**/*.{js,mjs}", "tools/lint/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      // модули изоморфны (Node, браузер, Worker); скрипты передают функции в page.evaluate — там window и document
      globals: { ...globals.node, ...globals.browser, ...globals.worker },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      ...js.configs.recommended.rules,
      eqeqeq: ["error", "always", { null: "ignore" }],
      // «_» — общепринятый ненужный аргумент; во вложенных колбэках он «затеняет» внешний без смысла
      "no-shadow": ["error", { builtinGlobals: false, hoist: "functions", allow: ["_"] }],
      "no-unused-vars": ["error", { args: "after-used", argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
    },
  },
];
