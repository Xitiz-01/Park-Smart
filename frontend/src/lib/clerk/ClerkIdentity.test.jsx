import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { useIdentity } from '../../context/identity';

const clerk = vi.hoisted(() => ({ props: null, auth: null }));
vi.mock('@clerk/react', () => ({
  ClerkProvider: ({ children, ...props }) => {
    clerk.props = props;
    return children;
  },
  useAuth: () => clerk.auth,
}));
vi.mock('../env', () => ({ CLERK_PUBLISHABLE_KEY: 'pk_test_example' }));

const { default: ClerkIdentity } = await import('./ClerkIdentity');

// The latest value Probe saw.
const report = vi.fn();
const seen = {
  get identity() {
    return report.mock.lastCall[0];
  },
};
function Probe() {
  report(useIdentity());
  return null;
}

const renderAt = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ClerkIdentity>
        <Probe />
      </ClerkIdentity>
      <Where />
    </MemoryRouter>,
  );

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

beforeEach(() => {
  clerk.auth = {
    isLoaded: true,
    isSignedIn: true,
    userId: 'user_1',
    getToken: vi.fn(async () => 'session-token'),
    signOut: vi.fn(async () => {}),
  };
});

test('configures Clerk with the key, the ParkSmart pages and router navigation', () => {
  renderAt('/');
  expect(clerk.props).toMatchObject({
    publishableKey: 'pk_test_example',
    signInUrl: '/login',
    signUpUrl: '/register',
    afterSignOutUrl: '/',
  });
  expect(clerk.props.appearance.variables.colorPrimary).toBe('var(--brand)');
});

test('Clerk navigates inside the app with React Router', () => {
  renderAt('/login');
  act(() => clerk.props.routerPush('/register'));
  expect(screen.getByTestId('where')).toHaveTextContent('/register');
  act(() => clerk.props.routerReplace('/dashboard'));
  expect(screen.getByTestId('where')).toHaveTextContent('/dashboard');
});

test('exposes the Clerk session in the identity shape', async () => {
  renderAt('/');
  expect(seen.identity).toMatchObject({ provider: 'clerk', isLoaded: true, isSignedIn: true, key: 'user_1' });
  expect(seen.identity.signIn).toBeUndefined();
  await expect(seen.identity.getToken()).resolves.toBe('session-token');
  await seen.identity.signOut();
  expect(clerk.auth.signOut).toHaveBeenCalled();
});

test('a signed-out session has no key', () => {
  clerk.auth = { ...clerk.auth, isSignedIn: false, userId: null };
  renderAt('/');
  expect(seen.identity).toMatchObject({ isSignedIn: false, key: null });
});
