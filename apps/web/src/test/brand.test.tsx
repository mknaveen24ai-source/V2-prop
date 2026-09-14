import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PipzoraBrand, PipzoraMark, PipzoraWordmark } from "@propfirm/ui/brand";

const sharedStyles = readFileSync(
  resolve(process.cwd(), "../../packages/ui/src/styles/globals.css"),
  "utf8",
);

describe("PIPZORA shared brand", () => {
  it("exposes accessible standalone brand variants without a trademark claim", () => {
    const { rerender } = render(<PipzoraMark size="xs" />);
    expect(screen.getByRole("img", { name: "PIPZORA mark" })).toBeVisible();

    rerender(<PipzoraWordmark size="sm" />);
    expect(screen.getByRole("img", { name: "PIPZORA" })).toHaveTextContent("PIPZORA");

    rerender(<PipzoraBrand size="lg" variant="lockup" />);
    expect(screen.getByRole("img", { name: "PIPZORA — Fund Traders Further" })).toHaveTextContent(
      "PIPZORAFUND TRADERS FURTHER",
    );
    expect(document.body).not.toHaveTextContent(/[®™]/);
  });

  it("keeps the brand and functional success colors semantically distinct in both themes", () => {
    expect(sharedStyles).toMatch(/--pipzora-brand:\s*#00c853;/u);
    expect(sharedStyles).toMatch(/--status-success:\s*#22c77a;/u);
    expect(sharedStyles.match(/--brand:\s*var\(--pipzora-brand\);/gu)).toHaveLength(2);
    expect(sharedStyles.match(/--success:\s*var\(--status-success\);/gu)).toHaveLength(2);
    expect("#00c853").not.toBe("#22c77a");
  });
});
