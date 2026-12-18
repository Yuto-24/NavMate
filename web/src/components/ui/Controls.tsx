import type { ComponentProps } from "react";

type ButtonProps = ComponentProps<"button">;
type InputProps = ComponentProps<"input">;

function classes(base: string, extra?: string) {
  return extra ? base + " " + extra : base;
}

export function Button({ variant = "secondary", size, className, ...props }: ButtonProps & {
  size?: "large";
  variant?: "primary" | "secondary" | "danger" | "plain" | "outline";
}) {
  const base = variant === "outline" ? "secondary-button orange-outline" : variant + "-button";
  return <button type="button" className={classes(size === "large" ? base + " button-large" : base, className)} {...props} />;
}

export function IconButton({ className, ...props }: ButtonProps & { "aria-label": string }) {
  return <button type="button" className={classes("icon-button", className)} {...props} />;
}

export function Input({ className, ...props }: InputProps) {
  return <input className={classes("ui-input", className)} {...props} />;
}

export function Checkbox({ className, ...props }: Omit<InputProps, "type">) {
  return <input type="checkbox" className={classes("ui-checkbox", className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select className={classes("ui-select", className)} {...props} />;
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
  label, name, options, value, onChange, disabled, className,
}: {
  label: string;
  name: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return <div className={classes("ui-segments", className)} role="radiogroup" aria-label={label}>
    {options.map(option => (
      <label key={String(option.value)}>
        <input type="radio" name={name} value={String(option.value)} checked={value === option.value}
          disabled={disabled} onChange={() => onChange(option.value)} />
        <span>{option.label}</span>
      </label>
    ))}
  </div>;
}
