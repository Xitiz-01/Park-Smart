import { useState } from 'react';
import { Button } from '@/components/ui/button';
import MinimalShell from '@/components/workspace/MinimalShell';
import { useAuth } from '@/context/AuthContext';

// Shown instead of any signed-in page when the API answers ACCOUNT_SUSPENDED.
// Signing out is the one thing left to do here.
export default function AccountSuspended() {
  const { logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const signOut = async () => {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <MinimalShell>
      <h1 className="font-display text-display-lg font-semibold text-balance">Your account is suspended</h1>
      <p className="mt-4 max-w-prose text-text-muted">
        You can't book or manage parking while it's suspended. An administrator can restore access.
      </p>
      <Button className="mt-8" onClick={signOut} disabled={signingOut}>
        {signingOut ? 'Signing out…' : 'Sign out'}
      </Button>
    </MinimalShell>
  );
}
