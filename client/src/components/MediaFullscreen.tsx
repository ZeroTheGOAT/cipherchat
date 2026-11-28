import type { CSSProperties, ReactNode } from 'react';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Theme } from '@astryxdesign/core/theme';
import { defaultThemeSlug, themes } from '../astryx-themes.ts';
import { useVisualViewport } from '../lib/useVisualViewport.ts';
import { CloseIcon } from './Icons.tsx';

export const fullMediaStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  height: '100%',
  objectFit: 'contain',
};

const safeInsets = {
  paddingLeft: 'max(var(--spacing-4), env(safe-area-inset-left))',
  paddingRight: 'max(var(--spacing-4), env(safe-area-inset-right))',
};

export function MediaFullscreen({ title, onClose, progress, actions, footer, isPrivate, children }: {
  title: string;
  onClose: () => void;
  progress?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  isPrivate?: boolean;
  children: ReactNode;
}) {
  const viewport = useVisualViewport();

  return (
    <Theme theme={themes[defaultThemeSlug]} mode="dark">
      <Dialog
        isOpen
        variant="fullscreen"
        purpose="form"
        padding={0}
        aria-label={title}
        onOpenChange={(open) => { if (!open) onClose(); }}
        onContextMenu={isPrivate ? (event) => event.preventDefault() : undefined}
        style={{
          height: viewport?.height,
          top: viewport?.top,
          backgroundColor: 'var(--color-background-body)',
        }}
      >
        <VStack width="100%" gap={0} style={{ flex: 1, minHeight: 0 }}>
          <VStack gap={1} style={{ ...safeInsets, paddingTop: 'max(var(--spacing-2), env(safe-area-inset-top))' }}>
            {progress}
            <HStack gap={2} align="center" width="100%">
              <Heading level={4} accessibilityLevel={2} style={{ flex: 1, minWidth: 0 }}>{title}</Heading>
              {actions}
              <IconButton label="Close" variant="ghost" icon={<CloseIcon />} onClick={onClose} />
            </HStack>
          </VStack>
          <VStack
            width="100%"
            gap={0}
            hAlign="center"
            vAlign="center"
            style={{ flex: '1 1 0', minHeight: 0, overflow: 'hidden' }}
          >
            {children}
          </VStack>
          <VStack
            gap={0}
            width="100%"
            hAlign="center"
            style={{
              ...safeInsets,
              paddingTop: footer ? 'var(--spacing-3)' : undefined,
              paddingBottom: 'max(var(--spacing-3), env(safe-area-inset-bottom))',
            }}
          >
            {footer}
          </VStack>
        </VStack>
      </Dialog>
    </Theme>
  );
}
