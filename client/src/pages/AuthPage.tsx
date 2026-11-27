import { useState, type FormEvent } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { Heading } from '@astryxdesign/core/Heading';
import { VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { controller } from '../state/app.tsx';

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSignup = mode === 'signup';
  const returnTo = params.get('returnTo');

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const uname = username.trim().toLowerCase();
    if (isSignup && !USERNAME_RE.test(uname)) {
      setError('Use 3–20 lowercase letters, numbers, or underscores.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    const result = isSignup ? await controller.signup(uname, password) : await controller.login(uname, password);
    setBusy(false);
    if (!result.ok) {
      setError(
        result.error === 'invalid_credentials'
          ? 'Wrong username or password.'
          : result.error === 'username_taken'
            ? 'That username is taken.'
            : 'Something went wrong. Please try again.',
      );
      return;
    }
    navigate(returnTo && returnTo.startsWith('/') ? returnTo : '/', { replace: true });
  }

  return (
    <Center height="100dvh" padding={4}>
      <Card width="100%" maxWidth={400} padding={5}>
        <form onSubmit={onSubmit}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Heading level={1}>CipherChat</Heading>
              <Text type="supporting">
                {isSignup ? 'Create your account.' : 'Sign in to continue.'}
              </Text>
            </VStack>

            {error && <Banner status="error" title={error} />}

            <TextInput
              label="Username"
              value={username}
              onChange={setUsername}
              placeholder="e.g. alex_doe"
              autoComplete="username"
            />
            <TextInput
              label="Password"
              type="password"
              value={password}
              onChange={setPassword}
              placeholder="At least 8 characters"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
            />
            <Button
              type="submit"
              variant="primary"
              label={isSignup ? 'Create account' : 'Sign in'}
              isLoading={busy}
              width="100%"
            />
            <Text type="supporting">
              {isSignup ? (
                <>
                  Already have an account?{' '}
                  <RouterLink to={`/login${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`}>
                    <Link>Sign in</Link>
                  </RouterLink>
                </>
              ) : (
                <>
                  No account?{' '}
                  <RouterLink to={`/signup${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`}>
                    <Link>Create one</Link>
                  </RouterLink>
                </>
              )}
            </Text>
          </VStack>
        </form>
      </Card>
    </Center>
  );
}
