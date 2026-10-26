import { DatabaseIcon, MessageSquareTextIcon, ShieldCheckIcon, UserRoundIcon } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { cn } from "@propfirm/ui/lib/utils";
import { ContentContainer } from "./content-container";
import { PageHeader } from "./page-header";

interface AccountAreaProps {
  readonly title: string;
  readonly description: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}

interface AccountAreaLink {
  readonly label: string;
  readonly description: string;
  readonly to: string;
  readonly icon: ComponentType<{ readonly "aria-hidden"?: boolean }>;
}

const accountAreaLinks: readonly AccountAreaLink[] = [
  {
    label: "Profile",
    description: "Identity and preferences",
    to: "/app/profile",
    icon: UserRoundIcon,
  },
  {
    label: "Security",
    description: "Sessions and activity",
    to: "/app/profile/security",
    icon: ShieldCheckIcon,
  },
  {
    label: "Your data",
    description: "Download or delete",
    to: "/app/profile/privacy",
    icon: DatabaseIcon,
  },
  {
    label: "Support",
    description: "Tickets and replies",
    to: "/app/support",
    icon: MessageSquareTextIcon,
  },
];

function isCurrent(pathname: string, to: string): boolean {
  if (to === "/app/profile") return pathname === to;
  return pathname.startsWith(to);
}

function AccountAreaNavigation() {
  const { pathname } = useLocation();

  return (
    <nav aria-label="Profile, security, and support" className="min-w-0">
      <ul className="grid grid-cols-4 gap-1 lg:grid-cols-1">
        {accountAreaLinks.map((item) => {
          const Icon = item.icon;
          const current = isCurrent(pathname, item.to);
          return (
            <li key={item.to} className="min-w-0">
              <NavLink
                to={item.to}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-md px-2 py-2 text-xs outline-none transition-[color,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring sm:min-h-11 sm:flex-row sm:justify-start sm:gap-3 sm:px-3 sm:text-sm",
                  current
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground-secondary hover:bg-accent hover:text-foreground",
                )}
              >
                <Icon aria-hidden={true} />
                <span className="min-w-0">
                  <span className="block truncate">{item.label}</span>
                  <span className="hidden truncate text-caption font-normal text-muted-foreground lg:block">
                    {item.description}
                  </span>
                </span>
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function AccountArea({ title, description, aside, children }: AccountAreaProps) {
  return (
    <ContentContainer className="account-canvas flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
      <PageHeader title={title} description={description} aside={aside} />
      <div className="grid min-w-0 gap-5 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        <AccountAreaNavigation />
        <div className="account-trust-rail min-w-0">{children}</div>
      </div>
    </ContentContainer>
  );
}
