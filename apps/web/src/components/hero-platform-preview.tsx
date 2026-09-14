import { ActivityIcon, CheckIcon, GaugeIcon } from "lucide-react";
import { Badge } from "@propfirm/ui/components/badge";
import { Separator } from "@propfirm/ui/components/separator";
import { cn } from "@propfirm/ui/lib/utils";

export function HeroPlatformPreview() {
  return (
    <figure className="hero-preview landing-intro relative overflow-hidden rounded-xl border border-border-strong bg-surface shadow-elevated">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-metallic" aria-hidden="true" />
          <span className="text-caption font-semibold text-foreground-secondary">
            Trader workspace direction
          </span>
        </div>
        <Badge variant="outline">Illustrative</Badge>
      </div>

      <div className="grid gap-4 p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
          <div className="preview-chart relative min-h-52 overflow-hidden rounded-lg border border-border bg-background-secondary p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted-foreground">Account visibility</span>
                <span className="text-sm font-semibold">Progress in context</span>
              </div>
              <GaugeIcon className="size-4 text-metallic" aria-hidden="true" />
            </div>
            <svg
              viewBox="0 0 480 180"
              className="absolute inset-x-4 bottom-3 h-36 w-[calc(100%-2rem)]"
              aria-hidden="true"
              preserveAspectRatio="none"
            >
              <path className="preview-grid-line" d="M0 35H480M0 90H480M0 145H480" />
              <path
                className="preview-chart-line"
                d="M0 142C52 138 58 115 110 121C164 127 177 81 224 92C272 103 294 54 337 68C383 83 418 29 480 38"
              />
            </svg>
            <div className="preview-risk-rail absolute inset-y-16 right-8 w-px" aria-hidden="true">
              <span className="absolute -left-1 top-0 size-2 rounded-full bg-metallic" />
              <span className="absolute -left-1 top-1/2 size-2 rounded-full border border-metallic bg-background-secondary" />
              <span className="absolute -left-1 bottom-0 size-2 rounded-full border border-border-strong bg-background-secondary" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-1">
            <div className="flex min-h-24 flex-col justify-between rounded-md border border-border bg-background-secondary p-3">
              <ActivityIcon className="size-4 text-metallic" aria-hidden="true" />
              <span className="text-caption text-muted-foreground">Risk status</span>
              <span className="text-sm font-semibold">Rules in view</span>
            </div>
            <div className="flex min-h-24 flex-col justify-between rounded-md border border-border bg-background-secondary p-3">
              <CheckIcon className="size-4 text-metallic" aria-hidden="true" />
              <span className="text-caption text-muted-foreground">Challenge path</span>
              <span className="text-sm font-semibold">Phase by phase</span>
            </div>
          </div>
        </div>

        <Separator />

        <div className="grid grid-cols-3 gap-3">
          {["Objective", "Risk", "Progress"].map((label, index) => (
            <div key={label} className="flex min-w-0 flex-col gap-2">
              <span className="truncate text-caption text-muted-foreground">{label}</span>
              <span className="flex items-center gap-1.5" aria-hidden="true">
                {[0, 1, 2].map((marker) => (
                  <span
                    key={marker}
                    className={cn(
                      "h-1.5 flex-1 rounded-full",
                      marker <= index ? "bg-metallic" : "bg-border",
                    )}
                  />
                ))}
              </span>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="sr-only">
        Illustrative preview of risk visibility and challenge progress. No live account data is
        shown.
      </figcaption>
    </figure>
  );
}
