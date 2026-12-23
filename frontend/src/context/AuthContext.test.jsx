import { act, render, screen, waitFor } from '@testing-library/react';
import { AuthStateProvider, useAuth } from './AuthContext';
import { userFromMe } from '../lib/session';
import { IdentityContext } from './identity';
import { authAPI, setAuthTokenProvider } from '../services/api';

vi.mock('../services/api', () => ({
  authAPI: { getMe: vi.fn(), getProfile: vi.fn() },
  setAuthTokenProvider: vi.fn(),
}));

const me = {
  success: true,
  user: {
    id: 'u1',
    email: 'driver@example.com',
    name: 'Dee Driver',
    phone: null,
    role: 'vendor',
    status: 'active',
    emailVerified: true,
    onboarding: { intendedRole: 'vendor', state: 'complete' },
  },
  signedInWith: 'clerk',
  permissions: ['vendor:manage-own'],
  vendor: { businessName: 'Lot Co', verificationStatus: 'approved', vendorStatus: 'active', approved: true },
};

const clerkIdentity = (overrides = {}) => ({
  provider: 'clerk',
  isLoaded: true,
  isSignedIn: true,
  key: 'user_1',
  getToken: vi.fn(async () => 'token'),
  signOut: vi.fn(async () => {}),
  ...overrides,
});

// The latest value Probe saw.
const report = vi.fn();
const seen = {
  get auth() {
    return report.mock.lastCall[0];
  },
};
function Probe() {
  const auth = useAuth();
  report(auth);
  return <p>{auth.loading ? 'loading' : auth.user?.name || (auth.suspended ? 'suspended' : 'signed out')}</p>;
}

const renderWith = (identity) =>
  render(
    <IdentityContext.Provider value={identity}>
      <AuthStateProvider>
        <Probe />
      </AuthStateProvider>
    </IdentityContext.Provider>,
  );

beforeEach(() => vi.clearAllMocks());

test('maps /me to the shape the pages read', () => {
  expect(userFromMe(me)).toMatchObject({
    _id: 'u1',
    id: 'u1',
    isActive: true,
    role: 'vendor',
    vendorProfile: { businessName: 'Lot Co', vendorStatus: 'active' },
    permissions: ['vendor:manage-own'],
    signedInWith: 'clerk',
  });
});

test('a Clerk sign-in registers the token source and loads /api/v1/me', async () => {
  authAPI.getMe.mockResolvedValue({ data: me });
  const identity = clerkIdentity();
  renderWith(identity);

  expect(await screen.findByText('Dee Driver')).toBeInTheDocument();
  expect(setAuthTokenProvider).toHaveBeenCalledWith(identity.getToken);
  expect(authAPI.getProfile).not.toHaveBeenCalled();
  expect(seen.auth.isApprovedVendor).toBe(true);
  // Clerk draws its own forms.
  expect(seen.auth.login).toBeUndefined();
  expect(seen.auth.register).toBeUndefined();
});

test('a suspended account is reported, not treated as signed out', async () => {
  authAPI.getMe.mockRejectedValue({
    response: { status: 403, data: { error: { code: 'ACCOUNT_SUSPENDED' } } },
  });
  renderWith(clerkIdentity());

  expect(await screen.findByText('suspended')).toBeInTheDocument();
  expect(seen.auth.user).toBeNull();
});

test('any other profile failure leaves no user and no suspension', async () => {
  authAPI.getMe.mockRejectedValue({ response: { status: 500, data: {} } });
  renderWith(clerkIdentity());

  expect(await screen.findByText('signed out')).toBeInTheDocument();
  expect(seen.auth.suspended).toBe(false);
});

test('waits for the provider, then shows nobody signed in without calling the API', async () => {
  const { rerender } = renderWith(clerkIdentity({ isLoaded: false, isSignedIn: false, key: null }));
  expect(screen.getByText('loading')).toBeInTheDocument();

  rerender(
    <IdentityContext.Provider value={clerkIdentity({ isSignedIn: false, key: null })}>
      <AuthStateProvider>
        <Probe />
      </AuthStateProvider>
    </IdentityContext.Provider>,
  );
  expect(await screen.findByText('signed out')).toBeInTheDocument();
  expect(authAPI.getMe).not.toHaveBeenCalled();
});

test('Better Auth keeps /account/profile and its own email and password sign-in', async () => {
  authAPI.getProfile.mockResolvedValue({
    data: { user: { _id: 'u2', name: 'Bea', role: 'customer', isActive: true }, vendorProfile: null },
  });
  const signIn = vi.fn(async () => {});
  renderWith({
    provider: 'better-auth',
    isLoaded: true,
    isSignedIn: false,
    key: null,
    getToken: null,
    signIn,
    signUp: vi.fn(),
    signOut: vi.fn(),
  });
  await screen.findByText('signed out');

  let user;
  await act(async () => {
    user = await seen.auth.login({ email: 'bea@example.com', password: 'longenough' });
  });
  expect(signIn).toHaveBeenCalledWith({ email: 'bea@example.com', password: 'longenough' });
  expect(user).toMatchObject({ id: 'u2', status: 'active', vendorProfile: null, signedInWith: 'better-auth' });
  expect(authAPI.getMe).not.toHaveBeenCalled();
  expect(setAuthTokenProvider).toHaveBeenCalledWith(null);
});

test('logout signs out of the provider and clears the user', async () => {
  authAPI.getMe.mockResolvedValue({ data: me });
  const identity = clerkIdentity();
  renderWith(identity);
  await screen.findByText('Dee Driver');

  await act(() => seen.auth.logout());
  expect(identity.signOut).toHaveBeenCalled();
  await waitFor(() => expect(seen.auth.user).toBeNull());
});
