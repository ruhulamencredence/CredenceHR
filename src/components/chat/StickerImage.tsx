/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// One of the office's stickers; its name until the picture is there.
import React from 'react';
import { useStickerUrl } from '../../lib/chatStickers';

export const StickerImage: React.FC<{ token: string; id: number | null; name: string; className?: string }> = ({ token, id, name, className = '' }) => {
  const url = useStickerUrl(token, id);
  return url ? (
    <img src={url} alt={name} title={name} draggable={false} className={`object-contain ${className}`} data-testid="chat-sticker" />
  ) : (
    <span className={`flex items-center justify-center text-center text-[11px] text-slate-500 rounded-2xl bg-slate-500/10 p-1 ${className}`}>{name}</span>
  );
};
