/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// React in the photo and PDF viewers: the same row as on a message (the emoji this device used last first), and + for
// every emoji with search. Hangs under the viewer's top bar; a click beside it closes it.

import React, { useState } from 'react';
import { EmojiPicker, quickReactions, rememberEmoji } from './EmojiPicker';

export const ViewerReactions: React.FC<{ mine?: string; busy: boolean; onReact: (emoji: string) => void; onClose: () => void; testId: string }> = ({ mine, busy, onReact, onClose, testId }) => {
  const [quick] = useState(quickReactions);
  const [more, setMore] = useState(false);
  const pick = (e: string) => {
    rememberEmoji(e);
    onReact(e);
  };
  return (
    <>
      <div className="fixed inset-0 z-10" onClick={onClose} />
      <div className="absolute right-3 top-full mt-2 z-20 flex flex-col items-end gap-2">
        <div className="liquid-glass liquid-glass-in rounded-full px-2 py-1.5 flex items-center gap-1" data-testid={testId}>
          {quick.map((e) => (
            <button
              key={e}
              type="button"
              disabled={busy}
              onClick={() => pick(e)}
              aria-label={`React ${e}`}
              className={`w-10 h-10 rounded-full text-2xl leading-none flex items-center justify-center hover:scale-110 transition-transform ${mine === e ? 'bg-emerald-100 ring-1 ring-emerald-400' : ''}`}
            >
              {e}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={() => setMore((v) => !v)}
            aria-label="More reactions"
            aria-expanded={more}
            title="More reactions"
            className={`w-10 h-10 rounded-full text-xl leading-none flex items-center justify-center hover:bg-black/10 ${more ? 'bg-black/10' : ''}`}
          >
            +
          </button>
        </div>
        {more && (
          <div className="w-[352px] max-w-[calc(100vw-24px)]" data-testid={`${testId}-more`}>
            <div className="liquid-glass liquid-glass-in rounded-[24px]">
              {/* Whiter than the glass alone, so the emoji stand out from the photo behind. */}
              <EmojiPicker label="reaction" className="rounded-[23px] bg-white/80 p-3" onPick={pick} />
            </div>
          </div>
        )}
      </div>
    </>
  );
};
