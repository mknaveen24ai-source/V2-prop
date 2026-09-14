import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Label } from "@propfirm/ui/components/label";
import { Separator } from "@propfirm/ui/components/separator";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { AppShell } from "../components/app-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";

export function TraderShellRoute() {
  useDocumentMeta(
    "Trader Workspace — PIPZORA",
    "View the PIPZORA trader workspace foundation and its planned account areas.",
  );

  return (
    <AppShell>
      <ContentContainer className="flex flex-col gap-8 py-8 sm:py-10">
        <PageHeader
          title="Dashboard foundation"
          description="Layout preview only. Account data and trading actions are intentionally not connected."
          aside={<Badge variant="outline">Foundation preview</Badge>}
        />

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
          <Card className="border-border-strong">
            <CardHeader>
              <CardTitle asChild>
                <h2>Workspace structure</h2>
              </CardTitle>
              <CardDescription>
                Reusable shell regions establish hierarchy without implying unavailable behavior.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 sm:grid-cols-3">
                {[
                  ["Navigation", "Responsive"],
                  ["Theme", "Persistent"],
                  ["Data regions", "Reserved"],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="flex min-h-28 flex-col justify-between rounded-md border border-border bg-background-secondary p-4"
                  >
                    <span className="text-caption text-muted-foreground">{label}</span>
                    <span className="text-lg font-semibold tracking-[-0.025em]">{value}</span>
                  </div>
                ))}
              </div>
            </CardContent>
            <CardFooter>
              <p className="text-caption text-muted-foreground">
                No order, position, symbol, or account API is represented here.
              </p>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Account summary</h2>
              </CardTitle>
              <CardDescription>
                Reserved loading treatment for a future approved contract.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Skeleton className="h-8 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Foundation controls</h2>
            </CardTitle>
            <CardDescription>
              Input, label, button, and feedback primitives shown without a connected workflow.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid max-w-xl gap-3">
              <Label htmlFor="foundation-search">Interface preview</Label>
              <Input
                id="foundation-search"
                type="search"
                placeholder="Search is not connected"
                aria-describedby="foundation-search-note"
              />
              <p id="foundation-search-note" className="text-caption text-muted-foreground">
                This field proves responsive form styling and keyboard focus only.
              </p>
            </div>
          </CardContent>
          <Separator />
          <CardFooter>
            <Button type="button" disabled>
              No action wired
            </Button>
            <Badge variant="secondary">Accessible baseline</Badge>
          </CardFooter>
        </Card>
      </ContentContainer>
    </AppShell>
  );
}
