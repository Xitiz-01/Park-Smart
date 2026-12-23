import { useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router';
import { ClerkProvider, useAuth } from '@clerk/react';
import { CLERK_PUBLISHABLE_KEY } from '../env';
import { IdentityContext } from '../../context/identity';
import { clerkAppearance } from './appearance';

// Clerk's session, in the shape AuthContext reads. getToken goes through a
// ref so the identity object only changes when someone signs in or out.
function ClerkBridge({ children }) {
  const { isLoaded, isSignedIn, userId, getToken, signOut } = useAuth();
  const clerk = useRef({ getToken, signOut });
  useEffect(() => {
    clerk.current = { getToken, signOut };
  }, [getToken, signOut]);

  const identity = useMemo(
    () => ({
      provider: 'clerk',
      isLoaded,
      isSignedIn: Boolean(isSignedIn),
      key: userId ?? null,
      getToken: () => clerk.current.getToken(),
      signOut: () => clerk.current.signOut(),
    }),
    [isLoaded, isSignedIn, userId],
  );

  return <IdentityContext.Provider value={identity}>{children}</IdentityContext.Provider>;
}

// Loaded only when VITE_CLERK_PUBLISHABLE_KEY is set, so Better Auth builds
// don't download Clerk. Clerk navigates with React Router instead of full
// page loads.
export default function ClerkIdentity({ children }) {
  const navigate = useNavigate();
  return (
    <ClerkProvider
      publishableKey={CLERK_PUBLISHABLE_KEY}
      appearance={clerkAppearance}
      signInUrl="/login"
      signUpUrl="/register"
      afterSignOutUrl="/"
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
    >
      <ClerkBridge>{children}</ClerkBridge>
    </ClerkProvider>
  );
}
