/**
 * React binding for the controller: useSyncExternalStore over the
 * controller's version counter. Components read controller.state and
 * re-render whenever any mutation notifies.
 */

import { useSyncExternalStore } from 'react';
import {
  controller,
  type AppState,
  type ChatState,
  type DisplayMessage,
  type GroupState,
} from '../lib/controller.ts';

export function useAppState(): AppState {
  useSyncExternalStore(controller.subscribe, controller.getVersion);
  return controller.state;
}

export function useChat(chatId: string | undefined): ChatState | null {
  useSyncExternalStore(controller.subscribe, controller.getVersion);
  if (!chatId) return null;
  return controller.state.chats.find((c) => c.summary.chatId === chatId) ?? null;
}

export function useGroup(groupId: string | undefined): GroupState | null {
  useSyncExternalStore(controller.subscribe, controller.getVersion);
  if (!groupId) return null;
  return controller.state.groups.find((g) => g.summary.groupId === groupId) ?? null;
}

export { controller };
export type { DisplayMessage, ChatState, GroupState };
