/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat ⋮ -> "Install Credence Chat" (browser only, see lib/chatInstall.ts):
// the browser's own Install when it offers one here, otherwise the way to
// the /chat page and the steps for this browser.

import React, { useEffect, useReducer, useState } from 'react';
import { X, Copy, Check, ExternalLink } from 'lucide-react';
import { canPromptChatInstall, onChatInstallChange, promptChatInstall } from '../../lib/chatInstall';
import { isAppleMobile, isStandalone } from '../../lib/deviceKind';

const onChatPage = () => /^\/chat(\/|$)/.test(window.location.pathname);

export const ChatInstallSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onChatInstallChange(bump), []);
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(false);

  const link = `${window.location.origin}/chat`;
  const canPrompt = canPromptChatInstall();
  // Chat inside the installed CredenceHR window, or inside the app page of a
  // browser tab: the install is offered only on the /chat page itself.
  const inAppWindow = isStandalone();
  const needsChatPage = inAppWindow || !onChatPage();
  const apple = isAppleMobile();
  const android = /Android/i.test(navigator.userAgent);
  const edge = /Edg\//.test(navigator.userAgent);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard refused — the link is shown to copy by hand
    }
  };

  const steps: string[] = apple
    ? ['Open it in Safari', 'Tap Share (the square with an arrow)', 'Tap “Add to Home Screen”, then Add']
    : android
      ? ['Open it in Chrome', 'Tap ⋮ at the top right', 'Tap “Install app” (or “Add to Home screen”)']
      : edge
        ? ['Open it in Edge', 'Click ⋯ → Apps', 'Click “Install this site as an app”']
        : ['Open it in Chrome or Edge', 'Click the install icon at the right of the address bar', 'Or ⋮ → Cast, save and share → “Install page as app”'];

  return (
    <div className="fixed inset-0 z-[95] liquid-glass-backdrop flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Install Credence Chat"
        data-testid="chat-install-sheet"
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass liquid-glass-in rounded-[32px] max-w-sm w-full p-5"
      >
        <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip absolute top-3.5 right-3.5 z-10 p-1.5 text-slate-600 hover:text-slate-900 rounded-full">
          <X className="w-4 h-4" />
        </button>
        <div className="flex items-center gap-3 pr-8">
          <span className="liquid-glass-inset shrink-0 w-14 h-14 rounded-2xl flex items-center justify-center">
            <img src="/icons/chat-192.png" alt="" className="w-11 h-11 rounded-xl" />
          </span>
          <div>
            <h2 className="text-base font-bold text-slate-900">Install Credence Chat</h2>
            <p className="text-xs text-slate-600">Chat with an icon of its own, next to CredenceHR.</p>
          </div>
        </div>

        {done ? (
          <p className="liquid-glass-inset mt-4 rounded-2xl px-4 py-3 text-sm text-slate-700">Installed. Open Credence Chat from its own icon.</p>
        ) : canPrompt && !needsChatPage ? (
          <button
            type="button"
            data-testid="chat-install-now"
            onClick={async () => setDone(await promptChatInstall())}
            className="liquid-glass-button w-full mt-5 py-3 rounded-full font-semibold"
          >
            Install
          </button>
        ) : (
          <>
            {needsChatPage && (
              <div className="mt-4">
                <p className="text-sm text-slate-700">
                  {inAppWindow ? 'It installs from the Chat page in your browser, not from this app window:' : 'It installs from the Chat page:'}
                </p>
                <div className="liquid-glass-inset mt-2 rounded-2xl px-3 py-2 flex items-center gap-2">
                  <span className="flex-1 min-w-0 truncate text-sm font-medium text-slate-800">{link}</span>
                  <button type="button" onClick={copy} data-testid="chat-install-copy" className="liquid-glass-chip shrink-0 px-2.5 py-1 rounded-full text-xs font-semibold text-slate-700 flex items-center gap-1">
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}
            <ol className="liquid-glass-inset mt-3 rounded-2xl px-4 py-3 space-y-1.5 text-sm text-slate-700 list-decimal list-inside">
              {(needsChatPage ? steps : steps.slice(1)).map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            {needsChatPage && !inAppWindow && (
              <button
                type="button"
                data-testid="chat-install-open"
                onClick={() => {
                  window.open('/chat?install=1', '_blank', 'noopener');
                  onClose();
                }}
                className="liquid-glass-button w-full mt-4 py-3 rounded-full font-semibold flex items-center justify-center gap-2"
              >
                <ExternalLink className="w-4 h-4" /> Open the Chat page
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
};
