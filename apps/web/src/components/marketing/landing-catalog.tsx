import { useEffect, useMemo, useState, type ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { AccountSizeSelector } from "@propfirm/ui/landing";
import { ApiClientError } from "../../lib/api-client";
import { policyPath } from "../../lib/policy-api";
import { listChallengeProducts, type ChallengeProduct } from "../../lib/public-api";
import { buildSelectorModel, selectionKey } from "./challenge-selector-model";

type CatalogState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; products: readonly ChallengeProduct[] }>
  | Readonly<{ status: "error"; message: string }>;

interface LandingCatalogProps {
  /** Signed-in visitors continue straight to the live checkout for the selected product. */
  readonly signedIn: boolean;
}

const HEADING = "Choose your account size";
const DESCRIPTION = (
  <p>
    Pick a weekly evaluation account. Fees and rules below come from the live Prop Venturas catalog.
  </p>
);

function Disclosure() {
  return (
    <p>
      Evaluation accounts are simulated trading accounts. Trading carries risk and past results do
      not guarantee future performance. Read the{" "}
      <Link to={policyPath("RISK_DISCLOSURE")}>Risk Disclosure</Link> and{" "}
      <Link to={policyPath("TERMS")}>Terms</Link> before you buy.
    </p>
  );
}

function CatalogShell({
  children,
  busy = false,
}: {
  readonly children: ReactNode;
  readonly busy?: boolean;
}) {
  return (
    <div id="challenges" className="landing-catalog" aria-busy={busy}>
      {children}
    </div>
  );
}

function CatalogMessage({
  title,
  children,
  onRetry,
  retryLabel,
  role,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onRetry: () => void;
  readonly retryLabel: string;
  readonly role: "alert" | "status";
}) {
  return (
    <section className="pv-selector landing-catalog-state" aria-labelledby="landing-catalog-title">
      <div className="pv-selector__inner">
        <div className="pv-selector__head">
          <p className="pv-selector__eyebrow">Challenges</p>
          <h2 className="pv-selector__heading" id="landing-catalog-title">
            {HEADING}
          </h2>
        </div>
        <div className="landing-catalog-message" role={role}>
          <p className="landing-catalog-message__title">{title}</p>
          <p>{children}</p>
          <button type="button" className="landing-catalog-retry" onClick={onRetry}>
            <RefreshCwIcon aria-hidden="true" />
            {retryLabel}
          </button>
        </div>
        <div className="pv-selector__disclosure">
          <Disclosure />
        </div>
      </div>
    </section>
  );
}

function CatalogSkeleton() {
  return (
    <section className="pv-selector landing-catalog-state" aria-labelledby="landing-catalog-title">
      <div className="pv-selector__inner">
        <div className="pv-selector__head">
          <p className="pv-selector__eyebrow">Challenges</p>
          <h2 className="pv-selector__heading" id="landing-catalog-title">
            {HEADING}
          </h2>
        </div>
        <p className="pv-visually-hidden" role="status" aria-live="polite">
          Loading challenge accounts
        </p>
        <div className="landing-skeleton" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((index) => (
            <span className="landing-skeleton__card" key={index} />
          ))}
        </div>
      </div>
    </section>
  );
}

export function LandingCatalog({ signedIn }: LandingCatalogProps) {
  const [retryKey, setRetryKey] = useState(0);
  const [state, setState] = useState<CatalogState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void listChallengeProducts()
      .then((products) => {
        if (active) setState({ status: "success", products });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          status: "error",
          message:
            error instanceof ApiClientError && error.status === 0
              ? "The challenge catalog is temporarily unreachable."
              : "The challenge catalog could not be loaded.",
        });
      });
    return () => {
      active = false;
    };
  }, [retryKey]);

  const model = useMemo(
    () => (state.status === "success" ? buildSelectorModel(state.products) : null),
    [state],
  );
  const retry = () => setRetryKey((key) => key + 1);

  if (state.status === "loading") {
    return (
      <CatalogShell busy>
        <CatalogSkeleton />
      </CatalogShell>
    );
  }

  if (state.status === "error") {
    return (
      <CatalogShell>
        <CatalogMessage
          title="Challenge catalog unavailable"
          onRetry={retry}
          retryLabel="Retry"
          role="alert"
        >
          {state.message} The rest of the page remains available.
        </CatalogMessage>
      </CatalogShell>
    );
  }

  if (model === null || model.plans.length === 0) {
    return (
      <CatalogShell>
        <CatalogMessage
          title="No challenges are currently available"
          onRetry={retry}
          retryLabel="Refresh catalog"
          role="status"
        >
          Account sizes will appear here when the live catalog has accounts available.
        </CatalogMessage>
      </CatalogShell>
    );
  }

  return (
    <CatalogShell>
      <AccountSizeSelector
        plans={model.plans}
        tiers={model.tiers}
        rules={model.rules}
        eyebrow="Challenges"
        heading={HEADING}
        description={
          model.hasUnavailable ? (
            <>
              {DESCRIPTION}
              <p>Some account sizes are currently unavailable and are not shown.</p>
            </>
          ) : (
            DESCRIPTION
          )
        }
        disclosure={<Disclosure />}
        renderCta={({ className, children, selection }) => {
          const product = model.products.get(selectionKey(selection));
          const to =
            signedIn && product !== undefined
              ? `/app/challenges/${encodeURIComponent(product.id)}/checkout`
              : signedIn
                ? "/app/challenges"
                : "/register";
          return (
            <Link className={className} to={to}>
              {children}
            </Link>
          );
        }}
      />
    </CatalogShell>
  );
}
