import { useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import type { ChatThemeId } from '@relayview/shared/types';
import { CHAT_THEMES } from '../lib/preferences.ts';
import {
  compressWallpaper,
  removeChatWallpaper,
  setChatWallpaperActive,
  setChatWallpaperImage,
  useChatWallpaper,
} from '../lib/wallpapers.ts';

export function ChatThemeDialog({
  conversationId,
  isOpen,
  currentTheme,
  onSelect,
  onClose,
}: {
  conversationId: string;
  isOpen: boolean;
  currentTheme: ChatThemeId;
  onSelect: (id: ChatThemeId) => void;
  onClose: () => void;
}) {
  const wallpaper = useChatWallpaper(conversationId);
  const customActive = !!wallpaper?.active;
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const dataUrl = await compressWallpaper(file);
      await setChatWallpaperImage(conversationId, dataUrl);
    } catch {
      setError('Could not use this image. Please try another one.');
    } finally {
      setBusy(false);
    }
  }

  const tileStyle = (active: boolean) => ({
    textAlign: 'left' as const,
    padding: '10px',
    borderRadius: '10px',
    border: active ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    color: 'var(--color-text-primary)',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '8px',
  });

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={420} maxHeight="88dvh">
      <VStack gap={4} width="100%">
        <DialogHeader title="Chat Background Theme" />
        <Text type="supporting" size="sm">
          Choose a background for this conversation, or use your own image.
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
            const active = !customActive && t.id === currentTheme;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  void setChatWallpaperActive(conversationId, false);
                  onSelect(t.id);
                  onClose();
                }}
                style={tileStyle(active)}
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

          <button
            type="button"
            onClick={() => {
              if (wallpaper) void setChatWallpaperActive(conversationId, true);
              else fileRef.current?.click();
            }}
            style={tileStyle(customActive)}
          >
            <div
              style={{
                height: '44px',
                width: '100%',
                borderRadius: '6px',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-background-body)',
                backgroundImage: wallpaper ? `url("${wallpaper.dataUrl}")` : undefined,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.76rem',
                opacity: wallpaper ? 1 : 0.7,
              }}
            >
              {!wallpaper && 'Choose image'}
            </div>
            <div>
              <div style={{ fontSize: '0.88rem', fontWeight: 600 }}>Custom Image</div>
              <div style={{ fontSize: '0.76rem', opacity: 0.65 }}>Your own photo</div>
            </div>
          </button>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            void onPick(f);
          }}
        />

        {error && (
          <Text size="sm" style={{ color: 'var(--color-text-error)' }}>
            {error}
          </Text>
        )}

        <HStack gap={2} width="100%" wrap="wrap">
          <Button
            variant="secondary"
            size="sm"
            label={wallpaper ? 'Change image' : 'Upload image'}
            isLoading={busy}
            onClick={() => fileRef.current?.click()}
          />
          {wallpaper && (
            <Button
              variant="ghost"
              size="sm"
              label="Remove image"
              onClick={() => void removeChatWallpaper(conversationId)}
            />
          )}
        </HStack>
      </VStack>
    </Dialog>
  );
}
