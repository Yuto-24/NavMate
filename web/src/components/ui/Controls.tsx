import type { ComponentProps, CSSProperties } from "react";

type ButtonProps = ComponentProps<"button">;
type InputProps = ComponentProps<"input">;

function classes(base: string, extra?: string) {
  return extra ? base + " " + extra : base;
}

export function Button({ variant = "secondary", size, className, ...props }: ButtonProps & {
  size?: "large" | "map" | "import" | "clock" | "table";
  variant?: "action" | "primary" | "secondary" | "danger" | "plain" | "outline";
}) {
  const base = variant === "outline" ? "secondary-button orange-outline"
    : variant === "action" ? "primary-button action-button" : variant + "-button";
  return <button type="button" className={classes(size ? base + " button-" + size : base, className)} {...props} />;
}

export function IconButton({ className, size, tone, ...props }: ButtonProps & {
  "aria-label": string;
  size?: "header" | "map";
  tone?: "muted" | "danger" | "accent" | "primary";
}) {
  return <button type="button" data-tone={tone} className={classes(size ? "icon-button icon-button-" + size : "icon-button", className)} {...props} />;
}

type FieldProps = { density?: "header" | "table" };
export function Input({ className, density, ...props }: InputProps & FieldProps) {
  return <input className={classes("ui-input", className)} data-density={density} {...props} />;
}

export function Checkbox({ className, swatch, contrast, style, ...props }: Omit<InputProps, "type"> & {
  swatch?: string;
  contrast?: boolean;
}) {
  return <input type="checkbox" className={classes("ui-checkbox", className)}
    data-swatch={swatch ? (contrast ? "contrast" : "normal") : undefined}
    style={swatch ? { ...style, "--swatch": swatch } as CSSProperties : style} {...props} />;
}

export function Select({ className, density, ...props }: ComponentProps<"select"> & { density?: FieldProps["density"] | "map" }) {
  return <select className={classes("ui-select", className)} data-density={density} {...props} />;
}

export function TextArea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={classes("ui-textarea", className)} {...props} />;
}

export function ModeCheckbox({ children, className, ...props }: ComponentProps<typeof Checkbox>) {
  return <label className={classes("ui-mode-checkbox", className)}>
    <Checkbox {...props} />
    <span>{children}</span>
  </label>;
}

type Choice = string | number | boolean;
export function SegmentedControl<T extends Choice>({
  label, name, options, value, onChange, disabled, className, size,
}: {
  label: string;
  name: string;
  size?: "large";
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return <div className={classes("ui-segments", className)} data-size={size} role="radiogroup" aria-label={label}>
    {options.map(option => (
      <label key={String(option.value)}>
        <input type="radio" name={name} value={String(option.value)} checked={value === option.value}
          disabled={disabled} onChange={() => onChange(option.value)} />
        <span>{option.label}</span>
      </label>
    ))}
  </div>;
}
