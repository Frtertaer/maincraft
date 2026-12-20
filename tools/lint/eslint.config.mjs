// Статический анализ JS (R1.g, замечание критика раунда 1 «нет статического анализа JS в CI»).
// Правила — recommended ESLint (необъявленные имена, недостижимый код, дубли ключей, пустые блоки и т. п.) плюс
// неиспользуемые имена и строгое сравнение (== только с null). Запуск: cd tools/lint && npm ci && npm run lint.
// Базовый путь шаблонов — каталог запуска (корень репозитория, см. scripts в package.json).
import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: ["**/node_modules/**", "**/vendor/**", "**/build/**", "**/dist/**", "**/*.min.js", "**/.cache/**"],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      // модули работают и в Node, и в браузере (оверлей), и в Web Worker (песочница приложения)
      globals: { ...globals.node, ...globals.browser, ...globals.worker },
    },
    rules: {
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none", ignoreRestSiblings: true }],
      eqeqeq: ["error", "smart"],
    },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
  },
];
