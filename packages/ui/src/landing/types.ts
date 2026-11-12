import type { ReactNode } from "react";

/**
 * Props handed to an app-supplied action renderer. The app returns its own link element
 * (an `<a>` in marketing, a react-router `Link` in web) and spreads `className` and `children`
 * onto it so the shared styling and inner markup stay identical everywhere.
 */
export interface LandingActionRenderProps {
  readonly className: string;
  readonly children: ReactNode;
}

export type LandingActionRenderer = (props: LandingActionRenderProps) => ReactNode;

export interface LandingAction {
  readonly label: string;
  readonly render: LandingActionRenderer;
}

export interface LandingImage {
  readonly src: string;
  readonly srcSet?: string;
  readonly sizes?: string;
  /** Empty (decorative) by default. */
  readonly alt?: string;
  readonly width?: number;
  readonly height?: number;
  /** CSS object-position, e.g. "18% 50%". Defaults to centre. */
  readonly objectPosition?: string;
}
