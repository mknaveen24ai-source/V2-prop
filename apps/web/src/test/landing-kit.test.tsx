import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountSizeSelector,
  BRAND_LOADER_DURATION_MS,
  BRAND_LOADER_REVEAL_DELAY_MS,
  BRAND_LOADER_SESSION_KEY,
  BrandLoader,
  type AccountSizeSelection,
  type SelectorPlan,
  type SelectorTier,
} from "@propfirm/ui/landing";
import { PropVenturasWordmark } from "@propfirm/ui/brand";

const plans: readonly SelectorPlan[] = [
  { id: "ONE_STEP", name: "One-Step", phases: "One phase", target: "10%" },
  { id: "TWO_STEP", name: "Two-Step", phases: "Two phases", target: "6% + 6%" },
];

const tiers: Readonly<Record<string, readonly SelectorTier[]>> = {
  ONE_STEP: [
    { accountSize: "10000", displaySize: "$10,000", weeklyFee: "14.99000000" },
    { accountSize: "25000", displaySize: "$25,000", weeklyFee: "29.99000000" },
    { accountSize: "50000", displaySize: "$50,000", weeklyFee: "54.99000000" },
  ],
  TWO_STEP: [
    { accountSize: "10000", displaySize: "$10,000", weeklyFee: "12.50000000" },
    { accountSize: "25000", displaySize: "$25,000", weeklyFee: "24.00000000" },
  ],
};

const rules = [{ label: "Daily loss", value: "2%" }];

function Cta({
  className,
  children,
  selection,
}: {
  className: string;
  children: React.ReactNode;
  selection: AccountSizeSelection;
}) {
  return (
    <a
      className={className}
      data-testid="cta"
      href={`/checkout?plan=${selection.planId}&size=${selection.accountSize}`}
    >
      {children}
    </a>
  );
}

function renderSelector(
  overrides: Partial<React.ComponentProps<typeof AccountSizeSelector>> = {},
  data: Readonly<Record<string, readonly SelectorTier[]>> = tiers,
) {
  const props: React.ComponentProps<typeof AccountSizeSelector> = {
    plans,
    tiers: data,
    rules,
    renderCta: (cta) => <Cta {...cta} />,
    ...overrides,
  };
  return { props, ...render(<AccountSizeSelector {...props} />) };
}

