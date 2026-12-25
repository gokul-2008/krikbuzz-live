import { LogIn, LogOut, Radio, ShieldCheck, User as UserIcon } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { Button } from './ui/Button';

export interface HeaderProps {
  onOpenAuth: (mode: 'login' | 'signup') => void;
}

export function Header({ onOpenAuth }: HeaderProps) {
  const { user, isAuthenticated, isLoading, logout } = useAuth();

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6 xl:max-w-7xl">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
            <Radio className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <span className="block text-base font-bold tracking-tight text-white sm:text-lg">
              Krikbuzz <span className="text-emerald-400">Live</span>
            </span>
            <span className="hidden text-xs text-slate-400 sm:block">
              Real-Time AI Cricket Match Centre
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isLoading ? (
            <span className="text-xs text-slate-400">Checking session...</span>
          ) : isAuthenticated && user ? (
            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs">
                {user.role === 'ADMIN' ? (
                  <ShieldCheck className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                ) : (
                  <UserIcon className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                )}
                <span className="max-w-[110px] truncate font-medium text-slate-100 sm:max-w-[160px]">
                  {user.name}
                </span>
                {user.role === 'ADMIN' && (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                    Admin
                  </span>
                )}
              </div>
              <Button variant="ghost" size="sm" onClick={logout} aria-label="Log out">
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Log out</span>
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenAuth('login')}>
                <LogIn className="h-4 w-4" aria-hidden="true" />
                <span>Log in</span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => onOpenAuth('signup')}>
                Sign up
              </Button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
