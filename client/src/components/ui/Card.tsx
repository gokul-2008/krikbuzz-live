import type { ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  className?: string;
}

export function Card({ children, className = '' }: CardProps) {
  return (
    <section
      className={`rounded-2xl border border-slate-800/90 bg-gradient-to-b from-[#0C1428]/95 to-[#080E1E]/95 p-4 shadow-xl shadow-black/30 ring-1 ring-white/5 sm:p-5 ${className}`}
    >
      {children}
    </section>
  );
}
