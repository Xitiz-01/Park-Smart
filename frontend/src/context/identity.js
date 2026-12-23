import { createContext, useContext } from 'react';

/**
 * Who the identity provider says is signed in. Each provider (Better Auth,
 * Clerk) supplies the same shape, so AuthContext doesn't care which one runs:
 *
 * - provider: 'better-auth' | 'clerk'
 * - isLoaded: false until the provider knows whether anyone is signed in
 * - isSignedIn: boolean
 * - key: changes when a different person signs in (refetches the profile)
 * - getToken: () => Promise<string | null>, null for cookie sessions
 * - signOut: () => Promise<void>
 * - signIn / signUp: email and password forms (Better Auth only; Clerk
 *   renders its own forms)
 * - refresh: () => Promise<void>, re-reads the provider session (optional)
 */
export const IdentityContext = createContext(null);

export const useIdentity = () => {
  const identity = useContext(IdentityContext);
  if (!identity) throw new Error('useIdentity must be used inside an identity provider');
  return identity;
};
