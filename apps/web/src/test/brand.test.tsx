import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PropVenturasBrand, PropVenturasMark, PropVenturasWordmark } from "@propfirm/ui/brand";

const sharedStyles = readFileSync(
  resolve(process.cwd(), "../../packages/ui/src/styles/globals.css"),
  "utf8",
);

describe("Prop Venturas shared brand", () => {
  it("exposes accessible standalone brand variants without a trademark claim", () => {
    const { rerender } = render(<PropVenturasMark size="xs" />);
    expect(screen.getByRole("img", { name: "Prop Venturas mark" })).toBeVisible();

    rerender(<PropVenturasWordmark size="sm" />);
    expect(screen.getByRole("img", { name: "Prop Venturas" })).toHaveTextContent("Prop Venturas");

    rerender(<PropVenturasBrand size="lg" variant="lockup" />);
    expect(
      screen.getByRole("img", { name: "Prop Venturas — Fund Traders Further" }),
    ).toHaveTextContent("Prop VenturasFUND TRADERS FURTHER");
    expect(document.body).not.toHaveTextContent(/[®™]/);
  });

  it("keeps the brand and functional success colors semantically distinct in both themes", () => {
    // Official design system: Signal Orange brand; profit/success teal per theme.
    expect(sharedStyles).toMatch(/--prop-venturas-brand:\s*#d94a00;/u);
    expect(sharedStyles).toMatch(/--status-success:\s*#68d4ba;/u);
    expect(sharedStyles).toMatch(/--status-light-success:\s*#14735e;/u);
    expect(sharedStyles.match(/--brand:\s*var\(--prop-venturas-brand\);/gu)).toHaveLength(2);
    expect(sharedStyles.match(/--success:\s*var\(--status-success\);/gu)).toHaveLength(1);
    expect(sharedStyles.match(/--success:\s*var\(--status-light-success\);/gu)).toHaveLength(1);
  });
});
