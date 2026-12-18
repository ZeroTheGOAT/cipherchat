import { useRef, useState, type FormEvent } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { formatFileSize } from '@relayview/shared/payload';

export function ContextLockComposerDialog({
  isOpen,
  onClose,
  onSend,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSend: (
    question: string,
    answer: string,
    content: { kind: 'text'; text: string } | { kind: 'media'; file: File; caption?: string },
  ) => Promise<{ ok: boolean; error?: string }>;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [kind, setKind] = useState<'media' | 'text'>('media');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!question.trim() || !answer.trim()) {
      setError('Enter both a verification question and answer.');
      return;
    }
    if (kind === 'text' && !text.trim()) {
      setError('Enter the message to lock.');
      return;
    }
    if (kind === 'media' && !file) {
      setError('Select a document or file to lock.');
      return;
    }

    setBusy(true);
    const res = await onSend(
      question.trim(),
      answer.trim(),
      kind === 'text'
        ? { kind: 'text', text: text.trim() }
        : { kind: 'media', file: file!, caption: caption.trim() || undefined },
    );
    setBusy(false);
    if (!res.ok) {
      setError(
        res.error === 'user_blocked'
          ? 'Cannot send to a blocked contact.'
          : 'Could not send locked content.',
      );
      return;
    }
    setQuestion('');
    setAnswer('');
    setText('');
    setFile(null);
    setCaption('');
    onClose();
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={460}>
      <form onSubmit={handleSubmit}>
        <VStack gap={4} width="100%">
          <DialogHeader title="Context-Verified Encrypted Unlock" />
          <Text type="supporting" size="sm">
            The content is encrypted locally with a key derived from your answer. The receiver must answer correctly to unlock it — the server never sees the answer.
          </Text>

          {error && <Banner status="error" title={error} />}

          <TabList value={kind} onChange={(v) => setKind(v as 'media' | 'text')} layout="fill" hasDivider>
            <Tab value="media" label="Encrypted Document" />
            <Tab value="text" label="Encrypted Message" />
          </TabList>

          <TextInput
            label="Verification question"
            placeholder="e.g. What was our project codename?"
            value={question}
            onChange={setQuestion}
            isRequired
          />

          <TextInput
            label="Expected answer (case-insensitive)"
            placeholder="Verified locally on receiver's device"
            value={answer}
            onChange={setAnswer}
            isRequired
          />

          {kind === 'text' ? (
            <TextArea
              label="Locked message"
              placeholder="Write the confidential message…"
              value={text}
              onChange={setText}
            />
          ) : (
            <VStack gap={2} width="100%" hAlign="start">
              <input
                ref={fileRef}
                type="file"
                style={{ display: 'none' }}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                label={file ? `${file.name} (${formatFileSize(file.size)})` : 'Choose document or file'}
                onClick={() => fileRef.current?.click()}
              />
              <TextInput
                label="Caption (optional)"
                placeholder="Optional note shown after unlocking"
                value={caption}
                onChange={setCaption}
              />
            </VStack>
          )}

          <HStack gap={2} justify="end" width="100%">
            <Button type="button" variant="ghost" label="Cancel" onClick={onClose} />
            <Button type="submit" variant="primary" label="Encrypt & Send" isLoading={busy} />
          </HStack>
        </VStack>
      </form>
    </Dialog>
  );
}
