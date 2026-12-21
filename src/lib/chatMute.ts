import type { ChatRoom } from '../types';

// Is this chat muted right now? Kept apart from chat/GroupInfo.tsx so the chat
// head on Home can check it without fetching the whole Group info screen.
export const isMuted = (r?: Pick<ChatRoom, 'muted_until'> | null) => !!r?.muted_until && new Date(String(r.muted_until).replace(' ', 'T')).getTime() > Date.now();
