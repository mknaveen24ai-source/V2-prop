import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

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
);
