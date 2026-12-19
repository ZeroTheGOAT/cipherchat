import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { ChatLayoutScrollButton, ChatMessageList, useChatStreamScroll } from '@astryxdesign/core/Chat';
import { VStack } from '@astryxdesign/core/Layout';
import { useVisualViewport } from '../lib/useVisualViewport.ts';

export function ConversationPane({ isMobile, children }: { isMobile: boolean; children: ReactNode }) {
  const viewport = useVisualViewport(isMobile);

  return (
    <VStack
      width="100%"
      height={isMobile ? (viewport?.height ?? '100dvh') : '100%'}
      gap={0}
      style={{
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
        position: isMobile ? 'fixed' : undefined,
        insetInline: isMobile ? 0 : undefined,
        top: isMobile ? (viewport?.top ?? 0) : undefined,
      }}
    >
      {children}
    </VStack>
  );
}

export function ConversationTranscript({ latest, composer, themeStyle, children }: {
  latest?: { messageId: string; direction: 'in' | 'out' };
  composer: ReactNode;
  themeStyle?: CSSProperties;
  children: ReactNode;
}) {
  const scrollRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { isScrolledUp, isLocked, scrollToBottom } = useChatStreamScroll({ scrollRef });
  const latestId = latest?.messageId;
  const previousLatest = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const sent = latestId !== previousLatest.current && latest?.direction === 'out';
    previousLatest.current = latestId;
    if (sent || isLocked) scrollToBottom({ behavior: 'instant' });
  }, [isLocked, latestId, latest?.direction, scrollToBottom]);

  useLayoutEffect(() => {
    if (!isLocked || !scrollRef.current || !listRef.current) return;
    const observer = new ResizeObserver(() => scrollToBottom({ behavior: 'instant' }));
    observer.observe(scrollRef.current);
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [isLocked, scrollToBottom]);

  return (
    <VStack width="100%" gap={0} style={{ flex: 1, minHeight: 0, ...themeStyle }}>
      <VStack
        ref={scrollRef}
        isScrollable
        data-testid="message-scroll"
        gap={0}
        style={{ flex: '1 1 0', minHeight: 0, overflowX: 'hidden', overscrollBehaviorY: 'contain' }}
      >
        <ChatMessageList ref={listRef} gap={2} style={{ flex: '1 0 auto', padding: 'var(--spacing-3)' }}>
          {children}
        </ChatMessageList>
      </VStack>
      <VStack
        className="cc-composer-dock"
        paddingInline={3}
        gap={0}
        style={{
          flexShrink: 0,
          position: 'relative',
          paddingBlockEnd: 'max(var(--spacing-3), env(safe-area-inset-bottom))',
        }}
      >
        <ChatLayoutScrollButton
          isVisible={isScrolledUp}
          onClick={() => scrollToBottom()}
          style={{ position: 'absolute', insetInline: 0, bottom: '100%', zIndex: 1, pointerEvents: 'none' }}
        />
        {composer}
      </VStack>
    </VStack>
  );
}
