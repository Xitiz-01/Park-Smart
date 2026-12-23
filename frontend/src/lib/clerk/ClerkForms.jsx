import { SignIn, SignUp } from '@clerk/react';
import { useLocation } from 'react-router';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/context/AuthContext';

const Pending = () => (
  <div className="grid place-items-center py-16">
    <Spinner className="size-6 text-text-muted" />
  </div>
);

// Clerk's own sign-in and sign-up forms, inside ParkSmart's AuthShell. Both
// finish back on the same page with the same `?redirect=`, where GuestRoute
// sends the person on once their ParkSmart profile has loaded. Until then
// (and while Clerk itself loads) they see a spinner, not a signed-in form.
export function ClerkSignIn() {
  const { loading } = useAuth();
  const { search } = useLocation();
  if (loading) return <Pending />;
  return <SignIn routing="path" path="/login" signUpUrl={`/register${search}`} forceRedirectUrl={`/login${search}`} />;
}

export function ClerkSignUp() {
  const { loading } = useAuth();
  const { search } = useLocation();
  if (loading) return <Pending />;
  return (
    <SignUp routing="path" path="/register" signInUrl={`/login${search}`} forceRedirectUrl={`/register${search}`} />
  );
}
