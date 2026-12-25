import type { ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  className?: string;
}

export function Card({ children, className = '' }: CardProps) {
  return (
    <section
      className={`rounded-2xl border border-slate-800/85 bg-gradient-to-b from-[#0D162E]/95 via-[#0A1123]/95 to-[#070C1A]/95 p-4 shadow-[0_14px_34px_-12px_rgba(0,0,0,0.65)] ring-1 ring-white/[0.06] sm:p-5 ${className}`}
    >
      {children}
    </section>
  );
}
