// What a reply quotes, WhatsApp's way (24 Dec 2026): the sender, an icon with the words (or the file's name), and at
// the right a small picture — the photo, a PDF's first page or a video's frame. In the bubble, above the message box
// while a reply is written, and in the preview before files are sent.
import React from 'react';
import { FileText, Image as ImageIcon, Mic, Play, Sticker, Video } from 'lucide-react';
import type { Quote } from '../../lib/chatQuote';
import { useChatThumbUrl } from './ChatImageViewer';

const ICONS: Record<string, typeof ImageIcon> = { image: ImageIcon, video: Video, audio: Mic, file: FileText, sticker: Sticker };

export const QuoteWords: React.FC<{ quote: Quote; lines?: string }> = ({ quote, lines = 'line-clamp-3' }) => {
  const Icon = quote.type ? ICONS[quote.type] : undefined;
  return (
    <div className="flex items-start gap-1.5 min-w-0">
      {Icon && <Icon className="w-[15px] h-[15px] mt-[2px] shrink-0" aria-hidden />}
      <span className={`${lines} whitespace-pre-wrap break-words min-w-0`}>{quote.text}</span>
    </div>
  );
};

// The small picture; nothing at all when there is none or it can't be loaded.
export const QuoteThumb: React.FC<{ token: string; quote: Quote; className?: string }> = ({ token, quote, className = '' }) => {
  const url = useChatThumbUrl(token, quote.thumb ? quote.id : null);
  if (!quote.thumb) return null;
  return (
    <div data-testid="chat-quote-thumb" className={`relative shrink-0 w-[58px] min-h-[54px] overflow-hidden bg-black/[0.06] ${className}`}>
      {url && <img src={url} alt="" draggable={false} className={`absolute inset-0 w-full h-full object-cover ${quote.type === 'file' ? 'object-top' : ''}`} />}
      {quote.type === 'video' && (
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="w-6 h-6 rounded-full flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.6)' }}>
            <Play className="w-3 h-3 ml-px" fill="#ffffff" color="#ffffff" />
          </span>
        </span>
      )}
    </div>
  );
};
