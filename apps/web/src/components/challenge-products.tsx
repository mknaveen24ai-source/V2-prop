import { useEffect, useState } from "react";
import { ArrowRightIcon, RefreshCwIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiClientError } from "../lib/api-client";
import { formatCurrencyDecimal } from "../lib/decimal-display";
import { requestErrorMessage } from "../lib/form-utils";
import { listChallengeProducts, type ChallengeProduct } from "../lib/public-api";

type ChallengeProductsState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; products: readonly ChallengeProduct[] }>
  | Readonly<{ status: "error"; message: string }>;

function trimDecimal(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/0+$/, "").replace(/\.$/, "");
}

function modelLabel(model: ChallengeProduct["model"]): string {
  if (model === "ONE_STEP") return "One-step challenge";
  if (model === "TWO_STEP") return "Two-step challenge";
  return "Three-step challenge";
}

function ChallengeProductRow({
  product,
  index,
}: {
  readonly product: ChallengeProduct;
  readonly index: number;
}) {
  return (
    <article className="landing-program-row">
      <span className="landing-row-number">{String(index + 1).padStart(2, "0")}</span>
      <div className="landing-program-main">
        <h3>{modelLabel(product.model)}</h3>
        <p className="landing-program-size">
          {formatCurrencyDecimal(product.accountSize, product.currency)} account
        </p>
        <dl className="landing-program-facts">
          <div>
            <dt>Daily loss</dt>
            <dd>{trimDecimal(product.dailyLossPercent)}%</dd>
          </div>
          <div>
            <dt>Max drawdown</dt>
            <dd>{trimDecimal(product.maxDrawdownPercent)}%</dd>
          </div>
          <div>
            <dt>Phase duration</dt>
            <dd>{product.phaseDurationDays} days</dd>
          </div>
          {product.phases.map((phase) => (
            <div key={phase.phase}>
              <dt>Phase {phase.phase}</dt>
              <dd>{trimDecimal(phase.profitTargetPercent)}% target</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="landing-program-action">
        <span>Base price</span>
        <strong>{formatCurrencyDecimal(product.basePrice, product.currency)}</strong>
        <Link to="/register" aria-label={"Create trader account for " + modelLabel(product.model)}>
          Create trader account <ArrowRightIcon aria-hidden="true" />
        </Link>
      </div>
    </article>
  );
}

export function ChallengeProducts() {
  const [retryKey, setRetryKey] = useState(0);
  const [state, setState] = useState<ChallengeProductsState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });

    void listChallengeProducts()
      .then((products) => {
        if (active) setState({ status: "success", products });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const message =
          error instanceof ApiClientError && error.status === 0
            ? "Challenge products are temporarily unreachable."
            : requestErrorMessage(error);
        setState({ status: "error", message });
      });

    return () => {
      active = false;
    };
  }, [retryKey]);

  return (
    <div className="landing-catalog" aria-busy={state.status === "loading"}>
      <p className="sr-only" role="status" aria-live="polite">
        {state.status === "loading" ? "Loading challenge products" : ""}
      </p>
      {state.status === "loading" ? (
        <div className="landing-catalog-loading" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div key={index}>
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : null}
      {state.status === "error" ? (
        <div className="landing-catalog-state" role="alert">
          <h3>Challenge catalog unavailable</h3>
          <p>{state.message} The rest of the platform remains available.</p>
          <button type="button" onClick={() => setRetryKey((key) => key + 1)}>
            <RefreshCwIcon aria-hidden="true" /> Retry
          </button>
        </div>
      ) : null}
      {state.status === "success" && state.products.length === 0 ? (
        <div className="landing-catalog-state">
          <h3>No challenges are currently available</h3>
          <p>Product availability will appear here when the catalog is active.</p>
          <button type="button" onClick={() => setRetryKey((key) => key + 1)}>
            <RefreshCwIcon aria-hidden="true" /> Refresh catalog
          </button>
        </div>
      ) : null}
      {state.status === "success" && state.products.length > 0 ? (
        <div className="landing-program-list">
          {state.products.map((product, index) => (
            <ChallengeProductRow key={product.id} product={product} index={index} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
