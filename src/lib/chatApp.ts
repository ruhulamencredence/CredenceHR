/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// "Credence Chat" — Chat opened on its own, without the rest of CredenceHR:
//  - Android: a second home-screen icon of the same app
//    (AndroidManifest .ChatLauncher, ChatAppPlugin.java). It is turned on only
//    for an account that may use Chat (setChatAppIcon), off when signed out.
//  - iPhone: hold the app icon -> "Chat" (Info.plist, SceneDelegate.swift),
//    which reaches the page as credencehr://chat/open?t=<time>.
//  - Browser: /chat installs as its own app (public/chat.webmanifest); that is
//    the plain Chat page (ChatStandalone.tsx) and needs nothing from here.
// Everything here is a no-op on the web and on an older app without it.

import { Capacitor, registerPlugin } from '@capacitor/core';

export type ChatAppLaunch = 'chat' | 'hr';

interface ChatAppNative {
  setIcon(o: { enabled: boolean }): Promise<{ changed: boolean }>;
  takeLaunch(): Promise<{ mode?: ChatAppLaunch }>;
  setTaskLook?(o: { chat: boolean }): Promise<void>;
  coverDone?(o: { mode: ChatAppLaunch }): Promise<void>;
  addListener(event: 'launch', fn: (d: { mode: ChatAppLaunch }) => void): Promise<{ remove: () => Promise<void> }>;
}

const ChatApp = registerPlugin<ChatAppNative>('ChatApp');

const hasAndroidIcon = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ChatApp');

/** Show / hide the "Credence Chat" icon on an Android home screen. */
export function setChatAppIcon(enabled: boolean): void {
  if (!hasAndroidIcon()) return;
  void ChatApp.setIcon({ enabled }).catch(() => {});
}

/** The name / icon Android's Recent apps shows: "Credence Chat" while only
 * Chat is open, "CredenceHR" otherwise. No-op on web and on older APKs. */
export function setChatTaskLook(chat: boolean): void {
  if (!hasAndroidIcon()) return;
  try {
    void Promise.resolve(ChatApp.setTaskLook?.({ chat })).catch(() => {});
  } catch {
    /* older APK without setTaskLook */
  }
}

/** The screen for the tapped home-screen icon is on: the app's orange cover
 * (LaunchCover.java) may go. Two frames later, so it has been painted.
 * No-op on web and on older APKs. */
export function chatCoverDone(mode: ChatAppLaunch): void {
  if (!hasAndroidIcon()) return;
  const send = () => {
    // First start: Chat may be ready under the web page's own logo (the boot
    // logo / the skipped open animation) — wait until that has gone too.
    if (document.querySelector('#mpr-boot-spinner, .boot-intro')) {
      setTimeout(send, 50);
      return;
    }
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        try {
          void Promise.resolve(ChatApp.coverDone?.({ mode })).catch(() => {});
        } catch {
          /* older APK without coverDone */
        }
      }),
    );
  };
  send();
}

// credencehr://chat/open?t=<time> (iPhone "Chat" shortcut). Each press only
// once: getLaunchUrl keeps answering the same link after a reload.
function chatLink(url?: string | null): boolean {
  const m = /^credencehr:\/\/chat\/open(?:\?t=(\d+))?/i.exec(String(url || ''));
  if (!m) return false;
  const t = m[1] || '';
  try {
    if (t && sessionStorage.getItem('chr_chat_link_done') === t) return false;
    if (t) sessionStorage.setItem('chr_chat_link_done', t);
  } catch {
    // storage unavailable — open it anyway
  }
  return true;
}

// The Android icon that opened the app, asked once as early as possible
// (main.tsx, before the app's code has loaded) so the open animation can be
// skipped for Chat; listenChatAppLaunch below reuses the same answer —
// takeLaunch hands it out only once.
let launchAsked: Promise<{ mode?: ChatAppLaunch }> | null = null;
const takeLaunchOnce = () => (launchAsked ??= ChatApp.takeLaunch().catch((): { mode?: ChatAppLaunch } => ({})));
// The first listener gets that early answer; any later one asks afresh (an
// answer already taken comes back empty), so a Chat open is never replayed.
let launchHandedOver = false;
const takeLaunchForListener = () => {
  if (!launchHandedOver) {
    launchHandedOver = true;
    return takeLaunchOnce();
  }
  return ChatApp.takeLaunch();
};

/** True when this start is a Chat open (Credence Chat icon / iPhone "Chat"). Never consumes the launch. */
export async function launchedIntoChat(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  if (hasAndroidIcon()) return (await takeLaunchOnce())?.mode === 'chat';
  if (Capacitor.getPlatform() === 'ios') {
    try {
      const { App } = await import('@capacitor/app');
      const url = String((await App.getLaunchUrl())?.url || '');
      const m = /^credencehr:\/\/chat\/open(?:\?t=(\d+))?/i.exec(url);
      if (!m) return false;
      try {
        return !(m[1] && sessionStorage.getItem('chr_chat_link_done') === m[1]);
      } catch {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Which icon opened the app: "chat" (Chat only) or "hr" (the full app).
 * Returns a function that stops listening.
 */
export function listenChatAppLaunch(onLaunch: (mode: ChatAppLaunch) => void): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};
  let stopped = false;
  const undo: Array<() => void> = [];
  if (hasAndroidIcon()) {
    void ChatApp.addListener('launch', (d) => {
      if (!stopped && (d?.mode === 'chat' || d?.mode === 'hr')) onLaunch(d.mode);
    }).then((h) => (stopped ? void h.remove() : undo.push(() => void h.remove())));
    void takeLaunchForListener()
      .then((r) => {
        if (!stopped && (r?.mode === 'chat' || r?.mode === 'hr')) onLaunch(r.mode);
      })
      .catch(() => {});
  }
  if (Capacitor.getPlatform() === 'ios') {
    void import('@capacitor/app')
      .then(({ App }) => {
        if (stopped) return;
        void App.getLaunchUrl()
          .then((r) => !stopped && chatLink(r?.url) && onLaunch('chat'))
          .catch(() => {});
        void App.addListener('appUrlOpen', (e) => {
          if (!stopped && chatLink(e.url)) onLaunch('chat');
        }).then((h) => (stopped ? void h.remove() : undo.push(() => void h.remove())));
      })
      .catch(() => {});
  }
  return () => {
    stopped = true;
    undo.forEach((f) => f());
  };
}
