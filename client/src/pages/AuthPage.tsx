import { useEffect, useState, type FormEvent } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { controller } from '../state/app.tsx';
import { isBiometricAvailable } from '../lib/webauthn.ts';
import {
  ClockIcon,
  CypherChatLogo,
  EyeIcon,
  EyeOffIcon,
  FingerprintIcon,
  KeyIcon,
  LockIcon,
  ShieldIcon,
} from '../components/Icons.tsx';

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const isCompact = useMediaQuery('(max-width: 860px)');

  const [view, setView] = useState<'login' | 'signup' | 'recover'>(mode);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setView(mode);
    setError(null);
  }, [mode]);

  useEffect(() => {
    void isBiometricAvailable().then(setBioAvailable);
  }, []);

  const isSignup = view === 'signup';
  const isRecover = view === 'recover';
  const returnTo = params.get('returnTo');
  const dest = returnTo && returnTo.startsWith('/') ? returnTo : '/';

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const uname = username.trim().toLowerCase();

    if (isRecover) {
      if (!uname) {
        setError('Enter your username.');
        return;
      }
      if (!recoveryKey.trim()) {
        setError('Enter one of your security keys.');
        return;
      }
      if (newPassword.length < 8) {
        setError('New password must be at least 8 characters.');
        return;
      }
      setBusy(true);
      const res = await controller.recoverAccount(uname, recoveryKey.trim(), newPassword);
      setBusy(false);
      if (!res.ok) {
        setError(
          res.error === 'invalid_recovery_key'
            ? 'Invalid username or security key. Remember each key works once.'
            : 'Could not recover account. Please check your details.',
        );
        return;
      }
      navigate(dest, { replace: true });
      return;
    }

    if (isSignup && !USERNAME_RE.test(uname)) {
      setError('Use 3–20 lowercase letters, numbers, or underscores.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    const result = isSignup
      ? await controller.signup(uname, password)
      : await controller.login(uname, password);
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
    navigate(dest, { replace: true });
  }

  async function onBiometricLogin() {
    setError(null);
    const uname = username.trim().toLowerCase();
    if (!uname) {
      setError('Enter your username first to sign in with biometrics.');
      return;
    }
    setBioBusy(true);
    const res = await controller.loginWithBiometrics(uname);
    setBioBusy(false);
    if (!res.ok) {
      setError(
        res.error === 'no_biometrics_enrolled'
          ? 'No biometric device enrolled for this account yet. Sign in with your password and enable it in Security settings.'
          : res.error === 'cancelled'
            ? 'Biometric prompt was cancelled.'
            : 'Biometric sign-in failed. Try your password instead.',
      );
      return;
    }
    navigate(dest, { replace: true });
  }

  const highlights = [
    {
      icon: <ShieldIcon width={18} height={18} />,
      title: 'Private by default',
      desc: 'Only you and the people you message can read what you send.',
    },
    {
      icon: <ClockIcon width={18} height={18} />,
      title: 'Send on your schedule',
      desc: 'Choose when a message opens and know the moment it is read.',
    },
    {
      icon: <LockIcon width={18} height={18} />,
      title: 'Lock important files',
      desc: 'Protect a file or note behind a question only they can answer.',
    },
    {
      icon: <KeyIcon width={18} height={18} />,
      title: 'Only you hold the keys',
      desc: 'No email resets or tracking. Your recovery keys stay with you.',
    },
  ];

  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isCompact ? '28px 16px' : '48px 32px',
        backgroundColor: 'var(--color-background-body)',
        color: 'var(--color-text-primary)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: isCompact ? '440px' : '960px',
          display: 'grid',
          gridTemplateColumns: isCompact ? '1fr' : 'minmax(0, 1.15fr) minmax(0, 400px)',
          gap: isCompact ? '32px' : '64px',
          alignItems: 'center',
        }}
      >
        {/* Minimalistic Introduction Section */}
        <VStack gap={6} hAlign="start">
          <HStack gap={2} align="center">
            <CypherChatLogo size={28} />
            <Text size="lg" style={{ fontWeight: 600, letterSpacing: '-0.01em' }}>
              CypherChat
            </Text>
          </HStack>

          <VStack gap={3} hAlign="start">
            <Heading
              level={1}
              style={{
                fontSize: isCompact ? '1.85rem' : '2.35rem',
                lineHeight: 1.15,
                letterSpacing: '-0.025em',
                maxWidth: '18ch',
              }}
            >
              Private messaging, kept strictly between you.
            </Heading>
            <Text
              type="supporting"
              style={{
                fontSize: '1rem',
                lineHeight: 1.6,
                maxWidth: '44ch',
              }}
            >
              A quiet, private space for everyday conversations and files — with no ads, no tracking, and no one listening in.
            </Text>
          </VStack>

          <VStack gap={4} width="100%" style={{ maxWidth: '440px' }}>
            {highlights.map((item) => (
              <HStack key={item.title} gap={3} align="start" width="100%">
                <div
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '8px',
                    backgroundColor: 'var(--color-background-surface)',
                    border: '1px solid var(--color-border)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    color: 'var(--color-icon-primary)',
                  }}
                >
                  {item.icon}
                </div>
                <VStack gap={0} hAlign="start" style={{ flex: 1, paddingTop: '1px' }}>
                  <Text size="sm" style={{ fontWeight: 600 }}>
                    {item.title}
                  </Text>
                  <Text type="supporting" size="sm" style={{ lineHeight: 1.45 }}>
                    {item.desc}
                  </Text>
                </VStack>
              </HStack>
            ))}
          </VStack>
        </VStack>

        {/* Auth Card */}
        <Card width="100%" padding={5}>
          <form onSubmit={onSubmit}>
            <VStack gap={4}>
              <HStack gap={2} align="center">
                <CypherChatLogo size={24} />
                <VStack gap={0} hAlign="start">
                  <Heading level={2}>
                    {isRecover
                      ? 'Recover Account'
                      : isSignup
                        ? 'Create Account'
                        : 'Sign In'}
                  </Heading>
                  <Text type="supporting" size="sm">
                    {isRecover
                      ? 'Use one of the security keys you saved at sign-up.'
                      : isSignup
                        ? 'Your security keys will be ready right after you join.'
                        : 'Welcome back to CypherChat.'}
                  </Text>
                </VStack>
              </HStack>

              {error && <Banner status="error" title={error} />}

              <TextInput
                label="Username"
                value={username}
                onChange={setUsername}
                autoComplete="username"
                placeholder="lowercase letters, numbers, _"
                isRequired
              />

              {isRecover ? (
                <>
                  <TextInput
                    label="Security Key"
                    value={recoveryKey}
                    onChange={setRecoveryKey}
                    placeholder="XXXX-XXXX-XXXX-XXXX"
                    isRequired
                  />
                  <HStack gap={2} align="end" width="100%">
                    <div style={{ flex: 1 }}>
                      <TextInput
                        label="New Password"
                        type={showNewPassword ? 'text' : 'password'}
                        value={newPassword}
                        onChange={setNewPassword}
                        autoComplete="new-password"
                        placeholder="At least 8 characters"
                        isRequired
                      />
                    </div>
                    <IconButton
                      variant="ghost"
                      label={showNewPassword ? 'Hide password' : 'Show password'}
                      icon={showNewPassword ? <EyeOffIcon /> : <EyeIcon />}
                      onClick={() => setShowNewPassword((v) => !v)}
                    />
                  </HStack>
                  <Text type="supporting" size="sm">
                    Lost your security keys? Accounts cannot be recovered without them.
                  </Text>
                </>
              ) : (
                <HStack gap={2} align="end" width="100%">
                  <div style={{ flex: 1 }}>
                    <TextInput
                      label="Password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={setPassword}
                      autoComplete={isSignup ? 'new-password' : 'current-password'}
                      placeholder={isSignup ? 'At least 8 characters' : ''}
                      isRequired
                    />
                  </div>
                  <IconButton
                    variant="ghost"
                    label={showPassword ? 'Hide password' : 'Show password'}
                    icon={showPassword ? <EyeOffIcon /> : <EyeIcon />}
                    onClick={() => setShowPassword((v) => !v)}
                  />
                </HStack>
              )}

              <Button
                type="submit"
                variant="primary"
                width="100%"
                label={
                  isRecover
                    ? 'Reset Password & Sign In'
                    : isSignup
                      ? 'Create Account'
                      : 'Sign In'
                }
                isLoading={busy}
                isDisabled={busy || bioBusy}
              />

              {!isSignup && !isRecover && bioAvailable && (
                <Button
                  type="button"
                  variant="secondary"
                  width="100%"
                  icon={<FingerprintIcon />}
                  label="Sign in with Biometrics"
                  isLoading={bioBusy}
                  isDisabled={busy || bioBusy}
                  onClick={() => void onBiometricLogin()}
                />
              )}

              <Divider />

              {isRecover ? (
                <HStack justify="center" width="100%">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    label="Back to Sign In"
                    onClick={() => {
                      setView('login');
                      setError(null);
                    }}
                  />
                </HStack>
              ) : isSignup ? (
                <Text type="supporting" size="sm">
                  Already have an account?{' '}
                  <RouterLink to={returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : '/login'}>
                    <Link>Sign in</Link>
                  </RouterLink>
                </Text>
              ) : (
                <VStack gap={2} width="100%" hAlign="start">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<KeyIcon />}
                    label="Recover account with Security Key"
                    onClick={() => {
                      setView('recover');
                      setError(null);
                    }}
                  />
                  <Text type="supporting" size="sm">
                    No account yet?{' '}
                    <RouterLink to={returnTo ? `/signup?returnTo=${encodeURIComponent(returnTo)}` : '/signup'}>
                      <Link>Create one</Link>
                    </RouterLink>
                  </Text>
                </VStack>
              )}
            </VStack>
          </form>
        </Card>
      </div>
    </div>
  );
}
