import { vi } from "vitest";

const DESKTOP_QUERY = "(min-width: 64rem)";

export function installDesktopMediaQuery(initialDesktop: boolean) {
  let desktop = initialDesktop;
  const listeners = new Set<EventListenerOrEventListenerObject>();

  const mediaQuery = {
    get matches() {
      return desktop;
    },
    media: DESKTOP_QUERY,
    onchange: null,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === "change") listeners.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === "change") listeners.delete(listener);
    },
    addListener(listener: (event: MediaQueryListEvent) => void) {
      listeners.add(listener as EventListener);
    },
    removeListener(listener: (event: MediaQueryListEvent) => void) {
      listeners.delete(listener as EventListener);
    },
    dispatchEvent(event: Event) {
      for (const listener of listeners) {
        if (typeof listener === "function") listener.call(mediaQuery, event);
        else listener.handleEvent(event);
      }
      return true;
    },
  } as MediaQueryList;

  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      if (query === DESKTOP_QUERY) return mediaQuery;
      return { ...mediaQuery, matches: false, media: query };
    }),
  );

  return {
    setDesktop(nextDesktop: boolean) {
      desktop = nextDesktop;
      mediaQuery.dispatchEvent(new Event("change", { bubbles: false, cancelable: false }));
    },
  } as const;
}
