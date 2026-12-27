// What a reply quotes: its kind, words and whether it has a small picture (drawn by components/chat/ChatQuote.tsx).
import type { ChatMessage } from '../types';
import { wordsOf } from './chatFormat';
import { stickerName } from './chatStickers';

export interface Quote {
  id: number;
  type: string | null;
  text: string;
  // There is a small picture to show.
  thumb: boolean;
}

const NAMES: Record<string, string> = { image: 'Photo', video: 'Video', audio: 'Voice message', sticker: 'Sticker' };

// The message being replied to, before the reply is sent.
export const quoteOfMessage = (m: ChatMessage): Quote => ({
  id: m.id,
  type: m.unsent_at ? null : m.message_type,
  text: (m.message_type === 'sticker' && !m.unsent_at ? stickerName(m.content) : wordsOf(m)) || NAMES[m.message_type] || m.attachment_filename || 'File',
  thumb: !m.unsent_at && !!m.has_attachment && (m.message_type === 'image' || (['video', 'file'].includes(m.message_type) && !!m.has_thumb))
});

// What a sent reply quotes. The server's words begin with an emoji ("📷 Photo", "📎 name") for older apps; the icon says it here.
export const quoteOfReply = (m: ChatMessage): Quote => {
  const type = m.reply_to_type || null;
  const text = m.reply_to_content || '';
  return { id: m.reply_to_id!, type, text: type === 'sticker' ? stickerName(text) : type === 'file' ? text.replace(/^📎 /u, '') : type && type !== 'text' ? text.replace(/^(📷|🎥|🎤) (?=(Photo|Video|Voice message)$)/u, '') : text, thumb: !!m.reply_to_thumb };
};
