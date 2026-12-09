/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The page's side of the Android app's own chat notifications
// (android/.../ChatNotify.java, ChatNotifyPlugin.java): Reply / Mark read
// buttons, one notification per chat, and a sound of its own per chat.
//
// Everything here is a no-op on the web and on an older APK without the
// plugin — those keep the plain notification Android shows by itself.
// Whether an account gets the rich notifications is decided by the server per
// push (Module Access -> Chat: notification options, off by default).

import { Capacitor, registerPlugin } from '@capacitor/core';

interface ChatNotifyNative {
  setSession(o: { token: string; baseUrl: string }): Promise<void>;
  clearSession(): Promise<void>;
  clearRoom(o: { roomId: number }): Promise<void>;
  takePendingRoom(): Promise<{ roomId?: number }>;
  soundInfo(o: { roomId: number }): Promise<{ supported: boolean; custom: boolean }>;
  openSoundSettings(o: { roomId: number; title: string }): Promise<{ opened: boolean }>;
  resetSound(o: { roomId: number }): Promise<void>;
  bubbleInfo(): Promise<{ supported: boolean; preference: number; overlaySupported?: boolean; overlayAllowed?: boolean }>;
  openBubbleSettings(): Promise<{ opened: boolean }>;
  openOverlaySettings(): Promise<{ opened: boolean }>;
  addListener(event: 'chatOpen', fn: (d: { roomId: number }) => void): Promise<{ remove: () => Promise<void> }>;
}

const ChatNotify = registerPlugin<ChatNotifyNative>('ChatNotify');

// This APK can draw chat notifications itself.
export const hasNativeChatNotify = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ChatNotify');

// Sign-in for the notification buttons, and a tapped chat notification opens its chat.
let tapListener: { remove: () => Promise<void> } | null = null;
export async function startChatNotify(token: string, onOpen: (roomId: number) => void): Promise<void> {
  if (!hasNativeChatNotify()) return;
  try {
    await ChatNotify.setSession({ token, baseUrl: window.location.origin });
    if (tapListener) await tapListener.remove().catch(() => {});
    tapListener = await ChatNotify.addListener('chatOpen', (d) => {
      const id = Number(d?.roomId);
      if (Number.isFinite(id)) onOpen(id);
    });
    // Opened by tapping one while the app was closed.
    const pending = await ChatNotify.takePendingRoom();
    if (Number.isFinite(Number(pending?.roomId))) onOpen(Number(pending.roomId));
  } catch {
    // An older APK: the plain notifications keep working.
  }
}

export async function stopChatNotify(): Promise<void> {
  if (!hasNativeChatNotify()) return;
  try {
    if (tapListener) await tapListener.remove().catch(() => {});
    tapListener = null;
    await ChatNotify.clearSession();
  } catch {
    // nothing to clear
  }
}

// The chat is open on screen: its notification goes.
export function clearChatNotification(roomId: number): void {
  if (!hasNativeChatNotify() || !Number.isFinite(roomId)) return;
  void ChatNotify.clearRoom({ roomId }).catch(() => {});
}

export async function chatSoundInfo(roomId: number): Promise<{ supported: boolean; custom: boolean }> {
  if (!hasNativeChatNotify()) return { supported: false, custom: false };
  try {
    return await ChatNotify.soundInfo({ roomId });
  } catch {
    return { supported: false, custom: false };
  }
}

export async function openChatSoundSettings(roomId: number, title: string): Promise<boolean> {
  if (!hasNativeChatNotify()) return false;
  try {
    return (await ChatNotify.openSoundSettings({ roomId, title })).opened;
  } catch {
    return false;
  }
}

export async function resetChatSound(roomId: number): Promise<void> {
  if (!hasNativeChatNotify()) return;
  await ChatNotify.resetSound({ roomId }).catch(() => {});
}

// "Chat: bubbles" (Android 11+): whether the phone lets this app show bubbles —
// 0 none, 1 all chats, 2 selected chats; null on the web / older Android / an APK without bubbles.
export async function chatBubbleInfo(): Promise<number | null> {
  if (!hasNativeChatNotify()) return null;
  try {
    const r = await ChatNotify.bubbleInfo();
    return r?.supported ? Number(r.preference) : null;
  } catch {
    return null;
  }
}

export async function openChatBubbleSettings(): Promise<boolean> {
  if (!hasNativeChatNotify()) return false;
  try {
    return (await ChatNotify.openBubbleSettings()).opened;
  } catch {
    return false;
  }
}

// Messenger-style chat heads over other apps (an APK with ChatHeadService,
// Android 8+): whether "Display over other apps" is allowed for this app —
// null on the web, older Android or an older APK (Android's own bubbles then).
export async function chatHeadsInfo(): Promise<boolean | null> {
  if (!hasNativeChatNotify()) return null;
  try {
    const r = await ChatNotify.bubbleInfo();
    return r?.overlaySupported ? !!r.overlayAllowed : null;
  } catch {
    return null;
  }
}

export async function openChatHeadsSettings(): Promise<boolean> {
  if (!hasNativeChatNotify()) return false;
  try {
    return (await ChatNotify.openOverlaySettings()).opened;
  } catch {
    return false;
  }
}
