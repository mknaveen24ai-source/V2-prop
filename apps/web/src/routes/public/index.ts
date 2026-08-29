/**
 * @apps/web - Public Routes Skeleton
 */

export interface PublicRouteDefinition {
  readonly path: string;
  readonly title: string;
  readonly isProtected: false;
}

export const PUBLIC_ROUTES: Record<string, PublicRouteDefinition> = {
  LANDING: { path: "/", title: "PropFirm - Home", isProtected: false },
  CHALLENGES: {
    path: "/challenges",
    title: "Trading Challenges & Evaluation",
    isProtected: false,
  },
  TRANSPARENCY: {
    path: "/transparency",
    title: "Transparency & Payout Proofs",
    isProtected: false,
  },
  FAQ: {
    path: "/faq",
    title: "Frequently Asked Questions",
    isProtected: false,
  },
  LEGAL: {
    path: "/legal",
    title: "Terms of Service & Risk Disclosure",
    isProtected: false,
  },
} as const;
