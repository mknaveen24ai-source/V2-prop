import {
  CircleUserRoundIcon,
  CreditCardIcon,
  GaugeIcon,
  HeadphonesIcon,
  MenuIcon,
  PanelLeftIcon,
  TrophyIcon,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Separator } from "@propfirm/ui/components/separator";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@propfirm/ui/components/sheet";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { Brand } from "./brand";

interface AppShellProps {
  readonly children: ReactNode;
}

interface NavigationItem {
  readonly label: string;
  readonly icon: ComponentType<{ readonly "aria-hidden"?: boolean }>;
  readonly available: boolean;
}

const navigationItems: readonly NavigationItem[] = [
  { label: "Dashboard", icon: GaugeIcon, available: true },
  { label: "Trading", icon: PanelLeftIcon, available: false },
  { label: "Challenges", icon: TrophyIcon, available: false },
  { label: "Payouts", icon: CreditCardIcon, available: false },
  { label: "Support", icon: HeadphonesIcon, available: false },
  { label: "Profile", icon: CircleUserRoundIcon, available: false },
];

function Navigation({ mobile = false }: { readonly mobile?: boolean }) {
  return (
    <nav aria-label={mobile ? "Mobile trader navigation" : "Trader navigation"}>
      <ul className="flex flex-col gap-1">
        {navigationItems.map((item) => {
          const Icon = item.icon;
          return (
            <li key={item.label}>
              {item.available ? (
                mobile ? (
                  <SheetClose asChild>
                    <Link
                      to="/app"
                      aria-current="page"
                      className="flex min-h-11 items-center gap-3 rounded-md bg-accent px-3 text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Icon aria-hidden={true} />
                      {item.label}
                    </Link>
                  </SheetClose>
                ) : (
                  <Link
                    to="/app"
                    aria-current="page"
                    className="flex min-h-11 items-center gap-3 rounded-md bg-accent px-3 text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon aria-hidden={true} />
                    {item.label}
                  </Link>
                )
              ) : (
                <span
                  aria-disabled="true"
                  className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground"
                >
                  <Icon aria-hidden={true} />
                  <span className="flex-1">{item.label}</span>
                  <span className="text-[0.6875rem] font-medium">Planned</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function AppShell({ children }: AppShellProps) {
  return (
    <div className="min-h-screen bg-background">
      <aside className="fixed inset-y-0 left-0 hidden w-64 border-r border-border bg-background lg:flex lg:flex-col">
        <div className="flex h-16 items-center px-5">
          <Brand />
        </div>
        <Separator />
        <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-3 py-5">
          <div className="flex items-center justify-between px-2">
            <span className="text-caption font-semibold text-muted-foreground">
              Trader workspace
            </span>
            <Badge variant="outline">Preview</Badge>
          </div>
          <Navigation />
        </div>
        <div className="border-t border-border p-4 text-caption text-muted-foreground">
          Navigation labels mark planned product areas. Only this preview is active.
        </div>
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-border bg-background px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2 lg:hidden">
            <Sheet>
              <SheetTrigger asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="Open navigation">
                  <MenuIcon aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent>
                <SheetHeader>
                  <SheetTitle>Trader navigation</SheetTitle>
                  <SheetDescription>
                    Foundation preview. Planned areas are not interactive yet.
                  </SheetDescription>
                </SheetHeader>
                <Separator />
                <div className="px-3 py-5">
                  <Navigation mobile />
                </div>
              </SheetContent>
            </Sheet>
            <Brand size="md" variant="mark" />
            <span className="truncate text-sm font-semibold">Trader workspace</span>
          </div>
          <div className="hidden min-w-0 lg:block">
            <p className="truncate text-sm font-semibold">Trader workspace</p>
            <p className="text-caption text-muted-foreground">Interface foundation</p>
          </div>
          <ThemeToggle />
        </header>
        <main id="main-content" className="min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}