describe("AccountSizeSelector", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("selects a size by click and passes the selection to the CTA", async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn();
    renderSelector({ onSelectionChange });

    expect(screen.getByRole("radio", { name: /\$10,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=ONE_STEP&size=10000");

    await user.click(screen.getByRole("radio", { name: /\$25,000/u }));

    expect(screen.getByRole("radio", { name: /\$25,000/u })).toBeChecked();
    expect(screen.getByRole("radio", { name: /\$10,000/u })).not.toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=ONE_STEP&size=25000");
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      planId: "ONE_STEP",
      accountSize: "25000",
    });
  });

  it("moves the size selection with the arrow keys", async () => {
    const user = userEvent.setup();
    renderSelector();

    screen.getByRole("radio", { name: /\$10,000/u }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: /\$25,000/u })).toBeChecked();
    expect(screen.getByRole("radio", { name: /\$25,000/u })).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: /\$50,000/u })).toBeChecked();

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: /\$25,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=ONE_STEP&size=25000");
  });

  it("keeps the size when the new plan offers it and falls back to the first tier otherwise", async () => {
    const user = userEvent.setup();
    renderSelector();

    await user.click(screen.getByRole("radio", { name: /\$25,000/u }));
    await user.click(screen.getByRole("radio", { name: /Two-Step/u }));
    expect(screen.getByRole("radio", { name: /\$25,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=TWO_STEP&size=25000");

    await user.click(screen.getByRole("radio", { name: /One-Step/u }));
    await user.click(screen.getByRole("radio", { name: /\$50,000/u }));
    await user.click(screen.getByRole("radio", { name: /Two-Step/u }));
    // Two-Step has no $50,000 tier: fall back to its first tier.
    expect(screen.getByRole("radio", { name: /\$10,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=TWO_STEP&size=10000");
  });

  it("shows the selection summary and CTA once tiers arrive after the first render", () => {
    const { rerender, props } = renderSelector({ empty: <p>Loading plans</p> }, {});
    expect(screen.queryByTestId("cta")).not.toBeInTheDocument();
    expect(screen.getByText("Loading plans")).toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);

    rerender(<AccountSizeSelector {...props} tiers={tiers} />);

    expect(screen.getByRole("radio", { name: /\$10,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=ONE_STEP&size=10000");
    expect(screen.getByRole("status")).toHaveTextContent(
      "One-Step, $10,000 account, $14.99 per week",
    );
  });

  it("follows tiers that change underneath a user choice", async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderSelector();
    await user.click(screen.getByRole("radio", { name: /\$50,000/u }));

    rerender(
      <AccountSizeSelector
        {...props}
        tiers={{ ...tiers, ONE_STEP: (tiers["ONE_STEP"] ?? []).slice(0, 2) }}
      />,
    );

    expect(screen.getByRole("radio", { name: /\$10,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=ONE_STEP&size=10000");
  });

  it("renders nothing without tiers or an empty slot, and does not crash", () => {
    const { container } = renderSelector({}, {});
    expect(container).toBeEmptyDOMElement();
  });

  it("renders an em dash for a malformed fee without crashing the tree", () => {
    renderSelector(
      {},
      {
        ONE_STEP: [
          { accountSize: "10000", displaySize: "$10,000", weeklyFee: "14.99000000" },
          { accountSize: "25000", displaySize: "$25,000", weeklyFee: "not-a-number" },
        ],
      },
    );
    const card = screen.getByRole("radio", { name: /\$25,000/u });
    expect(card).toHaveAccessibleName("$25,000 — per week");
    expect(console.error).toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: /\$10,000/u })).toHaveAccessibleName(
      "$10,000 $14.99 per week",
    );
  });

  it("logs a malformed fee once per distinct value, not on every render", () => {
    const bad = {
      ONE_STEP: [
        { accountSize: "10000", displaySize: "$10,000", weeklyFee: "14.99000000" },
        { accountSize: "25000", displaySize: "$25,000", weeklyFee: "log-once-bad-fee" },
      ],
    };
    const { props, rerender } = renderSelector({}, bad);
    expect(console.error).toHaveBeenCalledTimes(1);
    rerender(<AccountSizeSelector {...props} ctaLabel="Start now" />);
    rerender(<AccountSizeSelector {...props} ctaLabel="Begin" />);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("falls back to the first plan with tiers when the default plan has none", () => {
    const onlyTwoStep = { TWO_STEP: tiers["TWO_STEP"] ?? [] };
    renderSelector({}, onlyTwoStep);

    expect(screen.getByRole("radio", { name: /Two-Step/u })).toBeChecked();
    expect(screen.getByRole("radio", { name: /\$10,000/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=TWO_STEP&size=10000");
  });

  it("falls back when an explicit default plan has no tiers but another plan does", () => {
    renderSelector({ defaultPlanId: "ONE_STEP" }, { TWO_STEP: tiers["TWO_STEP"] ?? [] });

    expect(screen.getByRole("radio", { name: /Two-Step/u })).toBeChecked();
    expect(screen.getByTestId("cta")).toHaveAttribute("href", "/checkout?plan=TWO_STEP&size=10000");
  });

  it("keeps the rules out of the radio's accessible name and exposes them as its description", () => {
    renderSelector();
    const radio = screen.getByRole("radio", { name: /\$10,000/u });
    expect(radio).toHaveAccessibleName("$10,000 $14.99 per week");
    expect(radio).toHaveAccessibleDescription(/Profit target/u);
    const label = radio.closest("label");
    expect(label).not.toBeNull();
    expect(within(label as HTMLElement).getByText("Daily loss")).toBeInTheDocument();
  });

  it("works inside a stateful parent that supplies the tiers asynchronously", async () => {
    function Harness() {
      const [data, setData] = useState<Readonly<Record<string, readonly SelectorTier[]>>>({});
      return (
        <>
          <button
            onClick={() => {
              setData(tiers);
            }}
            type="button"
          >
            load
          </button>
          <AccountSizeSelector
            plans={plans}
            renderCta={(cta) => <Cta {...cta} />}
            rules={rules}
            tiers={data}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.queryByTestId("cta")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "load" }));
    expect(screen.getByTestId("cta")).toBeInTheDocument();
  });
});

describe("BrandLoader", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.sessionStorage.clear();
  });

  function mockReducedMotion(matches: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: matches && query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        onchange: null,
      })),
    );
  }

  it("exposes the reveal delay constant", () => {
    expect(BRAND_LOADER_REVEAL_DELAY_MS).toBe(750);
  });

  it("calls onDone exactly once even when the callback identity changes, then removes the node", () => {
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();
    const { rerender, container } = render(<BrandLoader onDone={first} />);
    expect(container.querySelector("[data-pv-loader]")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(BRAND_LOADER_DURATION_MS / 2);
    });
    rerender(<BrandLoader onDone={second} />);
    act(() => {
      vi.advanceTimersByTime(BRAND_LOADER_DURATION_MS / 4);
    });
    // Re-rendering with a new callback must not restart the timer.
    rerender(<BrandLoader onDone={third} />);
    expect(container.querySelector("[data-pv-loader]")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(BRAND_LOADER_DURATION_MS);
    });
    expect(container.querySelector("[data-pv-loader]")).not.toBeInTheDocument();
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    expect(third).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(third).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(BRAND_LOADER_SESSION_KEY)).toBe("1");
  });

  it("is skipped under prefers-reduced-motion and removed before any timer fires", () => {
    mockReducedMotion(true);
    const onDone = vi.fn();
    const { container } = render(<BrandLoader onDone={onDone} />);
    expect(container.querySelector("[data-pv-loader]")).not.toBeInTheDocument();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("is skipped when it already played this session", () => {
    mockReducedMotion(false);
    window.sessionStorage.setItem(BRAND_LOADER_SESSION_KEY, "1");
    const onDone = vi.fn();
    const { container } = render(<BrandLoader onDone={onDone} />);
    expect(container.querySelector("[data-pv-loader]")).not.toBeInTheDocument();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("plays on every mount when once is false, ignoring the session flag", () => {
    mockReducedMotion(false);
    window.sessionStorage.setItem(BRAND_LOADER_SESSION_KEY, "1");
    const onDone = vi.fn();
    const { container } = render(<BrandLoader onDone={onDone} once={false} />);
    expect(container.querySelector("[data-pv-loader]")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(BRAND_LOADER_DURATION_MS + 100);
    });
    expect(container.querySelector("[data-pv-loader]")).not.toBeInTheDocument();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("still plays when sessionStorage throws", () => {
    mockReducedMotion(false);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const onDone = vi.fn();
    const { container } = render(<BrandLoader onDone={onDone} />);
    expect(container.querySelector("[data-pv-loader]")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(BRAND_LOADER_DURATION_MS + 100);
    });
    expect(container.querySelector("[data-pv-loader]")).not.toBeInTheDocument();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("PropVenturasWordmark compact", () => {
  it("forces the no-cut master at sizes that would otherwise use the horizon cut", () => {
    const { container, rerender } = render(<PropVenturasWordmark size="xl" />);
    expect(container.querySelector("mask")).not.toBeNull();
    rerender(<PropVenturasWordmark compact size="xl" />);
    expect(container.querySelector("mask")).toBeNull();
  });
});
