import { useSyncExternalStore } from "react";
import { Button } from "@propfirm/ui/components/button";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";

const subscribeToHydration = () => () => undefined;

// The shared provider reads a local preference on the client. Render a stable
// control until hydration completes so a saved light theme never mismatches HTML.
export function ThemeControl() {
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  return hydrated ? (
    <ThemeToggle />
  ) : (
    <Button disabled variant="ghost" size="icon" aria-label="Loading theme control" />
  );
}
