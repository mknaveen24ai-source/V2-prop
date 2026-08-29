/**
 * @propfirm/ui - Design Tokens & Theme Definitions
 */

export const THEME_COLORS = {
  background: "#0a0d14",
  surface: "#121824",
  border: "#1f293d",
  primary: "#3b82f6",
  primaryHover: "#2563eb",
  success: "#10b981",
  danger: "#ef4444",
  warning: "#f59e0b",
  textPrimary: "#f8fafc",
  textMuted: "#94a3b8",
} as const;

export type ThemeColors = typeof THEME_COLORS;

export interface ButtonProps {
  readonly variant?: "primary" | "secondary" | "danger" | "outline" | "ghost";
  readonly size?: "sm" | "md" | "lg";
  readonly disabled?: boolean;
  readonly isLoading?: boolean;
}

export interface ModalProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly onClose: () => void;
}
