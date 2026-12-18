import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import type { ChatThemeId } from '@relayview/shared/types';
import { CHAT_THEMES } from '../lib/preferences.ts';

export function ChatThemeDialog({
  isOpen,
  currentTheme,
  onSelect,
  onClose,
}: {
  isOpen: boolean;
  currentTheme: ChatThemeId;
  onSelect: (id: ChatThemeId) => void;
  onClose: () => void;
}) {
  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={420}>
      <VStack gap={4} width="100%">
        <DialogHeader title="Chat Background Theme" />
        <Text type="supporting" size="sm">
          Choose a separate background template for this conversation.
        </Text>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: '10px',
            width: '100%',
          }}
        >
          {CHAT_THEMES.map((t) => {
            const active = t.id === currentTheme;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  onSelect(t.id);
                  onClose();
                }}
                style={{
                  textAlign: 'left',
                  padding: '10px',
                  borderRadius: '10px',
                  border: active
                    ? '2px solid var(--color-accent)'
                    : '1px solid var(--color-border)',
                  backgroundColor: 'var(--color-background-surface)',
                  color: 'var(--color-text-primary)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div
                  style={{
                    height: '44px',
                    width: '100%',
                    borderRadius: '6px',
                    border: '1px solid var(--color-border)',
                    backgroundColor: t.swatch,
                    ...t.style,
                  }}
                />
                <div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 600 }}>{t.label}</div>
                  <div style={{ fontSize: '0.76rem', opacity: 0.65 }}>{t.description}</div>
                </div>
              </button>
            );
          })}
        </div>
      </VStack>
    </Dialog>
  );
}
