import { useId, type ReactNode } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Skeleton } from "@propfirm/ui/components/skeleton";

export interface TabDefinition<T extends string> {
  readonly id: T;
  readonly label: string;
}

/** Roving tab strip; the active tab is mirrored in the URL by the caller so back/refresh keep it. */
export function TabStrip<T extends string>({
  label,
  tabs,
  active,
  panelId,
  onSelect,
}: {
  label: string;
  tabs: readonly TabDefinition<T>[];
  active: T;
  panelId: string;
  onSelect: (id: T) => void;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-2">
      {tabs.map((tab) => (
        <Button
          key={tab.id}
          role="tab"
          id={`${panelId}-tab-${tab.id}`}
          aria-selected={active === tab.id}
          aria-controls={panelId}
          variant={active === tab.id ? "default" : "outline"}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );
}

/** An unset configuration value. Unset is not zero, not false and not a default. */
export function Unset() {
  return <em className="text-muted-foreground">Unset</em>;
}

export function LoadingBlock() {
  return (
    <div role="status" aria-label="Loading data" className="space-y-3">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

export function LabeledInput({
  label,
  value,
  onChange,
  disabled = false,
  placeholder,
  type = "text",
  inputMode,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  type?: string;
  inputMode?: "decimal" | "numeric" | "text";
  maxLength?: number;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        inputMode={inputMode}
        maxLength={maxLength}
        step={type === "datetime-local" ? "1" : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function LabeledSelect({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function CheckGroup<T extends string>({
  legend,
  options,
  selected,
  onChange,
  hint,
}: {
  legend: string;
  options: readonly { value: T; label: string }[];
  selected: readonly T[];
  onChange: (next: T[]) => void;
  hint?: ReactNode;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((option) => (
          <label key={option.value} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(option.value)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, option.value]
                    : selected.filter((item) => item !== option.value),
                )
              }
            />
            {option.label}
          </label>
        ))}
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </fieldset>
  );
}
