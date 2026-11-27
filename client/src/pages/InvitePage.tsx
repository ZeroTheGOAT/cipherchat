import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { Heading } from '@astryxdesign/core/Heading';
import { VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { api } from '../lib/api.ts';
import { controller, useAppState } from '../state/app.tsx';

type Preview =
  | { kind: 'loading' }
  | { kind: 'ready'; inviterUsername: string; expiresAt: string }
  | { kind: 'invalid' };

export function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const state = useAppState();
  const [preview, setPreview] = useState<Preview>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!token) return;
    void api.invitePreview(token).then((res) => {
      if (cancelled) return;
      setPreview(
        res.ok
          ? { kind: 'ready', inviterUsername: res.data.inviterUsername, expiresAt: res.data.expiresAt }
          : { kind: 'invalid' },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (state.phase === 'unauthenticated' && token) {
      navigate(`/login?returnTo=${encodeURIComponent(`/invite/${token}`)}`, { replace: true });
    }
  }, [state.phase, token, navigate]);

  async function accept() {
    if (!token) return;
    setBusy(true);
    setError(null);
    const result = await controller.acceptInvite(token);
    setBusy(false);
    if (!result.ok) {
      setError(
        result.error === 'cannot_accept_own_invite'
          ? 'You cannot accept your own invite.'
          : 'This invite is no longer valid.',
      );
      return;
    }
    navigate('/', { replace: true });
  }

  return (
    <Center height="100dvh" padding={4}>
      <Card width="100%" maxWidth={400} padding={5}>
        <VStack gap={4}>
          <Heading level={1}>CipherChat invite</Heading>
          {preview.kind === 'loading' && <Spinner label="Checking invite…" />}
          {preview.kind === 'invalid' && (
            <Banner
              status="error"
              title="Invalid or expired invite"
              description="Ask your contact to send a fresh invite link."
            />
          )}
          {preview.kind === 'ready' && (
            <>
              <Text>
                <strong>@{preview.inviterUsername}</strong> invited you to chat on CipherChat.
              </Text>
              {error && <Banner status="error" title={error} />}
              <Button variant="primary" label="Accept invite" isLoading={busy} onClick={() => void accept()} width="100%" />
            </>
          )}
        </VStack>
      </Card>
    </Center>
  );
}
