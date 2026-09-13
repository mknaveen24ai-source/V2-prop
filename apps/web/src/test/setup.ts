import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.documentElement.dataset["theme"] = "dark";
  document.head
    .querySelectorAll('[data-theme-transition-blocker="true"]')
    .forEach((element) => element.remove());
});
