import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { Link, MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "../app";
import { EarlyAccessDialog } from "../components/early-access-dialog";
import { Photo } from "../components/editorial";
import { RouteHead } from "../components/metadata";
import {
  CONTACT_EMAIL,
  EARLY_ACCESS_URL,
  publicPages,
  SITE_ORIGIN,
  SOCIAL_IMAGE,
  WEBSITE_JSON_LD,
} from "../data/site";

function visit(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Link to="/missing-hardening-page">Visit a missing page</Link>
      <App />
    </MemoryRouter>,
  );
}

describe("sharing and not-found metadata", () => {
  it.each(publicPages)(
    "prerenders accurate sharing and one WebSite definition for $path",
    (page) => {
      const html = renderToStaticMarkup(<RouteHead path={page.path} />);
      expect(html).toContain(`rel="canonical" href="${SITE_ORIGIN}${page.path}"`);
      expect(html).toContain(`property="og:image" content="${SOCIAL_IMAGE}"`);
      expect(html).toContain(`name="twitter:image" content="${SOCIAL_IMAGE}"`);
      expect(html).toContain('property="og:image:width" content="1200"');
      expect(html).toContain('property="og:image:height" content="630"');
      expect(html).toContain('name="twitter:image:alt"');
      expect(html.match(/id="website-structured-data"/g)).toHaveLength(1);
      expect(html).toContain(WEBSITE_JSON_LD);
      expect(JSON.parse(WEBSITE_JSON_LD)).toEqual({
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: "Prop Venturas",
        url: SITE_ORIGIN,
      });
    },
  );

  it.each(["/404", "/unknown-path"])("omits the canonical and structured data from %s", (path) => {
    const html = renderToStaticMarkup(<RouteHead path={path} />);
    expect(html).toContain('name="robots" content="noindex, follow"');
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain("website-structured-data");
  });

  it("removes known-page metadata on a missing route and restores it once when returning home", async () => {
    const user = userEvent.setup();
    visit("/privacy");
    expect(document.head.querySelectorAll("#website-structured-data")).toHaveLength(1);
    await user.click(screen.getByRole("link", { name: "Visit a missing page" }));
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
    expect(document.head.querySelector("#website-structured-data")).toBeNull();
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex, follow",
    );
    await user.click(screen.getByRole("link", { name: "Return to the Prop Venturas homepage" }));
    expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `${SITE_ORIGIN}/`,
    );
    expect(document.head.querySelectorAll("#website-structured-data")).toHaveLength(1);
    expect(document.head.querySelector("#website-structured-data")?.textContent).toBe(
      WEBSITE_JSON_LD,
    );
    expect(document.head.querySelectorAll('meta[property="og:image"]')).toHaveLength(1);
  });
});

describe("email address copy without submission", () => {
  it("copies only the public address and announces that no message was sent", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<EarlyAccessDialog compact />);
    await user.click(screen.getByRole("button", { name: "Request Early Access" }));
    const dialog = screen.getByRole("dialog", { name: "Request Early Access" });
    await user.click(within(dialog).getByRole("button", { name: "Copy email address" }));
    expect(copy).toHaveBeenCalledExactlyOnceWith(CONTACT_EMAIL);
    expect(within(dialog).getByRole("status")).toHaveTextContent("No message has been sent");
    expect(within(dialog).getByRole("link", { name: "Open email draft" })).toHaveAttribute(
      "href",
      EARLY_ACCESS_URL,
    );
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Request Early Access" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Request Early Access" }));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("selects a read-only address when clipboard permission is rejected", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Permission denied"));
    render(<EarlyAccessDialog />);
    await user.click(screen.getByRole("button", { name: "Request Early Access" }));
    await user.click(screen.getByRole("button", { name: "Copy email address" }));
    const address = await screen.findByRole("textbox", { name: "Email address" });
    expect(address).toHaveValue(CONTACT_EMAIL);
    expect(address).toHaveAttribute("readonly");
    expect(address).toHaveFocus();
    expect((address as HTMLInputElement).selectionStart).toBe(0);
    expect((address as HTMLInputElement).selectionEnd).toBe(CONTACT_EMAIL.length);
    expect(screen.getByRole("status")).toHaveTextContent("Automatic copy is unavailable");
    expect(screen.queryByText(/request received|joined the waitlist/i)).not.toBeInTheDocument();
  });

  it("provides the same manual fallback when the Clipboard API is absent", async () => {
    const user = userEvent.setup();
    const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      render(<EarlyAccessDialog />);
      await user.click(screen.getByRole("button", { name: "Request Early Access" }));
      await user.click(screen.getByRole("button", { name: "Copy email address" }));
      expect(await screen.findByRole("textbox", { name: "Email address" })).toHaveValue(
        CONTACT_EMAIL,
      );
      expect(screen.getByRole("link", { name: "Open email draft" })).toHaveAttribute(
        "href",
        EARLY_ACCESS_URL,
      );
      expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    } finally {
      if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    }
  });
});

describe("legal navigation and responsive images", () => {
  it.each([
    ["/privacy", "Privacy notice contents", 6],
    ["/terms", "Website terms contents", 7],
  ] as const)(
    "provides focusable section destinations on %s and keeps the draft warning",
    (path, label, count) => {
      visit(path);
      const contents = within(screen.getByRole("navigation", { name: label })).getAllByRole("link");
      expect(contents).toHaveLength(count);
      for (const link of contents) {
        const target = document.getElementById(link.getAttribute("href")!.slice(1));
        expect(target?.tagName).toBe("H2");
        expect(target).toHaveAttribute("tabindex", "-1");
        expect(target).toHaveTextContent(link.textContent);
      }
      expect(
        screen.getByText("Draft — founder and legal confirmation required before publication"),
      ).toBeInTheDocument();
    },
  );

  it("keeps hero priority, lazy secondary loading and existing WebP fallbacks with a capped desktop size", () => {
    render(
      <>
        <Photo name="hero" alt="Hero photo" hero />
        <Photo name="alpine" alt="Secondary photo" />
      </>,
    );
    const hero = screen.getByRole("img", { name: "Hero photo" });
    const secondary = screen.getByRole("img", { name: "Secondary photo" });
    expect(hero).toHaveAttribute("loading", "eager");
    expect(hero).toHaveAttribute("fetchpriority", "high");
    expect(secondary).toHaveAttribute("loading", "lazy");
    expect(hero).toHaveAttribute("src", "/images/hero-1280.webp");
    expect(hero).toHaveAttribute(
      "sizes",
      "(max-width: 767px) calc(100vw - 2.5rem), (max-width: 1456px) 55vw, 736px",
    );
    expect(hero.getAttribute("srcset")?.split(",")).toHaveLength(4);
    expect(hero).toHaveAttribute("width", "1672");
    expect(hero).toHaveAttribute("height", "941");
    expect(hero).toHaveAttribute("decoding", "async");
  });
});
