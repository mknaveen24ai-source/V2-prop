import { ArrowRightIcon, Layers3Icon, LockKeyholeIcon, MoonStarIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Separator } from "@propfirm/ui/components/separator";
import { ContentContainer } from "../components/content-container";
import { PublicHeader } from "../components/public-header";

const foundationRows = [
  { label: "Shared visual primitives", value: "packages/ui", icon: Layers3Icon },
  { label: "Browser request boundary", value: "Fetch and CSRF", icon: LockKeyholeIcon },
  { label: "First-visit appearance", value: "Dark", icon: MoonStarIcon },
] as const;

export function LandingRoute() {
  return (
    <div className="min-h-screen bg-background">
      <a
        href="#main-content"
        className="sr-only rounded-md bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50"
      >
        Skip to content
      </a>
      <PublicHeader />
      <main id="main-content">
        <ContentContainer className="grid min-h-[calc(100vh-4rem)] items-center gap-12 py-16 lg:grid-cols-[minmax(0,1.08fr)_minmax(24rem,0.72fr)] lg:py-24">
          <div className="flex max-w-4xl flex-col items-start gap-7">
            <Badge variant="outline">Day 38 foundation</Badge>
            <div className="flex flex-col gap-6">
              <h1 className="text-display max-w-[12ch]">A foundation for focused decisions.</h1>
              <p className="text-body max-w-[42rem] text-foreground-secondary">
                Shared themes, accessible components, routing, and a safe browser API boundary—built
                before product workflows are introduced.
              </p>
            </div>
            <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <Button asChild size="lg">
                <Link to="/app">
                  Preview trader shell
                  <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <a href="#foundation">Review foundation</a>
              </Button>
            </div>
          </div>

          <Card id="foundation" className="foundation-panel overflow-hidden border-border-strong">
            <CardHeader className="pl-10 sm:pl-12">
              <CardTitle asChild>
                <h2>One visual language</h2>
              </CardTitle>
              <CardDescription>
                Public, trader, admin, and support surfaces can consume the same shared system.
              </CardDescription>
              <CardAction>
                <Badge variant="secondary">Foundation only</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="pl-10 sm:pl-12">
              <div className="flex flex-col">
                {foundationRows.map((row, index) => {
                  const Icon = row.icon;
                  return (
                    <div key={row.label}>
                      {index === 0 ? null : <Separator />}
                      <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] items-center gap-3 py-4">
                        <span className="inline-flex size-10 items-center justify-center rounded-md border border-border bg-surface-elevated text-metallic [&_svg]:size-4">
                          <Icon aria-hidden="true" />
                        </span>
                        <span className="flex min-w-0 items-center justify-between gap-4">
                          <span className="text-sm text-foreground-secondary">{row.label}</span>
                          <span className="text-sm font-semibold text-foreground">{row.value}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
            <CardFooter className="pl-10 text-caption text-muted-foreground sm:pl-12">
              Midnight Platinum by default. Obsidian Mint on request.
            </CardFooter>
          </Card>
        </ContentContainer>
      </main>
    </div>
  );
}
