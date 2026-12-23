import { useMemo } from 'react';
import { authClient } from '../lib/authClient';
import { IdentityContext } from './identity';

const authError = (error, fallback) => {
  const normalized = new Error(error?.message || fallback);
  normalized.code = error?.code;
  normalized.status = error?.status;
  return normalized;
};

// Better Auth: a session cookie and ParkSmart's own email and password forms.
export default function BetterAuthIdentity({ children }) {
  const { data: session, isPending, refetch } = authClient.useSession();
  const userId = session?.user?.id ?? null;

  const identity = useMemo(
    () => ({
      provider: 'better-auth',
      isLoaded: !isPending,
      isSignedIn: Boolean(userId),
      key: userId,
      getToken: null,
      refresh: () => refetch(),
      signIn: async ({ email, password }) => {
        const result = await authClient.signIn.email({ email: email.trim(), password });
        if (result.error) throw authError(result.error, 'Login failed');
        await refetch();
      },
      signUp: async ({ name, email, phone, password }) => {
        const result = await authClient.signUp.email({
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          password,
        });
        if (result.error) throw authError(result.error, 'Registration failed');
        await refetch();
      },
      signOut: async () => {
        try {
          await authClient.signOut();
        } finally {
          await refetch();
        }
      },
    }),
    [isPending, userId, refetch],
  );

  return <IdentityContext.Provider value={identity}>{children}</IdentityContext.Provider>;
}
