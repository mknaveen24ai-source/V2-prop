import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "../components/app-error-boundary";
import { NotFoundRoute } from "../routes/not-found-route";

function ThrowingChild(): never {
  throw new Error("intentional render failure");
}

describe("application resilience", () => {
  it("renders a safe recovery screen when a React child fails to render", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(
      <AppErrorBoundary>
        <ThrowingChild />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload application" })).toBeVisible();
    expect(screen.queryByText("intentional render failure")).not.toBeInTheDocument();
  });

  it("replaces stale metadata on the not-found route", () => {
    document.title = "Previous page — Prop Venturas";
    const description = document.createElement("meta");
    description.name = "description";
    description.content = "Previous page description.";
    document.head.append(description);

    const view = render(
      <MemoryRouter>
        <NotFoundRoute />
      </MemoryRouter>,
    );

    expect(document.title).toBe("Page Not Found — Prop Venturas");
    expect(description.content).toBe("The requested page could not be found.");

    view.unmount();
    description.remove();
  });
});
