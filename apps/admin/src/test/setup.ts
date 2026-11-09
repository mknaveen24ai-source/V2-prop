vi.stubEnv("NEXT_PUBLIC_API_URL", "");
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

vi.stubEnv("NEXT_PUBLIC_API_URL", "");
// findBy*/waitFor default to 1 s; the full admin suite under CI parallel load needs more headroom.
configure({ asyncUtilTimeout: 5_000 });

class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  if (!("hasPointerCapture" in HTMLElement.prototype))
    Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { value: () => false });
  if (!("setPointerCapture" in HTMLElement.prototype))
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { value: () => undefined });
  if (!("releasePointerCapture" in HTMLElement.prototype))
    Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
      value: () => undefined,
    });
  if (!("scrollIntoView" in HTMLElement.prototype))
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: () => undefined });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.dataset["theme"] = "dark";
  vi.unstubAllGlobals();
});
