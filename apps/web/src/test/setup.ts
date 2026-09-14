import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.documentElement.dataset["theme"] = "dark";
  document.head
    .querySelectorAll('[data-theme-transition-blocker="true"]')
    .forEach((element) => element.remove());
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
