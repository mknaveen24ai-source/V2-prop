import type { ReactNode } from "react";

interface PageHeaderProps {
  readonly title: string;
  readonly description: string;
  readonly aside?: ReactNode;
}

export function PageHeader({ title, description, aside }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-5 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex max-w-3xl flex-col gap-2">
        <h1 className="text-heading">{title}</h1>
        <p className="text-body text-foreground-secondary">{description}</p>
      </div>
      {aside === undefined ? null : <div className="shrink-0">{aside}</div>}
    </header>
  );
}
