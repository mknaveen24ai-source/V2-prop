import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, test } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../");
const eslint = new ESLint({ cwd: repositoryRoot });

interface BoundaryCase {
  readonly name: string;
  readonly filePath: string;
  readonly source: string;
  readonly forbidden: boolean;
}

const cases: readonly BoundaryCase[] = [
  {
    name: "frontend to API through a relative source path",
    filePath: "apps/web/src/main.tsx",
    source: 'import "../../api/src/main.js";',
    forbidden: true,
  },
  {
    name: "frontend to server configuration through a relative source path",
    filePath: "apps/web/src/main.tsx",
    source: 'import "../../../packages/config/src/server.js";',
    forbidden: true,
  },
  {
    name: "package to application source through a relative path",
    filePath: "packages/shared/src/index.ts",
    source: 'import "../../../apps/api/src/main.js";',
    forbidden: true,
  },
  {
    name: "Engine to NestJS",
    filePath: "apps/engine/src/main.ts",
    source: 'import "@nestjs/common";',
    forbidden: true,
  },
  {
    name: "frontend to public configuration export",
    filePath: "apps/web/src/main.tsx",
    source: 'import "@propfirm/config/public";',
    forbidden: false,
  },
];

describe("workspace import boundaries", () => {
  test.each(cases)(
    "$name",
    async ({ filePath, source, forbidden }) => {
      const [result] = await eslint.lintText(source, {
        filePath: path.join(repositoryRoot, filePath),
      });
      const boundaryMessages =
        result?.messages.filter((message) => message.ruleId === "no-restricted-imports") ?? [];

      expect(boundaryMessages.length > 0).toBe(forbidden);
    },
    15_000,
  );
});
