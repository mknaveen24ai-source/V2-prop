import { Component, type ReactNode } from "react";
import { reportBrowserError } from "../lib/error-tracking";

interface AppErrorBoundaryProps {
  readonly children: ReactNode;
}

interface AppErrorBoundaryState {
  readonly hasError: boolean;
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: unknown): void {
    reportBrowserError(error);
  }

  override render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <main className="grid min-h-dvh place-items-center bg-background p-6 text-foreground">
        <section
          className="w-full max-w-lg rounded-lg border border-border-strong bg-card p-6 shadow-sm sm:p-8"
          aria-labelledby="application-error-title"
        >
          <p className="text-caption font-semibold uppercase tracking-wider text-muted-foreground">
            Prop Venturas
          </p>
          <h1 id="application-error-title" className="mt-3 text-2xl font-semibold tracking-tight">
            Something went wrong
          </h1>
          <p className="mt-3 text-sm leading-6 text-foreground-secondary">
            The application could not display this page. Reload to try again.
          </p>
          <button
            type="button"
            className="mt-6 inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none hover:bg-primary-hover hover:text-primary-hover-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            onClick={() => window.location.reload()}
          >
            Reload application
          </button>
        </section>
      </main>
    );
  }
}
