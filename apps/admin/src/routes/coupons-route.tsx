import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@propfirm/ui/components/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@propfirm/ui/components/select";
import { Notice, ResourcePanel, Status } from "../components/ui";
import { useResource, errorMessage } from "../hooks/use-resource";
import { reauthenticateAdmin } from "../lib/governance-api";
import {
  estimateCoupon,
  listCoupons,
  couponCatalog,
  couponDetail,
  couponHistory,
  couponDraft,
  emptyCoupon,
  emptyRollingCoupon,
  isRollingCoupon,
  saveCoupon,
  couponAction,
  type Coupon,
  type CouponDraft,
  type CouponCatalog,
} from "../lib/coupon-api";
function CouponUtcDate({ value }: { value: string | null }) {
  return value ? (
    <time dateTime={value}>
      {new Date(value).toISOString().replace("T", " ").replace(".000Z", " UTC")}
    </time>
  ) : (
    <span>Not set</span>
  );
}
function usd(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return `$${whole?.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}
function choices(values: string[], value: string, checked: boolean) {
  return checked ? [...new Set([...values, value])] : values.filter((v) => v !== value);
}
function TextField({
  label,
  id,
  value,
  onChange,
  type = "text",
  required = false,
  readOnly = false,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (s: string) => void;
  type?: string;
  required?: boolean;
  readOnly?: boolean;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type={type}
        autoComplete={type === "password" ? "current-password" : undefined}
        step={type === "datetime-local" ? "1" : undefined}
        value={value}
        required={required}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
function Check({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <Field orientation="horizontal">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
    </Field>
  );
}
function CouponForm({
  initial,
  catalog,
  onClose,
  onSaved,
  id,
}: {
  initial: CouponDraft;
  catalog: CouponCatalog[];
  onClose: () => void;
  onSaved: () => void;
  id?: string;
}) {
  const [allowlistText, setAllowlistText] = useState(initial.terms.customerIds.join(", "));
  const [form, setForm] = useState(initial),
    [password, setPassword] = useState(""),
    [totp, setTotp] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const guard = useRef(false);
  /** A rolling campaign has no Monday period: calendar fields and wording are not shown for it. */
  const rolling = form.weeklyPeriodStart === null;
  const set = <K extends keyof CouponDraft>(k: K, v: CouponDraft[K]) => {
    setEstimates([]);
    setForm((f) => ({ ...f, [k]: v }));
  };
  const terms = <K extends keyof CouponDraft["terms"]>(k: K, v: CouponDraft["terms"][K]) =>
    setForm((f) => ({ ...f, terms: { ...f.terms, [k]: v } }));
  const [estimates, setEstimates] = useState<Awaited<ReturnType<typeof estimateCoupon>>>([]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void estimateCoupon(
        { discountType: form.discountType, discountValue: form.discountValue, terms: form.terms },
        controller.signal,
      )
        .then((p) => {
          if (!controller.signal.aborted) setEstimates(p);
        })
        .catch(() => {
          if (!controller.signal.aborted) setEstimates([]);
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [form.discountType, form.discountValue, form.terms]);
  const privileged =
    (form.discountType === "PERCENTAGE" && /^100(?:\.0+)?$/.test(form.discountValue)) ||
    estimates.some((p) => p.free);
  async function preview() {
    setError(null);
    try {
      setEstimates(await estimateCoupon(form));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (guard.current) return;
    if (
      !window.confirm(
        `${id ? "Update" : "Create"} campaign ${form.code}? Existing invoices retain their original terms.`,
      )
    )
      return;
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      const prices = await estimateCoupon(form);
      setEstimates(prices);
      const needsApproval = prices.some((p) => p.free);
      if (needsApproval && (!password || !totp))
        throw new Error(
          "Super Admin password and authenticator code are required for a free grant.",
        );
      const proof = needsApproval
        ? await reauthenticateAdmin(
            form.terms.purposes.includes("FUNDED_UNLOCK")
              ? "COUPON_FUNDED_UNLOCK"
              : "COUPON_FREE_GRANT",
            password,
            totp,
          )
        : undefined;
      setPassword("");
      setTotp("");
      await saveCoupon(form, id, proof);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      guard.current = false;
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>{id ? "Edit campaign" : "Create campaign"}</h2>
        </CardTitle>
        <CardDescription>
          {rolling
            ? "Applies to one subscription invoice. One redemption per customer."
            : "Applies to one weekly payment only. One redemption per customer."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void submit(e)}>
          <fieldset disabled={busy} className="min-w-0">
            <FieldGroup>
              {error && (
                <Notice title="Campaign could not be saved" variant="destructive">
                  {error}
                </Notice>
              )}
              <FieldSet>
                <FieldLegend>Coupon details</FieldLegend>
                <FieldGroup className="md:grid md:grid-cols-2">
                  <TextField
                    id="campaign-name"
                    label="Campaign name"
                    required
                    value={form.campaignName}
                    onChange={(v) => set("campaignName", v)}
                  />
                  <TextField
                    id="coupon-code"
                    label="Coupon code"
                    readOnly={!!id}
                    required
                    value={form.code}
                    onChange={(v) => set("code", v)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!!id}
                    onClick={() => {
                      const bytes = crypto.getRandomValues(new Uint8Array(12));
                      set(
                        "code",
                        Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
                          .join("")
                          .toUpperCase(),
                      );
                    }}
                  >
                    Generate secure code
                  </Button>
                  <Field>
                    <FieldLabel htmlFor="coupon-description">Customer description</FieldLabel>
                    <Textarea
                      id="coupon-description"
                      value={form.description}
                      onChange={(e) => set("description", e.target.value)}
                    />
                  </Field>
                </FieldGroup>
              </FieldSet>
              <FieldSet>
                <FieldLegend>Discount</FieldLegend>
                <FieldGroup className="md:grid md:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="discount-type">Discount type</FieldLabel>
                    <Select
                      value={form.discountType}
                      onValueChange={(v) => set("discountType", v as "PERCENTAGE" | "FIXED")}
                    >
                      <SelectTrigger id="discount-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="PERCENTAGE">Percentage</SelectItem>
                          <SelectItem value="FIXED">Fixed USD</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <TextField
                    id="discount-value"
                    label={
                      form.discountType === "PERCENTAGE"
                        ? "Discount percent (1–100)"
                        : "Discount USD"
                    }
                    required
                    value={form.discountValue}
                    onChange={(v) => set("discountValue", v)}
                  />
                </FieldGroup>
                {/^100(?:\.0+)?$/.test(form.discountValue) &&
                  form.discountType === "PERCENTAGE" && (
                    <Notice title="Free evaluation">
                      Eligible initial purchases require no cryptocurrency payment.
                      {rolling ? "" : " Trading starts next Monday 00:00 UTC."}
                    </Notice>
                  )}
                <p className="text-sm text-muted-foreground">
                  Discounts are capped at the authoritative price. Any discount covering a full
                  eligible price requires Super Admin reauthentication.
                </p>
              </FieldSet>
              {estimates.length > 0 && (
                <Notice title="Server price preview">
                  {estimates.map((p) => (
                    <p key={p.productId}>
                      {usd(p.accountSize)} account: regular {usd(p.baseAmount)} − discount{" "}
                      {usd(p.discountAmount)} = {usd(p.finalAmount)} {p.free ? "· free grant" : ""}
                    </p>
                  ))}
                </Notice>
              )}
              <FieldSet>
                <FieldLegend>Eligibility</FieldLegend>
                <FieldGroup>
                  <Check
                    id="all-products"
                    label="All eligible active weekly products"
                    checked={form.terms.allActiveProducts}
                    onChange={(v) => terms("allActiveProducts", v)}
                  />
                  {!form.terms.allActiveProducts &&
                    catalog.map((p) => (
                      <Check
                        key={p.id}
                        id={`product-${p.id}`}
                        label={`${p.model_name} · ${usd(p.account_size)} account · ${usd(p.base_price)}/week`}
                        checked={form.terms.productIds.includes(p.id)}
                        onChange={(v) =>
                          terms("productIds", choices(form.terms.productIds, p.id, v))
                        }
                      />
                    ))}
                  <FieldSet>
                    <FieldLegend>
                      Account sizes (empty means all selected active products)
                    </FieldLegend>
                    <FieldGroup className="md:grid md:grid-cols-2">
                      {[...new Set(catalog.map((p) => p.account_size))].map((size) => (
                        <Check
                          key={size}
                          id={`size-${size}`}
                          label={usd(size)}
                          checked={form.terms.accountSizes.includes(size)}
                          onChange={(v) =>
                            terms("accountSizes", choices(form.terms.accountSizes, size, v))
                          }
                        />
                      ))}
                    </FieldGroup>
                  </FieldSet>
                  <FieldSet>
                    <FieldLegend>Eligible payment purposes</FieldLegend>
                    <FieldGroup>
                      {[
                        ["SUBSCRIPTION_PURCHASE", "Initial evaluation"],
                        ["SUBSCRIPTION_RENEWAL", "Evaluation or funded renewal"],
                        ["FUNDED_UNLOCK", "Funded unlock (3× base retained)"],
                      ]
                        .filter(([purpose]) => !rolling || purpose !== "FUNDED_UNLOCK")
                        .map(([purpose, label]) => (
                          <Check
                            key={purpose}
                            id={`purpose-${purpose}`}
                            label={label!}
                            checked={form.terms.purposes.includes(purpose!)}
                            onChange={(v) =>
                              terms("purposes", choices(form.terms.purposes, purpose!, v))
                            }
                          />
                        ))}
                    </FieldGroup>
                  </FieldSet>
                  <FieldGroup className="md:grid md:grid-cols-2">
                    <TextField
                      id="global-limit"
                      label="Maximum uses across all customers (optional)"
                      type="number"
                      value={form.globalUsageLimit === null ? "" : String(form.globalUsageLimit)}
                      onChange={(v) => set("globalUsageLimit", v ? Number(v) : null)}
                    />
                  </FieldGroup>
                </FieldGroup>
              </FieldSet>
              <FieldSet>
                <FieldLegend>
                  {rolling ? "Redemption window" : "Weekly period and redemption window"}
                </FieldLegend>
                <FieldGroup className="md:grid md:grid-cols-2">
                  {form.weeklyPeriodStart !== null && (
                    <Field>
                      <FieldLabel htmlFor="weekly-period">
                        Weekly period starts (Monday UTC)
                      </FieldLabel>
                      <Input
                        id="weekly-period"
                        type="date"
                        required
                        disabled={!!id}
                        value={form.weeklyPeriodStart.slice(0, 10)}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          const period = new Date(`${e.target.value}T00:00:00Z`);
                          setForm((f) => ({
                            ...f,
                            weeklyPeriodStart: period.toISOString(),
                            startsAt: new Date(period.getTime() - 2 * 86400000).toISOString(),
                            expiresAt: period.toISOString(),
                          }));
                        }}
                      />
                    </Field>
                  )}
                  <TextField
                    id="starts"
                    label="Campaign starts UTC"
                    required
                    type="datetime-local"
                    value={form.startsAt ? new Date(form.startsAt).toISOString().slice(0, 19) : ""}
                    onChange={(v) => set("startsAt", v ? new Date(`${v}Z`).toISOString() : "")}
                  />
                  <TextField
                    id="ends"
                    label="Campaign ends UTC (exclusive)"
                    required
                    type="datetime-local"
                    value={
                      form.expiresAt ? new Date(form.expiresAt).toISOString().slice(0, 19) : ""
                    }
                    onChange={(v) => set("expiresAt", v ? new Date(`${v}Z`).toISOString() : "")}
                  />
                </FieldGroup>
                <p className="text-sm text-muted-foreground">
                  {rolling
                    ? "The campaign redeems on any weekday between its start and its exclusive end. Already-issued invoices keep their price and provider validity."
                    : "Choose a Monday UTC period. Start and end must fall within its preceding Saturday 00:00–Monday 00:00 UTC payment window. The end is exclusive. Create a new coupon for a different week. Already-issued invoices keep their price and provider validity."}
                </p>
              </FieldSet>
              <details>
                <summary className="cursor-pointer">Advanced eligibility and budget</summary>
                <FieldGroup>
                  <TextField
                    id="budget"
                    label="Campaign discount budget USD (optional)"
                    value={form.budget ?? ""}
                    onChange={(v) => set("budget", v || null)}
                  />
                  <FieldSet>
                    <FieldLegend>Renewal account stages</FieldLegend>
                    <FieldGroup>
                      {["EVALUATION", "FUNDED"].map((stage) => (
                        <Check
                          key={stage}
                          id={`renewal-${stage}`}
                          label={`${stage === "EVALUATION" ? "Evaluation" : "Funded"} renewals`}
                          checked={(form.terms.renewalStages ?? ["EVALUATION", "FUNDED"]).includes(
                            stage,
                          )}
                          onChange={(v) =>
                            terms(
                              "renewalStages",
                              choices(
                                form.terms.renewalStages ?? ["EVALUATION", "FUNDED"],
                                stage,
                                v,
                              ),
                            )
                          }
                        />
                      ))}
                    </FieldGroup>
                  </FieldSet>
                  <Check
                    id="first-only"
                    label="First-time customers only (including prior free evaluations)"
                    checked={form.terms.firstPurchaseOnly}
                    onChange={(v) => terms("firstPurchaseOnly", v)}
                  />
                  <Field>
                    <FieldLabel htmlFor="customer-list">
                      Authorized customer UUIDs (optional, comma separated)
                    </FieldLabel>
                    <Textarea
                      id="customer-list"
                      value={allowlistText}
                      onChange={(e) => {
                        setAllowlistText(e.target.value);
                        terms(
                          "customerIds",
                          e.target.value
                            .split(",")
                            .map((v) => v.trim())
                            .filter(Boolean),
                        );
                      }}
                    />
                  </Field>
                </FieldGroup>
              </details>
              <FieldSet>
                <FieldLegend>Security and activation</FieldLegend>
                <FieldGroup>
                  <Check
                    id="draft"
                    label="Save as draft"
                    checked={form.draft}
                    onChange={(v) =>
                      setForm((f) => ({ ...f, draft: v, active: v ? false : f.active }))
                    }
                  />
                  {!form.draft && (
                    <Check
                      id="active"
                      label="Activate campaign"
                      checked={form.active}
                      onChange={(v) => set("active", v)}
                    />
                  )}
                  <TextField
                    id="audit-reason"
                    label="Required audit reason"
                    required
                    value={form.reason}
                    onChange={(v) => set("reason", v)}
                  />
                  {privileged && (
                    <>
                      <Notice title="Privileged promotion approval required">
                        A Super Admin must approve these terms. Free funded unlock uses its own
                        reauthentication scope and preserves independent risk and compliance checks.
                      </Notice>
                      <TextField
                        id="reauth-password"
                        label="Super Admin password"
                        type="password"
                        required
                        value={password}
                        onChange={setPassword}
                      />
                      <TextField
                        id="reauth-totp"
                        label="Authenticator code"
                        required
                        value={totp}
                        onChange={setTotp}
                      />
                    </>
                  )}
                </FieldGroup>
              </FieldSet>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => void preview()}>
                  Preview prices
                </Button>
                <Button type="submit">{busy ? "Saving campaign…" : "Save campaign"}</Button>
                <Button type="button" variant="outline" onClick={onClose}>
                  Cancel
                </Button>
              </div>
            </FieldGroup>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
function CampaignDetails({
  campaign,
  onEdit,
  onClose,
}: {
  campaign: Coupon;
  onEdit: (c: Coupon) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState(0),
    [kind, setKind] = useState<"redemptions" | "audit">("redemptions");
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [detail, rows] = await Promise.all([
        couponDetail(campaign.id, signal),
        couponHistory(campaign.id, kind, page, signal),
      ]);
      return { detail, rows };
    },
    [campaign.id, kind, page],
  );
  const r = useResource(load);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {campaign.campaign_name} · {campaign.code_display}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ResourcePanel loading={r.loading} error={r.error} onRetry={r.reload}>
          {r.data && (
            <>
              <Notice title={`Campaign ${r.data.detail.state}`}>
                <p>{r.data.detail.campaign.description}</p>
                <p>
                  Code {r.data.detail.campaign.code_display} ·{" "}
                  {r.data.detail.campaign.discount_type === "PERCENTAGE"
                    ? `${r.data.detail.campaign.discount_value}%`
                    : usd(r.data.detail.campaign.discount_value)}
                </p>
                <p>
                  Purposes: {r.data.detail.campaign.terms.purposes.join(", ")} ·{" "}
                  {isRollingCoupon(r.data.detail.campaign) ? (
                    "Applies to one subscription invoice. One redemption per customer."
                  ) : (
                    <>
                      Applies to one weekly payment only. One redemption per customer. Weekly period
                      starts: <CouponUtcDate value={r.data.detail.campaign.weekly_period_start} />.
                    </>
                  )}
                </p>
                <p>
                  Campaign window: <CouponUtcDate value={r.data.detail.campaign.starts_at} />{" "}
                  through <CouponUtcDate value={r.data.detail.campaign.expires_at} />.
                </p>
              </Notice>
              <dl className="grid gap-4 sm:grid-cols-3">
                {Object.entries(r.data.detail.stats).map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-sm text-muted-foreground">{k.replaceAll("_", " ")}</dt>
                    <dd>{["discounted", "cash"].includes(k) ? usd(v) : v}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setKind("redemptions");
                    setPage(0);
                  }}
                >
                  Redemption timeline
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setKind("audit");
                    setPage(0);
                  }}
                >
                  Admin edit history
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">{kind}</caption>
                  <thead>
                    <tr>
                      <th className="p-2">Time</th>
                      <th className="p-2">Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.data.rows.map((row) => (
                      <tr key={String(row["id"])}>
                        <td className="p-2 align-top">{String(row["created_at"])}</td>
                        <td className="max-w-xl p-2">
                          <pre className="whitespace-pre-wrap break-words text-xs">
                            {JSON.stringify(row, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!r.data.rows.length && <p>No records for this page.</p>}
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={page === 0}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous history
                </Button>
                <Button
                  variant="outline"
                  disabled={r.data.rows.length < 25}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next history
                </Button>
              </div>
            </>
          )}
        </ResourcePanel>
        <div className="flex gap-2">
          <Button onClick={() => onEdit(campaign)}>Edit campaign</Button>
          <Button variant="outline" onClick={onClose}>
            Close details
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
export function CouponsRoute() {
  const [search, setSearch] = useState(""),
    [state, setState] = useState(""),
    [page, setPage] = useState(0),
    [editing, setEditing] = useState<CouponDraft | null>(null),
    [editId, setEditId] = useState<string>(),
    [selected, setSelected] = useState<Coupon | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [list, catalog] = await Promise.all([
        listCoupons(page, search, state, signal),
        couponCatalog(signal),
      ]);
      return { list, catalog };
    },
    [page, search, state],
  );
  const r = useResource(load);
  function edit(c: Coupon) {
    setEditing(couponDraft(c));
    setEditId(c.id);
    setSelected(null);
  }
  async function action(c: Coupon, kind: "activate" | "deactivate" | "duplicate") {
    // Privileged campaigns use the full edit form so secrets are never collected by prompt().
    if (c.discount_type === "FIXED" || /^100(?:\.0+)?$/.test(c.discount_value)) {
      const draft = couponDraft(c);
      draft.active = kind === "activate";
      draft.draft = kind === "duplicate";
      if (kind === "duplicate") {
        draft.code = "";
        draft.campaignName += " copy";
        delete draft.version;
        setEditId(undefined);
      } else setEditId(c.id);
      setEditing(draft);
      return;
    }
    const reason = window.prompt(`Audit reason to ${kind} ${c.code_display}`);
    if (!reason || guard.current) return;
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      await couponAction(c, kind, reason);
      r.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Coupons</h1>
          <p className="text-muted-foreground">
            Manage weekly promotions, free evaluations, and immutable campaign evidence.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => {
              setEditing(emptyRollingCoupon());
              setEditId(undefined);
              setSelected(null);
            }}
          >
            Create rolling coupon
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setEditing(emptyCoupon());
              setEditId(undefined);
              setSelected(null);
            }}
          >
            Create coupon
          </Button>
        </div>
      </div>
      {error && (
        <Notice title="Action failed" variant="destructive">
          {error}
        </Notice>
      )}
      {editing && r.data && (
        <CouponForm
          key={editId ?? "new"}
          initial={editing}
          catalog={r.data.catalog}
          {...(editId ? { id: editId } : {})}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            r.reload();
          }}
        />
      )}
      {selected && (
        <CampaignDetails campaign={selected} onEdit={edit} onClose={() => setSelected(null)} />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Campaigns</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <FieldGroup className="md:grid md:grid-cols-2">
            <TextField
              label="Search code or campaign"
              id="coupon-search"
              value={search}
              onChange={(v) => {
                setPage(0);
                setSearch(v);
              }}
            />
            <Field>
              <FieldLabel htmlFor="coupon-state">Status</FieldLabel>
              <Select
                value={state || "ALL"}
                onValueChange={(v) => {
                  setPage(0);
                  setState(v === "ALL" ? "" : v);
                }}
              >
                <SelectTrigger id="coupon-state">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {[
                      "ALL",
                      "ACTIVE",
                      "DRAFT",
                      "SCHEDULED",
                      "INACTIVE",
                      "EXPIRED",
                      "EXHAUSTED",
                    ].map((s) => (
                      <SelectItem value={s} key={s}>
                        {s === "SCHEDULED" ? "Upcoming" : s}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          <ResourcePanel loading={r.loading} error={r.error} onRetry={r.reload}>
            {r.data && (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Coupon campaigns</caption>
                    <thead>
                      <tr>
                        {[
                          "Campaign / code",
                          "Discount / scope",
                          "UTC window",
                          "Usage",
                          "Status / modified",
                          "Actions",
                        ].map((v) => (
                          <th className="p-3" key={v}>
                            {v}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {r.data.list.items.map((c) => (
                        <tr className="border-t" key={c.id}>
                          <td className="p-3">
                            <Button variant="link" onClick={() => setSelected(c)}>
                              {c.campaign_name}
                            </Button>
                            <p className="font-mono">{c.code_display}</p>
                            <p className="text-xs">Created by {c.created_by_admin_id}</p>
                          </td>
                          <td className="p-3">
                            {c.discount_type === "PERCENTAGE"
                              ? `${c.discount_value.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")}%`
                              : usd(c.discount_value)}
                            <p>
                              {c.terms.accountSizes.length
                                ? c.terms.accountSizes.map(usd).join(", ")
                                : "Selected active sizes"}
                            </p>
                          </td>
                          <td className="p-3">
                            <CouponUtcDate value={c.starts_at} />
                            <br />
                            <CouponUtcDate value={c.expires_at} />
                          </td>
                          <td className="p-3">
                            {c.usage_count} redeemed
                            <p>
                              {c.global_usage_limit === null
                                ? "No global cap"
                                : `${BigInt(c.global_usage_limit) - BigInt(c.capacity_used ?? c.usage_count)} remaining`}
                            </p>
                            <p>{usd(c.discounted ?? "0")} discounted</p>
                          </td>
                          <td className="p-3">
                            <Status value={c.state} />
                            <p>
                              <CouponUtcDate value={c.updated_at} />
                            </p>
                            <p className="text-xs">
                              {c.updated_by_admin_id ?? c.created_by_admin_id}
                            </p>
                          </td>
                          <td className="p-3">
                            <div className="flex flex-wrap gap-1">
                              <Button variant="outline" size="sm" onClick={() => edit(c)}>
                                Edit
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void action(c, "duplicate")}
                              >
                                Duplicate
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void action(c, c.active ? "deactivate" : "activate")}
                              >
                                {c.active ? "Deactivate" : "Activate"}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!r.data.list.items.length && (
                    <p className="py-6">No campaigns match these filters.</p>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <Button
                    variant="outline"
                    disabled={page === 0}
                    onClick={() => setPage((p) => p - 1)}
                  >
                    Previous
                  </Button>
                  <span>
                    Page {page + 1} · {r.data.list.total} campaigns
                  </span>
                  <Button
                    variant="outline"
                    disabled={r.data.list.nextPage === null}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </>
            )}
          </ResourcePanel>
        </CardContent>
      </Card>
    </div>
  );
}
