import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AUTH_MODE } from '../lib/env';
import { authAPI, setAuthTokenProvider } from '../services/api';
import { BayLoader } from '../components/kit/Loaders';
import BetterAuthIdentity from './BetterAuthIdentity';
import { useIdentity } from './identity';
import { isSuspendedError, userFromMe, userFromProfile } from '../lib/session';

// Only fetched when the build has a Clerk publishable key.
const ClerkIdentity = lazy(() => import('../lib/clerk/ClerkIdentity'));

const AuthContext = createContext(null);

// Clerk sign-ins read /api/v1/me, where MongoDB decides role and status.
// Better Auth sign-ins keep /account/profile, which every deployed API
// version has, until Better Auth is removed (issue #24).
const fetchProfile = async (provider) => {
  if (provider === 'clerk') return userFromMe((await authAPI.getMe()).data);
  return userFromProfile((await authAPI.getProfile()).data);
};

/** Loads ParkSmart's profile for whoever the identity provider signed in. */
export function AuthStateProvider({ children }) {
  const identity = useIdentity();
  const { provider, isLoaded, isSignedIn, key, getToken } = identity;
  const [user, setUser] = useState(null);
  const [suspended, setSuspended] = useState(false);
  const [profilePending, setProfilePending] = useState(true);

  // Registered before the profile effect below, so /me already carries the
  // token (effects in one component run in order).
  useEffect(() => {
    setAuthTokenProvider(getToken);
    return () => setAuthTokenProvider(null);
  }, [getToken]);

  useEffect(() => {
    if (!isLoaded) return undefined;
    if (!isSignedIn) {
      setUser(null);
      setSuspended(false);
      setProfilePending(false);
      return undefined;
    }
    let current = true;
    setProfilePending(true);
    fetchProfile(provider)
      .then((next) => {
        if (!current) return;
        setUser(next);
        setSuspended(false);
      })
      .catch((error) => {
        if (!current) return;
        setUser(null);
        setSuspended(isSuspendedError(error));
      })
      .finally(() => {
        if (current) setProfilePending(false);
      });
    return () => {
      current = false;
    };
  }, [provider, isLoaded, isSignedIn, key]);

  const refreshUser = useCallback(async () => {
    const next = await fetchProfile(provider);
    setUser(next);
    return next;
  }, [provider]);

  const value = useMemo(() => {
    // Clerk draws its own sign-in and sign-up forms, so only Better Auth
    // offers these.
    const login = identity.signIn
      ? async (credentials) => {
          await identity.signIn(credentials);
          return refreshUser();
        }
      : undefined;
    const register = identity.signUp
      ? async (details) => {
          await identity.signUp(details);
          return refreshUser();
        }
      : undefined;
    const logout = async () => {
      try {
        await identity.signOut();
      } finally {
        setUser(null);
        setSuspended(false);
      }
    };

    return {
      user,
      provider,
      suspended,
      login,
      register,
      logout,
      refreshUser,
      loading: !isLoaded || profilePending,
      isAdmin: ['admin', 'super_admin'].includes(user?.role),
      isSuperAdmin: user?.role === 'super_admin',
      isApprovedVendor: user?.role === 'vendor' && user?.vendorProfile?.vendorStatus === 'active',
    };
  }, [identity, user, provider, suspended, isLoaded, profilePending, refreshUser]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

const FullPageLoader = () => (
  <div className="grid min-h-screen place-items-center">
    <BayLoader />
  </div>
);

export const AuthProvider = ({ children }) => {
  const state = <AuthStateProvider>{children}</AuthStateProvider>;
  if (AUTH_MODE === 'clerk') {
    return (
      <Suspense fallback={<FullPageLoader />}>
        <ClerkIdentity>{state}</ClerkIdentity>
      </Suspense>
    );
  }
  return <BetterAuthIdentity>{state}</BetterAuthIdentity>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
};
