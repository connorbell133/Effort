// The gallery's own layout: a glass section and a labelled sample.
import type { ReactNode } from "react";

export function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-(--space-pad) rounded-panel border border-line bg-surface p-5 shadow-[0_30px_80px_var(--color-shadow)] backdrop-blur-[40px]">
      <header className="flex flex-col gap-1">
        <h2 className="text-title font-medium text-text">{title}</h2>
        <p className="text-fact text-quiet">{note}</p>
      </header>
      {children}
    </section>
  );
}

export function Sample({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-(--space-gap)">
      {children}
      <span className="text-row text-body">{label}</span>
    </div>
  );
}
