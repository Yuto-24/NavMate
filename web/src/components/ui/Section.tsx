import type { ComponentProps, ReactNode } from "react";

type SectionProps = ComponentProps<"section"> & {
  title: string;
  actions?: ReactNode;
};

export function Section({ title, actions, children, className = "", ...props }: SectionProps) {
  return (
    <section className={("ui-section " + className).trim()} {...props}>
      <header className="ui-section-heading">
        <h2>{title}</h2>
        {actions}
      </header>
      <div className="ui-section-body">{children}</div>
    </section>
  );
}
