import { useState } from 'react';
import { AuthModal } from './components/AuthModal';
import { Header } from './components/Header';
import { AuthProvider } from './context/AuthContext';
import { MatchCentrePage } from './pages/MatchCentrePage';

function AppShell() {
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');

  const openAuth = (mode: 'login' | 'signup') => {
    setAuthMode(mode);
    setAuthModalOpen(true);
  };

  return (
    <div className="min-h-svh bg-slate-950 text-slate-100">
      <Header onOpenAuth={openAuth} />

      <main className="mx-auto max-w-5xl px-4 py-5 sm:px-6 sm:py-7 xl:max-w-7xl">
        <MatchCentrePage onOpenAuth={openAuth} />
      </main>

      {authModalOpen && (
        <AuthModal
          key={authMode}
          isOpen={authModalOpen}
          initialMode={authMode}
          onClose={() => setAuthModalOpen(false)}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
