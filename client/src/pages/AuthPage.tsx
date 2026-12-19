import { useEffect, useState, type FormEvent } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { controller } from '../state/app.tsx';
import { isBiometricAvailable } from '../lib/webauthn.ts';
import {
  ClockIcon,
  FileIcon,
  CypherChatLogo,
  EyeIcon,
  EyeOffIcon,
  FingerprintIcon,
  KeyIcon,
  LockIcon,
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

  // Keep the address bar in step with the Sign In / Create Account toggle
  // without leaving the page (fields and errors are kept as they are).
  function switchMode(next: 'login' | 'signup') {
    setView(next);
    setError(null);
    const search = returnToParam ? '?returnTo=' + encodeURIComponent(returnToParam) : '';
    navigate('/' + next + search, { replace: true });
  }

  useEffect(() => {
    void isBiometricAvailable().then(setBioAvailable);
  }, []);

  const isSignup = view === 'signup';
  const isRecover = view === 'recover';
  const returnToParam = params.get('returnTo');
  const returnTo = returnToParam;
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

  const loginHref = returnTo ? '/login?returnTo=' + encodeURIComponent(returnTo) : '/login';
  const signupHref = returnTo ? '/signup?returnTo=' + encodeURIComponent(returnTo) : '/signup';

  return (
    <div className={'auth-page' + (isCompact ? ' is-compact' : '')}>
      {/* Left: brand panel with a small preview of real conversations */}
      <section className="auth-brand-panel">
        <div className="auth-brand">
          <span className="auth-logo-tile">
            <CypherChatLogo size={isCompact ? 20 : 24} />
          </span>
          <span className="auth-wordmark">CypherChat</span>
        </div>

        <div className="auth-brand-copy">
          <h1 className="auth-headline">Private messaging, kept strictly between you.</h1>
          {!isCompact && (
            <p className="auth-subhead">
              A quiet, private space for everyday conversations and files — with no ads, no tracking, and no one listening in.
            </p>
          )}
        </div>

        {!isCompact && (
          <div className="auth-chat-preview" aria-hidden="true">
            <div className="auth-msg-row">
              <span className="auth-msg-avatar">A</span>
              <div className="auth-msg-col">
                <span className="auth-msg-name">Ananya</span>
                <div className="auth-bubble auth-bubble-in">
                  Sent the final project slides — let me know once you open them.
                  <span className="auth-bubble-meta">
                    <LockIcon width={11} height={11} />
                    Encrypted · 5:42 PM
                  </span>
                </div>
              </div>
            </div>

            <div className="auth-msg-row is-out">
              <div className="auth-msg-col">
                <div className="auth-bubble auth-bubble-out">
                  Thanks! Opening them after class.
                  <span className="auth-bubble-meta">5:44 PM · Read</span>
                </div>
              </div>
            </div>

            <div className="auth-msg-row">
              <span className="auth-msg-avatar is-spacer" />
              <div className="auth-special auth-special-time">
                <span className="auth-special-icon">
                  <ClockIcon width={16} height={16} />
                </span>
                <span className="auth-special-text">
                  <span className="auth-special-title">Time-locked message</span>
                  <span className="auth-special-sub">Opens at 6:00 PM · Read receipt on open</span>
                </span>
              </div>
            </div>

            <div className="auth-msg-row is-out">
              <div className="auth-special auth-special-file">
                <span className="auth-special-icon">
                  <FileIcon width={16} height={16} />
                </span>
                <span className="auth-special-text">
                  <span className="auth-special-title">Project-Notes.pdf</span>
                  <span className="auth-special-sub">Locked behind a question</span>
                </span>
                <LockIcon width={15} height={15} />
              </div>
            </div>
          </div>
        )}

        {!isCompact && <p className="auth-brand-foot">No ads. No tracking. Only you hold your keys.</p>}
      </section>

      {/* Right: sign in / sign up */}
      <main className="auth-form-panel">
        <div className="auth-form-col">
          <form onSubmit={onSubmit}>
            <div className="auth-form-inner">
              {!isRecover ? (
                <div className="auth-tabs" role="tablist" aria-label="Sign in or create an account">
                  <button
                    type="button"
                    role="tab"
                    className={'auth-tab' + (!isSignup ? ' is-active' : '')}
                    aria-selected={!isSignup}
                    onClick={() => switchMode('login')}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className={'auth-tab' + (isSignup ? ' is-active' : '')}
                    aria-selected={isSignup}
                    onClick={() => switchMode('signup')}
                  >
                    Create Account
                  </button>
                </div>
              ) : null}

              <div className="auth-form-head">
                <Heading level={2} style={{ fontSize: '1.5rem', letterSpacing: '-0.02em', lineHeight: 1.2 }}>
                  {isRecover
                    ? 'Recover Account'
                    : isSignup
                      ? 'Create your account'
                      : 'Welcome back'}
                </Heading>
                <Text type="supporting" size="sm">
                  {isRecover
                    ? 'Use one of the security keys you saved at sign-up.'
                    : isSignup
                      ? 'Your security keys will be ready right after you join.'
                      : 'Sign in to continue to your conversations.'}
                </Text>
              </div>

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

              <div className="auth-cta">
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
              </div>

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

              <div className="auth-form-foot">
                {isRecover ? (
                  <div className="auth-foot-center">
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
                  </div>
                ) : isSignup ? (
                  <p className="auth-foot-note">
                    Already have an account?{' '}
                    <RouterLink to={loginHref} onClick={() => setView('login')}>
                      <Link>Sign in</Link>
                    </RouterLink>
                  </p>
                ) : (
                  <>
                    <button
                      type="button"
                      className="auth-recover"
                      onClick={() => {
                        setView('recover');
                        setError(null);
                      }}
                    >
                      <KeyIcon width={16} height={16} />
                      Recover account with Security Key
                    </button>
                    <p className="auth-foot-note">
                      No account yet?{' '}
                      <RouterLink to={signupHref} onClick={() => setView('signup')}>
                        <Link>Create one</Link>
                      </RouterLink>
                    </p>
                  </>
                )}
              </div>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
