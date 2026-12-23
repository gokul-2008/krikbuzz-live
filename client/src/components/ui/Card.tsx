import type { ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  className?: string;
}

export function Card({ children, className = '' }: CardProps) {
  return (
    <section
      className={`rounded-2xl border border-slate-800/90 bg-slate-900/90 p-4 shadow-lg shadow-black/20 sm:p-5 ${className}`}
    >
      {children}
    </section>
  );
}
