import { describe, expect, it } from "vitest";
import {
  ADMIN_TOTP_REWRAP_USAGE,
  parseAdminTotpRewrapArguments,
  runAdminTotpRewrapCommand,
} from "./admin-totp-rewrap.js";

describe("S-15 admin TOTP rewrap command line", () => {
  it("accepts no argument (apply) or --check, and refuses anything else", () => {
    expect(parseAdminTotpRewrapArguments([])).toEqual({ check: false });
    expect(parseAdminTotpRewrapArguments(["--check"])).toEqual({ check: true });
    for (const argv of [["--rewrap"], ["--check", "extra"], ["check"]]) {
      expect(() => parseAdminTotpRewrapArguments(argv), argv.join(" ")).toThrow(
        ADMIN_TOTP_REWRAP_USAGE,
      );
    }
  });

  it("exits 2 on bad arguments before it opens a database connection", async () => {
    const warnings: string[] = [];
    const exitCode = await runAdminTotpRewrapCommand(["--force"], {
      database: {
        pool: {
          connect: () => Promise.reject(new Error("must not connect")),
        },
      } as never,
      keyring: {
        current: { id: "k1", keyBase64: Buffer.alloc(32, 1).toString("base64") },
        previous: [],
      },
      write: () => undefined,
      warn: (line) => warnings.push(line),
    });
    expect(exitCode).toBe(2);
    expect(warnings).toEqual([ADMIN_TOTP_REWRAP_USAGE]);
  });

  it("prints only an error code when the run fails", async () => {
    const warnings: string[] = [];
    const exitCode = await runAdminTotpRewrapCommand([], {
      database: {
        pool: {
          connect: () =>
            Promise.reject(Object.assign(new Error("secret detail"), { code: "ECONNREFUSED" })),
        },
      } as never,
      keyring: {
        current: { id: "k1", keyBase64: Buffer.alloc(32, 1).toString("base64") },
        previous: [],
      },
      write: () => undefined,
      warn: (line) => warnings.push(line),
    });
    expect(exitCode).toBe(1);
    expect(warnings).toEqual(["ADMIN_TOTP_REWRAP_FAILED: ECONNREFUSED"]);
  });
});
