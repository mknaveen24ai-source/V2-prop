import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import apiLayeringAllowList from "./tests/boundaries/api-layering-allowlist.json" with { type: "json" };

const frontendFiles = [
  "apps/web/src/**/*.ts",
  "apps/web/src/**/*.tsx",
  "apps/admin/src/**/*.ts",
  "apps/admin/src/**/*.tsx",
  "apps/support/src/**/*.ts",
  "apps/support/src/**/*.tsx",
];

const privateWorkspaceSourcePatterns = [
  "@propfirm/*/src",
  "@propfirm/*/src/**",
  "**/apps/*/src",
  "**/apps/*/src/**",
  "**/packages/*/src",
  "**/packages/*/src/**",
];

const frontendServerPatterns = [
  ...privateWorkspaceSourcePatterns,
  "@propfirm/api/*",
  "@propfirm/engine/*",
  "@propfirm/worker/*",
  "@propfirm/config/server/*",
  "**/api/src/**",
  "**/engine/src/**",
  "**/worker/src/**",
];

const applicationPackageNames = [
  "@propfirm/web",
  "@propfirm/admin",
  "@propfirm/support",
  "@propfirm/api",
  "@propfirm/engine",
  "@propfirm/worker",
];

// ARCH-1: layering inside apps/api/src/modules/<module>/<layer>. The scan in
// tests/boundaries/api-layering-scan.ts is the reference; its allow-list is today's violations and
// may only shrink. Each allow-listed file gets its own block that exempts exactly the listed import
// specifiers (a negative look-ahead in the pattern), so this config is generated from the JSON.
// Test files are not linted by these rules, as in the scan. The scan is the wider gate: it also sees
// dynamic import(), import() types, unusual relative paths and files deeper than two folders.
const apiModules = "apps/api/src/modules";
const apiTestFiles = [`${apiModules}/**/*.test.ts`];
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exempt = (specifiers) =>
  specifiers.length === 0 ? "" : `(?!(?:${specifiers.map(escapeRegex).join("|")})$)`;
const up = (count) => `(?:\\.\\./){${count}}`;
const apiLayeringPatterns = ({ crossDepth, innerDepth, allowed = [] }) => [
  {
    group: privateWorkspaceSourcePatterns,
    message: "Import from a workspace package's public exports, not private source.",
  },
  {
    regex: `^${exempt(allowed)}${up(crossDepth)}[^./][^/]*/infrastructure(/|$)`,
    message: "Do not import another module's infrastructure; use that module's public index.",
  },
  ...(innerDepth === undefined
    ? []
    : [
        {
          regex: `^${exempt(allowed)}${up(innerDepth)}infrastructure(/|$)`,
          message: "A domain or application file must not import its module's infrastructure.",
        },
        {
          regex: `^${exempt(allowed)}@propfirm/database(/|$)`,
          message: "A domain or application file must not import the database package directly.",
        },
      ]),
];
const apiLayeringRule = (options) => ["error", { patterns: apiLayeringPatterns(options) }];
const apiDepthOf = (file) => file.slice(apiModules.length + 1).split("/").length - 2;
const apiLayeringConfigs = () => {
  const blocks = [];
  // depth = folders between the module folder and the file.
  for (const depth of [0, 1, 2]) {
    const middle = "*/".repeat(depth);
    blocks.push({
      files: [`${apiModules}/*/${middle}*.ts`],
      ignores: apiTestFiles,
      rules: { "no-restricted-imports": apiLayeringRule({ crossDepth: depth + 1 }) },
    });
    if (depth >= 1) {
      blocks.push({
        files: ["domain", "application"].map(
          (layer) => `${apiModules}/*/${layer}/${"*/".repeat(depth - 1)}*.ts`,
        ),
        ignores: apiTestFiles,
        rules: {
          "no-restricted-imports": apiLayeringRule({ crossDepth: depth + 1, innerDepth: depth }),
        },
      });
    }
  }
  const allowedByFile = new Map();
  for (const entry of [...apiLayeringAllowList.innerLayer, ...apiLayeringAllowList.crossModule]) {
    allowedByFile.set(entry.file, [...(allowedByFile.get(entry.file) ?? []), entry.import]);
  }
  for (const [file, allowed] of allowedByFile) {
    const depth = apiDepthOf(file);
    const layer = file.split("/")[5];
    const inner = layer === "domain" || layer === "application";
    blocks.push({
      files: [file],
      rules: {
        "no-restricted-imports": apiLayeringRule({
          crossDepth: depth + 1,
          innerDepth: inner ? depth : undefined,
          allowed,
        }),
      },
    });
  }
  return blocks;
};

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/.turbo/**", "**/coverage/**", "docs/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: privateWorkspaceSourcePatterns,
              message: "Import from a workspace package's public exports, not private source.",
            },
          ],
        },
      ],
    },
  },
  {
    files: frontendFiles,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@propfirm/config/server",
              message: "Frontend applications may only use public configuration exports.",
            },
            {
              name: "@propfirm/api",
              message: "Frontend applications must use the API boundary, not API source.",
            },
            {
              name: "@propfirm/engine",
              message: "Frontend applications must not import Engine source.",
            },
            {
              name: "@propfirm/worker",
              message: "Frontend applications must not import Worker source.",
            },
            {
              name: "@propfirm/database",
              message:
                "Frontend applications must use the API boundary, not database infrastructure.",
            },
            {
              name: "@propfirm/providers",
              message: "Frontend applications must not import server provider implementations.",
            },
          ],
          patterns: [
            {
              group: [...frontendServerPatterns, "@propfirm/database/*", "@propfirm/providers/*"],
              message:
                "Frontend applications must use public, browser-safe package and API boundaries.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/*/src/**/*.ts", "packages/*/src/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: applicationPackageNames.map((name) => ({
            name,
            message: "Packages must not depend on application code.",
          })),
          patterns: [
            {
              group: [
                ...privateWorkspaceSourcePatterns,
                "@propfirm/web/*",
                "@propfirm/admin/*",
                "@propfirm/support/*",
                "@propfirm/api/*",
                "@propfirm/engine/*",
                "@propfirm/worker/*",
                "**/apps/*",
                "**/apps/*/**",
              ],
              message: "Packages must not depend on application code or private workspace source.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/engine/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                ...privateWorkspaceSourcePatterns,
                "@nestjs/*",
                "next",
                "react",
                "react/*",
                "**/api/src/**",
              ],
              message:
                "Engine must remain framework-independent and use public package boundaries.",
            },
          ],
        },
      ],
    },
  },
  ...apiLayeringConfigs(),
);
