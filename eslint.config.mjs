import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Disposable intermediates, e.g. tools/ui-shots.ts keeps a Chrome profile (with extension code) here.
    ".tmp/**",
    // Finished outputs kept on one PC only (not in git): films' own scripts, copies of audited code.
    "deliverables/**",
    // The iPhone app's shell: its own package, a bundled offline page and the generated Xcode project.
    "mobile/**",
  ]),
]);

export default eslintConfig;
