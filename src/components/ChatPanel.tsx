/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat — Direct messages, Group chat, and Community spaces (WhatsApp-style).
// Full-screen page, opened the same way ProfilePage.tsx is (see App.tsx's
// showChat/showProfilePage toggle). Backend: ChatRoutes.ts (REST for room
// list/history/members, Socket.IO for live send/typing/presence/read).
//
// Real-time vs REST: text messages go over the socket for lowest latency
// (see chatSocket.ts); image/file messages always POST through the REST
// endpoint (base64 body, same pattern as every other upload in this app —
// see profileRoutes.ts). Either path ends up broadcasting the same
// 'receive_message' socket event to every member's open ChatPanel.

import type { CalendarTarget } from './chat/ChatCalendar';
import { useSitePhotos } from '../lib/useSitePhotos';
import { siteChanged } from '../lib/sitePhotos';
import { quoteOfMessage, quoteOfReply } from '../lib/chatQuote';
import { QuoteThumb, QuoteWords } from './chat/ChatQuote';
import { ChatImageViewer, photoItem, type ChatImageItem, type ChatViewerActions, chatAttachmentUrl, useChatThumbUrl } from './chat/ChatImageViewer';
import { ChatDocViewer, type ChatDocItem } from './chat/ChatDocViewer';
import { compressChatPhoto } from '../lib/imageCompress';
import { UserAvatar } from './UserAvatar';
import { PersonPhoto } from './chat/PersonPhoto';
import { MemberSheet } from './chat/MemberSheet';
import { MentionChooser } from './chat/MentionChooser';
import { keepMentions, mentionName, mentionsMe, mentionTargets } from '../lib/chatMentions';
import { ForwardIcon } from './chat/ForwardIcon';
import { MultiSelectFilter } from './MultiSelectFilter';
import { wallpaperCss, useDefaultWallpaper, WallpaperPicker, MessageMenu, ForwardPopup, ReportPopup, PinPopup, PinnedBar, ChatPin, ReactionChips, ReactionsWho, useChatProfile, PersonDetails, SharedMedia, CommonGroups, MyAboutPopup } from './chat/ChatExtras';
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { Capacitor } from '@capacitor/core';
import { VoiceRecorder } from 'capacitor-voice-recorder';
import { saveItems } from '../lib/saveAs';
import { MessageInfoPanel } from './chat/MessageInfo';
import { Info, CalendarDays, Mail, ArrowLeft, Search, Plus, X, Send, Paperclip, Check, CheckCheck, CheckSquare, Users, UserPlus, Shield, LogOut, Trash2, MessageSquare, MessageSquarePlus, Link as LinkIcon, Mic, Music, Phone, Video, ChevronDown, Ban, UserRound, Forward, Reply, Star, BellOff, Eraser, Timer, Archive, Pin, ExternalLink, Clock, RotateCw, Camera, Smile, ClipboardCheck, Copy, Sparkles, Loader2, Bell, MoreVertical, SlidersHorizontal, CalendarSearch, Bookmark, LayoutGrid, Download, BarChart3, MapPin, FileText, Sticker as StickerIcon, Image as ImageIcon, PhoneMissed, Settings, FileSpreadsheet, FileArchive, CornerUpLeft, Keyboard as KeyboardIcon } from 'lucide-react';
import { QuickRepliesPopup, SlashReplyList, useQuickReplies, useSlashReplies } from './chat/ChatQuickReplies';
import { AutoReplyBar, AutoReplySheet, AutoReplyTag, isAutoReply, useAutoReply, useAway } from './chat/ChatAutoReply';
import { SelectActions, SelectBar, SelectBox, selectAction } from './chat/ChatSelectChats';
import { ChatListChips, ListTags, MentionMark, ChatRoomMenu, chipMatches, isUnread, useChatLists, type ChatChip } from './chat/ChatListActions';
import { MentionOverlay, boxMentions } from './chat/MentionOverlay';
import { FormatBar, formatKey, formatBox, newLineBox, newLineTyped } from './chat/ChatFormatBar';
import { dropEmptyItem, isFormatted, wordsOf, type FormatKind } from '../lib/chatFormat';
import { useFileDrop, useNoStrayDrop, DropHere } from './chat/ChatDrop';
import { ChatListResizer, savedListWidth } from './chat/ChatListResizer';
import { ChatCamera } from './chat/ChatCamera';
import { wantsPhoneCamera } from '../lib/chatCameraShot';
import { isAppleMobile } from '../lib/deviceKind';
import { ChatAttachPreview, toDrafts, MAX_ATTACH_FILES, type AttachDraft } from './chat/ChatAttachPreview';
import { ChatFileCard } from './chat/ChatFileCard';
import { clearChatNotification } from '../lib/chatNotify';
import { GroupAvatar, GroupHeader, GroupSettings, MuteRow, MentionsOnlyRow, ChatSoundRow, ChatBubbleRow, StarredPopup, isMuted, DisappearRow, InviteLinkRow, JoinRequestsRow, LinkedGroupRow, JoinInvitePopup } from './chat/GroupInfo';
import { formatDate } from '../lib/formatDate';
import { User, ChatRoom, ChatMessage, ChatRoomMember, ChatDirectoryUser, ChatReadReceipt, ChatReaction } from '../types';
import { ChatHeadsRow, useChatHeads } from './chat/ChatHeadsSwitch';
import { useDarkMode } from '../lib/colorMode';
import { STATUS_LAYER, useStatusIcons } from '../lib/statusBarIcons';
import { useIsPhone } from '../lib/useScrolling';
import { ChatExportPopup } from './chat/ChatExport';
import { apiUrl } from '../lib/api';
import { connectChatSocket, getChatSocket } from '../lib/chatSocket';
import { getDraft, setDraft, useDraftsChanged } from '../lib/chatDrafts';
import { setTyping, setOnline, setOnlineList, useIsOnline } from '../lib/chatLive';
import { HeadStatus, OnlineDot, OnlineText } from './chat/LiveBits';
import { CallsList, NewCall, PhonePlus } from './chat/ChatCalls';
import { ChatInstallSheet } from './chat/ChatInstallSheet';
import { isChatAppWindow, takeInstallParam } from '../lib/chatInstall';
import { attachDraftCount, getAttachDrafts, loadAttachDraftIndex, saveAttachDrafts, useAttachDraftsVersion } from '../lib/chatAttachDrafts';
import { EmojiPicker } from './chat/EmojiPicker';
import { StickerImage } from './chat/StickerImage';
import { stickerIdOf, stickerName, type Sticker } from '../lib/chatStickers';
import { loadEmoji } from '../lib/emoji';
import { AudioFile, VoiceNote } from './chat/VoiceNote';
import { ChatApprovals, useApprovalCount } from './chat/ChatApprovals';
import { AttachMenu, ScheduleComposer, useScheduled, PollComposer, LocationComposer, ContactComposer, PollBubble, LocationCard, ContactCard, type RichKind } from './chat/ChatRich';
import { ThreadSheet } from './chat/ChatThread';
import { ChatCommunities } from './chat/ChatCommunities';
import { NoticesPopup, useChatNotices, unreadNotices } from './chat/ChatNotices';
import { configureOutbox, sendText, sendFile, newBatch, sendRich, retrySend, discardSend, cancelSend, flushOutbox, onSent, settleByClientId, useOutbox, outboxAsMessage, addPreparing } from '../lib/chatOutbox';
import { PendingFile, UploadLine } from './chat/ChatUploads';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { onKeyboardResize } from '../lib/keyboardResize';
import { useEmojiDock } from '../lib/useEmojiDock';
import { useTapOutsideClose } from '../lib/useTapOutsideClose';
import { confirmDialog } from '../lib/confirmDialog';
import { CallSetupSheet, callSetupMissing, useCallSetup } from './CallSetupCard';
import { enableWebPush, webPushPermission } from '../lib/webPush';
import { isIOSDevice, isStandalone } from './AddToHomeScreen';
import { openAttachment } from '../lib/openAttachment';
import { loadCachedRooms, saveCachedRooms, cachedMessages, cacheMessages, forgetCachedMessages } from '../lib/chatCache';
import { timeOnly, dayKey, dayLabel, listTimeLabel, formatRecordingTime, roomDisplayName, CHAT_ATTACH_ACCEPT, CHAT_ATTACH_ACCEPT_VIDEO, CHAT_AUDIO_ACCEPT, CHAT_PHOTO_ACCEPT, isAudioFile, isVideoFile, avatarColor, CHAT_TEXT_MAX, firstLink, messageMentionsAll, renderMessageContent, LinkPreviewCard, VideoAttachment, AttachmentImage, buildAlbums } from './chat/ChatMessageParts';
import { ShareToChat, SendFilesTo } from './chat/ShareToChat';
import { ChatWelcome } from './chat/ChatWelcome';
import { type ChatPlace, PLACE_NAME, inPlaces, PlaceChips, deptOptionsOf, MemberPickerModal, NewRoomModal, LinkGroupModal } from './chat/NewChatModals';
export { firstLink, buildAlbums };

interface ChatPanelProps {
  token: string;
  user: User;
  onBack: () => void;
  // Set by App.tsx when a Chat push notification was just tapped — opens
  // straight to that conversation once the room list has loaded. Cleared via
  // onInitialRoomHandled so re-opening Chat later doesn't keep jumping back.
  initialRoomId?: number | null;
  onInitialRoomHandled?: () => void;
  // 'fullscreen' (default): the original behavior — .chat-shell takes over
  // the whole viewport via `position: fixed; inset: 0`, tracking
  // window.visualViewport itself. 'modal': used by App.tsx's docked
  // FloatingChatButton popup, which already renders its own fixed backdrop +
  // sized card (New Leave Application-modal-sized) around this component —
  // here ChatPanel just needs to fill that card (w-full h-full), not the
  // whole screen, so the fixed positioning/visualViewport tracking below is
  // skipped entirely in this mode.
  variant?: 'fullscreen' | 'modal';
  // Phone bottom bar's avatar -> the Profile page (App.tsx).
  onOpenProfile?: () => void;
  // Inside the Android app's chat bubble (ChatStandalone ?bubble=1): no page
  // behind the chat list, so its ← is left out; no calls from there (the app
  // itself holds calls), so no call buttons or Calls tab.
  inBubble?: boolean;
  // Opened as "Credence Chat" (the Chat icon / shortcut, lib/chatApp.ts): no
  // page behind the chat list, so its ← is left out, and the ⋮ menu has
  // "Open CredenceHR" to go to the rest of the app.
  onOpenHr?: () => void;
}

// The last message under a chat's name: a plain icon and words (never an emoji, which each device draws its own way).
// A photo's caption and a file's name stand for it; a video / voice message says how long it is. Third = a missed call (red).
function roomPreview(room: ChatRoom, meId: number): [React.ComponentType<{ className?: string }> | null, string, boolean?] {
  const text = room.last_message_content || '';
  const name = room.last_message_filename || '';
  const long = (n: number | null | undefined) => (n ? ` (${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')})` : '');
  if (room.last_message_unsent) return [Ban, room.last_message_sender_id === meId ? 'You deleted this message' : 'This message was deleted'];
  switch (room.last_message_type) {
    case 'poll': return [BarChart3, text || 'Poll'];
    case 'location': return [MapPin, 'Location'];
    case 'contact': return [UserRound, text.replace(/^👤\s*/u, '') || 'Contact'];
    case 'sticker': return [StickerIcon, stickerName(text)];
    case 'image': return [ImageIcon, text || 'Photo'];
    case 'video': return [Video, text || `Video${long(room.last_message_seconds)}`];
    case 'audio': return [Mic, `Voice message${long(Number(/-(\d{1,5})s\.\w+$/.exec(name)?.[1]))}`];
    case 'file': return [isAudioFile({ name }) ? Music : FileText, text || name || 'File'];
  }
  // A call's record (CallRoutes.ts logCall).
  const call = /^📞\s*(.+)$/su.exec(text);
  // Red only for the person who missed it, not for the one who called.
  if (call) return [/^Missed/.test(call[1]) ? PhoneMissed : Phone, call[1], /^Missed/.test(call[1]) && room.last_message_sender_id !== meId];
  return [null, text || 'No messages yet'];
}
// A reaction newer than the last message takes its place: 'You reacted ✅ to: "Photo"'. In a group, who it was.
function reactionPreview(room: ChatRoom, meId: number): { lead: string; emoji: string; Icon: React.ComponentType<{ className?: string }> | null; text: string } | null {
  const r = room.last_reaction;
  if (!r) return null;
  const [Icon, text] = roomPreview(
    { ...room, last_message_content: r.content, last_message_type: r.message_type, last_message_filename: r.filename, last_message_seconds: null, last_message_unsent: false },
    meId
  );
  return { lead: r.user_id === meId ? 'You reacted' : room.type === 'direct' ? 'Reacted' : `${r.name} reacted`, emoji: r.emoji, Icon, text };
}
// In search results: what came with the message — photo, video, voice, PDF / Word, Excel, zip… (like WhatsApp). Nothing for plain text.
const HitIcon: React.FC<{ m: ChatMessage }> = ({ m }) => {
  const n = (m.attachment_filename || '').toLowerCase();
  const by: Partial<Record<ChatMessage['message_type'], [React.ComponentType<{ className?: string }>, string]>> = {
    image: [ImageIcon, 'Photo'],
    video: [Video, 'Video'],
    audio: [Mic, 'Voice message'],
    poll: [BarChart3, 'Poll'],
    location: [MapPin, 'Location'],
    contact: [UserRound, 'Contact'],
    sticker: [StickerIcon, 'Sticker'],
    file: isAudioFile({ name: n }) ? [Music, 'Audio file'] : /\.(xlsx?|xlsm|csv)$/.test(n) ? [FileSpreadsheet, 'Excel file'] : /\.(zip|rar|7z)$/.test(n) ? [FileArchive, 'Zip file'] : [FileText, /\.pdf$/.test(n) ? 'PDF file' : 'File']
  };
  const it = by[m.message_type];
  if (!it) return null;
  const Icon = it[0];
  return (
    <span role="img" aria-label={it[1]} title={it[1]} data-testid="chat-hit-icon" data-kind={it[1]} className="inline-block align-[-3px] mr-1 text-slate-500">
      <Icon className="w-4 h-4" />
    </span>
  );
};
// What to show of a found message: the part with the searched words — its text, or else the file's name.
const hitText = (m: ChatMessage, q: string, nameFirst = false): string => {
  const words = wordsOf(m);
  const name = m.attachment_filename || '';
  const cand = (nameFirst ? [name, words] : [words, name]).filter(Boolean);
  const kinds: Record<string, string> = { image: 'Photo', video: 'Video', audio: 'Voice message' };
  return cand.find((c) => c.toLowerCase().includes(q.toLowerCase())) || cand[0] || kinds[m.message_type] || 'File';
};
// A phone: room for a finger around a small name or photo (the space is not seen).
const FINGER = "touch-manipulation pointer-coarse:select-none pointer-coarse:active:opacity-60 pointer-coarse:before:content-[''] before:absolute before:-top-3 before:z-[1]";
// Green, like the count on a chat in the list.
const RailCount: React.FC<{ n: number }> = ({ n }) =>
  n > 0 ? <span className="absolute top-1 right-0.5 min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-white text-[10px] font-semibold leading-4 text-center">{n > 99 ? '99+' : n}</span> : null;

// Phone bottom bar: the signed-in account's own photo (initials until /
// unless one loads).
const MyAvatar: React.FC<{ token: string; user: User }> = ({ token, user }) => (
  <UserAvatar userId={user.id} name={user.name} token={token} className="w-8 h-8 text-[11px] ring-2 ring-white" />
);

// A member as people know them: what to search by, and the line shown under the name (Employee ID · Designation · Department).
const memberHay = (m: ChatRoomMember) => [m.name, m.employee_code, m.designation, m.department, m.username].map((v) => String(v || '').toLowerCase()).join(' ');
// The round buttons beside a message on a computer (React, Forward).
const HOVER_CHIP = 'w-8 h-8 rounded-full bg-white/95 border border-slate-200 shadow-sm flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-white';
const memberSub = (m: ChatRoomMember) => [m.employee_code, m.designation, m.department].filter(Boolean).join(' · ');
const MEMBERS_PAGE = 50;

// "😂😂" / "🎉" / "👍🏻": how many emoji make up the whole message (1–3), else 0.
const EMOJI_ONLY = /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)+$/u;
function emojiOnlyCount(text: string | null | undefined): number {
  const t = (text || '').replace(/\s+/g, '');
  if (!t || t.length > 40 || !EMOJI_ONLY.test(t)) return 0;
  let n = 0;
  try {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment: (s: string) => Iterable<unknown> } }).Segmenter;
    if (Seg) for (const _ of new Seg(undefined, { granularity: 'grapheme' }).segment(t)) n++;
    else n = Array.from(t.replace(/[\uFE0F\u200D]|\p{Emoji_Modifier}/gu, '')).length;
  } catch {
    return 0;
  }
  return n >= 1 && n <= 3 ? n : 0;
}

// Nobody can see the chat: the tab / app is in the background, or the
// Android chat head folded its kept page away (ChatHeadService.java).
function chatPageHidden(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
  return (window as unknown as { __chatHeadHidden?: boolean }).__chatHeadHidden === true;
}

// Credence Mail inside the chat window (rail -> Mail) — its own chunk, loaded on first open.
const CredenceMail = React.lazy(() => import('./mail/CredenceMail').then((m) => ({ default: m.CredenceMail })));
// Calendar (rail -> Calendar; the top of the list on a phone) — the same.
// Its own small copy: SitePhotos.tsx itself is loaded only when it is opened.
const SiteRowPicture: React.FC<{ token: string; id: number | null }> = ({ token, id }) => {
  const url = useChatThumbUrl(token, id ? -id : null);
  return <span className="w-12 h-12 shrink-0 rounded-full overflow-hidden bg-blue-600 text-white flex items-center justify-center">{url ? <img src={url} alt="" draggable={false} className="w-full h-full object-cover" /> : <Camera className="w-5 h-5" />}</span>;
};
// Chats drawn in the first moment (more than any screen shows).
const FIRST_ROWS = 24;
const SitePhotos = React.lazy(() => import('./chat/SitePhotos').then((m) => ({ default: m.SitePhotos })));
const ChatCalendar = React.lazy(() => import('./chat/ChatCalendar').then((m) => ({ default: m.ChatCalendar })));

// Every piece of state of the chat screen except the message box's text goes
// through useChatState, which notes its value for this render. The message
// list (messageList below) is drawn again only when one of those values
// changes, so typing a message does not redraw every bubble. A new state
// added to ChatPanel must use useChatState too (useState there would leave
// the bubbles showing an old value).
let liveStateSink: unknown[] | null = null;
function useChatState<S>(init: S | (() => S)): [S, React.Dispatch<React.SetStateAction<S>>] {
  const r = useState<S>(init);
  liveStateSink?.push(r[0]);
  return r;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({ token, user, onBack, initialRoomId, onInitialRoomHandled, variant = 'fullscreen', onOpenProfile, inBubble, onOpenHr }) => {
  liveStateSink = []; // see useChatState
  // The last chat list seen on this device first (lib/chatCache.ts), refreshed from the server right after.
  const [rooms, setRooms] = useChatState<ChatRoom[]>(() => loadCachedRooms(user.id));
  const roomsFromServerRef = useRef(false);
  const [activeRoomId, setActiveRoomId] = useChatState<number | null>(null);
  const [messages, setMessages] = useChatState<ChatMessage[]>([]);
  // Which chat `messages` belongs to (null while a chat is loading), so only
  // its own messages are remembered for it (lib/chatCache.ts).
  const messagesRoomRef = useRef<number | null>(null);
  // The photo viewer: which photos (this conversation's, or the Photos grid's) and where to start.
  const [photoViewer, setPhotoViewer] = useChatState<{ images: ChatImageItem[]; startId: number } | null>(null);
  // A PDF opened from the chat: full-screen like WhatsApp (chat/ChatDocViewer.tsx).
  const [docViewer, setDocViewer] = useChatState<ChatDocItem | null>(null);
  const closeViewers = () => {
    setPhotoViewer(null);
    setDocViewer(null);
  };
  const conversationPhotos = useCallback(
    (): ChatImageItem[] =>
      messages.flatMap((m, i) =>
        m.message_type === 'image' && m.has_attachment
          ? [{ ...photoItem(m), apart: messages[i - 1]?.message_type !== 'image' }]
          : []
      ),
    [messages]
  );
  // Select several messages (Module Access -> Chat: select several messages). null = not selecting.
  const canSelect = user.role === 'superadmin' || !!user.can_select_chat_messages;
  const SELECT_MAX = 20;
  // Photo albums (Module Access -> Chat: photo albums): display only.
  const canAlbums = user.role === 'superadmin' || !!user.can_view_chat_albums;
  // Reply threads (Module Access -> Chat: reply threads): "N replies" under a message opens just that conversation.
  const canThreads = user.role === 'superadmin' || !!user.can_use_chat_threads;
  const [threadRootId, setThreadRootId] = useChatState<number | null>(null);
  // Notices in Chat (Module Access -> Chat: Notices): the Notice Board's own list, here for convenience.
  const canNotices = user.role === 'superadmin' || !!user.can_view_chat_notices;
  // Groups chip above the list (Module Access -> Chat: Groups filter) and the Communities section (-> Chat: Communities).
  const canGroupsFilter = user.role === 'superadmin' || !!user.can_use_chat_groups_filter;
  const canCommunities = user.role === 'superadmin' || !!user.can_view_chat_communities;
  // Mail on the computer rail: only for accounts with Credence Mail (users.can_use_mail, Module Access);
  // the mail API checks the same switch.
  const canMail = user.role === 'superadmin' || !!user.can_use_mail;
  const [mailPane, setMailPane] = useChatState(false);
  // Calendar (Module Access -> Chat: Calendar / set meetings; MeetingCalendar.ts checks the same two). Mail and the
  // Calendar take the place of the chats, one at a time.
  const canCalendar = !inBubble && (user.role === 'superadmin' || !!user.can_view_chat_calendar || !!user.can_manage_chat_calendar);
  const [calendarOn, setCalendarOn] = useChatState(false);
  const calendarOpen = calendarOn && canCalendar;
  const [calendarTarget, setCalendarTarget] = useChatState<CalendarTarget | null>(null);
  const mailOpen = mailPane && !calendarOpen;
  const setMailOpen = useCallback((on: boolean) => {
    setCalendarOn(false);
    setMailPane(on);
  }, []);
  // A tapped "New meeting" / "Meeting tomorrow" notification (App.tsx): straight to its day.
  useEffect(() => {
    // In the popup they are left for the full Chat, which the tap opens.
    if (!canCalendar || variant !== 'fullscreen') return;
    const open = () => {
      try {
        const t = sessionStorage.getItem('chat_calendar_open');
        if (!t) return;
        sessionStorage.removeItem('chat_calendar_open');
        setCalendarTarget(JSON.parse(t));
        setCalendarOn(true);
      } catch {
        // no storage: the calendar is opened by hand
      }
    };
    open();
    window.addEventListener('credence:chat-calendar', open);
    return () => window.removeEventListener('credence:chat-calendar', open);
  }, [canCalendar, variant]);
  // Project Photos (Module Access -> Chat: Project Photos; SitePhotoRoutes.ts checks the same three): a row in the list and,
  // like a chat, the pane beside it.
  const canSitePhotos = !inBubble && (user.role === 'superadmin' || !!user.can_send_site_photos || !!user.can_view_site_photos || !!user.can_manage_site_photos);
  const siteMe = useSitePhotos(token, canSitePhotos);
  const [siteOn, setSiteOn] = useChatState(false);
  const siteOpen = siteOn && canSitePhotos && !calendarOpen;
  const [siteTarget, setSiteTarget] = useChatState<number | null>(null);
  const siteTargetDone = useCallback(() => setSiteTarget(null), []);
  const openSitePhotos = useCallback(() => {
    setMailOpen(false);
    setActiveRoomId(null);
    setSiteOn(true);
  }, [setMailOpen]);
  // Another chat opened: that one takes its place.
  useEffect(() => {
    if (activeRoomId) setSiteOn(false);
  }, [activeRoomId]);
  // A tapped notification of it (App.tsx).
  useEffect(() => {
    if (!canSitePhotos || variant !== 'fullscreen') return;
    const open = () => {
      try {
        const t = sessionStorage.getItem('chat_site_photos_open');
        if (t === null) return;
        sessionStorage.removeItem('chat_site_photos_open');
        setSiteTarget(Number(t) || 0);
        openSitePhotos();
      } catch {
        // no storage: it is opened by hand
      }
    };
    open();
    window.addEventListener('credence:chat-site-photos', open);
    return () => window.removeEventListener('credence:chat-site-photos', open);
  }, [canSitePhotos, openSitePhotos, variant]);
  const [mailUnread, setMailUnread] = useChatState(0);
  useEffect(() => {
    if (!canMail) return;
    let stop = false;
    const load = () =>
      fetch('/api/mail/counts', { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (!stop && d) setMailUnread(Number(d.inboxUnread || 0)); })
        .catch(() => {});
    load();
    const t = window.setInterval(load, 60_000);
    return () => { stop = true; window.clearInterval(t); };
  }, [canMail, token, mailOpen]);
  const chatNotices = useChatNotices(token, canNotices);
  const [showNotices, setShowNotices] = useChatState(false);
  const [selectIds, setSelectIds] = useChatState<number[] | null>(null);
  const [forwardMany, setForwardMany] = useChatState<ChatMessage[] | null>(null);
  const [selectBusy, setSelectBusy] = useChatState(false);
  useEffect(() => setPhotoViewer(null), [activeRoomId]);
  // Select mode ends when you open another chat, and with Esc.
  useEffect(() => setSelectIds(null), [activeRoomId]);
  useEffect(() => setThreadRootId(null), [activeRoomId]);
  // The chat is open: its Android notification (Reply / Mark read) goes.
  useEffect(() => {
    if (activeRoomId) clearChatNotification(activeRoomId);
  }, [activeRoomId]);
  // Replies per message: what the server counted when the page loaded, or what is on screen now if that is more (a reply that just arrived).
  const replyCountOf = useMemo(() => {
    const local = new Map<number, number>();
    if (canThreads) for (const m of messages) if (m.reply_to_id && !m.unsent_at) local.set(m.reply_to_id, (local.get(m.reply_to_id) || 0) + 1);
    return (m: ChatMessage) => (canThreads ? Math.max(m.reply_count || 0, local.get(m.id) || 0) : 0);
  }, [messages, canThreads]);
  useEffect(() => {
    if (selectIds === null) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !forwardMany && setSelectIds(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectIds === null, forwardMany]);
  const [listWidth] = useState(savedListWidth);
  const [roomSearch, setRoomSearch] = useChatState('');
  // Chat list: only one-to-one chats with people of these Departments (empty = all).
  const [roomDepts, setRoomDepts] = useChatState<string[]>([]);
  // …and of Head Office / Project (by their Branch's type; empty = all).
  const [roomPlaces, setRoomPlaces] = useChatState<ChatPlace[]>([]);
  // Phone bottom bar: which list the room column shows, and the "+" menu.
  const [listTab, setListTab] = useChatState<'chats' | 'groups' | 'calls' | 'communities'>('chats');
  // The chat list, each account's own (chat/ChatListActions.tsx): the
  // Archived view, the filter chip, and the open menu of one chat (anchor =
  // the ⌄ on a computer; null = the sheet on a phone).
  const [showArchived, setShowArchived] = useChatState(false);
  const [chip, setChip] = useChatState<ChatChip>('all');
  const chatLists = useChatLists(token);
  const reloadListsRef = useRef(chatLists.reload);
  reloadListsRef.current = chatLists.reload;
  const [rowMenu, setRowMenu] = useChatState<{ room: ChatRoom; anchor: DOMRect | null } | null>(null);
  // The open chat's ⋮ menu in its header (anchored to the button).
  const [headMenu, setHeadMenu] = useChatState<DOMRect | null>(null);
  // A row of the info panel to bring into view when it opens (⋮ -> Disappearing messages / Chat wallpaper).
  const [infoFocus, setInfoFocus] = useChatState<'disappear' | 'wallpaper' | null>(null);
  // Contact / Group info: the round Audio / Video / Search / Add buttons under the photo.
  const infoActionBtn = 'flex flex-col items-center gap-1 w-[76px] py-2.5 rounded-2xl border border-slate-200 text-violet-600 hover:bg-violet-50 text-xs font-medium';
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean; x: number; y: number }>({ timer: null, fired: false, x: 0, y: 0 });
  useBackButtonClose(showArchived && !rowMenu, () => setShowArchived(false));
  // ⋮ -> Select chats: the ticked chats (null = not selecting). Another tab, or in / out of Archived, ends it.
  // An open chat's ⋮ -> Export chat (ChatExport.tsx): the chat being exported.
  // Message info on an own message: who has seen it, and when (chat/MessageInfo.tsx).
  const canMessageInfo = user.role === 'superadmin' || !!user.can_view_message_info;
  const [infoMsg, setInfoMsg] = useChatState<ChatMessage | null>(null);
  const canExportChat = user.role === 'superadmin' || !!user.can_export_chat;
  const [exportFor, setExportFor] = useChatState<number | null>(null);
  const canSelectChats = user.role === 'superadmin' || !!user.can_select_chats;
  const [pickedIds, setPickedIds] = useChatState<number[] | null>(null);
  const picking = pickedIds !== null && canSelectChats;
  useEffect(() => setPickedIds(null), [listTab, showArchived]);
  // Into Archived and back: each list from its top.
  const listScrollRef = useRef<HTMLDivElement>(null);
  // Opening Chat draws what fits on the screen first and the rest of a long list right after: a few hundred chats at
  // once kept the window from appearing (30 Dec 2026).
  const [allRows, setAllRows] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => React.startTransition(() => setAllRows(true)), 150);
    return () => clearTimeout(t);
  }, []);
  useLayoutEffect(() => {
    if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
  }, [showArchived]);
  const [newMenuOpen, setNewMenuOpen] = useChatState(false);
  const newMenuRef = useRef<HTMLDivElement>(null);
  useTapOutsideClose(newMenuOpen, newMenuRef, () => setNewMenuOpen(false));
  // The list header's "+" menu (new chat / group / community / join).
  const [headMenuOpen, setHeadMenuOpen] = useChatState(false);
  const headMenuRef = useRef<HTMLDivElement>(null);
  useTapOutsideClose(headMenuOpen, headMenuRef, () => setHeadMenuOpen(false));
  // The chat list's ⋮ (Starred messages, My chat profile, …) and its folded filters (Head Office / Project, Department).
  const [listMenuOpen, setListMenuOpen] = useChatState(false);
  const listMenuRef = useRef<HTMLDivElement>(null);
  useTapOutsideClose(listMenuOpen, listMenuRef, () => setListMenuOpen(false));
  // ⋮ -> Install Credence Chat (a browser only; /chat?install=1 opens it straight away).
  const [showChatInstall, setShowChatInstall] = useChatState(() => !inBubble && !Capacitor.isNativePlatform() && takeInstallParam());
  const canInstallChat = !inBubble && !Capacitor.isNativePlatform() && !isChatAppWindow();
  const [showListFilters, setShowListFilters] = useChatState(false);
  const canCall = !inBubble && (user.role === 'superadmin' || !!user.can_use_calls);
  // Android app: what this phone allows for calls with the app closed (CallSetupCard.tsx).
  const callSetup = useCallSetup();
  const [showCallSetup, setShowCallSetup] = useChatState(false);
  // iPhone / iPad Home Screen app: calls reach it closed only as notifications
  // (WebPushService webRing) — offer to turn them on from the Calls list.
  const iosApp = isIOSDevice() && isStandalone();
  const [iosPush, setIosPush] = useChatState(() => (iosApp ? webPushPermission() : 'granted'));
  const [iosPushMsg, setIosPushMsg] = useChatState('');
  const turnOnIosPush = async () => {
    const r = await enableWebPush(token);
    setIosPush(webPushPermission());
    setIosPushMsg(r.status === 'denied' ? 'Blocked — open iPhone Settings → Notifications → CredenceHR and allow them.' : r.status === 'failed' ? (r as { reason: string }).reason : '');
  };
  const [messageInput, setMessageInput] = useState(''); // left out of useChatState on purpose
  // The unsent text that was in the box when a message edit began (put back after).
  const editStashRef = useRef('');
  useAttachDraftsVersion(); // …and "Draft: 📎 2 files" (lib/chatAttachDrafts.ts)
  useEffect(() => void loadAttachDraftIndex(user.id), [user.id]);
  const [sending, setSending] = useChatState(false);
  // Ticks on your own messages: for every other member, how far they have read
  // and how far it has reached them (server: /api/chat/rooms/:id/receipts).
  // One tick = sent; two grey = reached everyone; two blue = everyone has read.
  const [receipts, setReceipts] = useChatState<{ id: number; read: number; delivered: number }[]>([]);
  const receiptsRoomRef = useRef<number | null>(null);
  const loadReceipts = useCallback(
    async (roomId: number) => {
      try {
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/receipts`), { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok && activeRoomIdRef.current === roomId) setReceipts((await res.json()).others || []);
      } catch {
        // the ticks simply stay as they were
      }
    },
    [token]
  );
  const minRead = receipts.length ? Math.min(...receipts.map((r) => r.read)) : 0;
  const minDelivered = receipts.length ? Math.min(...receipts.map((r) => Math.max(r.delivered, r.read))) : 0;
  // Group/community "Seen by ..." — who has read at least this far, for
  // just YOUR most recent message in the room (see fetchSeenBy below).
  // WhatsApp shows this per-message via long-press; here it's shown inline
  // under only the latest own message, which covers the common case
  // ("has everyone seen my last message yet?") without an extra tap.
  const [seenByLastOwnMessage, setSeenByLastOwnMessage] = useChatState<ChatReadReceipt[]>([]);
  const [seenByRefreshTick, setSeenByRefreshTick] = useChatState(0);
  // "@" mention autocomplete (group/community only) — the text typed after
  // the most recent unclosed "@" before the cursor, or null when not
  // currently mid-mention. See handleTyping/insertMention below.
  const [mentionQuery, setMentionQuery] = useChatState<string | null>(null);
  // Voice message recording. On the native Android app this goes through
  // the capacitor-voice-recorder plugin (native mic APIs) rather than the
  // browser's getUserMedia — getUserMedia is gated behind a secure-context
  // check (https:// or localhost) that a plain LAN/IP http:// origin never
  // satisfies, so it failed with a generic "no permission" error regardless
  // of what AndroidManifest.xml declared (the APK now only opens the https
  // domain — see capacitor.config.ts — so calls get the secure address they
  // need). The native plugin talks to Android's mic APIs directly and
  // isn't subject to that browser restriction. getUserMedia + MediaRecorder
  // is kept as the path for the web build (desktop/mobile browsers, usually
  // served over a real https:// domain where the secure-context check
  // passes fine). Falls back to a plain alert() if denied/unavailable
  // either way — text/image/file messages are unaffected.
  const [isRecording, setIsRecording] = useChatState(false);
  const [recordingSeconds, setRecordingSeconds] = useChatState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Hold-to-record (the mic button): while the finger is down, what releasing
  // will do — send ('hold'), cancel (slid left) or lock (slid up, keep recording).
  const [holdUi, setHoldUi] = useChatState<null | 'hold' | 'cancel' | 'lock'>(null);
  // How loud the voice is right now (browser recording only), newest last.
  const [recLevels, setRecLevels] = useChatState<number[]>([]);
  const levelTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const levelCtxRef = useRef<AudioContext | null>(null);
  const stopLevels = useCallback(() => {
    if (levelTimerRef.current) clearInterval(levelTimerRef.current);
    levelTimerRef.current = null;
    void levelCtxRef.current?.close().catch(() => {});
    levelCtxRef.current = null;
    setRecLevels([]);
  }, []);
  const [replyTo, setReplyTo] = useChatState<ChatMessage | null>(null);
  // Swipe-to-reply on a phone: the message being pulled and how far.
  const swipeRef = useRef<{ id: number; x: number; y: number; dx: number; el: HTMLElement | null } | null>(null);
  // WhatsApp-style message menu / who reacted / own About (chat/ChatExtras.tsx).
  const [menuMsg, setMenuMsg] = useChatState<ChatMessage | null>(null);
  // Where the message menu opens on a computer (right-click point / the ⌄ button), like WhatsApp; null = the popup (phone long-press).
  const [menuAt, setMenuAt] = useChatState<{ x: number; y: number } | null>(null);
  // The ☺ beside a message: the same menu, showing only the reactions.
  const [menuReactOnly, setMenuReactOnly] = useChatState(false);
  const openReact = (m: ChatMessage, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setMenuReactOnly(true);
    setMenuAt({ x: r.left, y: Math.max(8, r.top - 56) });
    setMenuMsg(m);
  };
  // Editing one of your own text messages (menu -> Edit): the box below
  // holds its text and Send saves the change instead of sending a new one.
  const [editing, setEditing] = useChatState<ChatMessage | null>(null);
  const [editError, setEditError] = useChatState('');
  const [forwardMsg, setForwardMsg] = useChatState<ChatMessage | null>(null);
  // Pinned messages of the open chat (bar under the header) and the pin popup.
  const [pins, setPins] = useChatState<ChatPin[]>([]);
  const [pinIndex, setPinIndex] = useChatState(0);
  const [pinMsg, setPinMsg] = useChatState<ChatMessage | null>(null);
  const fetchPins = useCallback(
    async (roomId: number) => {
      try {
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/pins`), { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok && roomId === activeRoomIdRef.current) setPins(await res.json());
      } catch {
        // Offline — the bar keeps what it showed.
      }
    },
    [token]
  );
  const [toast, setToast] = useChatState('');
  const [whoMsg, setWhoMsg] = useChatState<ChatMessage | null>(null);
  const [showMyAbout, setShowMyAbout] = useChatState(false);
  const [profileTick, setProfileTick] = useChatState(0);
  const markedRef = useRef(false);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const patchMessage = useCallback((id: number, patch: Partial<ChatMessage>) => {
    // Replies quoting it follow: no words or picture once it is deleted, its picture when the small copy arrives.
    const quote: Partial<ChatMessage> | null = patch.unsent_at ? { reply_to_content: 'This message was deleted', reply_to_type: null, reply_to_thumb: 0 } : patch.has_thumb ? { reply_to_thumb: 1 } : null;
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : quote && m.reply_to_id === id ? { ...m, ...quote } : m)));
  }, []);
  const unsentPatch: Partial<ChatMessage> = { unsent_at: new Date().toISOString(), content: null, has_attachment: false, attachment_filename: null, reactions: [] };
  // In the app's own viewer (pictures / PDFs shown, Download / Share there) —
  // window.open of a blob did nothing inside the phone app.
  const openChatAttachment = (id: number) => {
    const m = messages.find((x) => x.id === id);
    const name = m?.attachment_filename || '';
    if (m && (m.attachment_mimetype === 'application/pdf' || /\.pdf$/i.test(name))) {
      setDocViewer({ id, sender_id: m.sender_id, sender_name: m.sender_id === user.id ? 'You' : m.sender_name, created_at: m.created_at, filename: name || null });
      return;
    }
    openAttachment(token, `/api/chat/messages/${id}/attachment`, m?.attachment_filename || null);
  };
  // Brings a message into view (a search result, a reply's quote, a pin…) and flashes it. It stays there while the
  // pictures around it load: those used to pull the list back to the newest message (30 Dec 2026).
  const jumpHold = useRef<{ id: number; until: number } | null>(null);
  const jumpRun = useRef(0);
  const jumpRow = (id: number) =>
    (messagesContainerRef.current?.querySelector(`[data-msg-id="${id}"]`) || messagesContainerRef.current?.querySelector(`[data-album-ids*=",${id},"]`)?.closest('[data-msg-id]')) as HTMLElement | null;
  const putJump = (id: number) => {
    const box = messagesContainerRef.current;
    const el = jumpRow(id);
    if (!box || !el) return false;
    const off = el.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
    if (Math.abs(off) > 2) box.scrollTop += off;
    return true;
  };
  const jumpToMessage = async (id: number) => {
    const roomId = activeRoomIdRef.current;
    if (!roomId) return;
    const run = ++jumpRun.current;
    const say = (text: string) => {
      setToast(text);
      setTimeout(() => setToast((t) => (t === text ? '' : t)), 2500);
    };
    // Not loaded yet (older than what is on screen): the earlier pages down to it, put in together.
    const known = messages.length && messages[0].room_id === roomId ? messages : [];
    if (!known.some((m) => m.id === id) && (!known.length || id < known[0].id)) {
      const wait = 'Opening the message…';
      const slow = setTimeout(() => setToast(wait), 400);
      let older: ChatMessage[] = [];
      let failed = false;
      for (let i = 0; i < 40; i++) {
        const before = older[0]?.id ?? known[0]?.id;
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/messages?limit=300${before ? `&beforeId=${before}` : ''}`), { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
        const page: ChatMessage[] | null = res && res.ok ? await res.json().catch(() => null) : null;
        if (run !== jumpRun.current || activeRoomIdRef.current !== roomId) break;
        if (!page) failed = true;
        if (!page?.length) break;
        older = [...page, ...older];
        if (page[0].id <= id) break;
      }
      clearTimeout(slow);
      setToast((t) => (t === wait ? '' : t));
      if (run !== jumpRun.current || activeRoomIdRef.current !== roomId) return;
      if (failed) return say('Could not reach the server — try again.');
      if (older.some((m) => m.id === id)) {
        setMessages((prev) => {
          const have = new Set(prev.map((m) => m.id));
          return [...older.filter((m) => !have.has(m.id)), ...prev];
        });
      }
    }
    // On screen a moment after it is loaded (a long chat on a slow phone takes longer).
    for (let i = 0; i < 40 && !jumpRow(id); i++) await new Promise((r) => setTimeout(r, 50));
    if (run !== jumpRun.current || activeRoomIdRef.current !== roomId) return;
    stickBottomUntil.current = 0;
    handAt.current = Date.now(); // the chat's own start at the newest message stops here
    if (!putJump(id)) return say('That message is no longer in this chat.');
    jumpHold.current = { id, until: Date.now() + 6000 };
    const el = jumpRow(id);
    el?.classList.add('chat-flash');
    setTimeout(() => el?.classList.remove('chat-flash'), 1800);
  };
  // Latest jumpToMessage (it reads `messages`), for a jump after a room opens.
  const jumpToMessageRef = useRef(jumpToMessage);
  jumpToMessageRef.current = jumpToMessage;
  const [showInfoPanel, setShowInfoPanel] = useChatState(false);
  const usualWallpaper = useDefaultWallpaper();
  const recordStartRef = useRef(0);
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const isPhone = useIsPhone();
  const phoneList = isPhone;
  // Its bar floats above the phone's own bottom bar; the chat head's window already ends above that.
  const navRoom = variant === 'fullscreen' ? 'pb-[calc(0.75rem+var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))]' : 'pb-3';
  const darkMode = useDarkMode();
  useStatusIcons(STATUS_LAYER.chat, variant === 'fullscreen' ? (darkMode ? 'white' : 'dark') : null);
  // Calls -> New call: the people who can be called, over the list.
  const [newCallOpen, setNewCallOpen] = useState(false);
  useEffect(() => {
    if (listTab !== 'calls') setNewCallOpen(false);
  }, [listTab]);
  // A call has just left its line in a chat: the Calls list is asked for again.
  const callsKey = useMemo(() => rooms.filter((r) => (r.last_message_content || '').startsWith('📞')).map((r) => `${r.id}:${r.last_message_at}`).join(','), [rooms]);
  const listChips = listTab !== 'calls' && !showArchived && (
    <ChatListChips chip={chip} setChip={setChip} rooms={rooms} lists={chatLists.lists} onCreate={chatLists.create} onRemove={chatLists.remove} showGroups={canGroupsFilter} />
  );
  // For the bar on the left and the welcome card (computer).
  const [filesToSend, setFilesToSend] = useState<File[] | null>(null);
  const { unreadChats, unreadMessages, missedCalls } = useMemo(() => {
    const list = rooms.filter((r) => !r.archived && isUnread(r));
    return {
      unreadChats: list.length,
      unreadMessages: list.reduce((n, r) => n + (r.unread_count || 0), 0),
      missedCalls: list.filter((r) => r.unread_count > 0 && /^📞\s*Missed/u.test(r.last_message_content || '')).length
    };
  }, [rooms]);
  const [members, setMembers] = useChatState<ChatRoomMember[]>([]);
  // Which room `members` belongs to — the header's member names wait for the right list.
  const [membersRoomId, setMembersRoomId] = useChatState<number | null>(null);
  // Group Info -> Members: type to search (name, Employee ID, designation, department); 50 at a time.
  const [memberSearch, setMemberSearch] = useChatState('');
  const [memberLimit, setMemberLimit] = useChatState(MEMBERS_PAGE);
  useEffect(() => { setMemberSearch(''); setMemberLimit(MEMBERS_PAGE); }, [activeRoomId, showInfoPanel]);
  const shownMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return q ? members.filter((m) => memberHay(m).includes(q)) : members;
  }, [members, memberSearch]);
  // "N unread messages": where this account stopped reading when the chat was opened (asked for before the chat
  // is marked read). Kept while the chat stays open; the thread starts there instead of at the bottom.
  const [unreadMark, setUnreadMark] = useChatState<{ roomId: number; afterId: number; count: number } | null>(null);
  const unreadMarkRef = useRef(unreadMark);
  unreadMarkRef.current = unreadMark;
  // Scrolled up away from the newest message: a ↓ button comes back to it.
  const [scrolledUp, setScrolledUp] = useChatState(false);
  // Is the newest message in view? Kept up to date by the list's own scrolling. While it is not (someone is reading older
  // messages), a new message neither moves the list nor counts as read: it is counted on the ↓ button instead.
  const atEndRef = useRef(true);
  const [newBelow, setNewBelow] = useChatState(0);
  // While the person scrolls: the day of the messages at the top of the thread (gone 1.5 s after scrolling stops).
  // Not for the scrolling the app does itself when a chat opens. Shown by changing only the pill itself (no React
  // state), so scrolling never re-renders the whole chat.
  const floatDayEl = useRef<HTMLDivElement | null>(null);
  const setFloatDay = (label: string | null) => {
    const el = floatDayEl.current;
    if (!el) return;
    if (label) el.firstElementChild!.textContent = label;
    el.style.display = label ? 'flex' : 'none';
  };
  const floatDayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const floatDayFrame = useRef<number | null>(null);
  const chatOpenedAt = useRef(0);
  useEffect(() => {
    chatOpenedAt.current = Date.now();
    setFloatDay(null);
  }, [activeRoomId]);
  useEffect(() => () => {
    if (floatDayTimer.current) clearTimeout(floatDayTimer.current);
    if (floatDayFrame.current !== null) cancelAnimationFrame(floatDayFrame.current);
  }, []);
  const showFloatDay = (box: HTMLElement) => {
    if (Date.now() - chatOpenedAt.current < 1000 || floatDayFrame.current !== null) return;
    floatDayFrame.current = requestAnimationFrame(() => {
      floatDayFrame.current = null;
      const top = box.getBoundingClientRect().top;
      let label: string | null = null;
      // The last day divider that has gone above the top edge; none -> the first one is still in view.
      for (const el of Array.from(box.querySelectorAll<HTMLElement>('[data-day-label]'))) {
        if (el.getBoundingClientRect().top - top <= 4) label = el.dataset.dayLabel || null;
        else break;
      }
      setFloatDay(label);
      if (floatDayTimer.current) clearTimeout(floatDayTimer.current);
      floatDayTimer.current = setTimeout(() => setFloatDay(null), 1500);
    });
  };
  // Starred messages: this chat's (info panel) or every chat's (list menu).
  const [starredFor, setStarredFor] = useChatState<{ roomId: number | null } | null>(null);
  // Search inside the open chat.
  const [msgSearchOpen, setMsgSearchOpen] = useChatState(false);
  const [msgSearch, setMsgSearch] = useChatState('');
  const [msgResults, setMsgResults] = useChatState<ChatMessage[] | null>(null);
  // In-chat search: the newest query wins (a slower, older answer is dropped) and a failed search says so
  // instead of "No messages found".
  const msgSearchSeq = useRef(0);
  const [msgSearchErr, setMsgSearchErr] = useChatState<string | null>(null);
  // Search in the open chat (header 🔍, ⋮ -> Search, Contact info -> Search): the box above the messages.
  const openChatSearch = () => {
    setShowInfoPanel(false);
    setMsgSearchOpen(true);
    setMsgSearch('');
    setMsgResults(null);
    setMsgSearchErr(null);
  };
  const runMsgSearch = (q: string) => {
    setMsgSearch(q);
    const seq = ++msgSearchSeq.current;
    if (q.trim().length < 2 || !activeRoomId) {
      setMsgSearchErr(null);
      return setMsgResults(null);
    }
    const roomId = activeRoomId;
    const current = () => msgSearchSeq.current === seq && activeRoomIdRef.current === roomId;
    fetch(apiUrl(`/api/chat/rooms/${roomId}/search?q=${encodeURIComponent(q.trim())}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!current()) return;
        if (!r.ok) {
          setMsgSearchErr((d && d.error) || 'Search failed — try again.');
          return setMsgResults([]);
        }
        setMsgSearchErr(null);
        setMsgResults(Array.isArray(d) ? d : []);
      })
      .catch(() => {
        if (!current()) return;
        setMsgSearchErr('Could not reach the server — try again.');
        setMsgResults([]);
      });
  };
  // Search messages -> 📅 "Search by date": jump to the first message sent on (or after) that day.
  const msgDateRef = useRef<HTMLInputElement>(null);
  const [msgDateBusy, setMsgDateBusy] = useChatState(false);
  const jumpToDate = async (ymd: string) => {
    if (!ymd || !activeRoomId) return;
    const [y, mo, d] = ymd.split('-').map(Number);
    const from = new Date(y, mo - 1, d, 0, 0, 0, 0); // this device's midnight
    setMsgDateBusy(true);
    try {
      const r = await fetch(apiUrl(`/api/chat/rooms/${activeRoomId}/on-date?from=${encodeURIComponent(from.toISOString())}`), { headers: { Authorization: `Bearer ${token}` } });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new Error((j && j.error) || 'Could not go to that date — try again.');
      if (!j.id) {
        setToast('No messages on or after that date.');
        setTimeout(() => setToast(''), 2500);
        return;
      }
      if (window.innerWidth < 768) setMsgSearchOpen(false);
      await jumpToMessage(Number(j.id));
    } catch (e: any) {
      setToast(e?.message || 'Could not go to that date — try again.');
      setTimeout(() => setToast(''), 2500);
    } finally {
      setMsgDateBusy(false);
    }
  };
  // Search across every chat (the list's search box): messages, files or links.
  type GlobalHit = ChatMessage & { room_name: string; room_type: string };
  const [globalKind, setGlobalKind] = useChatState<'messages' | 'files' | 'links'>('messages');
  const [globalHits, setGlobalHits] = useChatState<GlobalHit[] | null>(null);
  const [globalErr, setGlobalErr] = useChatState('');
  const globalRunRef = useRef(0);
  useEffect(() => {
    const q = roomSearch.trim();
    const run = ++globalRunRef.current;
    if (q.length < 2 || listTab === 'calls') {
      setGlobalHits(null);
      setGlobalErr('');
      return;
    }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(apiUrl(`/api/chat/search?q=${encodeURIComponent(q)}&kind=${globalKind}`), { headers: { Authorization: `Bearer ${token}` } });
        if (run !== globalRunRef.current) return;
        // A search the database had to stop (too slow), or one that failed, says so instead of "nothing found".
        const d = await res.json().catch(() => null);
        if (run !== globalRunRef.current) return;
        setGlobalErr(res.ok ? '' : (d && d.error) || (res.status === 503 ? 'This search took too long.' : 'Search failed — try again.'));
        setGlobalHits(res.ok && Array.isArray(d) ? d : []);
      } catch {
        if (run === globalRunRef.current) {
          setGlobalErr('Could not reach the server — try again.');
          setGlobalHits([]);
        }
      }
    }, 350);
    return () => clearTimeout(t);
  }, [roomSearch, listTab === 'calls', globalKind, token]);
  // A group call on in the open chat (GroupCallRoutes.ts gcall:room).
  const [groupCall, setGroupCall] = useChatState<{ callId: string; kind: 'audio' | 'video'; count: number } | null>(null);
  useEffect(() => {
    setGroupCall(null);
    if (!activeRoomId || !canCall) return;
    const roomId = activeRoomId;
    getChatSocket()?.emit('gcall:active', { roomId }, (r: any) => {
      if (activeRoomIdRef.current === roomId) setGroupCall(r?.callId ? { callId: r.callId, kind: r.kind, count: Number(r.count || 0) } : null);
    });
  }, [activeRoomId, canCall]);
  // Join a group with an invite link — opened from the list, or by a link
  // (…/chat?invite=CODE) this page was opened with.
  const [joinCode, setJoinCode] = useChatState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('invite');
    } catch {
      return null;
    }
  });
  const [showNewChatModal, setShowNewChatModal] = useChatState<'direct' | 'group' | 'community' | null>(null);
  const [showAddMembers, setShowAddMembers] = useChatState(false);
  const [showLinkGroup, setShowLinkGroup] = useChatState(false);
  // "Link an existing group" from the Communities section: the community it is for (no chat needs to be open).
  const [linkGroupFor, setLinkGroupFor] = useChatState<number | null>(null);
  const [directory, setDirectory] = useChatState<ChatDirectoryUser[]>([]);
  const [dirLoaded, setDirLoaded] = useChatState(false);
  const [loadingMessages, setLoadingMessages] = useChatState(false);
  // Live-measured viewport size/offset (window.visualViewport), NOT a CSS
  // vh/dvh guess or a hardcoded Navbar-height subtraction — both of those
  // turned out unreliable on the actual device this was tested on (a
  // notch/status-bar inset the CSS math didn't account for, and `position:
  // fixed` not reliably tracking the real viewport once the on-screen
  // keyboard opened). visualViewport reports the ACTUAL visible area
  // directly, keyboard included, so .chat-shell's size/position below is
  // driven by real numbers instead of assumptions. null until the first
  // measurement lands, during which .chat-shell's CSS `inset: 0` fallback
  // (index.css) covers the gap.
  const [viewportSize, setViewportSize] = useChatState<{ height: number; top: number } | null>(null);

  // Scrolled directly via scrollTop (see scrollMessagesToBottom below), NOT
  // scrollIntoView() on a descendant — scrollIntoView walks up and scrolls
  // EVERY scrollable ancestor needed to bring its target into view, which,
  // if this div's own overflow-y-auto ever isn't enough on its own to
  // satisfy that (e.g. a height miscalculation on some device), escalates to
  // scrolling the outer page/body too — that's what was dragging the app's
  // own header and this panel's conversation header off-screen together.
  // Targeting this container specifically makes that structurally
  // impossible: it can never move anything outside itself.
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const roomSearchRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  // Chat's own camera (chat/ChatCamera.tsx): tap for photo, hold for video.
  const [cameraOpen, setCameraOpen] = useChatState(false);
  // The emoji picker over the message box; an emoji goes in where the cursor was.
  const [emojiOpen, setEmojiOpen] = useChatState(false);
  const caretRef = useRef<number | null>(null);
  const emojiBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!emojiOpen) return;
    const close = (ev: Event) => {
      const t = ev.target as Node | null;
      if (t && emojiBoxRef.current?.contains(t)) return;
      if (t instanceof Element && t.closest('[data-emoji-toggle]')) return;
      setEmojiOpen(false);
    };
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && setEmojiOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('touchstart', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('touchstart', close);
      document.removeEventListener('keydown', esc);
    };
  }, [emojiOpen]);
  useEffect(() => setEmojiOpen(false), [activeRoomId]);
  // Sending videos is a Module Access switch (Chat: send videos); watching needs none.
  const canSendVideo = user.role === 'superadmin' || !!user.can_send_chat_video;
  // Poll / location / contact card: each its own switch (Module Access -> Chat); the 📎 menu lists only what is allowed.
  const canPoll = user.role === 'superadmin' || !!user.can_send_chat_poll;
  const canLocation = user.role === 'superadmin' || !!user.can_send_chat_location;
  // An audio file that plays in the chat, and quick replies: each its own switch too.
  const canAudio = user.role === 'superadmin' || !!user.can_send_chat_audio;
  const canQuick = user.role === 'superadmin' || !!user.can_use_chat_quick_replies;
  const quick = useQuickReplies(token, canQuick);
  const canContact = user.role === 'superadmin' || !!user.can_send_chat_contact;
  // "Message <name>" on someone's message in a group (Module Access -> Chat: message a group member).
  const canMessageMember = user.role === 'superadmin' || !!user.can_message_group_members;
  const canSchedule = user.role === 'superadmin' || !!user.can_schedule_chat_message;
  // Translate (Module Access -> Chat: translate messages): the text of the tapped message goes to the AI
  // service and the answer shows under it, for this person only; nothing is kept.
  const canTranslate = user.role === 'superadmin' || !!user.can_translate_chat;
  // AI summary of the unread messages (Module Access -> Chat: AI summary of unread messages): asked for from the
  // "N unread messages" line; the answer shows under it for this person only and is not kept.
  const canSummarize = user.role === 'superadmin' || !!user.can_summarize_chat;
  const [summary, setSummary] = useChatState<{ roomId: number; state: 'loading' | 'done' | 'error'; text?: string; error?: string } | null>(null);
  const summarizeUnread = async (roomId: number, afterId: number) => {
    setSummary({ roomId, state: 'loading' });
    try {
      const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/summary`), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ afterId }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not summarise.');
      setSummary({ roomId, state: 'done', text: d.summary || d.message || 'There is not enough to summarise.' });
    } catch (e: any) {
      setSummary({ roomId, state: 'error', error: e.message });
    }
  };
  // Report to HR (Module Access -> Chat: report a message).
  const canReport = user.role === 'superadmin' || !!user.can_report_chat_messages;
  const [reportMsg, setReportMsg] = useChatState<ChatMessage | null>(null);
  const [translations, setTranslations] = useChatState<Record<number, { state: 'loading' | 'done' | 'error'; text?: string; error?: string }>>({});
  const translateMessage = async (m: ChatMessage) => {
    setTranslations((p) => ({ ...p, [m.id]: { state: 'loading' } }));
    try {
      const res = await fetch(apiUrl(`/api/chat/messages/${m.id}/translate`), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not translate.');
      setTranslations((p) => ({ ...p, [m.id]: { state: 'done', text: d.text } }));
    } catch (e: any) {
      setTranslations((p) => ({ ...p, [m.id]: { state: 'error', error: e.message } }));
    }
  };
  // Transcribe a voice message (Module Access -> Chat: transcribe voice messages): the audio of the tapped voice message goes
  // to the AI service and the written text shows under it, for this person only; nothing is kept.
  const canTranscribe = user.role === 'superadmin' || !!user.can_transcribe_chat;
  const [transcripts, setTranscripts] = useChatState<Record<number, { state: 'loading' | 'done' | 'error'; text?: string; error?: string }>>({});
  const transcribeMessage = async (m: ChatMessage) => {
    setTranscripts((p) => ({ ...p, [m.id]: { state: 'loading' } }));
    try {
      const res = await fetch(apiUrl(`/api/chat/messages/${m.id}/transcribe`), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not transcribe.');
      setTranscripts((p) => ({ ...p, [m.id]: { state: 'done', text: d.text } }));
    } catch (e: any) {
      setTranscripts((p) => ({ ...p, [m.id]: { state: 'error', error: e.message } }));
    }
  };
  // Last seen & privacy (Module Access -> Chat: last seen & privacy).
  const canPrivacy = user.role === 'superadmin' || !!user.can_use_chat_privacy;
  const [hideSeen, setHideSeen] = useChatState(false);
  const hideSeenRef = useRef(false);
  hideSeenRef.current = hideSeen;
  const reloadPrivacy = useCallback(async () => {
    if (!canPrivacy) return;
    try {
      const res = await fetch(apiUrl('/api/chat/me/privacy'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const d = await res.json();
        setHideSeen(!!d.hideLastSeen);
        if (d.hideLastSeen) setOnlineList([]);
        else getChatSocket()?.emit('presence_list', (ids: number[]) => Array.isArray(ids) && setOnlineList(ids));
      }
    } catch {
      // offline — the settings keep their last value
    }
  }, [canPrivacy, token]);
  useEffect(() => void reloadPrivacy(), [reloadPrivacy]);
  // "last seen …" in a one-to-one chat's header (only while the other is not online).
  const [lastSeen, setLastSeen] = useChatState<{ userId: number; at: string | null } | null>(null);
  const [scheduled, reloadScheduled] = useScheduled(token, canSchedule, getChatSocket());
  // The Approvals button (Module Access -> Chat: approvals): own pending approvals, decided here.
  const canApprovals = user.role === 'superadmin' || !!user.can_use_chat_approvals;
  const [showApprovals, setShowApprovals] = useChatState(false);
  const [approvalCount, reloadApprovalCount] = useApprovalCount(token, canApprovals);
  const [attachMenuOpen, setAttachMenuOpen] = useChatState(false);
  const [richComposer, setRichComposer] = useChatState<RichKind | null>(null);
  useEffect(() => {
    setAttachMenuOpen(false);
    setRichComposer(null);
  }, [activeRoomId]);
  // Link cards under messages (Module Access -> Chat: link previews).
  const canLinkPreview = user.role === 'superadmin' || !!user.can_use_link_preview;
  const attachAccept = canSendVideo ? CHAT_ATTACH_ACCEPT_VIDEO : CHAT_ATTACH_ACCEPT;
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingSentRef = useRef<{ roomId: number | null; at: number }>({ roomId: null, at: 0 });
  // Ref mirror of activeRoomId so the socket listeners below (registered
  // once on mount) always see the CURRENT room without needing to
  // re-subscribe every time the user switches chats.
  const activeRoomIdRef = useRef<number | null>(null);
  const pendingReadRef = useRef<{ roomId: number; messageId: number } | null>(null);
  // After a scroll to the newest message, the list keeps following the bottom for a moment (below).
  const stickBottomUntil = useRef(0);
  // When the list was last scrolled by hand.
  const handAt = useRef(0);
  const followsEnd = () => atEndRef.current || Date.now() < stickBottomUntil.current;
  // The newest message is on screen: what waited to be read is read now.
  const seenEnd = () => {
    setNewBelow(0);
    const p = pendingReadRef.current;
    if (!p || chatPageHidden() || p.roomId !== activeRoomIdRef.current) return;
    pendingReadRef.current = null;
    getChatSocket()?.emit('mark_read', { roomId: p.roomId, messageId: p.messageId });
    setRooms((prev) => prev.map((r) => (r.id === p.roomId && r.unread_count ? { ...r, unread_count: 0 } : r)));
  };
  // The message row at the height of a click on the empty space beside it; null on a message, a button or a phone.
  const rowBeside = (e: React.MouseEvent<HTMLElement>): HTMLElement | null => {
    if (e.button !== 0 || cannotSend || selectIds !== null || !window.matchMedia?.('(pointer: fine)').matches) return null;
    if ((e.target as HTMLElement).closest('[data-swipe], button, a, input, textarea, [data-testid="chat-row-avatar"], [role="button"], [role="separator"]')) return null;
    for (const row of Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-msg-id]'))) {
      const at = row.getBoundingClientRect();
      if (e.clientY >= at.top - 4 && e.clientY <= at.bottom + 4) return row;
    }
    return null;
  };
  // Older messages, 50 at a time, as the person scrolls up. The message they are looking at stays where it is.
  const olderRef = useRef<{ roomId: number; busy: boolean; done: boolean }>({ roomId: 0, busy: false, done: false });
  const [olderLoading, setOlderLoading] = useChatState(false);
  const keepPlace = useRef<{ id: string; top: number }[] | null>(null);
  const holdPlace = () => {
    const box = messagesContainerRef.current;
    if (!box) return;
    const edge = box.getBoundingClientRect().top;
    keepPlace.current = Array.from(box.querySelectorAll<HTMLElement>('[data-msg-id]'))
      .map((el) => ({ id: el.dataset.msgId || '', at: el.getBoundingClientRect() }))
      .filter((x) => x.at.bottom > edge)
      .slice(0, 12)
      .map((x) => ({ id: x.id, top: x.at.top }));
  };
  const loadOlder = async () => {
    const roomId = activeRoomId;
    const first = messages[0];
    if (!roomId || !first || loadingMessages || messagesRoomRef.current !== roomId) return;
    if (olderRef.current.roomId !== roomId) olderRef.current = { roomId, busy: false, done: false };
    const state = olderRef.current;
    if (state.busy || state.done) return;
    state.busy = true;
    setOlderLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/messages?limit=50&beforeId=${first.id}`), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return;
      const older: ChatMessage[] = await res.json();
      // The chat was opened again meanwhile: what it shows now starts elsewhere.
      if (olderRef.current !== state || activeRoomIdRef.current !== roomId) return;
      if (older.length < 50) state.done = true;
      if (!older.length || !messagesContainerRef.current) return;
      holdPlace();
      setMessages((prev) => {
        if (prev[0]?.id !== first.id) return prev;
        const have = new Set(prev.map((m) => m.id));
        return [...older.filter((m) => !have.has(m.id)), ...prev];
      });
    } catch {
      // offline: the next scroll tries again
    } finally {
      state.busy = false;
      setOlderLoading(false);
    }
  };
  useLayoutEffect(() => {
    const was = keepPlace.current;
    if (!was) return;
    keepPlace.current = null;
    // Twice: some browsers move the list themselves (scroll anchoring) between the two.
    const put = () => {
      const box = messagesContainerRef.current;
      for (const w of was) {
        const el = box?.querySelector(`[data-msg-id="${w.id}"]`);
        if (!box || !el) continue;
        const off = el.getBoundingClientRect().top - w.top;
        if (Math.abs(off) > 1) box.scrollTop += off;
        return;
      }
    };
    put();
    const f = requestAnimationFrame(put);
    return () => cancelAnimationFrame(f);
  }, [messages]);
  // Leaving the chat with messages below never seen: they stay unread in the list.
  useEffect(() => {
    atEndRef.current = true;
    setNewBelow(0);
    return () => {
      const p = pendingReadRef.current;
      if (!p || p.roomId !== activeRoomId) return;
      pendingReadRef.current = null;
      void fetchRooms();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoomId]);
  useEffect(() => {
    activeRoomIdRef.current = activeRoomId;
  }, [activeRoomId]);

  // The phone's Back from an open conversation goes back to the chat list (not
  // out of Chat to the dashboard). Registered before the popups below, so an
  // open popup or the info panel closes first.
  useBackButtonClose(activeRoomId !== null, () => setActiveRoomId(null));
  useBackButtonClose(!!showNewChatModal, () => setShowNewChatModal(null));
  useBackButtonClose(showChatInstall, () => setShowChatInstall(false));
  useBackButtonClose(showInfoPanel, () => setShowInfoPanel(false));
  // Message info: the third panel on the right; only one of them is open at a time.
  const infoShown = canMessageInfo && infoMsg !== null && infoMsg.room_id === activeRoomId;
  const openMessageInfo = (m: ChatMessage) => {
    setShowInfoPanel(false);
    setMsgSearchOpen(false);
    setInfoMsg(m);
  };
  useBackButtonClose(infoShown, () => setInfoMsg(null));
  useEffect(() => setInfoMsg(null), [activeRoomId]);
  useEffect(() => { if (showInfoPanel || msgSearchOpen) setInfoMsg(null); }, [showInfoPanel, msgSearchOpen]);
  useEffect(() => {
    if (!showInfoPanel || !infoFocus) return;
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-info-row="${infoFocus}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.classList.add('ring-2', 'ring-violet-300', 'rounded-xl');
      setTimeout(() => el?.classList.remove('ring-2', 'ring-violet-300', 'rounded-xl'), 1600);
      setInfoFocus(null);
    }, 250);
    return () => clearTimeout(t);
  }, [showInfoPanel, infoFocus]);
  useEffect(() => setHeadMenu(null), [activeRoomId]);
  useEffect(() => { setMsgSearchOpen(false); setMsgResults(null); setMsgSearch(''); }, [activeRoomId]);
  useEffect(() => { if (showInfoPanel) setMsgSearchOpen(false); }, [showInfoPanel]);
  useBackButtonClose(!!menuMsg, () => setMenuMsg(null));

  const activeRoom = useMemo(() => rooms.find((r) => r.id === activeRoomId) || null, [rooms, activeRoomId]);
  const otherId = activeRoom?.type === 'direct' ? activeRoom.other_participant?.id ?? null : null;
  const otherOnline = useIsOnline(otherId);
  useDraftsChanged(user.id, activeRoomId); // the chat list shows "Draft: …" on other chats
  useEffect(() => {
    setLastSeen(null);
    if (!canPrivacy || hideSeen || otherId == null || otherOnline) return;
    let off = false;
    fetch(apiUrl(`/api/chat/last-seen/${otherId}`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => !off && d?.visible && setLastSeen({ userId: otherId, at: d.lastSeen }))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [canPrivacy, hideSeen, otherId, otherOnline, token]);
  const lastSeenText = (() => {
    if (!lastSeen || lastSeen.userId !== otherId || !lastSeen.at) return '';
    const d = new Date(lastSeen.at);
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
    return `last seen ${days <= 0 ? 'today' : days === 1 ? 'yesterday' : formatDate(lastSeen.at)} ${days <= 1 ? 'at ' + t : ''}`.trim();
  })();
  // Contact / group info page: About, work details, shared media, common groups.
  const profile = useChatProfile(token, showInfoPanel ? activeRoomId : null, profileTick);

  const fetchRooms = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/chat/rooms'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        roomsFromServerRef.current = true;
        setRooms(await res.json());
      }
    } catch {
      // Offline — room list just stays whatever it last was.
    }
  }, [token]);

  // Remember the list (only once the server has answered) and each chat's messages for going back to it.
  useEffect(() => {
    if (roomsFromServerRef.current) saveCachedRooms(user.id, rooms);
  }, [rooms, user.id]);
  useEffect(() => {
    if (activeRoomId && messagesRoomRef.current === activeRoomId) cacheMessages(user.id, activeRoomId, messages);
  }, [messages, activeRoomId, user.id]);

  const fetchDirectory = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/chat/directory'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setDirectory(await res.json());
    } catch {
      // Offline — pickers just show nothing until the next open.
    } finally {
      setDirLoaded(true);
    }
  }, [token]);

  const fetchMembers = useCallback(
    async (roomId: number) => {
      try {
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/members`), { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok) {
          setMembers(await res.json());
          setMembersRoomId(roomId);
        }
      } catch {
        // Offline — info panel just shows the last-known list.
      }
    },
    [token]
  );

  // Connect the socket once (App.tsx also connects it on login — this is a
  // no-op re-entrant call if that already happened, see chatSocket.ts).
  useEffect(() => {
    if (token) connectChatSocket(token);
  }, [token]);

  // Chat -> auto reply (Module Access -> Chat: auto reply): my own, and whether the person of this chat is away. After the
  // socket effect above, so both can listen on it.
  const canAutoReply = user.role === 'superadmin' || !!user.can_use_chat_auto_reply;
  const autoReply = useAutoReply(token, canAutoReply);
  const chatHeads = useChatHeads(token, !inBubble && (user.role === 'superadmin' || !!user.can_use_chat_bubbles));
  const [showAutoReply, setShowAutoReply] = useState(false);
  const away = useAway(token, activeRoom?.is_self ? null : otherId);
  useBackButtonClose(showAutoReply, () => setShowAutoReply(false));

  // The chat list first; the people list (New chat, add members, filters) a moment later, so it doesn't hold up
  // opening Chat (7 Dec 2026). Opening New chat before then just shows it loading.
  useEffect(() => {
    fetchRooms();
    const t = setTimeout(() => void fetchDirectory(), 1200);
    return () => clearTimeout(t);
  }, [fetchRooms, fetchDirectory]);

  // Waiting messages (lib/chatOutbox.ts): drawn at the end of their chat,
  // and added to the chat for real once the server has them.
  const outbox = useOutbox();
  useEffect(() => {
    configureOutbox(token, user.id, user.name);
    return onSent((m) => {
      if (m.room_id === activeRoomIdRef.current) setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
    });
  }, [token, user.id, user.name]);
  const shownMessages = useMemo(() => {
    const waiting = outbox.filter((o) => o.roomId === activeRoomId).map(outboxAsMessage);
    return waiting.length ? [...messages, ...waiting] : messages;
  }, [messages, outbox, activeRoomId]);
  // Photo albums among the messages on screen. Kept while selecting: a tap
  // ticks the whole album (like WhatsApp), not one photo at a time.
  const albums = useMemo(() => (canAlbums ? buildAlbums(shownMessages) : { heads: new Map<number, ChatMessage[]>(), memberOf: new Map<number, number>() }), [canAlbums, shownMessages]);
  // The ids a tap selects: every photo of its album, or just the message.
  const selectableIdsOf = (id: number): number[] => {
    const head = albums.memberOf.get(id);
    const members = head !== undefined ? albums.heads.get(head) : null;
    return members ? members.filter((m) => !m._pending && !m.unsent_at).map((m) => m.id) : [id];
  };
  // Forward beside a message: photos sent together go together.
  const forwardAll = (m: ChatMessage) => {
    const set = selectableIdsOf(m.id).map((id) => messages.find((x) => x.id === id)).filter((x): x is ChatMessage => !!x);
    if (set.length > 1) setForwardMany(set);
    else setForwardMsg(m);
  };
  // Save photos and files from the message menu or the select bar (lib/saveAs.ts asks where, on a computer).
  const savable = (m: ChatMessage) => !!m.has_attachment && !m.unsent_at && !m._pending && m.message_type !== 'sticker';
  const menuAlbum = menuMsg ? selectableIdsOf(menuMsg.id).map((id) => messages.find((m) => m.id === id)).filter((m): m is ChatMessage => !!m && savable(m)) : [];
  const saveFiles = async (list: ChatMessage[]) => {
    const n = await saveItems(
      list.map((m) => ({
        name: m.attachment_filename || `${m.message_type}-${m.id}.${(m.attachment_mimetype?.split('/')[1]?.split(/[;+]/)[0] || 'jpg').replace('jpeg', 'jpg')}`,
        mime: m.attachment_mimetype,
        photo: m.message_type === 'image',
        load: async () => {
          const url = await chatAttachmentUrl(token, m.id);
          if (!url) throw new Error('not loaded');
          return (await fetch(url)).blob();
        }
      }))
    );
    // The Android app shows its own "Saved to Gallery" for one.
    if (n === null || (n === 1 && list.length === 1 && Capacitor.isNativePlatform())) return;
    setToast(n === list.length ? (n === 1 ? 'Saved.' : `Saved ${n} files.`) : n ? `Saved ${n} of ${list.length}. Try the rest again.` : 'Could not save. Try again.');
    setTimeout(() => setToast(''), 3000);
  };
  // The message the "N unread messages" line sits above: the first one from someone else after where reading stopped
  // (or the oldest loaded one when the unread run starts before it).
  const unreadFirstId = useMemo(() => {
    if (!unreadMark || unreadMark.roomId !== activeRoomId) return null;
    const m = messages.find((x) => x.id > unreadMark.afterId && x.sender_id !== user.id && x.message_type !== 'system');
    return m ? m.id : null;
  }, [messages, unreadMark, activeRoomId, user.id]);

  // Live socket listeners — attached once per mount, not per active room, so
  // a message arriving for a room that ISN'T open still updates its unread
  // badge/preview in the sidebar.
  useEffect(() => {
    const socket = getChatSocket();
    if (!socket) return;

    const onReceive = (msg: ChatMessage) => {
      setRooms((prev) => {
        const idx = prev.findIndex((r) => r.id === msg.room_id);
        if (idx === -1) {
          fetchRooms(); // a room we're not tracking yet (e.g. just added) — full refresh
          return prev;
        }
        const next = [...prev];
        const isActive = msg.room_id === activeRoomIdRef.current;
        const counts = !isActive && msg.sender_id !== user.id && msg.message_type !== 'system';
        // Left from before the chat was read: not counted on.
        const namedBefore = next[idx].unread_count ? next[idx].unread_mentions || 0 : 0;
        next[idx] = {
          ...next[idx],
          last_message_id: msg.id,
          last_message_content: wordsOf(msg) || null,
          last_message_type: msg.message_type,
          last_message_sender_id: msg.sender_id,
          last_message_at: msg.created_at,
          last_message_filename: msg.attachment_filename,
          last_message_seconds: null,
          last_message_unsent: false,
          last_reaction: null,
          last_message_state: msg.sender_id === user.id && !next[idx].is_self && msg.message_type !== 'system' ? 'sent' : null,
          unread_count: counts ? next[idx].unread_count + 1 : next[idx].unread_count,
          unread_mentions: namedBefore + (counts && next[idx].type !== 'direct' && mentionsMe(msg, user) ? 1 : 0)
        };
        const [room] = next.splice(idx, 1);
        next.unshift(room);
        return next;
      });
      settleByClientId(msg.client_id, msg.id);
      if (msg.room_id === activeRoomIdRef.current) {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        // Read only if someone can see it: a phone tab in the background, or
        // the Android chat head's page kept while folded (ChatHeadService
        // sets __chatHeadHidden), waits until it is shown again (effect below).
        // The same while the person is reading further up: read once they come down to it (seenEnd).
        if (msg.sender_id !== user.id) {
          if (chatPageHidden() || !followsEnd()) pendingReadRef.current = { roomId: msg.room_id, messageId: msg.id };
          else socket.emit('mark_read', { roomId: msg.room_id, messageId: msg.id });
        }
      }
    };
    const onTyping = ({ roomId, userId, isTyping }: { roomId: number; userId: number; isTyping: boolean }) => {
      setTyping(roomId, userId, isTyping); // lib/chatLive.ts — wakes only the "typing..." line
    };
    // The ticks in the list. One to one: at once. A group: only when everyone has it, so its receipts are asked for — at most
    // once in 2 seconds, as a big group reads in a burst.
    const asking = new Map<number, ReturnType<typeof setTimeout>>();
    const listTick = (roomId: number, userId: number, messageId: number, state: 'read' | 'delivered') => {
      if (userId === user.id) return;
      const room = roomsRef.current.find((r) => r.id === roomId);
      if (!room || !room.last_message_state || room.last_message_state === 'read' || messageId < (room.last_message_id || 0)) return;
      if (room.type === 'direct') {
        setRooms((prev) => prev.map((r) => (r.id === roomId && r.last_message_state && r.last_message_state !== 'read' && messageId >= (r.last_message_id || 0) ? { ...r, last_message_state: state } : r)));
        return;
      }
      if (asking.has(roomId)) return;
      asking.set(
        roomId,
        setTimeout(async () => {
          asking.delete(roomId);
          try {
            const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/receipts`), { headers: { Authorization: `Bearer ${token}` } });
            const others: { read: number; delivered: number }[] = res.ok ? (await res.json()).others || [] : [];
            if (!others.length) return;
            const read = Math.min(...others.map((o) => o.read));
            const reached = Math.min(...others.map((o) => o.delivered));
            setRooms((prev) =>
              prev.map((r) => {
                if (r.id !== roomId || !r.last_message_state) return r;
                const last = r.last_message_id || 0;
                return { ...r, last_message_state: read >= last ? 'read' : reached >= last ? 'delivered' : 'sent' };
              })
            );
          } catch {
            // the ticks stay as they were
          }
        }, 2000)
      );
    };
    const onRead = ({ roomId, userId, messageId }: { roomId: number; userId: number; messageId: number }) => {
      listTick(roomId, userId, messageId, 'read');
      if (roomId !== activeRoomIdRef.current) return;
      if (userId !== user.id) {
        setReceipts((prev) => prev.map((r) => (r.id === userId ? { ...r, read: Math.max(r.read, messageId), delivered: Math.max(r.delivered, messageId) } : r)));
      }
      // Someone (including a THIRD member in a group, not just "the other
      // participant" tracked above) just read further — the "Seen by ..."
      // caption on our last own message may need to grow.
      setSeenByRefreshTick((v) => v + 1);
    };
    const onDelivered = ({ roomId, userId, messageId }: { roomId: number; userId: number; messageId: number }) => {
      listTick(roomId, userId, messageId, 'delivered');
      if (roomId !== activeRoomIdRef.current || userId === user.id) return;
      setReceipts((prev) => prev.map((r) => (r.id === userId ? { ...r, delivered: Math.max(r.delivered, messageId) } : r)));
    };
    // An admin deleted this group for everyone.
    const onRoomDeleted = ({ roomId }: { roomId: number }) => {
      forgetCachedMessages(user.id, roomId);
      if (roomId === activeRoomIdRef.current) {
        messagesRoomRef.current = null;
        activeRoomIdRef.current = null;
        setActiveRoomId(null);
        setShowInfoPanel(false);
        setMessages([]);
      }
      fetchRooms();
    };
    const onPresence = ({ userId, online }: { userId: number; online: boolean }) => {
      if (hideSeenRef.current) return; // you hide yours: you do not see others' either
      setOnline(userId, online); // lib/chatLive.ts — wakes only that person's dot / label
    };
    const onMembersChanged = ({ roomId }: { roomId: number }) => {
      if (roomId === activeRoomIdRef.current) {
        fetchMembers(roomId);
        void loadReceipts(roomId);
      }
      fetchRooms();
    };
    // Group name / photo / description / settings changed.
    const onRoomUpdated = ({ roomId }: { roomId: number }) => {
      fetchRooms();
      if (roomId === activeRoomIdRef.current) setProfileTick((t) => t + 1);
    };
    socket.on('room_updated', onRoomUpdated);
    // Favorites, archive, pin, mute or a list changed on another device or window of mine.
    const onMyRooms = () => {
      void fetchRooms();
      void reloadListsRef.current(); // a list made there has a name to show here
    };
    socket.on('my_rooms_changed', onMyRooms);
    socket.on('site_photos_changed', siteChanged);
    const onGroupCall = (d: { roomId: number; callId: string | null; kind?: 'audio' | 'video'; count?: number }) => {
      if (d.roomId !== activeRoomIdRef.current) return;
      setGroupCall(d.callId ? { callId: d.callId, kind: d.kind || 'audio', count: d.count || 0 } : null);
    };
    socket.on('gcall:room', onGroupCall);

    let reactionTimer: ReturnType<typeof setTimeout> | null = null;
    const onReactions = ({ roomId, messageId, reactions, by, senderId }: { roomId: number; messageId: number; reactions: ChatReaction[]; by?: number; senderId?: number }) => {
      if (roomId === activeRoomIdRef.current) patchMessage(messageId, { reactions });
      // The list shows it too ("You reacted ✅ to: …"), or the last message again when it is taken off: asked for
      // again, and only by someone it can show for.
      if (by !== user.id && senderId !== user.id && roomsRef.current.find((r) => r.id === roomId)?.type !== 'direct') return;
      if (reactionTimer) clearTimeout(reactionTimer);
      reactionTimer = setTimeout(() => void fetchRooms(), 250);
    };
    const onPollUpdated = async ({ roomId, messageId }: { roomId: number; messageId: number }) => {
      if (roomId !== activeRoomIdRef.current) return;
      try {
        const res = await fetch(apiUrl(`/api/chat/polls/${messageId}`), { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok) patchMessage(messageId, { poll: await res.json() });
      } catch {
        // offline — the next reload shows it
      }
    };
    // An unread message that names you was changed or deleted: the "@" in the list is counted again.
    const recountNamed = (roomId: number) =>
      setRooms((prev) => {
        if (prev.some((r) => r.id === roomId && r.type !== 'direct' && r.unread_count > 0 && roomId !== activeRoomIdRef.current)) fetchRooms();
        return prev;
      });
    const onUnsent = ({ roomId, messageId }: { roomId: number; messageId: number }) => {
      if (roomId === activeRoomIdRef.current) patchMessage(messageId, { unsent_at: new Date().toISOString(), content: null, has_attachment: false, attachment_filename: null, reactions: [] });
      setRooms((prev) => prev.map((r) => (r.id === roomId && r.last_reaction?.message_id === messageId ? { ...r, last_reaction: null } : r)));
      setRooms((prev) => prev.map((r) => (r.id === roomId && r.last_message_id === messageId ? { ...r, last_message_content: 'This message was deleted', last_message_type: 'text', last_message_unsent: true, last_message_filename: null, last_message_state: null } : r)));
      recountNamed(roomId);
    };
    socket.on('receive_message', onReceive);
    const onEdited = ({ roomId, messageId, content, edited_at, payload }: { roomId: number; messageId: number; content: string; edited_at: string; payload?: string | null }) => {
      if (roomId === activeRoomIdRef.current) patchMessage(messageId, { content, edited_at, ...(payload !== undefined ? { payload } : {}) });
      setRooms((prev) => prev.map((r) => (r.id === roomId && r.last_message_id === messageId ? { ...r, last_message_content: wordsOf({ content, payload }) } : r)));
      recountNamed(roomId);
      setRooms((prev) => prev.map((r) => (r.id === roomId && r.last_reaction?.message_id === messageId ? { ...r, last_reaction: { ...r.last_reaction, content: wordsOf({ content, payload }) } } : r)));
    };
    // A photo's small copy / a PDF's first page, drawn by the sender after the message went out.
    const onThumb = ({ roomId, messageId, pages, bytes, seconds }: { roomId: number; messageId: number; pages: number | null; bytes: number | null; seconds?: number | null }) => {
      if (roomId === activeRoomIdRef.current) patchMessage(messageId, { has_thumb: 1, ...(pages ? { file_pages: pages } : {}), ...(bytes ? { file_bytes: bytes } : {}), ...(seconds ? { file_seconds: seconds } : {}) });
    };
    const onPins = ({ roomId }: { roomId: number }) => {
      if (roomId === activeRoomIdRef.current) void fetchPins(roomId);
    };
    socket.on('pins_changed', onPins);
    socket.on('message_reactions', onReactions);
    socket.on('poll_updated', onPollUpdated);
    socket.on('message_edited', onEdited);
    socket.on('message_thumb', onThumb);
    socket.on('message_unsent', onUnsent);
    socket.on('user_typing', onTyping);
    socket.on('message_read', onRead);
    socket.on('message_delivered', onDelivered);
    socket.on('room_deleted', onRoomDeleted);
    socket.on('presence_change', onPresence);
    socket.on('members_changed', onMembersChanged);
    // Someone asked to join a group I administer (or my own request was decided): refresh the group info / list.
    const onJoinRequests = () => {
      setProfileTick((t) => t + 1);
      fetchRooms();
    };
    socket.on('join_requests_changed', onJoinRequests);
    // Who is online right now — presence_change only reports changes, and
    // the socket is usually connected (for calls) before Chat opens.
    const askPresence = () => socket.emit('presence_list', (ids: number[]) => Array.isArray(ids) && setOnlineList(ids));
    askPresence();
    socket.on('connect', askPresence);
    // The connection came back after a break: send what was waiting, and
    // catch up on what was said while away (new, edited and deleted messages
    // of the open chat, and every chat's preview and unread count).
    const catchUp = async () => {
      void flushOutbox();
      fetchRooms();
      const roomId = activeRoomIdRef.current;
      if (!roomId) return;
      try {
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/messages?limit=50`), { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok || roomId !== activeRoomIdRef.current) return;
        const fresh: ChatMessage[] = await res.json();
        if (!fresh.length) return;
        // Reading older messages: more of what was missed, so that it joins on to them.
        if (!followsEnd()) {
          const more = await fetch(apiUrl(`/api/chat/rooms/${roomId}/messages?limit=300&beforeId=${fresh[0].id}`), { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
          if (more?.ok) fresh.unshift(...((await more.json()) as ChatMessage[]));
          if (roomId !== activeRoomIdRef.current) return;
          holdPlace();
        }
        const cutoff = fresh[0].id;
        setMessages((prev) => {
          const lastKnown = prev.length ? prev[prev.length - 1].id : 0;
          // Nothing older than the page is lost; if more than a page was missed, show the newest page.
          return lastKnown >= cutoff ? [...prev.filter((m) => m.id < cutoff), ...fresh] : fresh;
        });
        const lastId = fresh[fresh.length - 1].id;
        if (followsEnd()) socket.emit('mark_read', { roomId, messageId: lastId });
        else pendingReadRef.current = { roomId, messageId: lastId };
      } catch {
        // still offline — the next reconnect tries again
      }
    };
    socket.io.on('reconnect', catchUp);
    window.addEventListener('online', askPresence);
    return () => {
      socket.io.off('reconnect', catchUp);
      window.removeEventListener('online', askPresence);
      socket.off('connect', askPresence);
      socket.off('receive_message', onReceive);
      socket.off('pins_changed', onPins);
      socket.off('message_reactions', onReactions);
      if (reactionTimer) clearTimeout(reactionTimer);
      socket.off('poll_updated', onPollUpdated);
      socket.off('message_edited', onEdited);
      socket.off('message_thumb', onThumb);
      socket.off('message_unsent', onUnsent);
      socket.off('user_typing', onTyping);
      socket.off('message_read', onRead);
      socket.off('message_delivered', onDelivered);
      asking.forEach((t) => clearTimeout(t));
      socket.off('room_deleted', onRoomDeleted);
      socket.off('presence_change', onPresence);
      socket.off('members_changed', onMembersChanged);
      socket.off('join_requests_changed', onJoinRequests);
      socket.off('room_updated', onRoomUpdated);
      socket.off('my_rooms_changed', onMyRooms);
      socket.off('site_photos_changed', siteChanged);
      socket.off('gcall:room', onGroupCall);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchRooms, fetchMembers, user.id, patchMessage, fetchPins]);

  // "Message" on a contact card: the one-to-one chat with that person.
  const openDirectWith = async (userId: number): Promise<boolean> => {
    try {
      const res = await fetch(apiUrl('/api/chat/rooms'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ type: 'direct', memberIds: [userId] }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.id) throw new Error(d.error || 'Could not open that chat');
      await fetchRooms();
      await openRoom(d.id);
      return true;
    } catch (e: any) {
      setToast(e.message || 'Could not open that chat');
      setTimeout(() => setToast(''), 2500);
      return false;
    }
  };
  // "Reply privately" on someone's message in a group: their one-to-one chat
  // opens with that message quoted above the box (the server checks that both
  // of you are in the group — ChatRoutes.ts privateReplyRoom).
  const replyPrivately = async (m: ChatMessage, from: { id: number; title: string }) => {
    if (!(await openDirectWith(m.sender_id))) return;
    setEditing(null);
    setReplyTo({ ...m, private_from: from });
    setTimeout(() => messageInputRef.current?.focus(), 50);
  };
  // Group info -> a member: their card (chat/MemberSheet.tsx), and the admin actions on them.
  const [memberSheet, setMemberSheet] = useChatState<ChatRoomMember | null>(null);
  useBackButtonClose(!!memberSheet, () => setMemberSheet(null));
  // "@Name" in a message -> that person's card. By the id kept on the message; a name two members share, typed by
  // hand, asks which one (lib/chatMentions.ts). Needs the same switch as the card itself.
  const [mentionChoice, setMentionChoice] = useChatState<ChatRoomMember[] | null>(null);
  useBackButtonClose(!!mentionChoice, () => setMentionChoice(null));
  // The sender's name or photo beside a message in a group -> the same card, with the same switch. Someone who has left
  // the group has no card (it is for members), so their name stays plain text.
  const senderLink = (msg: ChatMessage): (() => void) | undefined => {
    if (!canMessageMember || !activeRoom || activeRoom.type === 'direct' || membersRoomId !== activeRoom.id) return undefined;
    const m = members.find((x) => x.user_id === msg.sender_id);
    return m && (() => setMemberSheet(m));
  };
  const mentionLink = (msg: ChatMessage) => (name: string) => {
    if (!canMessageMember || !activeRoom || activeRoom.type === 'direct' || membersRoomId !== activeRoom.id) return null;
    const who = mentionTargets(name, msg, members.map((m) => ({ id: m.user_id, name: m.name || '', m }))).map((x) => x.m);
    if (!who.length) return null;
    return () => {
      // The finger that opened the message menu by a long press is not a tap on the name.
      if (menuMsg) return;
      if (who.length === 1) setMemberSheet(who[0]);
      else setMentionChoice(who);
    };
  };
  const toggleMemberAdmin = async (m: ChatRoomMember) => {
    if (!activeRoomId) return;
    await fetch(apiUrl(`/api/chat/rooms/${activeRoomId}/members/${m.user_id}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ role: m.role === 'admin' ? 'member' : 'admin' })
    });
    fetchMembers(activeRoomId);
  };
  const removeMember = async (m: ChatRoomMember): Promise<boolean> => {
    if (!activeRoomId) return false;
    const kind = rooms.find((r) => r.id === activeRoomId)?.type === 'community' ? 'community' : 'group';
    if (!(await confirmDialog(`Remove ${m.name} from this ${kind}?`, { tone: 'danger' }))) return false;
    await fetch(apiUrl(`/api/chat/rooms/${activeRoomId}/members/${m.user_id}`), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    fetchMembers(activeRoomId);
    return true;
  };
  // A quote of another chat's message (a private reply): open that chat at it.
  const openQuotedElsewhere = async (roomId: number, messageId: number) => {
    setShowInfoPanel(false);
    await openRoom(roomId);
    setTimeout(() => void jumpToMessageRef.current(messageId), 400);
  };

  const insertEmoji = (emoji: string) => {
    const at = Math.min(caretRef.current ?? messageInput.length, messageInput.length);
    const el = messageInputRef.current;
    const end = el && document.activeElement === el ? Math.max(el.selectionEnd ?? at, at) : at;
    const next = messageInput.slice(0, at) + emoji + messageInput.slice(end);
    const pos = at + emoji.length;
    caretRef.current = pos;
    handleTyping(next, pos);
    requestAnimationFrame(() => messageInputRef.current?.setSelectionRange(pos, pos));
  };

  // The office's stickers beside the emoji: one tap sends it. Not while a message is being edited.
  const stickerSend =
    activeRoomId && !editing
      ? {
          token,
          onSend: (s: Sticker) => {
            sendRich(activeRoomId, { messageType: 'sticker', body: { stickerId: s.id }, label: `Sticker: ${s.name}` }, replyTo);
            setReplyTo(null);
            setEmojiOpen(false);
          }
        }
      : undefined;
  // The emoji list comes down quietly once Chat is open, so the picker opens at once.
  useEffect(() => {
    const t = setTimeout(() => void loadEmoji().catch(() => {}), 2500);
    return () => clearTimeout(t);
  }, []);

  // ⌫ beside the emoji: the marked text, or the one letter / emoji before the cursor (an emoji can be several characters).
  const deleteBeforeCaret = () => {
    const el = messageInputRef.current;
    if (!el || !el.value) return;
    const text = el.value;
    const focused = document.activeElement === el;
    const end = focused ? el.selectionEnd : Math.min(caretRef.current ?? text.length, text.length);
    let start = focused ? el.selectionStart : end;
    if (start === end) {
      if (!end) return;
      const before = text.slice(0, end);
      const Seg = (Intl as any).Segmenter;
      const parts: string[] = Seg ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(before), (x: any) => x.segment) : Array.from(before);
      start = end - parts[parts.length - 1].length;
    }
    caretRef.current = start;
    handleTyping(text.slice(0, start) + text.slice(end), start);
    requestAnimationFrame(() => messageInputRef.current?.setSelectionRange(start, start));
  };

  // Drafts (lib/chatDrafts.ts): each chat keeps its own unsent text. Opening a
  // chat puts its draft in the box; typing saves it; sending or emptying clears it.
  const draftRoomRef = useRef<number | null>(null);
  const skipDraftSaveRef = useRef(false);
  useEffect(() => {
    if (draftRoomRef.current === activeRoomId) return;
    draftRoomRef.current = activeRoomId;
    skipDraftSaveRef.current = true; // the box still holds the other chat's text this render
    setMessageInput(activeRoomId ? getDraft(user.id, activeRoomId) : '');
  }, [activeRoomId, user.id]);
  useEffect(() => {
    if (skipDraftSaveRef.current) {
      skipDraftSaveRef.current = false;
      return;
    }
    if (!activeRoomId || draftRoomRef.current !== activeRoomId || editing) return;
    setDraft(user.id, activeRoomId, messageInput);
  }, [messageInput, activeRoomId, editing, user.id]);

  // The full-screen chat's popups (menus, photo viewer…) sit outside it in the page: they get its font too.
  useEffect(() => {
    if (variant !== 'fullscreen') return;
    document.body.classList.add('chat-font');
    return () => document.body.classList.remove('chat-font');
  }, [variant]);

  // On a computer you can type as soon as a chat opens, without clicking the
  // message box (WhatsApp Web's way); and after a click somewhere else in the
  // chat, typing goes back to the box. Not on a phone: the keyboard would jump
  // up over the messages each time.
  const openChatId = activeRoom?.id ?? null;
  useEffect(() => {
    if (openChatId === null || Capacitor.isNativePlatform() || !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    // The box when it can be typed in now: on screen, and no popup open over it.
    const box = () => {
      const el = messageInputRef.current;
      if (!el || !el.offsetParent || el.disabled) return null;
      return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"], .liquid-glass-backdrop')).some((d) => d.getClientRects().length > 0) ? null : el;
    };
    // After the chat's draft is in the box: the caret goes behind it.
    const t = setTimeout(() => {
      const el = box();
      if (!el || document.activeElement === el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }, 50);
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const paste = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v';
      // A letter, or the start of one in a Bangla / other input method. Space and Enter stay with a focused button.
      const typed = !e.ctrlKey && !e.metaKey && ((e.key.length === 1 && e.key !== ' ') || e.key === 'Process' || e.key === 'Dead');
      if (!paste && !typed) return;
      const at = document.activeElement as HTMLElement | null;
      if (at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(at.tagName))) return;
      box()?.focus({ preventScroll: true }); // the same key press then lands in the box
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [openChatId]);

  // Opening a chat: what was last seen in it shows at once (when nothing new
  // came in since — otherwise it waits, so it can start at "N unread"), and
  // ONE request (GET /open) brings the messages, pins, ticks and members.
  const openRoom = useCallback(
    async (roomId: number) => {
      setActiveRoomId(roomId);
      setShowInfoPanel(false);
      setReplyTo(null);
      setEditing(null);
      setPins([]);
      setPinIndex(0);
      setReceipts([]);
      receiptsRoomRef.current = roomId;
      setMentionQuery(null);
      getChatSocket()?.emit('join_room', roomId);
      activeRoomIdRef.current = roomId;
      const room = rooms.find((r) => r.id === roomId);
      const cached = room && !room.unread_count && !room.marked_unread ? cachedMessages(user.id, roomId) : null;
      messagesRoomRef.current = cached ? roomId : null;
      setMessages(cached || []);
      setLoadingMessages(!cached);
      setUnreadMark(null);
      setScrolledUp(false);
      // Asked for older messages again from here, also when its start had been reached before.
      olderRef.current = { roomId, busy: false, done: false };
      const openedAt = Date.now();
      try {
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/open`), { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok && activeRoomIdRef.current === roomId) {
          const d: { marker: { lastReadId: number; unread: number } | null; messages: ChatMessage[]; pins: ChatPin[]; receipts: { others: { id: number; read: number; delivered: number }[] }; members: any[] | null } = await res.json();
          if (activeRoomIdRef.current !== roomId) return;
          setPins(d.pins || []);
          setReceipts(d.receipts?.others || []);
          if (d.members) {
            setMembers(d.members);
            setMembersRoomId(roomId);
          }
          const data = d.messages || [];
          if (d.marker && d.marker.unread > 0) setUnreadMark({ roomId, afterId: d.marker.lastReadId, count: d.marker.unread });
          // A message that arrived over the socket while this was loading stays.
          const lastFetched = data.length ? data[data.length - 1].id : 0;
          messagesRoomRef.current = roomId;
          // Someone already reading older messages of a remembered chat keeps them: taking them away put them in front of
          // quite other messages (2 Jan 2027). Those are then asked for once more, for what was edited or deleted since.
          const cut = data.length ? data[0].id : 0;
          const reading = !!cached && handAt.current > openedAt && !followsEnd();
          const shown = reading ? cachedMessages(user.id, roomId) || [] : [];
          const keeps = reading && shown.some((m) => m.id >= cut);
          const kept = keeps ? shown.filter((m) => m.id < cut).length : 0;
          if (keeps) holdPlace();
          setMessages((prev) => [...(keeps ? prev.filter((m) => m.room_id === roomId && m.id < cut) : []), ...data, ...prev.filter((m) => m.room_id === roomId && m.id > lastFetched)]);
          if (kept)
            void fetch(apiUrl(`/api/chat/rooms/${roomId}/messages?limit=${Math.min(300, kept)}&beforeId=${cut}`), { headers: { Authorization: `Bearer ${token}` } })
              .then((r) => (r.ok ? r.json() : null))
              .then((again: ChatMessage[] | null) => {
                if (!again?.length || activeRoomIdRef.current !== roomId) return;
                holdPlace();
                setMessages((prev) => [...prev.filter((m) => m.id < again[0].id), ...again, ...prev.filter((m) => m.id >= cut)]);
              })
              .catch(() => {});
          const lastId = data[data.length - 1]?.id;
          if (lastId) {
            getChatSocket()?.emit('mark_read', { roomId, messageId: lastId });
            fetch(apiUrl(`/api/chat/rooms/${roomId}/read`), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ messageId: lastId })
            }).catch(() => {});
          } else if (room?.marked_unread) {
            // A chat with no message has nothing to read up to: only its "Mark as unread" goes.
            fetch(apiUrl(`/api/chat/rooms/${roomId}/prefs`), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ marked_unread: false })
            }).catch(() => {});
          }
        }
      } catch {
        // Offline — what was remembered stays on screen.
      } finally {
        if (activeRoomIdRef.current === roomId) setLoadingMessages(false);
      }
      setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, unread_count: 0, marked_unread: false } : r)));
    },
    [token, rooms, user.id]
  );

  // Push-notification deep link (see App.tsx's pendingChatRoomId) — opens
  // straight to that conversation once the room list has actually loaded
  // and confirms membership, rather than firing blind the instant this
  // component mounts.
  useEffect(() => {
    if (!initialRoomId) return;
    if (rooms.some((r) => r.id === initialRoomId)) {
      setMailOpen(false);
      openRoom(initialRoomId);
      onInitialRoomHandled?.();
    }
  }, [initialRoomId, rooms, openRoom, onInitialRoomHandled]);

  const lastOwnMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender_id === user.id && messages[i].message_type !== 'system') return messages[i].id;
    }
    return null;
  }, [messages, user.id]);

  useEffect(() => {
    if (!lastOwnMessageId || !activeRoom || activeRoom.type === 'direct') {
      setSeenByLastOwnMessage([]);
      return;
    }
    let cancelled = false;
    fetch(apiUrl(`/api/chat/messages/${lastOwnMessageId}/reads`), { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.json() : []))
      .then((rows: ChatReadReceipt[]) => {
        if (!cancelled) setSeenByLastOwnMessage(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lastOwnMessageId, activeRoom, token, seenByRefreshTick]);

  const scrollMessagesToBottom = useCallback((smooth: boolean) => {
    const el = messagesContainerRef.current;
    if (!el) return;
    stickBottomUntil.current = Date.now() + 2500;
    jumpHold.current = null;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // The keyboard opening makes the message list shorter. If the newest
  // message was in view, keep it in view. The app has a Keyboard plugin event
  // for this (below), but the Android chat bubble is a plain WebView without
  // that plugin, so there the last message went under the keyboard. Watching
  // the list's own size works everywhere.
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const nearBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    let atBottom = nearBottom();
    let lastHeight = el.clientHeight;
    const onScroll = () => {
      atBottom = nearBottom();
    };
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight;
      if (h < lastHeight && atBottom) el.scrollTop = el.scrollHeight;
      lastHeight = h;
    });
    // A photo (or the small photo in a reply) that finishes loading after the list was scrolled down makes the
    // list taller, and the newest message ended up under the bottom edge until scrolled by hand (15 Dec 2026).
    // If the bottom was in view — or a new message has just scrolled it there — keep it there.
    // A message someone has just jumped to keeps its place instead.
    const holdJump = () => {
      const j = jumpHold.current;
      if (!j || Date.now() > j.until) return false;
      atBottom = false;
      return putJump(j.id);
    };
    const onMediaLoad = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t || !/^(IMG|VIDEO)$/.test(t.tagName)) return;
      if (holdJump()) return;
      if (atBottom || Date.now() < stickBottomUntil.current) {
        el.scrollTop = el.scrollHeight;
        atBottom = true;
      }
    };
    // Scrolling by hand (wheel / finger) ends that at once, so a photo loading never pulls the list back down.
    const handScroll = () => {
      handAt.current = Date.now();
      stickBottomUntil.current = 0;
      jumpHold.current = null;
    };
    el.addEventListener('wheel', handScroll, { passive: true });
    el.addEventListener('touchstart', handScroll, { passive: true });
    el.addEventListener('mousedown', handScroll, { passive: true });
    el.addEventListener('keydown', handScroll, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('load', onMediaLoad, true);
    el.addEventListener('loadedmetadata', onMediaLoad, true);
    ro.observe(el);
    // A reaction or a link's preview under one of the last messages makes the list a little taller; the newest
    // message then went under the message box (23 Dec 2026).
    let lastFull = el.scrollHeight;
    const grown = new MutationObserver(() => {
      const more = el.scrollHeight - lastFull;
      lastFull = el.scrollHeight;
      if (more && holdJump()) return;
      if (atBottom && more > 0 && more < 120) el.scrollTop = el.scrollHeight;
    });
    grown.observe(el, { childList: true, subtree: true });
    return () => {
      grown.disconnect();
      el.removeEventListener('wheel', handScroll);
      el.removeEventListener('touchstart', handScroll);
      el.removeEventListener('mousedown', handScroll);
      el.removeEventListener('keydown', handScroll);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('load', onMediaLoad, true);
      el.removeEventListener('loadedmetadata', onMediaLoad, true);
      ro.disconnect();
    };
  }, [activeRoomId, loadingMessages]);

  // Android chat head (ChatHeadService.java): the row of heads above the
  // panel follows the chat that is open here. Without this, going ← back to
  // the list and opening someone else's chat changed the conversation but the
  // head stayed on the first person. The bridge exists only in the chat
  // head's own WebView; elsewhere this does nothing.
  const activeRoomTitle = activeRoom ? (activeRoom.type === 'direct' ? (activeRoom.is_self ? roomDisplayName(activeRoom, user.id) : activeRoom.other_participant?.name || 'Chat') : activeRoom.title || 'Group') : '';
  const activeRoomFace = activeRoom
    ? activeRoom.type === 'direct'
      ? activeRoom.other_participant
        ? `/api/profile/photo/${activeRoom.other_participant.id}`
        : ''
      : `/api/chat/rooms/${activeRoom.id}/avatar`
    : '';
  useEffect(() => {
    if (!inBubble || !activeRoomId || !activeRoomTitle) return;
    const bridge = (window as unknown as { ChatHeadBridge?: { roomOpened?: (id: string, name: string, face: string) => void } }).ChatHeadBridge;
    try {
      bridge?.roomOpened?.(String(activeRoomId), activeRoomTitle, activeRoomFace);
    } catch {
      // not in the chat head
    }
  }, [inBubble, activeRoomId, activeRoomTitle, activeRoomFace]);
  // ← back to the list inside the chat head: tapping that head again then
  // re-opens the chat instead of leaving the list on screen.
  const hadActiveRoom = useRef(false);
  useEffect(() => {
    if (!inBubble) return;
    if (activeRoomId) {
      hadActiveRoom.current = true;
      return;
    }
    if (!hadActiveRoom.current) return;
    try {
      (window as unknown as { ChatHeadBridge?: { roomClosed?: () => void } }).ChatHeadBridge?.roomClosed?.();
    } catch {
      // not in the chat head
    }
  }, [inBubble, activeRoomId]);

  // A message that came in while the page was hidden is marked read once the
  // page is seen again, if that chat is still the open one.
  useEffect(() => {
    const onShown = () => {
      const p = pendingReadRef.current;
      if (!p || chatPageHidden() || (p.roomId === activeRoomIdRef.current && !followsEnd())) return;
      pendingReadRef.current = null;
      if (p.roomId !== activeRoomIdRef.current) return;
      getChatSocket()?.emit('mark_read', { roomId: p.roomId, messageId: p.messageId });
    };
    document.addEventListener('visibilitychange', onShown);
    window.addEventListener('chathead-visibility', onShown);
    return () => {
      document.removeEventListener('visibilitychange', onShown);
      window.removeEventListener('chathead-visibility', onShown);
    };
  }, []);

  // A new message while a chat is open scrolls down smoothly if the newest message was in view, and always when it is
  // one's own just being sent. Someone reading older messages is left where they are (29 Dec 2026): what came is
  // counted on the ↓ button. Opening a chat jumps straight to the newest message (no scrolling by hand), and keeps it
  // there for a moment while pictures and files lay out and make the list taller.
  const openedScrollRoom = useRef<number | null>(null);
  const tailRef = useRef({ last: 0, waiting: 0 });
  useEffect(() => {
    if (activeRoomId === null) {
      openedScrollRoom.current = null;
      return;
    }
    if (loadingMessages || !shownMessages.length) return;
    const before = tailRef.current;
    const last = messages.length ? messages[messages.length - 1].id : 0;
    const waiting = shownMessages.length - messages.length;
    tailRef.current = { last: Math.max(last, openedScrollRoom.current === activeRoomId ? before.last : 0), waiting };
    if (openedScrollRoom.current === activeRoomId) {
      if (waiting > before.waiting) return scrollMessagesToBottom(true);
      const fresh = messages.filter((m) => m.id > before.last);
      if (!fresh.length) return;
      if (followsEnd()) return scrollMessagesToBottom(true);
      const theirs = fresh.filter((m) => m.sender_id !== user.id && m.message_type !== 'system').length;
      if (theirs) setNewBelow((c) => c + theirs);
      return;
    }
    openedScrollRoom.current = activeRoomId;
    // With unread messages the thread starts at "N unread messages", otherwise at the newest one.
    const place = () => {
      const el = messagesContainerRef.current;
      const mark = unreadMarkRef.current;
      const div = mark && mark.roomId === activeRoomId ? (el?.querySelector('[data-testid="chat-unread-divider"]') as HTMLElement | null) : null;
      if (el && div) el.scrollTop = Math.max(0, div.offsetTop - 12);
      else scrollMessagesToBottom(false);
      if (el) atEndRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    };
    place();
    // Not once the person has started scrolling.
    const opened = Date.now();
    const timers = [60, 200, 500, 1000].map((ms) => setTimeout(() => handAt.current < opened && place(), ms));
    return () => timers.forEach(clearTimeout);
  }, [shownMessages.length, activeRoomId, loadingMessages, scrollMessagesToBottom]);

  // window.visualViewport is the standards-based, actually-reliable way to
  // know the real visible area in a WebView, keyboard included — unlike
  // CSS `dvh`/`position:fixed`, it doesn't depend on the WebView correctly
  // propagating a native resize event to layout; it just reports the true
  // numbers whenever they change (keyboard open/close, rotation). Every
  // modern Android WebView supports it, so no feature-detection fallback
  // math is needed beyond the `if (!vv) return` guard below (an
  // unsupported browser just keeps .chat-shell's CSS `inset: 0` instead).
  useEffect(() => {
    if (variant === 'modal') return;
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setViewportSize({ height: vv.height, top: vv.offsetTop });
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [variant]);

  // Locks the OUTER page from scrolling at all while a conversation is open.
  // .chat-shell (index.css) already takes ChatPanel out of the page's normal
  // flow entirely (position: fixed), so this is now mostly a nicety — it
  // freezes whatever page was open behind Chat at its current scroll
  // position instead of it silently jumping around underneath.
  useEffect(() => {
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
    };
  }, []);

  // Android keyboard covering the message input — window.visualViewport
  // (above) is supposed to track the real visible area on its own, but on
  // several real-device WebViews (confirmed: keyboard opens, the input bar
  // stays hidden underneath it — visualViewport's resize event never fires,
  // or fires with a stale height) it doesn't. Rather than depend on that,
  // ask the Capacitor Keyboard plugin directly for the keyboard's actual
  // height and reserve that much space at the bottom of .chat-shell via
  // padding-bottom (merged into the style below) — this works regardless of
  // whether visualViewport itself is reliable on a given device.
  const [keyboardHeight, setKeyboardHeight] = useChatState(0);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let willShowHandle: { remove: () => void } | undefined;
    let willHideHandle: { remove: () => void } | undefined;
    (async () => {
      try {
        const { Keyboard } = await import('@capacitor/keyboard');
        willShowHandle = await Keyboard.addListener('keyboardWillShow', (info) => {
          setKeyboardHeight(info.keyboardHeight);
          // Not while reading (or answering) an older message.
          if (atEndRef.current) scrollMessagesToBottom(true);
        });
        willHideHandle = await Keyboard.addListener('keyboardWillHide', () => {
          setKeyboardHeight(0);
        });
      } catch {
        // Plugin unavailable — the .chat-shell layout above is still the primary fix.
      }
    })();
    // Letters to emoji in the phone's keyboard: taller, still open. The messages keep their last line where it was.
    const offResize = onKeyboardResize((h) => {
      const el = messagesContainerRef.current;
      const fromEnd = el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0;
      setKeyboardHeight(h);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - el.clientHeight - fromEnd;
      });
    });
    return () => {
      willShowHandle?.remove();
      willHideHandle?.remove();
      offResize();
    };
  }, [scrollMessagesToBottom]);

  // A phone: emoji in the keyboard's place (lib/useEmojiDock.ts). A computer, a tablet and the dashboard's small
  // chat window keep the card over the message box (emojiOpen).
  const emojiDock = useEmojiDock({ box: messageInputRef, keyboardHeight, viewportHeight: viewportSize?.height ?? null });
  const emojiInDock = variant === 'fullscreen' && window.innerWidth < 768 && (Capacitor.isNativePlatform() || !!window.matchMedia?.('(pointer: coarse)').matches);
  const closeEmojiDock = () => {
    if (emojiDock.shown) emojiDock.close();
  };
  useEffect(() => {
    closeEmojiDock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoomId, showInfoPanel, msgSearchOpen, infoShown]);

  const handleTyping = useCallback(
    (text: string, cursorPos: number) => {
      setMessageInput(text);
      if (!activeRoomId) return;
      const socket = getChatSocket();
      // "typing" goes out at most once every 2 s per chat (not on every key);
      // "stopped" still goes 2 s after the last key.
      const now = Date.now();
      const last = typingSentRef.current;
      if (last.roomId !== activeRoomId || now - last.at >= 2000) {
        typingSentRef.current = { roomId: activeRoomId, at: now };
        socket?.emit('typing', { roomId: activeRoomId, isTyping: true });
      }
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        typingSentRef.current = { roomId: null, at: 0 };
        socket?.emit('typing', { roomId: activeRoomId, isTyping: false });
      }, 2000);

      // "@" mention trigger — an "@" at the start of the text or right after
      // whitespace, with only name-shaped characters (and no second "@")
      // between it and the cursor. Matches multi-word names ("@John Doe")
      // without needing to close the mention first.
      if (activeRoom?.type !== 'direct') {
        const beforeCursor = text.slice(0, cursorPos);
        const match = beforeCursor.match(/(?:^|\s)@([\p{L}\p{N}\p{M}. ]{0,40})$/u);
        setMentionQuery(match ? match[1] : null);
      }
    },
    [activeRoomId, activeRoom?.type]
  );

  // A quick reply goes into the box, to be sent or changed first (chat/ChatQuickReplies.tsx).
  const putInBox = (text: string) => {
    handleTyping(text, text.length);
    requestAnimationFrame(() => {
      messageInputRef.current?.focus({ preventScroll: true });
      messageInputRef.current?.setSelectionRange(text.length, text.length);
    });
  };
  const format = (kind: FormatKind) => messageInputRef.current && formatBox(messageInputRef.current, kind, handleTyping);
  const slash = useSlashReplies(canQuick && !editing && !!activeRoomId, quick.items, messageInput, putInBox);
  // 📎 -> Document / Photos / Audio: one chooser, told what to offer just before it opens.
  const pickKindRef = useRef<'document' | 'photos' | 'audio'>('photos');
  const pickFiles = (kind: 'document' | 'photos' | 'audio') => {
    const el = fileInputRef.current;
    if (!el) return;
    pickKindRef.current = kind;
    if (kind === 'document') el.removeAttribute('accept');
    else el.accept = kind === 'audio' ? CHAT_AUDIO_ACCEPT : canSendVideo ? `${CHAT_PHOTO_ACCEPT},video/*` : CHAT_PHOTO_ACCEPT;
    el.click();
  };

  // Candidates shown in the @mention dropdown — every room member (besides
  // yourself) whose name contains what's typed after "@" so far.
  // "@all": offered only to an account with "Chat: @all in groups", in a group of three or more.
  const canMentionAll = user.role === 'superadmin' || !!user.can_mention_all_chat;
  const allOption = useMemo(() => {
    if (!canMentionAll || mentionQuery === null || !activeRoom || activeRoom.type === 'direct' || members.length < 3) return false;
    const q = mentionQuery.trim().toLowerCase();
    return !q || 'all'.startsWith(q) || 'everyone'.startsWith(q);
  }, [canMentionAll, mentionQuery, activeRoom, members.length]);
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.trim().toLowerCase();
    return members.filter((m) => m.user_id !== user.id && (!q || memberHay(m).includes(q))).slice(0, 60);
  }, [mentionQuery, members, user.id]);

  // The list from the keyboard: ↑ ↓ move, Enter / Tab pick, Esc closes. Row 0 is @all when it is offered.
  // The same people and @all for a photo's caption (attach preview, Mark on photo).
  const captionPeople = useMemo(
    () => (activeRoom && activeRoom.type !== 'direct' && membersRoomId === activeRoom.id ? members.filter((m) => m.user_id !== user.id).map((m) => ({ id: m.user_id, name: m.name, sub: memberSub(m) || '' })) : []),
    [activeRoom, membersRoomId, members, user.id]
  );
  const captionAll = !!activeRoom && activeRoom.type !== 'direct' && canMentionAll && members.length >= 3;
  const [mentionAt, setMentionAt] = useState(0);
  useEffect(() => setMentionAt(0), [mentionQuery]);
  const mentionListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: newer browsers return a promise here, which React would take for a clean-up function.
    mentionListRef.current?.querySelector('[data-at="1"]')?.scrollIntoView({ block: 'nearest' });
  }, [mentionAt]);
  // A press anywhere but the list and the message box closes it (and the phone's Back); typing the name on opens it again.
  const mentionOpen = mentionQuery !== null && !!activeRoom && activeRoom.type !== 'direct' && (mentionCandidates.length > 0 || allOption);
  useBackButtonClose(mentionOpen, () => setMentionQuery(null));
  useEffect(() => {
    if (!mentionOpen) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!mentionListRef.current?.contains(t) && !messageInputRef.current?.contains(t)) setMentionQuery(null);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [mentionOpen]);
  const mentionKey = (e: React.KeyboardEvent): boolean => {
    const n = mentionCandidates.length + (allOption ? 1 : 0);
    if (mentionQuery === null || activeRoom?.type === 'direct' || !n || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setMentionAt((at) => (at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    else if (e.key === 'Escape') setMentionQuery(null);
    // "meet @ 5": a space right after the @ is not the start of a name — Enter sends.
    else if ((e.key === 'Enter' || e.key === 'Tab') && !/^\s/.test(mentionQuery)) {
      const m = mentionCandidates[Math.min(mentionAt, n - 1) - (allOption ? 1 : 0)];
      if (m) insertMention(m.name, m.user_id);
      else insertMention('all');
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  // Names written in the box, in bold there too (chat/MentionOverlay.tsx).
  const boxNames = useMemo(
    () => (activeRoom && activeRoom.type !== 'direct' && membersRoomId === activeRoom.id ? boxMentions(messageInput, members.map((m) => m.name || ''), canMentionAll && members.length >= 3, true) : boxMentions(messageInput, [], false, true)),
    [messageInput, members, membersRoomId, activeRoom, canMentionAll]
  );
  const boxNamesRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (boxNamesRef.current && messageInputRef.current) boxNamesRef.current.scrollTop = messageInputRef.current.scrollTop;
  });

  // Who was picked from the @ list, by id, in order. Sent with the message so two people with one name are told apart.
  const mentionPicksRef = useRef<number[]>([]);
  // The message box had the keyboard when Send was pressed: give it back after sending.
  const keepTypingRef = useRef(false);
  const insertMention = useCallback(
    (name: string, id?: number) => {
      name = mentionName(name);
      // Picked again = last (keepMentions keeps the last pick of a name written once).
      if (id) mentionPicksRef.current = [...mentionPicksRef.current.filter((x) => x !== id), id];
      const input = messageInputRef.current;
      const cursorPos = input?.selectionStart ?? messageInput.length;
      const before = messageInput.slice(0, cursorPos);
      const after = messageInput.slice(cursorPos);
      const newBefore = before.replace(/@([\p{L}\p{N}\p{M}. ]{0,40})$/u, `@${name} `);
      const newText = newBefore + after;
      setMessageInput(newText);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        input?.focus();
        input?.setSelectionRange(newBefore.length, newBefore.length);
      });
    },
    [messageInput]
  );

  const sendTextMessage = useCallback(() => {
    const content = dropEmptyItem(messageInput).trim();
    if (!content || !activeRoomId || sending) return;
    // The server refuses a longer message (ChatRoutes.ts MAX_CHAT_TEXT); the counter under the box says so.
    if (content.length > CHAT_TEXT_MAX) return;
    setSending(true);
    // Picked @names still in the text, as member ids.
    const mentionIds = keepMentions(content, members.map((m) => ({ id: m.user_id, name: m.name || '' })), mentionPicksRef.current);
    if (editing) {
      setEditError('');
      fetch(apiUrl(`/api/chat/messages/${editing.id}/edit`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ content, ...(mentionIds.length ? { mentionIds } : {}) })
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Could not edit the message');
          mentionPicksRef.current = mentionPicksRef.current.filter((x) => !mentionIds.includes(x));
          if (!data.unchanged) setMessages((prev) => prev.map((m) => (m.id === editing.id ? { ...m, content: data.content, edited_at: data.edited_at, payload: data.payload } : m)));
          setEditing(null);
          setMessageInput(editStashRef.current);
        })
        .catch((e) => setEditError(e.message))
        .finally(() => setSending(false));
      return;
    }
    // Into the outbox: it shows at once with a clock, goes when it can, and is
    // never lost (lib/chatOutbox.ts). The box clears straight away.
    mentionPicksRef.current = [];
    sendText(activeRoomId, content, replyTo, mentionIds);
    setSending(false);
    setMessageInput('');
    setReplyTo(null);
    setMentionQuery(null);
  }, [messageInput, activeRoomId, sending, replyTo, token, editing, members]);

  // Message box grows with its content (now a <textarea>, so Enter can make
  // a new line instead of always sending — see the onKeyDown below) up to a
  // cap, then scrolls internally. Re-measured on every change, including a
  // programmatic clear back to '' after sending, which needs the height
  // reset back to one row too.
  useEffect(() => {
    const el = messageInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // Scrolls only when the text is taller than the box may be: Windows drew a scrollbar beside an empty box.
    const full = el.scrollHeight;
    el.style.height = `${Math.min(full, 128)}px`;
    el.style.overflowY = full > 128 ? 'auto' : 'hidden';
  }, [messageInput]);

  // Shared by sendAttachment (image/file picker) and sendAudioMessage
  // (voice recording) below — both end up as a base64 body POSTed to the
  // same REST endpoint (see the module comment's text-over-socket /
  // attachment-over-REST split).
  // The message a file replies to, for its quote while the file is still going up.
  const quotable = useRef((_id: number): ChatMessage | null => null);
  quotable.current = (id) => (replyTo?.id === id ? replyTo : messages.find((m) => m.id === id) || null);
  const uploadAttachmentMessage = useCallback(
    async (params: { blob: Blob; messageType: 'image' | 'file' | 'audio' | 'video'; filename: string; mimetype: string; caption?: string; replyToId?: number | null; roomId?: number; mentionIds?: number[]; batch?: string }) => {
      const roomId = params.roomId ?? activeRoomId;
      if (!roomId) return false;
      const quoted = params.replyToId ? quotable.current(params.replyToId) : null;
      // A big photo is made smaller first (lib/imageCompress.ts); anything else goes as it is.
      if (params.messageType === 'image') {
        const small = await compressChatPhoto(params.blob, params.filename);
        if (small) params = { ...params, blob: small.blob, filename: small.filename, mimetype: small.mimetype };
      }
      if (params.blob.size > 50 * 1024 * 1024) {
        alert('Attachment must be 50 MB or less.');
        return false;
      }
      // Into the outbox (lib/chatOutbox.ts): it shows at once with a clock and is never lost.
      sendFile(roomId, { blob: params.blob, messageType: params.messageType, filename: params.filename, mimetype: params.mimetype || 'application/octet-stream', caption: params.caption, replyToId: params.replyToId, replyTo: quoted, mentionIds: params.mentionIds, batch: params.batch });
      return true;
    },
    [activeRoomId]
  );

  // Attach preview (ChatAttachPreview.tsx): files from 📎, Ctrl+V or a drop
  // wait here with their captions until Send. They are the chat's draft
  // (lib/chatAttachDrafts.ts): closing the preview, going back or to another
  // chat / page keeps them — the bar above the box opens them again.
  const [attachDrafts, setAttachDrafts] = useChatState<AttachDraft[] | null>(null);
  const [attachOpen, setAttachOpen] = useChatState(false);
  // What the message box holds now, for openAttach (read when files come, not kept in step with every key).
  const boxNow = useRef({ text: '', editing: false, people: [] as { id: number; name: string }[], waiting: 0 });
  boxNow.current = { text: messageInput, editing: !!editing, people: members.map((m) => ({ id: m.user_id, name: m.name || '' })), waiting: attachDrafts?.length || 0 };
  const [attachStart, setAttachStart] = useChatState<string | undefined>(undefined);
  const openAttach = useCallback((files: FileList | File[] | null | undefined, asFile = false) => {
    if (!files || !files.length) return;
    // Read the files now: the picker's FileList empties once its value is reset.
    let list = Array.from(files);
    if (!canSendVideo && list.some(isVideoFile)) {
      list = list.filter((f) => !isVideoFile(f));
      setToast('Sending videos is not turned on for your account.');
      setTimeout(() => setToast(''), 3000);
      if (!list.length) return;
    }
    const drafts = toDrafts(list, asFile);
    // Words already in the message box become the first file's caption, like WhatsApp (28 Dec 2026). Not while a sent
    // message is being edited, and not when the text is longer than a caption may be: then it stays in the box.
    const box = boxNow.current;
    const text = box.text.trim();
    if (text && !box.editing && text.length <= CHAT_TEXT_MAX && box.waiting < MAX_ATTACH_FILES && drafts.length) {
      const mentionIds = keepMentions(text, box.people, mentionPicksRef.current);
      drafts[0] = { ...drafts[0], caption: text, fromBox: true, ...(mentionIds.length ? { mentionIds } : {}) };
      mentionPicksRef.current = [];
      setMessageInput('');
      setMentionQuery(null);
    }
    setAttachStart(box.waiting < MAX_ATTACH_FILES ? drafts[0]?.key : undefined);
    setAttachDrafts((prev) => [...(prev || []), ...drafts].slice(0, MAX_ATTACH_FILES));
    setAttachOpen(true);
  }, [canSendVideo]);
  // Files changed or taken away in the preview, or discarded. Words that came from the message box are not lost with
  // their file: they go to the file shown next, or back into the box.
  const changeDrafts = (next: AttachDraft[]) => {
    const now = attachDrafts || [];
    const at = now.findIndex((d) => d.fromBox && d.caption.trim() && !next.some((n) => n.key === d.key));
    if (at >= 0) {
      const { caption, mentionIds } = now[at];
      const to = Math.min(at, next.length - 1);
      if (next[to] && !next[to].caption.trim()) next = next.map((d, i) => (i === to ? { ...d, caption, mentionIds, fromBox: true } : d));
      else {
        setMessageInput((cur) => (cur.trim() ? `${cur.trimEnd()}\n${caption}` : caption));
        mentionPicksRef.current = [...mentionPicksRef.current, ...(mentionIds || [])];
      }
    }
    setAttachDrafts(next.length ? next : null);
  };
  // One message per file, in order, each with its own caption; the first
  // one carries the reply (if a message was being replied to).
  const sendDrafts = useCallback(
    async (drafts: AttachDraft[]) => {
      const roomId = activeRoomId;
      if (!roomId) return;
      const reply = replyTo?.id || null;
      setAttachDrafts(null);
      setAttachOpen(false);
      setReplyTo(null);
      // Counted from the start in the "Sending 3 of 22" line, also the photos still being made smaller.
      let left = drafts.length;
      addPreparing(roomId, left);
      const batch = newBatch(drafts.length);
      try {
        for (let i = 0; i < drafts.length; i++) {
          const { file, caption, mentionIds, asFile } = drafts[i];
          const ok = await uploadAttachmentMessage({
            mentionIds,
            batch,
            blob: file,
            messageType: file.type.startsWith('image/') && !asFile ? 'image' : isVideoFile(file) ? 'video' : 'file',
            filename: file.name,
            mimetype: file.type,
            caption,
            replyToId: i === 0 ? reply : null,
            roomId
          });
          if (!ok) break;
          left -= 1;
          addPreparing(roomId, -1);
        }
      } finally {
        if (left) addPreparing(roomId, -left);
      }
    },
    [activeRoomId, replyTo, uploadAttachmentMessage]
  );

  const cameraCaption = !editing && messageInput.trim().length <= CHAT_TEXT_MAX ? messageInput.trim() : '';

  const sendAudioMessage = useCallback(
    (blob: Blob, seconds = 0) => {
      // Native recordings come back as audio/aac; web recordings as
      // audio/webm — match the filename extension to whichever this is so
      // it at least previews sensibly if ever downloaded/opened directly.
      const ext = blob.type.includes('aac') ? 'aac' : 'webm';
      return uploadAttachmentMessage({
        blob,
        messageType: 'audio',
        // Its length in the name: the chat list says "Voice message (0:06)" without opening the file.
        filename: `voice-message${seconds > 0 ? `-${seconds}s` : ''}.${ext}`,
        mimetype: blob.type || 'audio/webm'
      });
    },
    [uploadAttachmentMessage]
  );

  // Converts the plugin's base64 recording (no data: prefix) into a Blob,
  // the same shape sendAudioMessage/uploadAttachmentMessage already expect
  // from the web MediaRecorder path.
  function base64ToBlob(base64: string, mimeType: string): Blob {
    const byteChars = atob(base64);
    const bytes = new Uint8Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
    return new Blob([bytes], { type: mimeType });
  }

  const startRecording = useCallback(async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        const { value: canRecord } = await VoiceRecorder.canDeviceVoiceRecord();
        if (!canRecord) throw new Error('Device cannot record audio');
        let { value: hasPermission } = await VoiceRecorder.hasAudioRecordingPermission();
        if (!hasPermission) {
          ({ value: hasPermission } = await VoiceRecorder.requestAudioRecordingPermission());
        }
        if (!hasPermission) throw new Error('Microphone permission denied');
        await VoiceRecorder.startRecording();
        setIsRecording(true);
        setRecordingSeconds(0);
        recordStartRef.current = Date.now();
        recordingTimerRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
      } catch {
        alert('Could not access the microphone — check that this app has microphone permission.');
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStreamRef.current = stream;
      recordedChunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunksRef.current.push(e.data);
      };
      recorder.start();
      mediaRecorderRef.current = recorder;
      try {
        const AC = window.AudioContext || (window as any).webkitAudioContext;
        const ctx: AudioContext = new AC();
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Uint8Array(an.fftSize);
        levelCtxRef.current = ctx;
        levelTimerRef.current = setInterval(() => {
          an.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += ((buf[i] - 128) / 128) ** 2;
          const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
          setRecLevels((prev) => [...prev.slice(-27), level]);
        }, 90);
      } catch {
        // no level meter — recording itself is unaffected
      }
      setIsRecording(true);
      setRecordingSeconds(0);
      recordStartRef.current = Date.now();
      recordingTimerRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
    } catch {
      alert('Could not access the microphone — check that this app has microphone permission.');
    }
  }, []);

  // send=false discards the recording (mic X button); send=true uploads it.
  const stopRecording = useCallback(
    (send: boolean) => {
      stopLevels();
      const recordedFor = Math.round((Date.now() - recordStartRef.current) / 1000);
      if (Capacitor.isNativePlatform()) {
        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        setIsRecording(false);
        void (async () => {
          try {
            const result = await VoiceRecorder.stopRecording();
            if (send && result.value?.recordDataBase64) {
              const blob = base64ToBlob(result.value.recordDataBase64, result.value.mimeType || 'audio/aac');
              void sendAudioMessage(blob, recordedFor);
            }
          } catch {
            // Discarded (send=false) or nothing was actually recorded —
            // nothing to send either way.
          }
        })();
        return;
      }

      const recorder = mediaRecorderRef.current;
      if (!recorder) return;
      recorder.onstop = () => {
        recordingStreamRef.current?.getTracks().forEach((t) => t.stop());
        recordingStreamRef.current = null;
        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        setIsRecording(false);
        if (send && recordedChunksRef.current.length > 0) {
          const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
          void sendAudioMessage(blob, recordedFor);
        }
        recordedChunksRef.current = [];
      };
      recorder.stop();
      mediaRecorderRef.current = null;
    },
    [sendAudioMessage, stopLevels]
  );

  // Mic button, pressed: recording starts at once. A quick tap leaves it
  // recording (the bar with Discard / Send, as before); holding it records
  // while held — release sends, slide left cancels, slide up locks it on.
  // A hold shorter than a second is dropped (like WhatsApp).
  const onMicPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const t0 = Date.now();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let mode: 'hold' | 'cancel' | 'lock' = 'hold';
    const started = startRecording();
    setHoldUi('hold');
    const move = (ev: PointerEvent) => {
      if (Date.now() - t0 < 350) return;
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      const next = dx < -80 ? 'cancel' : dy < -70 ? 'lock' : 'hold';
      if (next !== mode) {
        mode = next;
        setHoldUi(next);
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setHoldUi(null);
      const held = Date.now() - t0;
      if (held < 350 || mode === 'lock') return; // a tap, or locked: keeps recording
      void started.then(() => {
        if (mode === 'cancel') return stopRecording(false);
        if (held < 1000) {
          stopRecording(false);
          setToast('Hold the mic to record, release to send.');
          setTimeout(() => setToast(''), 2500);
          return;
        }
        stopRecording(true);
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // Never leave the microphone open if this page unmounts mid-recording
  // (e.g. the account taps Back while recording).
  useEffect(() => {
    return () => {
      recordingStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      if (levelTimerRef.current) clearInterval(levelTimerRef.current);
      void levelCtxRef.current?.close().catch(() => {});
      if (Capacitor.isNativePlatform()) {
        VoiceRecorder.stopRecording().catch(() => {
          // Nothing was recording — expected the vast majority of the time.
        });
      }
    };
  }, []);

  const createRoom = useCallback(
    async (type: 'direct' | 'group' | 'community', title: string, memberIds: number[]) => {
      try {
        const res = await fetch(apiUrl('/api/chat/rooms'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ type, title, memberIds })
        });
        if (res.ok) {
          const room = await res.json();
          setShowNewChatModal(null);
          await fetchRooms();
          openRoom(room.id);
        }
      } catch {
        alert('Could not create the chat — check your connection and try again.');
      }
    },
    [token, fetchRooms, openRoom]
  );

  // Chat -> message yourself: open (the first time, make) this account's "My notes" chat.
  const canNotes = user.role === 'superadmin' || !!user.can_use_chat_notes;
  const openSelf = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/chat/self'), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(body?.error || 'Could not open your notes.');
        return;
      }
      setShowNewChatModal(null);
      await fetchRooms();
      openRoom(body.id);
    } catch {
      alert('Could not open your notes — check your connection and try again.');
    }
  }, [token, fetchRooms, openRoom]);

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    // Groups: groups and communities; Chats shows everything. Calls has its own list (ChatCalls.tsx).
    const byTab = rooms.filter((r) =>
      listTab === 'groups' ? r.type !== 'direct' : listTab !== 'calls'
    );
    const personOf = new Map(directory.map((d) => [d.id, d]));
    const byDept =
      roomDepts.length || roomPlaces.length
        ? byTab.filter((r) => {
            const p = r.type === 'direct' && r.other_participant ? personOf.get(r.other_participant.id) : undefined;
            return !!p && inPlaces(p, roomPlaces) && (!roomDepts.length || roomDepts.includes((p.department || '').trim()));
          })
        : byTab;
    // Archived chats only in the Archived view, but a search finds them too, and Favorites and the account's own lists
    // show every chat put there (one that was archived seemed not to have been added). They say "Archived".
    // Then the filter chip; pinned chats on top (first pinned first).
    const chosen = chip === 'favorites' || chip.startsWith('list:');
    const byArchive = byDept.filter((r) => (q || (chosen && !showArchived) ? true : showArchived ? !!r.archived : !r.archived));
    const byChip = showArchived ? byArchive : byArchive.filter((r) => chipMatches(r, chip));
    const found = q ? byChip.filter((r) => roomDisplayName(r, user.id).toLowerCase().includes(q) || (!!r.is_self && 'my notes message yourself'.includes(q))) : byChip;
    // "My notes" (message yourself) stays on top, like WhatsApp's own chat, then the pinned chats.
    return showArchived
      ? found
      : [...found.filter((r) => r.is_self), ...found.filter((r) => !r.is_self && r.pinned), ...found.filter((r) => !r.is_self && !r.pinned)];
  }, [rooms, roomSearch, user.id, listTab, roomDepts, roomPlaces, directory, showArchived, chip]);
  // Only ticked chats that are on the screen count: nothing happens to a chat a filter has hidden.
  const picked = picking ? filteredRooms.filter((r) => pickedIds!.includes(r.id)) : [];
  const toggleAll = () => setPickedIds(picked.length === filteredRooms.length ? [] : filteredRooms.map((r) => r.id));
  const showToast = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(''), 4000);
  };
  const selectActions = (phone: boolean) => (
    <SelectActions
      token={token}
      phone={phone}
      picked={picked}
      pinnedCount={pinnedCount}
      lists={chatLists.lists}
      onCreateList={chatLists.create}
      onDone={(message) => {
        setPickedIds(null);
        showToast(message);
        void fetchRooms();
      }}
      onCleared={(ids) => {
        if (activeRoomId && ids.includes(activeRoomId)) setMessages((prev) => prev.filter((m) => m.starred));
      }}
    />
  );
  const anyUnread = rooms.some(isUnread);
  const markAllRead = async () => {
    setListMenuOpen(false);
    const n = rooms.filter(isUnread).length;
    if (!(await confirmDialog(`Mark ${n === 1 ? 'the 1 unread chat' : `all ${n} unread chats`} as read? People who wrote to you see that you read their messages.`, { confirmLabel: 'Mark all as read' }))) return;
    try {
      await selectAction(token, { action: 'read_all' });
      showToast('All chats marked as read.');
      void fetchRooms();
    } catch (e: any) {
      showToast(e.message);
    }
  };
  const archivedRooms = rooms.filter((r) => r.archived);
  const archivedUnread = archivedRooms.filter(isUnread).length;
  // The Archived row (15 Dec 2026): "Archived (N)" = how many chats are archived; the badge on the right = all
  // unread messages in them together (a chat only marked as unread counts as 1), like a chat's own badge.
  const archivedUnreadMsgs = archivedRooms.reduce((n, r) => n + (r.unread_count > 0 ? r.unread_count : r.marked_unread ? 1 : 0), 0);
  const pinnedCount = rooms.filter((r) => r.pinned).length;
  const startCall = (room: ChatRoom, kind: 'audio' | 'video') =>
    window.dispatchEvent(
      new CustomEvent('credence:start-call', {
        detail: { roomId: room.id, peer: { id: room.other_participant!.id, name: roomDisplayName(room, user.id) }, kind }
      })
    );

  // Calls -> New call, and Call on a group member's card: someone there is no chat with yet gets one first (a call rings from a chat).
  const callPerson = async (person: { id: number; name: string }, kind: 'audio' | 'video'): Promise<string> => {
    try {
      let roomId = rooms.find((r) => r.type === 'direct' && !r.is_self && r.other_participant?.id === person.id)?.id;
      if (!roomId) {
        const res = await fetch(apiUrl('/api/chat/rooms'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ type: 'direct', memberIds: [person.id] })
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.id) return body?.error || 'Could not start the call.';
        roomId = body.id as number;
        void fetchRooms();
      }
      window.dispatchEvent(new CustomEvent('credence:start-call', { detail: { roomId, peer: person, kind } }));
      setNewCallOpen(false);
      return '';
    } catch {
      return 'Could not start the call. Check your connection and try again.';
    }
  };

  const isRoomAdmin = activeRoom?.my_role === 'admin';
  // "Only admins can send messages" (group setting) — the server refuses it too.
  // Start a group call, or join the one already running in this group (header and Group info).
  const groupCallAction = (room: ChatRoom, k: 'audio' | 'video') =>
    window.dispatchEvent(
      groupCall?.callId
        ? new CustomEvent('credence:join-group-call', { detail: { callId: groupCall.callId, roomId: room.id, title: roomDisplayName(room, user.id), kind: groupCall.kind } })
        : new CustomEvent('credence:start-group-call', { detail: { roomId: room.id, title: roomDisplayName(room, user.id), kind: k } })
    );
  // Group header line under the name (like WhatsApp): the members' names, A–Z, "You" last.
  const memberNames = useMemo(() => {
    if (!activeRoom || activeRoom.type === 'direct' || membersRoomId !== activeRoom.id || !members.length) return '';
    const others = members.filter((m) => m.user_id !== user.id).map((m) => m.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
    const mine = members.some((m) => m.user_id === user.id);
    return [...others, ...(mine ? ['You'] : [])].join(', ');
  }, [activeRoom, members, membersRoomId, user.id]);
  const cannotSend = !!activeRoom && activeRoom.type !== 'direct' && !!Number(activeRoom.send_admins_only) && !isRoomAdmin && user.role !== 'superadmin';
  useNoStrayDrop();
  // Dropped on the conversation: the send screen; with no chat open: choose who gets them first.
  const drop = useFileDrop(attachOpen ? null : activeRoomId ? (activeRoom && !cannotSend ? openAttach : null) : setFilesToSend);
  // The photo viewer's Reply / React / Star / Pin / Forward / Delete (WhatsApp-style, 15 Dec 2026):
  // the same API calls as the message menu, on a photo whose message is loaded in this chat.
  const viewerPost = async (path: string, body?: unknown) => {
    const res = await fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {})
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok) {
      setToast(data?.error || 'Something went wrong');
      setTimeout(() => setToast(''), 2500);
      return null;
    }
    return data;
  };
  const viewerMsg = (id: number) => messages.find((m) => m.id === id && !m.unsent_at) || null;
  const viewerActions: ChatViewerActions = {
    state: (id) => {
      const m = viewerMsg(id);
      if (!m) return null;
      const mine = m.sender_id === user.id;
      const roomAdmin = activeRoom?.type !== 'direct' && isRoomAdmin;
      return {
        starred: !!m.starred,
        pinned: pins.some((p) => p.message.id === id),
        myReaction: (m.reactions || []).find((r) => r.user_id === user.id)?.emoji,
        canUnsend: (mine && Date.now() - new Date(m.created_at).getTime() < 48 * 60 * 60 * 1000) || !!roomAdmin,
        unsendLabel: mine ? 'Delete for everyone' : 'Delete for everyone (as admin)',
        canReport: canReport && !mine
      };
    },
    showInChat: (id) => {
      closeViewers();
      if (window.innerWidth < 768) setShowInfoPanel(false);
      void jumpToMessage(id);
    },
    reply: (id) => {
      const m = viewerMsg(id);
      if (!m) return;
      closeViewers();
      setEditing(null);
      setReplyTo(m);
      setTimeout(() => messageInputRef.current?.focus(), 50);
    },
    forward: (id) => {
      const m = viewerMsg(id);
      if (!m) return;
      closeViewers();
      setForwardMsg(m);
    },
    pin: (id) => {
      const m = viewerMsg(id);
      if (!m) return;
      closeViewers();
      setPinMsg(m);
    },
    unpin: async (id) => {
      const res = await fetch(apiUrl(`/api/chat/messages/${id}/pin`), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
      if (res?.ok && activeRoom) await fetchPins(activeRoom.id);
    },
    star: async (id, starred) => {
      const data = await viewerPost(`/api/chat/messages/${id}/star`, { starred });
      if (data) patchMessage(id, { starred: !!data.starred });
    },
    react: async (id, emoji) => {
      const data = await viewerPost(`/api/chat/messages/${id}/react`, { emoji });
      if (data) patchMessage(id, { reactions: data.reactions || [] });
    },
    report: (id) => {
      const m = viewerMsg(id);
      if (!m) return;
      closeViewers();
      setReportMsg(m);
    },
    deleteForMe: async (id) => {
      if (!(await confirmDialog('Delete this photo for you? Others still see it.', { tone: 'danger' }))) return false;
      if (!(await viewerPost('/api/chat/messages/hide', { messageIds: [id] }))) return false;
      setMessages((prev) => prev.filter((m) => m.id !== id));
      return true;
    },
    deleteForEveryone: async (id) => {
      if (!(await confirmDialog('Delete this photo for everyone? It is replaced by "This message was deleted".', { tone: 'danger' }))) return false;
      if (!(await viewerPost(`/api/chat/messages/${id}/unsend`))) return false;
      patchMessage(id, unsentPatch);
      return true;
    }
  };

  // Files waiting in the attach preview belong to the chat they were picked in:
  // opening a chat brings back its own (closed — the bar offers Open).
  const attachRoomRef = useRef<number | null>(null);
  useEffect(() => {
    attachRoomRef.current = null;
    setAttachDrafts(null);
    setAttachOpen(false);
    if (!activeRoomId) return;
    let gone = false;
    void getAttachDrafts(user.id, activeRoomId).then((saved) => {
      if (gone) return;
      attachRoomRef.current = activeRoomId;
      // Files picked while it was loading join the saved ones (a new array, so they are kept too).
      setAttachDrafts((cur) => (cur?.length ? [...(saved || []), ...cur].slice(0, MAX_ATTACH_FILES) : saved?.length ? saved : cur));
    });
    return () => {
      gone = true;
    };
  }, [activeRoomId, user.id]);
  useEffect(() => {
    if (!activeRoomId || attachRoomRef.current !== activeRoomId) return;
    saveAttachDrafts(user.id, activeRoomId, attachDrafts);
  }, [attachDrafts, activeRoomId, user.id]);

  // Ctrl+V of a screenshot or of files copied in Explorer / Finder, while a
  // chat is open (and not typing in some other box) -> the attach preview.
  useEffect(() => {
    if (!activeRoomId || cannotSend || attachOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      if (!files?.length) return;
      const t = e.target as HTMLElement | null;
      if (t && t !== messageInputRef.current && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      openAttach(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [activeRoomId, cannotSend, attachOpen, openAttach]);
  const canEditGroupInfo = !!activeRoom && activeRoom.type !== 'direct' && (isRoomAdmin || user.role === 'superadmin' || !Number(activeRoom.info_admins_only));

  // The message bubbles are drawn again only when something they show
  // changes — not on every key typed in the message box, which is the one
  // state left out (useChatState below collects all the others).
  const listDeps = liveStateSink || [];
  liveStateSink = null;
  // Worked out before render, so also on the chat list after Back (no open
  // chat, last chat's messages still held): nothing to draw then.
  const messageList = useMemo(
    () =>
      !activeRoom ? [] : shownMessages.flatMap((msg, msgIndex) => {
                // The day, centred, above the first message of each day ("Today", "Yesterday", "Wednesday", a date).
                const prevShown = msgIndex > 0 ? shownMessages[msgIndex - 1] : null;
                const dayText = !prevShown || dayKey(prevShown.created_at) !== dayKey(msg.created_at) ? dayLabel(msg.created_at) : '';
                const dayDivider = dayText ? (
                  <div key={`day-${msg.id}`} data-day-label={dayText} data-testid="chat-day-divider" className="flex justify-center py-1" role="separator" aria-label={dayText}>
                    <span className="text-xs font-medium text-slate-600 bg-white/90 border border-white rounded-lg px-3 py-1 shadow-sm">{dayText}</span>
                  </div>
                ) : null;
                // "N unread messages" goes above the first message from someone else after where reading stopped.
                const divider =
                  unreadMark && unreadMark.roomId === activeRoomId && msg.id === unreadFirstId ? (
                    <div key={`unread-${msg.id}`} data-testid="chat-unread-divider" className="flex items-center gap-3 py-1" role="separator" aria-label={`${unreadMark.count} unread messages`}>
                      <span className="flex-1 h-px bg-violet-300/70" />
                      <span className="text-[11px] font-semibold text-violet-700 bg-white/90 border border-violet-200 rounded-full px-3 py-0.5 shadow-sm">
                        {unreadMark.count === 1 ? '1 unread message' : `${unreadMark.count} unread messages`}
                      </span>
                      <span className="flex-1 h-px bg-violet-300/70" />
                    </div>
                  ) : null;
                const summaryCard =
                  divider && canSummarize && unreadMark && unreadMark.count >= 3 ? (
                    <div key={`summary-${msg.id}`} className="flex flex-col items-center gap-2 pb-1">
                      {(!summary || summary.roomId !== activeRoomId) && (
                        <button type="button" data-testid="chat-summarize" onClick={() => void summarizeUnread(unreadMark.roomId, unreadMark.afterId)} className="text-[11px] font-semibold text-violet-700 bg-white/90 border border-violet-200 rounded-full px-3 py-1 shadow-sm hover:bg-violet-50 flex items-center gap-1">
                          <Sparkles className="w-3 h-3" /> Summarize with AI
                        </button>
                      )}
                      {summary && summary.roomId === activeRoomId && (
                        <div data-testid="chat-summary" className="liquid-glass-inset rounded-2xl px-3 py-2 max-w-[90%] text-xs text-slate-800 whitespace-pre-wrap">
                          {summary.state === 'loading' && <span className="flex items-center gap-1 text-slate-500"><Loader2 className="w-3 h-3 animate-spin" /> Summarising…</span>}
                          {summary.state === 'done' && (
                            <>
                              <div className="font-semibold text-violet-700 mb-1 flex items-center gap-1"><Sparkles className="w-3 h-3" /> AI summary — only you see this</div>
                              {summary.text}
                            </>
                          )}
                          {summary.state === 'error' && <span className="text-rose-600">{summary.error}</span>}
                        </div>
                      )}
                    </div>
                  ) : null;
                const el = ((): React.ReactElement | null => {
                // "Rahim added Karim", "… changed the group name": a centred note.
                if (msg.message_type === 'system')
                  return (
                    <div key={msg.id} data-msg-id={msg.id} className="flex justify-center py-1">
                      <span className="max-w-[85%] text-center text-[11px] leading-snug text-slate-600 bg-white/85 border border-white rounded-xl px-3 py-1.5 shadow-sm">
                        {msg.content}
                      </span>
                    </div>
                  );
                // A photo of an album that another row already shows.
                const albumHead = albums.memberOf.get(msg.id);
                if (albumHead !== undefined && albumHead !== msg.id) return null;
                const album = albums.heads.get(msg.id) || null;
                // The footer (time, ticks, star) is the last photo's — it is the newest.
                const stat = album ? album[album.length - 1] : msg;
                const isMe = msg.sender_id === user.id;
                const isRead = isMe && minRead > 0 && stat.id <= minRead;
                const isDelivered = isMe && minDelivered > 0 && stat.id <= minDelivered;
                const unsent = !!msg.unsent_at;
                // Messenger-style runs: the same person's messages a few minutes
                // apart sit close together, with the joined corners less round;
                // the name (groups) only on the first of a run.
                const nextShown = msgIndex + 1 < shownMessages.length ? shownMessages[msgIndex + 1] : null;
                const joins = (a: ChatMessage | null, b: ChatMessage | null) =>
                  !!a && !!b && a.sender_id === b.sender_id && a.message_type !== 'system' && b.message_type !== 'system' &&
                  dayKey(a.created_at) === dayKey(b.created_at) &&
                  Math.abs(new Date(b.created_at).getTime() - new Date(a.created_at).getTime()) < 3 * 60 * 1000;
                const runPrev = !dayText && !divider && joins(prevShown, msg);
                const runNext = joins(msg, nextShown) && !(unreadMark && unreadMark.roomId === activeRoomId && nextShown?.id === unreadFirstId);
                // One to three emoji and nothing else: shown big, without a bubble.
                const jumbo = !unsent && !album && msg.message_type === 'text' && !msg.reply_to_id && !msg.is_forwarded && !isAutoReply(msg) ? emojiOnlyCount(msg.content) : 0;
                // A sticker on its own has no bubble either (with a quote or "Forwarded" above it, it does).
                const sticker = !unsent && msg.message_type === 'sticker';
                const bare = !!jumbo || (sticker && !msg.reply_to_id && !msg.is_forwarded);
                // Plain text: the time and ticks sit at the end of the last line
                // (a gap is kept for them) instead of on a line of their own.
                // The words under a photo, video or file do the same, a little below it (WhatsApp's way), and wrap at its width.
                const media = !unsent && (!!album || !!msg._video || !!msg._photo || (!!msg.has_attachment && ['image', 'video', 'file'].includes(msg.message_type)));
                const mediaText = media && !!stat.content;
                const quote = msg.reply_to_id ? quoteOfReply(msg) : null;
                const inlineMeta = mediaText || (!unsent && !jumbo && !album && msg.message_type === 'text' && !msg.has_attachment && !!stat.content && !(canLinkPreview && !msg._pending && firstLink(msg.content)));
                const bubbleCorners = isMe
                  ? `${runPrev ? 'rounded-tr-[6px]' : ''} ${runNext ? 'rounded-br-[6px]' : 'rounded-br-[4px]'}`
                  : `${runPrev ? 'rounded-tl-[6px]' : ''} ${runNext ? 'rounded-bl-[6px]' : 'rounded-bl-[4px]'}`;
                // Long-press (phone) or right-click / the ⌄ button (computer)
                // opens the message menu: react, reply, copy, delete.
                const selecting = selectIds !== null;
                const pickIds = album ? album.filter((m) => !m._pending && !m.unsent_at).map((m) => m.id) : [msg.id];
                const picked = selecting && pickIds.length > 0 && pickIds.every((i) => selectIds!.includes(i));
                // An album is ticked / unticked as one: all its photos together.
                const toggleSelect = () => {
                  if ((!album && msg._pending) || unsent || !pickIds.length) return;
                  setSelectIds((cur) => {
                    if (!cur) return cur;
                    if (pickIds.every((i) => cur.includes(i))) return cur.filter((i) => !pickIds.includes(i));
                    const add = pickIds.filter((i) => !cur.includes(i));
                    if (cur.length + add.length > SELECT_MAX) {
                      setToast(`You can select up to ${SELECT_MAX} messages${album ? ' (each photo counts)' : ''}.`);
                      setTimeout(() => setToast(''), 2500);
                      return cur;
                    }
                    return [...cur, ...add];
                  });
                };
                // An album: the menu is for the photo that was pressed.
                const albumPick = (t: EventTarget | null): ChatMessage => {
                  if (!album) return msg;
                  const id = Number((t as HTMLElement | null)?.closest?.('[data-album-member]')?.getAttribute('data-album-member'));
                  return album.find((m) => m.id === id) || msg;
                };
                const openMenu = (t?: EventTarget | null, at?: { x: number; y: number } | null) => {
                  if (selecting) return;
                  const target = albumPick(t || null);
                  if (target._pending) return;
                  setMenuReactOnly(false);
                  setMenuAt(at || null);
                  setMenuMsg(target);
                };
                const cancelPress = () => {
                  if (longPressRef.current) clearTimeout(longPressRef.current);
                  longPressRef.current = null;
                };
                // Not in a group where only admins may send (the box is hidden there).
                const startReply = () => {
                  if (cannotSend || msg._pending) return;
                  setEditing(null);
                  setReplyTo(msg);
                  messageInputRef.current?.focus();
                };
                const openSender = isMe || runPrev ? undefined : senderLink(msg);
                return (
                  <div
                    key={msg.id}
                    data-msg-id={msg.id}
                    // space-y-2 (Tailwind v4) puts the gap under each row, so a run tightens from the row above.
                    style={runNext ? { marginBottom: 2 } : undefined}
                    className={`group/row relative flex items-center gap-1 ${isMe ? 'justify-end' : 'chat-them justify-start'} rounded-2xl transition-colors ${picked ? 'bg-violet-200/40' : ''} ${selecting ? 'cursor-pointer' : ''}`}
                    data-selected={picked ? '1' : undefined}
                    // Selecting: a tap anywhere on the row ticks it (links, players and menus are not triggered).
                    onClickCapture={(e) => {
                      if (!selecting) return;
                      e.preventDefault();
                      e.stopPropagation();
                      toggleSelect();
                    }}
                    // Phone: pull a message to the right to reply (like WhatsApp).
                    onTouchStart={(e) => {
                      if (unsent || selecting) return;
                      swipeRef.current = { id: msg.id, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, el: e.currentTarget.querySelector('[data-swipe]') as HTMLElement | null };
                    }}
                    onTouchMove={(e) => {
                      const sw = swipeRef.current;
                      if (!sw || sw.id !== msg.id) return;
                      const dx = e.touches[0].clientX - sw.x;
                      const dy = Math.abs(e.touches[0].clientY - sw.y);
                      if (dy > 30 && Math.abs(dx) < dy) {
                        swipeRef.current = null;
                        if (sw.el) sw.el.style.transform = '';
                        return;
                      }
                      sw.dx = Math.max(0, Math.min(80, dx));
                      if (sw.el) sw.el.style.transform = sw.dx ? `translateX(${sw.dx}px)` : '';
                    }}
                    onTouchEnd={() => {
                      const sw = swipeRef.current;
                      swipeRef.current = null;
                      if (!sw || sw.id !== msg.id) return;
                      if (sw.el) {
                        sw.el.style.transition = 'transform 160ms ease-out';
                        sw.el.style.transform = '';
                        setTimeout(() => sw.el && (sw.el.style.transition = ''), 180);
                      }
                      if (sw.dx >= 56) {
                        navigator.vibrate?.(10);
                        startReply();
                      }
                    }}
                  >
                    {/* A group: whose message it is, in the space on the left — once for a run, like the name. */}
                    {!isMe && activeRoom.type !== 'direct' && !runPrev && (
                      <span className={`absolute top-0 -left-9 ${openSender ? `cursor-pointer ${FINGER} before:-left-3 before:-right-2 before:-bottom-3` : ''}`} aria-hidden="true" onClick={openSender} data-testid="chat-row-avatar">
                        <UserAvatar userId={msg.sender_id} name={msg.sender_name} token={token} className="w-7 h-7 text-[10px]" />
                      </span>
                    )}
                    {selecting && (
                      <span
                        data-testid="chat-select-box"
                        className={`order-first shrink-0 w-5 h-5 rounded-full border flex items-center justify-center ${picked ? 'bg-violet-600 border-violet-600 text-white' : unsent || msg._pending ? 'border-slate-200 opacity-40' : 'border-slate-400 bg-white/80'}`}
                      >
                        {picked && <Check className="w-3.5 h-3.5" />}
                      </span>
                    )}
                    {/* Computer: React and Forward beside your own message (WhatsApp-style); Reply etc. are in its menu. */}
                    {isMe && !unsent && !selecting && !msg._pending && (
                      <span className="hidden md:flex items-center gap-1.5 opacity-0 group-hover/row:opacity-100 transition-opacity">
                        {canMessageInfo && !activeRoom.is_self && (
                          <button type="button" onClick={() => openMessageInfo(stat)} className={HOVER_CHIP} aria-label="Message info" title="Message info" data-testid="chat-hover-info">
                            <Info className="w-[18px] h-[18px]" />
                          </button>
                        )}
                        <button type="button" onClick={(e) => openReact(msg, e.currentTarget)} className={HOVER_CHIP} aria-label="React" title="React" data-testid="chat-hover-react">
                          <Smile className="w-[18px] h-[18px]" />
                        </button>
                        <button type="button" onClick={() => forwardAll(msg)} className={HOVER_CHIP} aria-label="Forward" title="Forward" data-testid="chat-hover-forward">
                          <ForwardIcon className="w-[18px] h-[18px]" />
                        </button>
                      </span>
                    )}
                    <div data-swipe className={`max-w-[82%] md:max-w-md flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                      {!isMe && activeRoom.type !== 'direct' && !runPrev && (
                        openSender ? (
                          <button type="button" onClick={openSender} title={`About ${msg.sender_name}`} data-testid="chat-row-sender" className={`relative max-w-full text-left text-xs font-medium text-slate-500 ml-1 mb-0.5 hover:underline ${FINGER} before:-left-2 before:-right-8 before:-bottom-2`}>
                            <span className="block truncate">{msg.sender_name}</span>
                          </button>
                        ) : (
                          <div className="text-xs font-medium text-slate-500 ml-1 mb-0.5">{msg.sender_name}</div>
                        )
                      )}
                      <div
                        // Words marked in this message, then right-click: the browser's own menu, whose Copy takes just
                        // them (as in WhatsApp Web). Asked at the press: a Mac marks the word itself on right-click.
                        onMouseDown={(e) => {
                          if (e.button !== 2) return;
                          const sel = window.getSelection();
                          markedRef.current = !!sel && !sel.isCollapsed && !!sel.toString().trim() && sel.containsNode(e.currentTarget, true);
                        }}
                        onContextMenu={(e) => {
                          const marked = markedRef.current;
                          markedRef.current = false;
                          if (marked && !selecting) return;
                          e.preventDefault();
                          openMenu(e.target, { x: e.clientX, y: e.clientY });
                        }}
                        onTouchStart={(e) => {
                          cancelPress();
                          const pressed = e.target;
                          longPressRef.current = setTimeout(() => {
                            longPressRef.current = null;
                            navigator.vibrate?.(15);
                            openMenu(pressed);
                          }, 450);
                        }}
                        onTouchEnd={cancelPress}
                        onTouchMove={cancelPress}
                        // Not selectable on a phone, where a long press opens the menu. With a mouse the words can always be
                        // marked and copied, also in a narrow window (Credence Chat made small on a PC, 30 Dec 2026).
                        className={`group relative text-[15px] leading-[1.38] md:text-[14.2px] md:leading-5 text-slate-900 select-none md:select-text pointer-fine:select-text ${
                          bare
                            ? 'px-1 py-0.5 border border-transparent'
                            : `${media ? `p-1.5 ${mediaText ? 'min-w-[220px]' : ''}` : 'px-3 py-1.5'} rounded-[18px] border ${bubbleCorners} ${
                                isMe
                                  ? 'chat-bubble-me border-[rgba(var(--g-accent-rgb,127,0,255),0.14)] shadow-[0_1px_1px_rgba(15,23,42,0.06)]'
                                  : 'chat-bubble-them bg-white border-white shadow-[0_1px_1px_rgba(15,23,42,0.06)]'
                              }`
                        }`}
                        // Own bubbles: one flat accent tint over white (no shade), so a patterned wallpaper doesn't show through.
                        style={isMe && !bare ? { background: 'linear-gradient(rgba(var(--g-accent-rgb,127,0,255),0.14), rgba(var(--g-accent-rgb,127,0,255),0.14)), #ffffff' } : undefined}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            openMenu(null, { x: isMe ? r.right : r.left, y: r.bottom + 4 });
                          }}
                          // Above the time / ticks (z-10) and in the bubble's own colour: on a one-line message the ⌄ sat
                          // under the time and its tick, which took the click (15 Dec 2026); now it covers that corner while
                          // the pointer is on the message, like WhatsApp.
                          className="hidden md:flex absolute z-10 top-1 right-1 w-6 h-6 items-center justify-center rounded-full text-slate-500 opacity-0 group-hover:opacity-100 focus:opacity-100"
                          style={{
                            background: isMe && !bare ? 'linear-gradient(rgba(var(--g-accent-rgb,127,0,255),0.14), rgba(var(--g-accent-rgb,127,0,255),0.14)), #ffffff' : '#ffffff'
                          }}
                          aria-label="Message menu"
                          title="React, reply, delete"
                        >
                          <ChevronDown className="w-4 h-4" />
                        </button>
                        {unsent ? (
                          <p className="italic text-slate-400 flex items-center gap-1.5 pr-2">
                            <Ban className="w-3.5 h-3.5" /> {isMe ? 'You deleted this message' : 'This message was deleted'}
                          </p>
                        ) : (
                          <>
                            {isAutoReply(msg) && <AutoReplyTag />}
                            {!!msg.is_forwarded && (
                              <div className={`flex items-center gap-1 text-[11px] italic text-slate-400 ${media ? 'px-1.5 mb-1' : 'mb-0.5'}`}>
                                <ForwardIcon className="w-3 h-3" /> Forwarded
                              </div>
                            )}
                            {quote && (
                              <button
                                type="button"
                                onClick={() =>
                                  msg.reply_room_id && msg.reply_room_id !== activeRoom.id
                                    ? void openQuotedElsewhere(msg.reply_room_id, msg.reply_to_id!)
                                    : jumpToMessage(msg.reply_to_id!)
                                }
                                data-testid="chat-quote"
                                className={`flex w-full text-left mb-1.5 overflow-hidden border-l-[3px] border-[rgba(var(--g-accent-rgb,127,0,255),0.55)] rounded-md bg-black/[0.04] text-[13px] text-slate-500 ${quote.thumb ? 'min-w-[220px]' : ''}`}
                              >
                                <div className="flex-1 min-w-0 pl-2 pr-2 py-1">
                                  {msg.reply_room_id && msg.reply_room_title && (
                                    <div data-testid="chat-quote-from" className="flex items-center gap-1 text-[11px] text-slate-400">
                                      <Users className="w-3 h-3 shrink-0" /> <span className="truncate">{msg.reply_room_title}</span>
                                    </div>
                                  )}
                                  <div className="font-semibold text-[rgb(var(--g-accent-rgb,127,0,255))]">{msg.reply_to_sender_id === user.id ? 'You' : msg.reply_to_sender_name}</div>
                                  {/* Up to 3 lines, wrapped (it used to be cut to one line). */}
                                  <QuoteWords quote={quote} />
                                </div>
                                <QuoteThumb token={token} quote={quote} />
                              </button>
                            )}
                            {album && (
                              <div
                                data-testid="chat-album"
                                data-album-ids={`,${album.map((m) => m.id).join(',')},`}
                                className={`grid gap-0.5 w-[300px] max-w-full rounded-[13px] overflow-hidden ${album.length === 2 ? 'grid-cols-2' : 'grid-cols-2'}`}
                              >
                                {album.slice(0, 4).map((m, i) => (
                                  <div
                                    key={m.id}
                                    data-album-member={m.id}
                                    className={`relative aspect-square bg-slate-200 ${album.length === 3 && i === 0 ? 'col-span-2 aspect-[2/1]' : ''}`}
                                  >
                                    <AttachmentImage tile token={token} messageId={m.id} onOpen={() => setPhotoViewer({ images: conversationPhotos(), startId: m.id })} />
                                    {i === 3 && album.length > 4 && (
                                      <button
                                        type="button"
                                        data-testid="chat-album-more"
                                        onClick={() => setPhotoViewer({ images: conversationPhotos(), startId: m.id })}
                                        className="absolute inset-0 bg-black/55 text-white text-xl font-semibold flex items-center justify-center"
                                      >
                                        +{album.length - 3}
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                            {!album && msg.message_type === 'image' && msg.has_attachment && (
                              <AttachmentImage token={token} messageId={msg.id} w={msg.photo_w} h={msg.photo_h} onOpen={() => setPhotoViewer({ images: conversationPhotos(), startId: msg.id })} />
                            )}
                            {msg.message_type === 'poll' && (
                              <PollBubble msg={msg} token={token} meId={user.id} canClose={isMe || activeRoom.type !== 'direct' && members.some((m) => m.user_id === user.id && m.role === 'admin')} onChanged={(poll) => patchMessage(msg.id, { poll })} />
                            )}
                            {msg.message_type === 'location' && <LocationCard msg={msg} />}
                            {msg.message_type === 'contact' && <ContactCard msg={msg} token={token} meId={user.id} onMessage={(uid) => void openDirectWith(uid)} />}
                            {msg.message_type === 'video' && msg.has_attachment && <VideoAttachment token={token} messageId={msg.id} w={msg.photo_w} h={msg.photo_h} filename={msg.attachment_filename} hasThumb={msg.has_thumb} seconds={msg.file_seconds} bytes={msg.file_bytes} mine={isMe} />}
                            {msg.message_type === 'audio' && msg.has_attachment && <VoiceNote token={token} messageId={msg.id} mine={isMe} />}
                            {/* An audio file from someone with the "Chat: audio files" switch (the server keeps its audio type only then). */}
                            {msg.message_type === 'file' && msg.has_attachment && msg.attachment_mimetype?.startsWith('audio/') && (
                              <AudioFile token={token} messageId={msg.id} mine={isMe} name={msg.attachment_filename || 'Audio'} bytes={msg.file_bytes} />
                            )}
                            {msg.message_type === 'file' && msg.has_attachment && !msg.attachment_mimetype?.startsWith('audio/') && (
                              // WhatsApp-style card; a PDF shows its first page (chat/ChatFileCard.tsx).
                              <ChatFileCard
                                token={token}
                                messageId={msg.id}
                                filename={msg.attachment_filename}
                                mimetype={msg.attachment_mimetype}
                                hasThumb={msg.has_thumb}
                                pages={msg.file_pages}
                                bytes={msg.file_bytes}
                                mine={isMe}
                                onOpen={() => openChatAttachment(msg.id)}
                              />
                            )}
                            {msg._pending && msg.attachment_filename && <PendingFile msg={msg} onCancel={() => cancelSend(msg.client_id!)} />}
                            {sticker && <StickerImage token={token} id={stickerIdOf(msg.payload)} name={stickerName(msg.content)} className="w-[124px] h-[124px]" />}
                            {stat.content && !['poll', 'location', 'contact', 'sticker'].includes(msg.message_type) && (
                              jumbo ? (
                                <p data-testid="chat-jumbo-emoji" className={`chat-emoji leading-tight ${jumbo === 1 ? 'text-[48px]' : jumbo === 2 ? 'text-[40px]' : 'text-[34px]'}`}>{stat.content.trim()}</p>
                              ) : (
                                <p
                                  data-testid={mediaText ? 'chat-caption' : undefined}
                                  // w-0 min-w-full: takes the attachment's width instead of widening the bubble past it.
                                  className={`whitespace-pre-wrap break-words ${mediaText ? 'w-0 min-w-full px-1.5 pt-1.5 pb-0.5' : ''}`}
                                >
                                  {renderMessageContent(stat.content, members, messageMentionsAll(stat), mentionLink(stat), isFormatted(stat.payload) || !!stat._pending)}
                                  {inlineMeta && <span aria-hidden className="inline-block" style={{ width: (isMe ? 76 : 57) + (stat.edited_at ? 40 : 0) + (msg.starred ? 16 : 0) + (msg.expires_at ? 16 : 0) }} />}
                                </p>
                              )
                            )}
                            {canLinkPreview && !msg._pending && msg.message_type === 'text' && firstLink(msg.content) && <LinkPreviewCard token={token} url={firstLink(msg.content)!} />}
                          </>
                        )}
                        <div
                          className={`flex justify-end items-center gap-1 text-[11px] ${
                            bare
                              ? 'mt-0.5 text-slate-500 bg-white/80 rounded-full px-1.5 py-px w-fit ml-auto'
                              : inlineMeta
                                ? `absolute right-3 ${mediaText ? 'bottom-2' : 'bottom-1.5'} text-slate-500`
                                : `mt-1 text-slate-500 ${media ? 'px-1.5' : ''}`
                          }`}
                        >
                          {msg.expires_at && !unsent && <Timer className="w-3 h-3" aria-label="Disappearing message" />}
                          {(album ? album.some((m) => m.starred) : msg.starred) && !unsent && <Star className="w-3 h-3 fill-amber-400 text-amber-400" aria-label="Starred" />}
                          {stat.edited_at && !unsent && <span className="italic">Edited</span>}
                          <span>{timeOnly(stat.created_at)}</span>
                          {msg._pending === 'sending' && <Clock size={13} aria-label="Sending" />}
                          {isMe && !unsent && !msg._pending && (isRead ? <CheckCheck size={14} className="text-sky-500" aria-label="Seen" /> : isDelivered ? <CheckCheck size={14} aria-label="Delivered" /> : <Check size={14} aria-label="Sent" />)}
                        </div>
                      </div>
                      {msg._pending === 'failed' && (
                        <div className="mt-0.5 mr-1 flex flex-wrap items-center justify-end gap-x-2 text-[11px] text-rose-600" role="alert">
                          <span>Not sent{msg._error ? ` — ${msg._error}` : ''}</span>
                          {msg._retryable !== false && (
                            <button type="button" onClick={() => retrySend(msg.client_id!)} className="inline-flex items-center gap-1 font-semibold underline">
                              <RotateCw className="w-3 h-3" /> Retry
                            </button>
                          )}
                          <button type="button" onClick={() => discardSend(msg.client_id!)} className="font-semibold underline">
                            Delete
                          </button>
                        </div>
                      )}
                      {transcripts[msg.id] && (
                        <div className="mt-1 max-w-full rounded-xl bg-white/70 border border-white px-2.5 py-1.5 text-[13px] text-slate-700" data-testid="chat-transcript">
                          {transcripts[msg.id].state === 'loading' && <span className="text-slate-500">Transcribing…</span>}
                          {transcripts[msg.id].state === 'error' && <span className="text-rose-600">{transcripts[msg.id].error}</span>}
                          {transcripts[msg.id].state === 'done' && <span className="whitespace-pre-wrap break-words">{transcripts[msg.id].text}</span>}
                          <button type="button" className="ml-2 text-[11px] underline text-slate-500" onClick={() => setTranscripts((p) => { const n = { ...p }; delete n[msg.id]; return n; })}>Hide</button>
                        </div>
                      )}
                      {translations[msg.id] && (
                        <div className="mt-1 max-w-full rounded-xl bg-white/70 border border-white px-2.5 py-1.5 text-[13px] text-slate-700" data-testid="chat-translation">
                          {translations[msg.id].state === 'loading' && <span className="text-slate-500">Translating…</span>}
                          {translations[msg.id].state === 'error' && <span className="text-rose-600">{translations[msg.id].error}</span>}
                          {translations[msg.id].state === 'done' && <span className="whitespace-pre-wrap break-words">{translations[msg.id].text}</span>}
                          <button type="button" className="ml-2 text-[11px] underline text-slate-500" onClick={() => setTranslations((p) => { const n = { ...p }; delete n[msg.id]; return n; })}>Hide</button>
                        </div>
                      )}
                      {canThreads && !unsent && replyCountOf(msg) > 0 && (
                        <button
                          type="button"
                          data-testid="chat-thread-open"
                          onClick={() => setThreadRootId(msg.id)}
                          className="mt-0.5 -ml-1 px-2 min-h-[34px] inline-flex items-center text-[12px] font-semibold text-[rgb(var(--g-accent-rgb,127,0,255))] hover:underline"
                        >
                          {replyCountOf(msg)} {replyCountOf(msg) === 1 ? 'reply' : 'replies'}
                        </button>
                      )}
                      {(album || [msg]).map((m) => (
                        <ReactionChips key={m.id} reactions={m.reactions} meId={user.id} mine={isMe} onOpen={() => setWhoMsg(m)} />
                      ))}
                      {isMe && activeRoom.type !== 'direct' && stat.id === lastOwnMessageId && seenByLastOwnMessage.length > 0 && (
                        // With Message info, a click lists everyone.
                        <button
                          type="button"
                          disabled={!canMessageInfo || selecting}
                          onClick={() => openMessageInfo(stat)}
                          data-testid="chat-seen-by"
                          className="block max-w-full self-end text-[10px] text-slate-400 text-right mr-1 mt-0.5 truncate enabled:hover:underline"
                        >
                          Seen by {seenByLastOwnMessage.slice(0, 3).map((r) => r.name.split(' ')[0]).join(', ')}
                          {seenByLastOwnMessage.length > 3 ? ` +${seenByLastOwnMessage.length - 3}` : ''}
                        </button>
                      )}
                    </div>
                    {/* Computer: Forward and React beside someone else's message (WhatsApp-style); Reply, Reply privately… are in its menu. */}
                    {!isMe && !unsent && !selecting && !msg._pending && (
                      <span className="hidden md:flex items-center gap-1.5 opacity-0 group-hover/row:opacity-100 transition-opacity">
                        <button type="button" onClick={() => forwardAll(msg)} className={HOVER_CHIP} aria-label="Forward" title="Forward" data-testid="chat-hover-forward">
                          <ForwardIcon className="w-[18px] h-[18px]" />
                        </button>
                        <button type="button" onClick={(e) => openReact(msg, e.currentTarget)} className={HOVER_CHIP} aria-label="React" title="React" data-testid="chat-hover-react">
                          <Smile className="w-[18px] h-[18px]" />
                        </button>
                      </span>
                    )}
                  </div>
                );
                })();
                return [
                  ...(dayDivider && el ? [dayDivider] : []),
                  ...(divider ? [divider, ...(summaryCard ? [summaryCard] : [])] : []),
                  ...(el ? [el] : [])
                ];
              }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [...listDeps, token, user, variant, inBubble, onOpenProfile, chatNotices.notices, chatNotices.error, chatNotices.loaded, chatLists.lists, callSetup, scheduled, approvalCount, profile, outbox, otherOnline]
  );

  // "Send to…" (ShareToChat.tsx): shared from another app, or picked with "Send document".
  const sendToProps = {
    token,
    user,
    rooms,
    directory,
    accept: attachAccept,
    canSendVideo,
    onNeedPeople: fetchDirectory,
    onRoomsChanged: fetchRooms,
    onSent: (ids: number[]) => {
      if (ids.length === 1) return void openRoom(ids[0]);
      setActiveRoomId(null);
      setToast(navigator.onLine ? `Sent to ${ids.length} chats` : `Waiting for a connection: ${ids.length} chats`);
      setTimeout(() => setToast(''), 3000);
    },
    onTextReady: (id: number) => {
      // Already open: its box doesn't read the draft again by itself.
      if (id === activeRoomId) setMessageInput(getDraft(user.id, id));
      else void openRoom(id);
    }
  };

  // 📎: on a phone a panel under the message box, elsewhere a small menu over it (ChatRich.tsx).
  const attachPanel = window.innerWidth < 768;
  const openCamera = () => {
    closeEmojiDock();
    if (navigator.mediaDevices?.getUserMedia && !wantsPhoneCamera()) setCameraOpen(true);
    else cameraInputRef.current?.click();
  };
  const attachMenu = (
    <AttachMenu
      canPoll={canPoll}
      canLocation={canLocation}
      canContact={canContact}
      canSchedule={canSchedule}
      scheduledCount={scheduled.length}
      canVideo={canSendVideo}
      canAudio={canAudio}
      canQuick={canQuick}
      onFiles={pickFiles}
      onPick={setRichComposer}
      onClose={() => setAttachMenuOpen(false)}
      onCamera={attachPanel ? openCamera : undefined}
    />
  );
  return (
    <div
      className={variant === 'modal' ? 'chat-font flex bg-white w-full h-full min-h-0' : 'chat-shell chat-font flex bg-white'}
      style={
        variant === 'fullscreen'
          ? {
              ...(viewportSize ? { top: viewportSize.top, height: viewportSize.height } : null),
              ...(emojiDock.shown ? { paddingBottom: emojiDock.pad } : keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : null)
            }
          : undefined
      }
    >
      {showCallSetup && <CallSetupSheet onClose={() => setShowCallSetup(false)} />}
      {/* Computer: a thin bar on the left — Chats / Calls (Calls access) / Communities (Module Access -> Chat: Communities) /
          Mail (Credence Mail switch), and below them the chat settings and one's own profile. */}
      <nav className="hidden md:flex w-16 shrink-0 flex-col items-center gap-2 py-3 border-r border-slate-200 bg-slate-50" aria-label="Chat sections" data-testid="chat-rail">
          {([
            ['chats', 'Chats', MessageSquare],
            ...(canCall ? [['calls', 'Calls', Phone]] : []),
            ...(canCommunities ? [['communities', 'Communities', Shield]] : [])
          ] as ['chats' | 'calls' | 'communities', string, React.ComponentType<{ className?: string }>][]).map(([k, label, Icon]) => {
            const on = !mailOpen && !calendarOpen && (k === 'chats' ? listTab !== 'communities' && listTab !== 'calls' : listTab === k);
            const n = k === 'chats' ? unreadChats : k === 'calls' ? missedCalls : 0;
            return (
              <button
                key={k}
                type="button"
                onClick={() => { setMailOpen(false); setListTab(k); }}
                aria-label={n ? `${label}, ${n} ${k === 'calls' ? 'missed' : 'unread'}` : label}
                aria-pressed={on}
                title={label}
                className={`relative w-11 h-11 rounded-2xl flex items-center justify-center transition-colors ${on ? 'bg-violet-100 text-violet-700' : 'text-slate-500 hover:bg-slate-200/70'}`}
              >
                <Icon className="w-5 h-5" />
                <RailCount n={n} />
              </button>
            );
          })}
          {canMail && (
            <button
              type="button"
              onClick={() => setMailOpen(true)}
              aria-label={mailUnread ? `Mail, ${mailUnread} unread` : 'Mail'}
              aria-pressed={mailOpen}
              title="Mail"
              data-testid="chat-rail-mail"
              className={`relative w-11 h-11 rounded-2xl flex items-center justify-center transition-colors ${mailOpen ? 'bg-violet-100 text-violet-700' : 'text-slate-500 hover:bg-slate-200/70'}`}
            >
              <Mail className="w-5 h-5" />
              {mailUnread > 0 && !mailOpen && (
                <span className="absolute top-1 right-0.5 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-semibold leading-4 text-center">
                  {mailUnread > 99 ? '99+' : mailUnread}
                </span>
              )}
            </button>
          )}
          {canCalendar && (
            <button
              type="button"
              onClick={() => setCalendarOn(true)}
              aria-label="Calendar"
              aria-pressed={calendarOpen}
              title="Calendar"
              data-testid="chat-rail-calendar"
              className={`relative w-11 h-11 rounded-2xl flex items-center justify-center transition-colors ${calendarOpen ? 'bg-violet-100 text-violet-700' : 'text-slate-500 hover:bg-slate-200/70'}`}
            >
              <CalendarDays className="w-5 h-5" />
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setShowMyAbout(true)}
            aria-label="Chat settings"
            title="Chat settings"
            className="w-11 h-11 rounded-2xl flex items-center justify-center text-slate-500 hover:bg-slate-200/70"
          >
            <Settings className="w-5 h-5" />
          </button>
          <button type="button" onClick={onOpenProfile || (() => setShowMyAbout(true))} aria-label="My profile" title="My profile" className="w-11 h-11 rounded-full flex items-center justify-center">
            <MyAvatar token={token} user={user} />
          </button>
        </nav>
      {mailOpen && canMail && (
        <div
          className="hidden md:block flex-1 min-w-0 overflow-auto bg-white"
          // The popup is shorter than the window: Mail sizes itself by this (CredenceMail.tsx).
          style={variant === 'modal' ? ({ '--mail-vh': 'min(92vh, 920px)' } as React.CSSProperties) : undefined}
          data-testid="chat-mail-pane"
        >
          <React.Suspense fallback={<div className="p-6 text-sm text-slate-400">Loading mail…</div>}>
            <CredenceMail token={token} user={user} onBack={() => setMailOpen(false)} />
          </React.Suspense>
        </div>
      )}
      {calendarOpen && (
        <React.Suspense fallback={<div className="flex-1 p-6 text-sm text-slate-400">Loading calendar…</div>}>
          <ChatCalendar token={token} onBack={() => setCalendarOn(false)} target={calendarTarget} onTargetDone={() => setCalendarTarget(null)} />
        </React.Suspense>
      )}
      {/* Sidebar: room list */}
      <div
        // Full screen: its right edge can be dragged (ChatListResizer); the open chat always keeps room for itself.
        // A tablet has no room for three columns: the list steps aside while the info / search panel is open.
        style={variant === 'fullscreen' ? listWidth : undefined}
        className={`chat-list relative w-full ${variant === 'fullscreen' ? `md:w-[var(--chat-list-w,340px)] lg:w-[var(--chat-list-w,clamp(340px,30%,560px))] md:min-w-[280px] ${showInfoPanel || msgSearchOpen || infoShown ? 'md:max-w-[max(280px,calc(100%-900px))]' : 'md:max-w-[max(280px,calc(100%-484px))]'}` : 'md:w-[340px] lg:w-[30%] lg:min-w-[340px] lg:max-w-[560px]'} shrink-0 border-r border-slate-200 flex flex-col ${activeRoomId || siteOpen ? 'hidden md:flex' : 'flex'} ${mailOpen ? 'md:!hidden' : ''} ${calendarOpen ? '!hidden' : ''} ${activeRoomId && (showInfoPanel || msgSearchOpen || infoShown) ? 'max-lg:!hidden' : ''}`}
      >
        {variant === 'fullscreen' && <ChatListResizer />}
        <div className="pl-5 pr-3 pt-4 pb-1 flex items-center justify-between gap-1">
          {/* Phones always; on a computer only in the installed app (no
              browser Back there) — a browser tab has its own. */}
{!inBubble && !onOpenHr && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            title="Back"
            className={`p-1.5 -ml-1.5 text-slate-500 hover:bg-slate-100 rounded-lg ${variant === 'fullscreen' && isStandalone() ? '' : 'md:hidden'}`}
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          )}
          <h2 className="font-bold text-slate-900 text-[22px] leading-8 flex-1">{listTab === 'groups' ? 'Groups' : listTab === 'calls' ? 'Calls' : phoneList ? 'Chatbox' : 'Chats'}</h2>
          {canApprovals && (
            <button type="button" onClick={() => setShowApprovals(true)} className="relative p-2 text-slate-600 hover:bg-slate-100 rounded-full" title="Approvals" aria-label={approvalCount ? `Approvals, ${approvalCount} waiting` : 'Approvals'} data-testid="chat-approvals-button">
              <ClipboardCheck className="w-5 h-5" />
              {approvalCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center" data-testid="chat-approvals-badge">{approvalCount > 99 ? '99+' : approvalCount}</span>
              )}
            </button>
          )}
          {canNotices && (
            <button type="button" onClick={() => setShowNotices(true)} className="relative p-2 text-slate-600 hover:bg-slate-100 rounded-full" title="Notices" aria-label={unreadNotices(chatNotices.notices) ? `Notices, ${unreadNotices(chatNotices.notices)} unread` : 'Notices'} data-testid="chat-notices-button">
              <Bell className="w-5 h-5" />
              {unreadNotices(chatNotices.notices) > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center" data-testid="chat-notices-badge">{unreadNotices(chatNotices.notices) > 99 ? '99+' : unreadNotices(chatNotices.notices)}</span>
              )}
            </button>
          )}
          {canCalendar && (
            <button type="button" onClick={() => setCalendarOn(true)} className="md:hidden p-2 text-slate-600 hover:bg-slate-100 rounded-full" title="Calendar" aria-label="Calendar" data-testid="chat-calendar-button">
              <CalendarDays className="w-5 h-5" />
            </button>
          )}
          {/* ⋮ — the less used things, so the header stays as light as WhatsApp's. */}
          <div ref={listMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setListMenuOpen((v) => !v)}
              aria-label="More options"
              aria-haspopup="menu"
              aria-expanded={listMenuOpen}
              title="More options"
              data-testid="chat-list-menu"
              className={`relative z-20 p-2 text-slate-600 hover:bg-slate-100 rounded-full ${listMenuOpen ? 'bg-slate-100' : ''}`}
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {listMenuOpen && (
              <div className="absolute right-0 top-full mt-1 w-56 z-20">
                <div role="menu" aria-label="Chat options" className="liquid-glass liquid-glass-in rounded-[22px] p-1.5">
                  <button type="button" onClick={() => { setListMenuOpen(false); setStarredFor({ roomId: null }); }} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60">
                    <Star className="w-4 h-4 text-slate-500" /> Starred messages
                  </button>
                  {canSelectChats && listTab !== 'calls' && (
                    <>
                      <button type="button" disabled={!filteredRooms.length} onClick={() => { setListMenuOpen(false); setPickedIds([]); }} data-testid="chat-select-chats" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60 disabled:opacity-40">
                        <CheckSquare className="w-4 h-4 text-slate-500" /> Select chats
                      </button>
                      <button type="button" disabled={!anyUnread} onClick={() => void markAllRead()} data-testid="chat-mark-all-read" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60 disabled:opacity-40">
                        <CheckCheck className="w-4 h-4 text-slate-500" /> Mark all as read
                      </button>
                    </>
                  )}
                  <button type="button" onClick={() => { setListMenuOpen(false); setShowMyAbout(true); }} aria-label="My chat profile" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60">
                    <UserRound className="w-4 h-4 text-slate-500" /> My chat profile
                  </button>
                  <button type="button" onClick={() => { setListMenuOpen(false); setJoinCode(''); }} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60">
                    <LinkIcon className="w-4 h-4 text-slate-500" /> Join with a link
                  </button>
                  {autoReply.info && (
                    <button type="button" onClick={() => { setListMenuOpen(false); setShowAutoReply(true); }} data-testid="chat-auto-reply" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60">
                      <CornerUpLeft className="w-4 h-4 text-slate-500" /> <span className="flex-1">Auto reply</span>
                      <span className="text-xs text-slate-500">{autoReply.info.enabled ? 'On' : 'Off'}</span>
                    </button>
                  )}
                  {chatHeads && <ChatHeadsRow heads={chatHeads} look="menu" />}
                  {canInstallChat && (
                    <button type="button" onClick={() => { setListMenuOpen(false); setShowChatInstall(true); }} data-testid="chat-install" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60">
                      <Download className="w-4 h-4 text-slate-500" /> Install Credence Chat
                    </button>
                  )}
                  {onOpenHr && (
                    <button type="button" onClick={() => { setListMenuOpen(false); onOpenHr(); }} data-testid="chat-open-hr" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60">
                      <LayoutGrid className="w-4 h-4 text-slate-500" /> Open CredenceHR
                    </button>
                  )}
                  {/* Popup on a computer: move Chat into its own browser tab (/chat, ChatStandalone.tsx), on the
                      conversation open here. Not on a phone or in the Android app — no tabs there. */}
                  {variant === 'modal' && !Capacitor.isNativePlatform() && (
                    <button
                      type="button"
                      onClick={() => {
                        setListMenuOpen(false);
                        window.open(activeRoomId ? `/chat?room=${activeRoomId}` : '/chat', '_blank', 'noopener');
                        onBack();
                      }}
                      aria-label="Open chat in a new tab"
                      className="max-md:hidden w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60"
                    >
                      <ExternalLink className="w-4 h-4 text-slate-500" /> Open in a new tab
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
          {/* New chat: last and filled, where WhatsApp has it. */}
          <div ref={headMenuRef} className="relative group max-md:hidden">
            {/* Opens on hover / focus on a computer, and on a tap too: Safari on
                iPhone doesn't focus a tapped button, so focus-within alone
                never opened it there (the Dashboard chat head's window). */}
            {listTab === 'calls' ? (
              <button type="button" onClick={() => setNewCallOpen(true)} aria-label="New call" title="New call" className="chat-new relative z-20 ml-1 w-10 h-10 flex items-center justify-center rounded-full">
                <PhonePlus className="w-5 h-5" />
              </button>
            ) : (
            <>
            <button type="button" onClick={() => setHeadMenuOpen((v) => !v)} aria-label="New chat" aria-expanded={headMenuOpen} className="chat-new relative z-20 ml-1 w-10 h-10 flex items-center justify-center rounded-full">
              <Plus className="w-5 h-5" />
            </button>
            <div className={`${headMenuOpen ? 'block' : 'hidden'} group-hover:block group-focus-within:block absolute right-0 top-full mt-1 bg-white solid-pop border border-slate-200 rounded-xl shadow-lg py-1 w-44 z-20`}>
              <button type="button" onClick={() => { setHeadMenuOpen(false); setShowNewChatModal('direct'); }} className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-slate-400" /> New Chat
              </button>
              <button type="button" onClick={() => { setHeadMenuOpen(false); setShowNewChatModal('group'); }} className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex items-center gap-2">
                <Users className="w-4 h-4 text-slate-400" /> New Group
              </button>
              <button type="button" onClick={() => { setHeadMenuOpen(false); setShowNewChatModal('community'); }} className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex items-center gap-2">
                <Shield className="w-4 h-4 text-slate-400" /> New Community
              </button>
              <button type="button" onClick={() => { setHeadMenuOpen(false); setJoinCode(''); }} className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50 flex items-center gap-2 border-t border-slate-100">
                <LinkIcon className="w-4 h-4 text-slate-400" /> Join with a link
              </button>
            </div>
            </>
            )}
          </div>
        </div>
        {picking && (
          <SelectBar count={picked.length} allOn={filteredRooms.length > 0 && picked.length === filteredRooms.length} onAll={toggleAll} onClose={() => setPickedIds(null)}>
            {!phoneList && selectActions(false)}
          </SelectBar>
        )}
        {/* While selecting, the search and filters stay only if they are in use (they say what "Select all" takes). */}
        <div className={picking && !roomSearch && !roomDepts.length && !roomPlaces.length && (phoneList || chip === 'all') ? 'hidden' : 'px-3 pt-2 pb-2.5'} data-testid="chat-list-top">
          {(() => {
            // Head Office / Project and Department fold behind the ⧉ button in the search box (they took four rows).
            const canFilter = listTab !== 'groups' && listTab !== 'calls' && (directory.some((d) => d.place) || directory.some((d) => d.department));
            const active = roomPlaces.length + roomDepts.length;
            const clear = () => {
              setRoomDepts([]);
              setRoomPlaces([]);
            };
            return (
              <>
                <div className="relative">
                  <Search className="w-[18px] h-[18px] text-slate-500 absolute left-4 top-1/2 -translate-y-1/2 z-[1]" />
                  <input
                    ref={roomSearchRef}
                    type="text"
                    value={roomSearch}
                    onChange={(e) => setRoomSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape' || !roomSearch) return;
                      e.stopPropagation();
                      setRoomSearch('');
                    }}
                    placeholder={listTab === 'calls' ? 'Search calls…' : 'Search chats...'}
                    className={`chat-list-search w-full h-10 pl-11 ${canFilter ? (roomSearch ? 'pr-[76px]' : 'pr-12') : roomSearch ? 'pr-11' : 'pr-4'} rounded-full text-[15px] focus:outline-none`}
                  />
                  {roomSearch && (
                    <button
                      type="button"
                      // The box keeps the cursor, to type something else at once.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setRoomSearch('');
                        roomSearchRef.current?.focus();
                      }}
                      aria-label="Clear search"
                      title="Clear"
                      data-testid="chat-list-search-clear"
                      className={`absolute ${canFilter ? 'right-10' : 'right-1.5'} top-1/2 -translate-y-1/2 z-[1] p-1.5 rounded-full text-slate-500 hover:bg-slate-200/70`}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                  {canFilter && (
                    <button
                      type="button"
                      onClick={() => setShowListFilters((v) => !v)}
                      aria-label={active ? `Filters, ${active} on` : 'Filters'}
                      aria-expanded={showListFilters}
                      title="Head Office / Project and Department"
                      data-testid="chat-list-filters"
                      className={`absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-full ${showListFilters || active ? 'text-white' : 'text-slate-500 hover:bg-slate-200/70'}`}
                      style={showListFilters || active ? { background: 'var(--g-accent, #7f00ff)' } : undefined}
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                      {active > 0 && !showListFilters && (
                        <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center">{active}</span>
                      )}
                    </button>
                  )}
                </div>
                {canFilter && showListFilters && (
                  <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200" data-testid="chat-list-filter-panel">
                    <PlaceChips people={directory} selected={roomPlaces} onChange={setRoomPlaces} />
                    {directory.some((d) => d.department) && (
                      <div className="mt-2 flex items-center gap-2">
                        <MultiSelectFilter label="Department" options={deptOptionsOf(directory.filter((d) => inPlaces(d, roomPlaces)))} selected={roomDepts} onChange={setRoomDepts} width={260} />
                        {active > 0 && (
                          <button type="button" onClick={clear} className="text-xs font-semibold text-slate-500 hover:underline">
                            Clear
                          </button>
                        )}
                        <button type="button" onClick={() => setShowListFilters(false)} className="ml-auto text-xs font-semibold hover:underline" style={{ color: 'var(--g-accent, #7f00ff)' }}>
                          Done
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {canFilter && !showListFilters && active > 0 && (
                  <div className="mt-2 flex items-center gap-2 text-xs text-slate-600" data-testid="chat-list-filter-summary">
                    <span className="flex-1 min-w-0 truncate">
                      Showing: {[...roomPlaces.map((k) => PLACE_NAME[k]), ...(roomDepts.length ? [roomDepts.length === 1 ? roomDepts[0] : `${roomDepts.length} departments`] : [])].join(' · ')}
                    </span>
                    <button type="button" onClick={clear} className="shrink-0 font-semibold text-slate-500 hover:underline">
                      Clear
                    </button>
                  </div>
                )}
              </>
            );
          })()}
          {!phoneList && listChips}
        </div>
        {autoReply.info?.active && <AutoReplyBar info={autoReply.info} onEdit={() => setShowAutoReply(true)} onOff={() => autoReply.save({ enabled: false })} />}
        {/* Above the list, not in it: ← stays in reach however far the archived chats are scrolled. */}
        {listTab !== 'calls' && showArchived && (
          <div className="shrink-0 px-4 py-2.5 border-b border-slate-100 flex items-center gap-2 bg-slate-50/70">
            <button type="button" onClick={() => setShowArchived(false)} className="p-2.5 -ml-2.5 rounded-full hover:bg-slate-200/60" aria-label="Back to chats">
              <ArrowLeft className="w-4 h-4 text-slate-600" />
            </button>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-800">Archived</div>
              <div className="text-[11px] leading-snug text-slate-500" data-testid="chat-archived-note">
                No notifications for new messages here, except mentions, replies to you and calls.
              </div>
            </div>
          </div>
        )}
        <div ref={listScrollRef} className={`chat-scroll flex-1 overflow-y-auto ${phoneList ? 'chat-list-fade pb-44' : ''}`}>
          {/* A phone: the chips go up with the list, only the search stays. */}
          {phoneList && listChips && <div className={`px-3 pb-2.5 ${picking ? '-mt-3' : '-mt-2.5'}`}>{listChips}</div>}
          {listTab === 'calls' && canCall && callSetupMissing(callSetup) && (
            <button
              type="button"
              onClick={() => setShowCallSetup(true)}
              className="w-full text-left px-4 py-3 bg-amber-50 border-b border-amber-100 flex items-center gap-3"
            >
              <Phone className="w-4 h-4 text-amber-600 shrink-0" />
              <span className="flex-1 text-xs text-amber-900 leading-snug">
                <b>Calls may not ring with the app closed.</b> Tap to turn on what this phone needs.
              </span>
            </button>
          )}
          {listTab === 'calls' && canCall && iosApp && iosPush !== 'granted' && iosPush !== 'unsupported' && (
            <div className="px-4 py-3 bg-amber-50 border-b border-amber-100 flex items-center gap-3">
              <Phone className="w-4 h-4 text-amber-600 shrink-0" />
              <span className="flex-1 text-xs text-amber-900 leading-snug">
                <b>Turn on notifications</b> so calls reach this iPhone when CredenceHR is closed.
                {iosPushMsg && <span className="block mt-1 text-rose-700">{iosPushMsg}</span>}
              </span>
              <button type="button" onClick={() => void turnOnIosPush()} className="liquid-glass-button rounded-full px-3 py-1.5 text-xs font-semibold shrink-0">
                Turn on
              </button>
            </div>
          )}
          {/* Only in the All list, like WhatsApp: not under Unread, Favorites, Groups or an own list. */}
          {listTab === 'chats' && chip === 'all' && !showArchived && !picking && !roomSearch.trim() && archivedRooms.length > 0 && (
            <button type="button" onClick={() => setShowArchived(true)} className="w-full flex items-center gap-3 px-4 py-2.5 border-b border-slate-100 hover:bg-slate-50 text-left">
              <span className="w-11 flex justify-center shrink-0">
                <Archive className="w-5 h-5 text-slate-500" />
              </span>
              <span className="flex-1 text-sm font-semibold text-slate-700" data-testid="chat-archived-row">
                Archived <span className="font-normal text-slate-500">({archivedRooms.length})</span>
              </span>
              {archivedUnreadMsgs > 0 && (
                <span
                  data-testid="chat-archived-unread"
                  title={`${archivedUnreadMsgs} unread message${archivedUnreadMsgs === 1 ? '' : 's'} in ${archivedUnread} archived chat${archivedUnread === 1 ? '' : 's'}`}
                  className="bg-emerald-500 text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1"
                >
                  {archivedUnreadMsgs > 99 ? '99+' : archivedUnreadMsgs}
                </span>
              )}
            </button>
          )}
          {/* Project Photos: first in the list, while it is on for this account. */}
          {listTab === 'chats' && siteMe && !showArchived && !picking && (roomSearch.trim() ? 'project photos'.includes(roomSearch.trim().toLowerCase()) : chip === 'all' || (chip === 'unread' && siteMe.unread > 0)) && (
            <button type="button" onClick={openSitePhotos} data-testid="site-photos-row" className={`w-full flex items-center gap-3 px-4 py-3 hover:bg-slate-50 border-b border-slate-50 text-left select-none ${siteOpen ? 'bg-blue-50' : ''}`}>
              <SiteRowPicture token={token} id={siteMe.picture} />
              <span className="flex-1 min-w-0">
                <span className="flex justify-between items-baseline gap-2">
                  <span className="text-base leading-[22px] text-slate-900 truncate">Project Photos</span>
                  {siteMe.last && <span className={`text-xs shrink-0 ${siteMe.unread ? 'text-slate-900 font-medium' : 'text-slate-500'}`}>{listTimeLabel(siteMe.last.at)}</span>}
                </span>
                <span className="flex justify-between items-center gap-2">
                  <span className="text-sm text-slate-500 truncate">{siteMe.last?.text || (siteMe.team ? 'Photos from every project' : 'Send today’s photos here')}</span>
                  {siteMe.unread > 0 && <span data-testid="site-photos-unread" className="shrink-0 bg-emerald-500 text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1">{siteMe.unread > 99 ? '99+' : siteMe.unread}</span>}
                </span>
              </span>
            </button>
          )}
          {listTab === 'calls' && canCall && (
            <CallsList
              token={token}
              meId={user.id}
              search={roomSearch}
              activeRoomId={activeRoomId}
              unseenMissed={missedCalls}
              reloadKey={callsKey}
              onOpen={(id) => void openRoom(id)}
              onCall={(room, kind) =>
                room.type === 'direct'
                  ? window.dispatchEvent(new CustomEvent('credence:start-call', { detail: { roomId: room.id, peer: { id: room.other_id, name: room.other_name || 'Unknown' }, kind } }))
                  : window.dispatchEvent(new CustomEvent('credence:start-group-call', { detail: { roomId: room.id, title: room.title || 'Group', kind } }))
              }
            />
          )}
          {listTab !== 'calls' && filteredRooms.length === 0 && showArchived && <div className="p-8 text-center text-sm text-slate-400">No archived chats.</div>}
          {listTab !== 'calls' && filteredRooms.length === 0 && !showArchived && roomSearch.trim().length < 2 && (
            <div className="p-8 text-center text-sm text-slate-400">
              {roomDepts.length > 0 || roomPlaces.length > 0
                ? `No chat with anyone in ${roomDepts.length ? 'these departments' : roomPlaces.map((k) => PLACE_NAME[k]).join(' / ')} yet — tap + to start one.`
                : chip !== 'all'
                  ? chip === 'unread' ? 'No unread chats.' : chip === 'favorites' ? 'No favourites yet — open a chat\'s menu (⌄, or hold it on a phone) and Add to Favorites.' : chip === 'groups' ? 'You are not in any group yet.' : 'No chats in this list yet — open a chat\'s menu and Add to list.'
                  : listTab === 'groups' ? 'No groups yet.' : 'No chats yet — tap + to start one.'}
            </div>
          )}
          {(allRows ? filteredRooms : filteredRooms.slice(0, FIRST_ROWS)).map((room) => {
            const name = roomDisplayName(room, user.id);
            const dotUserId = room.type === 'direct' ? room.other_participant?.id : null;
            const roomDraft = room.id === activeRoomId ? '' : getDraft(user.id, room.id);
            const roomFiles = room.id === activeRoomId ? 0 : attachDraftCount(user.id, room.id);
            const [PreviewIcon, previewText, missed] = roomPreview(room, user.id);
            const reacted = reactionPreview(room, user.id);
            const tick = room.last_message_state;
            return (
              <button
                key={room.id}
                type="button"
                onClick={() => {
                  // A hold that opened the menu isn't also a tap.
                  if (longPress.current.fired) {
                    longPress.current.fired = false;
                    return;
                  }
                  if (picking) {
                    setPickedIds((ids) => (ids?.includes(room.id) ? ids.filter((x) => x !== room.id) : [...(ids || []), room.id]));
                    return;
                  }
                  openRoom(room.id);
                }}
                role={picking ? 'checkbox' : undefined}
                aria-checked={picking ? pickedIds!.includes(room.id) : undefined}
                // Computer: right-click opens the chat's menu.
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (picking) return;
                  setRowMenu({ room, anchor: new DOMRect(e.clientX, e.clientY, 0, 0) });
                }}
                // Phone: hold the chat for half a second.
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  longPress.current.fired = false;
                  if (picking) return;
                  longPress.current.x = t.clientX;
                  longPress.current.y = t.clientY;
                  if (longPress.current.timer) clearTimeout(longPress.current.timer);
                  longPress.current.timer = setTimeout(() => {
                    longPress.current.fired = true;
                    try { navigator.vibrate?.(15); } catch { /* no vibration */ }
                    setRowMenu({ room, anchor: null });
                  }, 500);
                }}
                onTouchMove={(e) => {
                  const t = e.touches[0];
                  if (Math.abs(t.clientX - longPress.current.x) > 10 || Math.abs(t.clientY - longPress.current.y) > 10) {
                    if (longPress.current.timer) clearTimeout(longPress.current.timer);
                  }
                }}
                onTouchEnd={() => {
                  if (longPress.current.timer) clearTimeout(longPress.current.timer);
                }}
                className={`group/row w-full flex items-center gap-3 px-4 py-3 hover:bg-slate-50 border-b border-slate-50 text-left select-none ${
                  picking ? (pickedIds!.includes(room.id) ? 'chat-row-picked' : '') : activeRoomId === room.id ? 'bg-blue-50' : ''
                }`}
              >
                {picking && <SelectBox on={pickedIds!.includes(room.id)} />}
                <div className="relative shrink-0">
                  {room.type !== 'direct' && !!Number(room.has_avatar) ? (
                    <GroupAvatar token={token} room={room} color={avatarColor(name)} className="w-12 h-12" />
                  ) : (
                  <UserAvatar
                    userId={room.type === 'direct' ? room.other_participant?.id : null}
                    name={name}
                    token={token}
                    className="w-12 h-12 text-base"
                    fallback={room.is_self ? <Bookmark className="w-5 h-5" /> : room.type === 'community' ? <Shield className="w-5 h-5" /> : room.type === 'group' ? <Users className="w-5 h-5" /> : undefined}
                  />
                  )}
                  <OnlineDot userId={dotUserId} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-baseline gap-2">
                    <span className="text-base leading-[22px] text-slate-900 truncate">{name}</span>
                    {room.last_message_at && <span className={`text-xs shrink-0 ${room.unread_count > 0 && !isMuted(room) ? 'text-slate-900 font-medium' : 'text-slate-500'}`}>{listTimeLabel(room.last_message_at)}</span>}
                  </div>
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-sm text-slate-500 truncate">
                      {roomDraft || roomFiles ? (
                        <>
                          <span className="text-emerald-600 font-semibold" data-testid="chat-draft-label">Draft: </span>
                          {roomFiles > 0 && <Paperclip className="inline w-4 h-4 mr-1 -mt-0.5" />}
                          {roomFiles ? `${roomFiles} ${roomFiles === 1 ? 'file' : 'files'}${roomDraft ? ' · ' : ''}` : ''}
                          {roomDraft.replace(/\s+/g, ' ')}
                        </>
                      ) : reacted ? (
                        <span data-testid="chat-row-reaction">
                          {reacted.lead} <span className="text-base leading-none">{reacted.emoji}</span> to: “{reacted.Icon && <reacted.Icon className="inline w-4 h-4 mr-1 -mt-0.5" />}
                          {reacted.text}”
                        </span>
                      ) : (
                        <>
                          {tick && (
                            <span role="img" aria-label={tick === 'read' ? 'Seen' : tick === 'delivered' ? 'Delivered' : 'Sent'} data-testid="chat-row-tick" data-state={tick}>
                              {tick === 'sent' ? <Check className="inline w-4 h-4 mr-1 -mt-0.5" /> : <CheckCheck className={`inline w-4 h-4 mr-1 -mt-0.5 ${tick === 'read' ? 'text-sky-500' : ''}`} />}
                            </span>
                          )}
                          {PreviewIcon && <PreviewIcon className={`inline w-4 h-4 mr-1 -mt-0.5 ${missed ? 'text-rose-500' : ''}`} />}
                          {previewText}
                        </>
                      )}
                    </span>
                    <span className="shrink-0 flex items-center gap-1">
                      {room.archived && !showArchived && <span className="text-[11px] text-slate-500 border border-slate-200 rounded px-1 leading-4" data-testid="chat-row-archived">Archived</span>}
                      {isMuted(room) && <BellOff className="w-3.5 h-3.5 text-slate-400" aria-label="Muted" />}
                      {room.pinned && !showArchived && <Pin className="w-3.5 h-3.5 text-slate-400 rotate-45" aria-label="Pinned" />}
                      <MentionMark room={room} />
                      {room.unread_count > 0 && (
                        <span className={`${isMuted(room) ? 'bg-slate-400' : 'bg-emerald-500'} text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1`}>
                          {room.unread_count > 99 ? '99+' : room.unread_count}
                        </span>
                      )}
                      {room.unread_count === 0 && room.marked_unread && (
                        <span className={`w-3 h-3 rounded-full ${isMuted(room) ? 'bg-slate-400' : 'bg-emerald-500'}`} aria-label="Marked as unread" />
                      )}
                      {/* Computer: the chat's menu, shown on hover. */}
                      {!picking && <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Options for ${name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRowMenu({ room, anchor: (e.currentTarget as HTMLElement).getBoundingClientRect() });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            setRowMenu({ room, anchor: (e.currentTarget as HTMLElement).getBoundingClientRect() });
                          }
                        }}
                        className={`hidden md:inline-flex w-0 opacity-0 overflow-hidden group-hover/row:w-6 group-hover/row:opacity-100 focus:w-6 focus:opacity-100 h-6 items-center justify-center rounded-full bg-white border border-slate-200 text-slate-500 transition-all ${
                          rowMenu?.room.id === room.id ? '!w-6 !opacity-100' : ''
                        }`}
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </span>}
                    </span>
                  </div>
                  <ListTags lists={chatLists.lists} ids={room.list_ids} />
                </div>
              </button>
            );
          })}

          {listTab !== 'calls' && !picking && roomSearch.trim().length >= 2 && (
            <div className="border-t border-slate-100" data-testid="chat-global-search">
              <div className="px-4 pt-3 pb-1 flex items-center gap-1.5">
                {(['messages', 'files', 'links'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setGlobalKind(k)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold border ${globalKind === k ? 'bg-[rgb(var(--g-accent-rgb,127,0,255))] text-white border-transparent' : 'bg-white text-slate-600 border-slate-200'}`}
                  >
                    {k === 'messages' ? 'Messages' : k === 'files' ? 'Files' : 'Links'}
                  </button>
                ))}
              </div>
              {globalHits === null && <div className="px-4 py-3 text-xs text-slate-400">Searching…</div>}
              {globalHits !== null && globalHits.length === 0 && globalErr && <div data-testid="chat-search-slow" className="px-4 py-3 text-xs text-amber-700">{globalErr}</div>}
              {globalHits !== null && globalHits.length === 0 && !globalErr && <div className="px-4 py-3 text-xs text-slate-400">{filteredRooms.length ? `No ${globalKind === 'messages' ? 'messages' : globalKind} found.` : 'Nothing found.'}</div>}
              {globalHits?.map((h) => {
                const q = roomSearch.trim();
                const text = hitText(h, q, globalKind === 'files');
                const at = text.toLowerCase().indexOf(q.toLowerCase());
                const from = at > 30 ? at - 30 : 0;
                const before = text.slice(from, Math.max(at, 0));
                const hit = at >= 0 ? text.slice(at, at + q.length) : '';
                const after = text.slice(at >= 0 ? at + q.length : 0, (at >= 0 ? at + q.length : 0) + 70);
                return (
                  <button
                    key={h.id}
                    type="button"
                    data-testid="chat-global-hit"
                    onClick={async () => {
                      setRoomSearch('');
                      if (activeRoomIdRef.current !== h.room_id) {
                        await openRoom(h.room_id);
                        setTimeout(() => void jumpToMessageRef.current(h.id), 400);
                      } else void jumpToMessage(h.id);
                    }}
                    className="w-full text-left px-4 py-2 border-b border-slate-100 hover:bg-slate-50"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-base leading-[22px] text-slate-900 truncate">{h.room_name}</span>
                      <span className="text-xs text-slate-500 shrink-0">{formatDate(h.created_at)}</span>
                    </div>
                    <div className="text-sm text-slate-500 truncate">
                      <span className="text-slate-400">{h.sender_id === user.id ? 'You' : h.sender_name.split(' ')[0]}: </span>
                      <HitIcon m={h} />
                      {from > 0 && '…'}
                      {before}
                      <mark className="bg-amber-200/80 text-slate-900 rounded px-0.5">{hit}</mark>
                      {after}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {listTab === 'calls' && canCall && newCallOpen && <NewCall token={token} onClose={() => setNewCallOpen(false)} onCall={callPerson} />}
        {/* The Communities section covers the chat list (the phone's bottom bar stays on top of it). */}
        {canCommunities && listTab === 'communities' && (
          <ChatCommunities
            className="absolute inset-0 z-10 bg-white solid-pop chat-cover"
            token={token}
            meId={user.id}
            rooms={rooms}
            activeRoomId={activeRoomId}
            reloadKey={`${profileTick}|${rooms.map((r) => `${r.id}:${r.parent_room_id || 0}`).join(',')}`}
            onOpen={(id) => void openRoom(id)}
            onNewCommunity={() => setShowNewChatModal('community')}
            onLinkGroup={(id) => setLinkGroupFor(id)}
            onJoined={async (id) => {
              await fetchRooms();
              void openRoom(id);
            }}
          />
        )}
        {canExportChat && exportFor !== null && activeRoom?.id === exportFor && <ChatExportPopup token={token} roomId={exportFor} roomName={roomDisplayName(activeRoom, user.id)} onClose={() => setExportFor(null)} />}
        {headMenu && activeRoom && (
          <ChatRoomMenu
            token={token}
            room={activeRoom}
            roomName={roomDisplayName(activeRoom, user.id)}
            anchor={headMenu}
            pinnedCount={pinnedCount}
            lists={chatLists.lists}
            onCreateList={chatLists.create}
            onClose={() => setHeadMenu(null)}
            onChanged={fetchRooms}
            onGone={(id) => {
              if (activeRoomId === id) {
                setActiveRoomId(null);
                setMessages([]);
              }
            }}
            onCleared={(id) => {
              if (activeRoomId === id) setMessages((prev) => prev.filter((m) => m.starred));
            }}
            userId={user.id}
            header={{
              onInfo: () => {
                setShowInfoPanel(true);
                setProfileTick((t) => t + 1);
                if (activeRoom.type !== 'direct') fetchMembers(activeRoom.id);
              },
              onSearch: openChatSearch,
              onExport: canExportChat ? () => setExportFor(activeRoom.id) : undefined,
              onSelect: () => setSelectIds([]),
              onDisappearing: () => {
                setShowInfoPanel(true);
                setProfileTick((t) => t + 1);
                setInfoFocus('disappear');
              },
              onWallpaper: () => {
                setShowInfoPanel(true);
                setProfileTick((t) => t + 1);
                setInfoFocus('wallpaper');
              },
              onCloseChat: () => {
                setShowInfoPanel(false);
                setActiveRoomId(null);
              }
            }}
          />
        )}
        {rowMenu && (
          <ChatRoomMenu
            token={token}
            room={rooms.find((r) => r.id === rowMenu.room.id) || rowMenu.room}
            roomName={roomDisplayName(rowMenu.room, user.id)}
            anchor={rowMenu.anchor}
            pinnedCount={pinnedCount}
            lists={chatLists.lists}
            onCreateList={chatLists.create}
            onClose={() => setRowMenu(null)}
            onChanged={fetchRooms}
            onArchived={() => {
              setToast('Chat archived. Its notifications are off now.');
              setTimeout(() => setToast(''), 4000);
            }}
            onGone={(id) => {
              if (activeRoomId === id) {
                setActiveRoomId(null);
                setMessages([]);
              }
            }}
            onCleared={(id) => {
              if (activeRoomId === id) setMessages((prev) => prev.filter((m) => m.starred));
            }}
            userId={user.id}
          />
        )}

        {/* Phone bottom bar (full-screen Chat only): a floating bar as wide as the screen — Chats / Groups / Calls / Community /
            You, each with its name, unread chats and missed calls counted — and the new-chat button above it on the right.
            Out of the way while the keyboard is up (.chat-nav-wrap, index.css). */}
        {phoneList && picking && (
          <div className={`chat-nav-wrap absolute z-20 left-0 right-0 bottom-0 px-3 ${navRoom} pointer-events-none`}>
            {selectActions(true)}
          </div>
        )}
        {!(phoneList && picking) && (
          <div className={`chat-nav-wrap md:hidden absolute z-20 left-0 right-0 bottom-0 px-3 ${navRoom} flex flex-col-reverse items-end gap-3.5 pointer-events-none`}>
            <div className="chat-nav solid-pop pointer-events-auto w-full flex items-center px-1.5 h-16 rounded-full bg-white" data-testid="chat-nav">
              {([
                ['chats', 'Chats', MessageSquare, unreadChats],
                ['groups', 'Groups', Users, 0],
                ...(canCall ? [['calls', 'Calls', Phone, missedCalls]] : []),
                ...(canCommunities ? [['communities', 'Community', Shield, 0]] : [])
              ] as [typeof listTab, string, React.ComponentType<{ className?: string }>, number][]).map(([k, label, Icon, n]) => {
                const on = listTab === k;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setListTab(k)}
                    aria-label={n ? `${label}, ${n} ${k === 'calls' ? 'missed' : 'unread'}` : label}
                    aria-pressed={on}
                    className={`chat-nav-item ${on ? 'chat-nav-on' : 'text-slate-600'}`}
                  >
                    <span className="chat-nav-icon">
                      <Icon className="w-5 h-5" />
                      {n > 0 && <span className="absolute -top-1 right-0 min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-white text-[10px] font-semibold leading-4 text-center">{n > 99 ? '99+' : n}</span>}
                    </span>
                    {label}
                  </button>
                );
              })}
              {onOpenProfile && (
                <button type="button" onClick={onOpenProfile} aria-label="My profile" className="chat-nav-item text-slate-600">
                  <span className="chat-nav-icon">
                    <UserAvatar userId={user.id} name={user.name} token={token} className="w-6 h-6 text-[9px]" />
                  </span>
                  You
                </button>
              )}
            </div>
            <div ref={newMenuRef} className="pointer-events-auto relative shrink-0">
              {newMenuOpen && (
                <>
                  {/* .liquid-glass sets position: relative, so a wrapper places it. */}
                  <div className="absolute right-0 bottom-full mb-3 w-48">
                  <div className="liquid-glass liquid-glass-in rounded-3xl p-1.5">
                    {([
                      ['direct', 'New Chat', MessageSquare],
                      ['group', 'New Group', Users],
                      ['community', 'New Community', Shield]
                    ] as ['direct' | 'group' | 'community', string, React.ComponentType<{ className?: string }>][]).map(([k, label, Icon]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setNewMenuOpen(false);
                          setShowNewChatModal(k);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-2xl text-sm font-medium text-slate-800 active:bg-white/70"
                      >
                        <Icon className="w-4 h-4 text-violet-600" /> {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setNewMenuOpen(false);
                        setJoinCode('');
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-2xl text-sm font-medium text-slate-800 active:bg-white/70"
                    >
                      <LinkIcon className="w-4 h-4 text-violet-600" /> Join with a link
                    </button>
                  </div>
                  </div>
                </>
              )}
              <button
                type="button"
                onClick={() => (listTab === 'calls' ? setNewCallOpen(true) : setNewMenuOpen((v) => !v))}
                aria-label={listTab === 'calls' ? 'New call' : 'New chat'}
                aria-expanded={newMenuOpen}
                className="liquid-glass-button w-14 h-14 rounded-full flex items-center justify-center"
              >
                {newMenuOpen ? <X className="w-6 h-6" /> : listTab === 'calls' ? <PhonePlus className="w-6 h-6" /> : <MessageSquarePlus className="w-6 h-6" />}
              </button>
            </div>
          </div>
        )}
      </div>

      {siteOpen && (
        <div data-chat-pane className={`relative flex-1 min-w-0 flex flex-col bg-[#F7F8FA] ${mailOpen ? 'md:!hidden' : ''}`} data-testid="site-photos">
          <React.Suspense fallback={<div className="flex-1 p-6 text-sm text-slate-400">Loading…</div>}>
            <SitePhotos token={token} user={user} me={siteMe} onBack={() => setSiteOn(false)} target={siteTarget} onTargetDone={siteTargetDone} />
          </React.Suspense>
        </div>
      )}
      {/* Main chat window */}
      <div data-chat-pane {...drop.bind} className={`relative flex-1 min-w-0 flex-col bg-[#F7F8FA] ${activeRoomId ? 'flex' : 'hidden md:flex'} ${mailOpen ? 'md:!hidden' : ''} ${calendarOpen || siteOpen ? '!hidden' : ''}`}>
        {!activeRoom && drop.over && <DropHere note="Then choose who gets them" />}
        {!activeRoom ? (
          <ChatWelcome
            name={user.name}
            unreadChats={unreadChats}
            unreadMessages={unreadMessages}
            accept={attachAccept}
            onShowUnread={() => {
              setListTab('chats');
              setShowArchived(false);
              setRoomSearch('');
              setChip('unread');
            }}
            onNewChat={() => setShowNewChatModal('direct')}
            onNewGroup={() => setShowNewChatModal('group')}
            onFiles={setFilesToSend}
            // The popup has no bar on the left to come back from Calls with.
            onNewCall={canCall ? () => { setListTab('calls'); setNewCallOpen(true); } : undefined}
          />
        ) : (
          <>
            {/* In the docked popup (variant 'modal') its own close button sits
                over the top-right corner, so the header keeps clear of it. */}
            <div className={`p-3 bg-white/85 border-b border-violet-100/70 flex items-center gap-3 max-md:gap-1 ${variant === 'modal' ? 'pr-12' : ''}`}>
              <button type="button" onClick={() => setActiveRoomId(null)} className="p-1.5 -ml-1 text-slate-500 hover:bg-slate-100 rounded-lg md:hidden">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                data-testid="chat-header-info"
                onClick={() => {
                  if (activeRoom.is_self) return;
                  setShowInfoPanel((v) => !v);
                  setProfileTick((t) => t + 1);
                  if (activeRoom.type !== 'direct') fetchMembers(activeRoom.id);
                }}
                className="flex items-center gap-3 flex-1 min-w-0 text-left"
              >
                {activeRoom.type !== 'direct' && !!Number(activeRoom.has_avatar) ? (
                  <GroupAvatar token={token} room={activeRoom} color={avatarColor(roomDisplayName(activeRoom, user.id))} className="w-10 h-10" />
                ) : (
                <UserAvatar
                  userId={activeRoom.type === 'direct' ? activeRoom.other_participant?.id : null}
                  name={roomDisplayName(activeRoom, user.id)}
                  token={token}
                  className="w-10 h-10 text-sm"
                  fallback={activeRoom.is_self ? <Bookmark className="w-5 h-5" /> : activeRoom.type === 'community' ? <Shield className="w-5 h-5" /> : activeRoom.type === 'group' ? <Users className="w-5 h-5" /> : undefined}
                />
                )}
                <div className="min-w-0">
                  <h3 className="font-medium text-base leading-[21px] text-slate-900 truncate">{roomDisplayName(activeRoom, user.id)}</h3>
                  <HeadStatus
                    roomId={activeRoom.id}
                    isSelf={!!activeRoom.is_self}
                    isDirect={activeRoom.type === 'direct'}
                    otherId={activeRoom.other_participant?.id}
                    lastSeenText={lastSeenText}
                    memberNames={memberNames}
                    away={away}
                  />
                </div>
              </button>
              <button
                type="button"
                onClick={() => (msgSearchOpen ? setMsgSearchOpen(false) : openChatSearch())}
                // A phone: the room goes to the name; Search is in the ⋮ menu (WhatsApp's way).
                className="p-2 rounded-full text-slate-500 hover:bg-slate-100 shrink-0 max-md:hidden"
                aria-label="Search in this chat"
                title="Search in this chat"
              >
                <Search className="w-5 h-5" />
              </button>
              {/* Audio / video call (CallLayer.tsx) — one-to-one chats, for
                  accounts with Calls access. */}
              {/* Group call (GroupCallLayer.tsx) — groups / communities, same Calls access. */}
              {activeRoom.type !== 'direct' && canCall && !cannotSend && (
                <div className="flex items-center gap-1 max-md:gap-0 shrink-0">
                  {(['audio', 'video'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => groupCallAction(activeRoom, k)}
                      className="p-2 rounded-full text-violet-600 hover:bg-violet-50"
                      aria-label={k === 'audio' ? 'Group audio call' : 'Group video call'}
                      title={k === 'audio' ? 'Group audio call' : 'Group video call'}
                    >
                      {k === 'audio' ? <Phone className="w-5 h-5" /> : <Video className="w-5 h-5" />}
                    </button>
                  ))}
                </div>
              )}
              {activeRoom.type === 'direct' && activeRoom.other_participant && canCall && (
                <div className="flex items-center gap-1 max-md:gap-0 shrink-0">
                  {(['audio', 'video'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent('credence:start-call', {
                            detail: {
                              roomId: activeRoom.id,
                              peer: { id: activeRoom.other_participant!.id, name: roomDisplayName(activeRoom, user.id) },
                              kind: k,
                            },
                          })
                        )
                      }
                      className="p-2 rounded-full text-violet-600 hover:bg-violet-50"
                      aria-label={k === 'audio' ? 'Audio call' : 'Video call'}
                      title={k === 'audio' ? 'Audio call' : 'Video call'}
                    >
                      {k === 'audio' ? <Phone className="w-5 h-5" /> : <Video className="w-5 h-5" />}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={(e) => setHeadMenu(headMenu ? null : e.currentTarget.getBoundingClientRect())}
                className={`p-2 rounded-full text-slate-500 hover:bg-slate-100 shrink-0 ${headMenu ? 'bg-slate-100' : ''}`}
                aria-label="Menu"
                aria-haspopup="menu"
                aria-expanded={!!headMenu}
                title="Menu"
                data-testid="chat-head-menu"
              >
                <MoreVertical className="w-5 h-5" />
              </button>
            </div>

            {!!groupCall?.count && activeRoom.type !== 'direct' && canCall && (
              <div className="px-3 py-2 bg-emerald-50 border-b border-emerald-100 flex items-center gap-2 text-sm">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                <span className="flex-1 min-w-0 truncate text-emerald-800">
                  Group {groupCall.kind === 'video' ? 'video' : 'audio'} call on · {groupCall.count} joined
                </span>
                <button
                  type="button"
                  onClick={() =>
                    window.dispatchEvent(
                      new CustomEvent('credence:join-group-call', { detail: { callId: groupCall.callId, roomId: activeRoom.id, title: roomDisplayName(activeRoom, user.id), kind: groupCall.kind } })
                    )
                  }
                  className="shrink-0 rounded-full bg-emerald-600 text-white text-xs font-semibold px-3 py-1.5"
                >
                  Join
                </button>
              </div>
            )}
            {selectIds !== null && (
              <div data-testid="chat-select-bar" className="flex items-center gap-1 px-3 py-2 bg-white/90 border-b border-slate-200">
                <button type="button" onClick={() => setSelectIds(null)} className="p-2 rounded-full text-slate-500 hover:bg-slate-100" aria-label="Stop selecting" title="Stop selecting">
                  <X className="w-4 h-4" />
                </button>
                <span data-testid="chat-select-count" className="text-sm font-semibold text-slate-700 flex-1">{selectIds.length} selected</span>
                {(() => {
                  const chosen = messages.filter((m) => selectIds.includes(m.id) && !m.unsent_at);
                  const none = !chosen.length || selectBusy;
                  const btn = 'p-2 rounded-full text-slate-600 hover:bg-slate-100 disabled:opacity-35';
                  return (
                    <>
                      <button type="button" disabled={none || !chosen.some((m) => m.content)} className={btn} aria-label="Copy" title="Copy" data-testid="chat-select-copy"
                        onClick={() => {
                          const text = chosen.filter((m) => m.content).map((m) => `[${formatDate(m.created_at)} ${timeOnly(m.created_at)}] ${m.sender_id === user.id ? 'You' : m.sender_name}: ${m.content}`).join('\n');
                          void navigator.clipboard?.writeText(text).catch(() => {});
                          setToast('Copied.');
                          setTimeout(() => setToast(''), 2000);
                          setSelectIds(null);
                        }}>
                        <Copy className="w-4 h-4" />
                      </button>
                      <button type="button" disabled={none} className={btn} aria-label="Star" title="Star" data-testid="chat-select-star"
                        onClick={async () => {
                          setSelectBusy(true);
                          let done = 0;
                          for (const m of chosen) {
                            try {
                              const r = await fetch(apiUrl(`/api/chat/messages/${m.id}/star`), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ starred: true }) });
                              if (r.ok) {
                                patchMessage(m.id, { starred: true });
                                done++;
                              }
                            } catch {}
                          }
                          setSelectBusy(false);
                          setToast(done ? `Starred ${done} message${done === 1 ? '' : 's'}.` : 'Could not star them.');
                          setTimeout(() => setToast(''), 2500);
                          setSelectIds(null);
                        }}>
                        <Star className="w-4 h-4" />
                      </button>
                      <button type="button" disabled={none || !chosen.some(savable)} className={btn} aria-label="Save" title="Save" data-testid="chat-select-save"
                        onClick={() => {
                          void saveFiles(chosen.filter(savable));
                          setSelectIds(null);
                        }}>
                        <Download className="w-4 h-4" />
                      </button>
                      <button type="button" disabled={none} className={btn} aria-label="Forward" title="Forward" data-testid="chat-select-forward"
                        onClick={() => setForwardMany(chosen)}>
                        <ForwardIcon className="w-4 h-4" />
                      </button>
                      <button type="button" disabled={none} className={`${btn} !text-rose-600`} aria-label="Delete for me" title="Delete for me" data-testid="chat-select-delete"
                        onClick={async () => {
                          if (!(await confirmDialog(`Delete ${chosen.length} message${chosen.length === 1 ? '' : 's'} for you? Others still see them.`, { tone: 'danger' }))) return;
                          setSelectBusy(true);
                          try {
                            const r = await fetch(apiUrl('/api/chat/messages/hide'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ messageIds: chosen.map((m) => m.id) }) });
                            if (r.ok) {
                              const gone = new Set(chosen.map((m) => m.id));
                              setMessages((prev) => prev.filter((m) => !gone.has(m.id)));
                              setSelectIds(null);
                            } else {
                              setToast('Could not delete them.');
                              setTimeout(() => setToast(''), 2500);
                            }
                          } catch {
                            setToast('Could not delete them.');
                            setTimeout(() => setToast(''), 2500);
                          }
                          setSelectBusy(false);
                        }}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  );
                })()}
              </div>
            )}

            <PinnedBar
              pins={pins}
              index={pinIndex}
              meId={user.id}
              onTap={() => {
                const p = pins[pinIndex % pins.length];
                if (p) void jumpToMessage(p.message.id);
                setPinIndex((i) => (i + 1) % Math.max(1, pins.length));
              }}
            />
            {/* The account's wallpaper for this chat (Contact / Group info ->
                Chat wallpaper); when none is picked, the theme's own
                (useDefaultWallpaper): Hexagram, or Stone & Olive's doodle.
                It goes on behind the message box, which floats on it. */}
            <div className="chat-thread relative flex-1 min-h-0 flex flex-col" data-wallpaper={activeRoom.wallpaper || usualWallpaper} style={{ background: wallpaperCss(activeRoom.wallpaper || usualWallpaper) }}>
            {drop.over && <DropHere note={`To ${roomDisplayName(activeRoom, user.id)} · nothing is sent until you press send`} />}
            {/* isolate: a message's reactions have a z-index of their own; in the glass themes they showed on top of the attach menu and the emoji box. */}
            <div className="relative isolate flex-1 min-h-0 flex flex-col">
            <div
              ref={messagesContainerRef}
              onScroll={(e) => {
                const t = e.currentTarget;
                const left = t.scrollHeight - t.scrollTop - t.clientHeight;
                const far = left > 400;
                atEndRef.current = left < 120;
                if (atEndRef.current) seenEnd();
                // Moved on while the older ones are being drawn: that is the place to keep.
                if (keepPlace.current) holdPlace();
                if (t.scrollTop < 800) void loadOlder();
                setScrolledUp((v) => (v === far ? v : far));
                showFloatDay(t);
              }}
              data-testid="chat-messages"
              // Computer: a double-click on the empty space beside a message answers it, like WhatsApp Web (29 Dec
              // 2026). On the message itself a double-click still marks a word. The phone pulls the message instead.
              onMouseDown={(e) => {
                if (e.detail > 1 && rowBeside(e)) e.preventDefault(); // or the browser marks the nearest text
              }}
              onDoubleClick={(e) => {
                const row = rowBeside(e);
                const msg = row && messages.find((m) => m.id === Number(row.dataset.msgId));
                if (!row || !msg || msg.message_type === 'system' || msg.unsent_at || msg._pending) return;
                setEditing(null);
                setReplyTo(msg);
                messageInputRef.current?.focus();
                row.classList.remove('chat-flash-row');
                void row.offsetWidth; // so it plays again on the same message
                row.classList.add('chat-flash-row');
                setTimeout(() => row.classList.remove('chat-flash-row'), 700);
              }}
              className={`chat-scroll chat-msgs flex-1 min-h-0 overflow-y-auto pt-4 pb-3 space-y-2 ${loadingMessages ? '' : 'chat-msgs-low'} ${activeRoom.type !== 'direct' ? 'chat-msgs-group' : ''}`}
              onClick={(e) => {
                // A phone (Messenger's way): a tap in the conversation that is
                // not on a button, link or field puts the keyboard away. A
                // scroll is not a click, so scrolling keeps it up.
                const box = messageInputRef.current;
                if (!emojiDock.shown && (!box || document.activeElement !== box)) return;
                if (!(Capacitor.isNativePlatform() || window.matchMedia?.('(pointer: coarse)').matches)) return;
                if ((e.target as HTMLElement).closest('button, a, input, textarea, select, video, audio, [role="button"], [contenteditable="true"]')) return;
                if (emojiDock.shown) return emojiDock.close();
                box?.blur();
              }}
            >
              {loadingMessages && <div className="text-center text-xs text-slate-400 py-4">Loading...</div>}
              {messageList}
            </div>
              {/* While scrolling: the day of the messages at the top, so a long chat says where you are. */}
              <div
                ref={(el) => {
                  floatDayEl.current = el;
                  // Hidden until scrolling shows it; React never sets its display, so a re-render does not undo that.
                  if (el && !el.dataset.ready) {
                    el.dataset.ready = '1';
                    el.style.display = 'none';
                  }
                }}
                className="pointer-events-none absolute top-2 left-0 right-0 z-10 justify-center"
                data-testid="chat-float-day"
                aria-hidden="true"
              >
                <span className="text-xs font-medium text-slate-600 bg-white/95 border border-white rounded-lg px-3 py-1 shadow-md" />
              </div>
              {olderLoading && (
                <div className="pointer-events-none absolute top-11 left-0 right-0 z-10 flex justify-center" role="status">
                  <span className="text-xs text-slate-600 bg-white/95 border border-white rounded-lg px-3 py-1 shadow-md">Loading older messages…</span>
                </div>
              )}
              {(scrolledUp || newBelow > 0) && (
                <button
                  type="button"
                  data-testid="chat-scroll-bottom"
                  onClick={() => scrollMessagesToBottom(true)}
                  className="liquid-glass-chip absolute right-4 bottom-3 z-10 w-10 h-10 rounded-full flex items-center justify-center text-slate-700 shadow-lg"
                  aria-label={newBelow ? `${newBelow} new ${newBelow === 1 ? 'message' : 'messages'}. Scroll to the newest message` : 'Scroll to the newest message'}
                >
                  <ChevronDown className="w-5 h-5" />
                  {newBelow > 0 && (
                    <span data-testid="chat-new-below" className="absolute -top-1.5 -right-1 min-w-5 h-5 px-1.5 rounded-full bg-emerald-600 text-white text-xs font-semibold flex items-center justify-center">
                      {newBelow > 99 ? '99+' : newBelow}
                    </span>
                  )}
                </button>
              )}
            </div>

            {/* The message box: a card on the wallpaper, like WhatsApp's (23 Dec 2026). What is being answered / edited sits in it, above the text. */}
            <div className="shrink-0 px-2 pb-2 md:px-3 md:pb-3">
            <div className="bg-white border border-slate-200/70 rounded-[26px] shadow-sm" data-testid="chat-composer">
            {activeRoomId && <UploadLine roomId={activeRoomId} />}
            {editing && (
              <div className="mx-1.5 mt-1.5 rounded-[20px] px-4 py-2 bg-amber-50 flex items-center justify-between gap-2">
                <div className="text-xs text-slate-600 min-w-0">
                  <span className="font-semibold text-amber-800">Editing message</span>
                  <span className="block truncate">{editing.content}</span>
                  {editError && <span className="block text-rose-700">{editError}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(null);
                    setEditError('');
                    setMessageInput(editStashRef.current);
                  }}
                  className="p-1 text-slate-400 hover:text-slate-700"
                  aria-label="Cancel editing"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            {attachDrafts && attachDrafts.length > 0 && !attachOpen && !cannotSend && (
              <div data-testid="chat-attach-draft-bar" className="mx-1.5 mt-1.5 rounded-[20px] px-4 py-2 bg-emerald-50 flex items-center gap-2 min-w-0">
                <Paperclip className="w-4 h-4 text-emerald-700 shrink-0" />
                <button type="button" onClick={() => setAttachOpen(true)} className="text-xs text-emerald-900 text-left min-w-0 flex-1 truncate">
                  <span className="font-semibold">
                    {attachDrafts.length} {attachDrafts.length === 1 ? 'file' : 'files'} waiting to send
                  </span>{' '}
                  · {attachDrafts.map((d) => (d.caption.trim() ? `${d.file.name} — “${d.caption.trim()}”` : d.file.name)).join(', ')}
                </button>
                <button type="button" data-testid="chat-attach-draft-open" onClick={() => setAttachOpen(true)} className="liquid-glass-button rounded-full px-3 py-1 text-xs font-semibold shrink-0">
                  Open
                </button>
                <button
                  type="button"
                  data-testid="chat-attach-draft-discard"
                  onClick={async () => {
                    if (await confirmDialog(`Discard ${attachDrafts.length === 1 ? 'this file' : `these ${attachDrafts.length} files`}? They won't be sent.`, { tone: 'danger', confirmLabel: 'Discard' })) changeDrafts([]);
                  }}
                  className="p-1 text-emerald-700/70 hover:text-emerald-900 shrink-0"
                  aria-label="Discard the files"
                  title="Discard"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            {replyTo && !editing && (
              <div data-testid="chat-reply-bar" className="mx-1.5 mt-1.5 rounded-[20px] overflow-hidden bg-slate-100 flex items-center min-w-0">
                <span className="w-1 self-stretch shrink-0 bg-[rgb(var(--g-accent-rgb,127,0,255))]" />
                <div className="text-xs text-slate-600 min-w-0 flex-1 pl-3 pr-2 py-2">
                  {replyTo.private_from && (
                    <span data-testid="chat-reply-private-from" className="flex items-center gap-1 text-[11px] text-slate-500">
                      <Users className="w-3 h-3" /> Replying privately · from <b className="truncate">{replyTo.private_from.title}</b>
                    </span>
                  )}
                  <div className="truncate">
                    Replying to <span className="font-semibold text-[rgb(var(--g-accent-rgb,127,0,255))]">{replyTo.sender_id === user.id ? 'yourself' : replyTo.sender_name}</span>
                  </div>
                  <QuoteWords quote={quoteOfMessage(replyTo)} lines="line-clamp-2" />
                </div>
                <QuoteThumb token={token} quote={quoteOfMessage(replyTo)} className="self-stretch" />
                <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="p-3 text-slate-400 hover:text-slate-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {cannotSend && (
              <div className="p-3.5 text-center text-xs text-slate-500">
                Only <span className="font-semibold">group admins</span> can send messages.
              </div>
            )}
            <div className={`relative p-1.5 items-end md:gap-0.5 ${cannotSend ? 'hidden' : 'flex'}`}>
              {mentionOpen && (
                <div ref={mentionListRef} className="chat-mention-list chat-scroll absolute bottom-full left-0 md:left-[92px] mb-2 bg-white solid-pop z-10" data-testid="mention-list">
                  {allOption && (
                    <button
                      type="button"
                      data-testid="mention-all-option"
                      onClick={() => insertMention('all')}
                      data-at={mentionAt === 0 ? '1' : undefined}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-100 text-left text-[15px] md:text-sm ${mentionAt === 0 ? 'md:bg-slate-100' : ''}`}
                    >
                      <span className="w-8 h-8 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0"><Users className="w-4 h-4" /></span>
                      <span><b>@all</b> <span className="text-slate-500">— notify everyone ({members.length - 1})</span></span>
                    </button>
                  )}
                  {mentionCandidates.map((m, i) => (
                    <button
                      key={m.user_id}
                      type="button"
                      data-testid="mention-option"
                      onClick={() => insertMention(m.name, m.user_id)}
                      data-at={mentionAt === i + (allOption ? 1 : 0) ? '1' : undefined}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-100 text-left text-[15px] md:text-sm ${mentionAt === i + (allOption ? 1 : 0) ? 'md:bg-slate-100' : ''}`}
                    >
                      <UserAvatar userId={m.user_id} name={m.name} token={token} className="w-8 h-8 text-xs shrink-0" />
                      <span className="min-w-0">
                        <span className="block truncate">{m.name}</span>
                        {/* Just the name, so more people fit; who is who only when two share one. */}
                        {mentionCandidates.some((o) => o !== m && o.name.trim().toLowerCase() === m.name.trim().toLowerCase()) && memberSub(m) && <span className="block truncate text-xs text-slate-500">{memberSub(m)}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {isRecording ? (
                <>
                  <button
                    type="button"
                    onClick={() => stopRecording(false)}
                    className="p-2.5 text-rose-500 hover:bg-rose-50 rounded-full shrink-0"
                    title="Discard recording"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                  <div className={`flex-1 min-w-0 flex items-center gap-2 py-2.5 px-4 rounded-full text-sm ${holdUi === 'cancel' ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-600'}`} data-testid="chat-recording">
                    <span className="w-2.5 h-2.5 bg-rose-500 rounded-full animate-pulse shrink-0" />
                    <span className="tabular-nums shrink-0">{formatRecordingTime(recordingSeconds)}</span>
                    {recLevels.length > 0 && (
                      <span className="flex items-center gap-[2px] h-5 flex-1 min-w-0 overflow-hidden justify-end" data-testid="chat-rec-level" aria-hidden="true">
                        {recLevels.map((l, i) => (
                          <span key={i} className="w-[3px] rounded-full bg-rose-400 shrink-0" style={{ height: `${Math.max(12, Math.round(l * 100))}%` }} />
                        ))}
                      </span>
                    )}
                    {holdUi && (
                      <span className="text-[11px] shrink-0 whitespace-nowrap" data-testid="chat-hold-hint">
                        {holdUi === 'cancel' ? 'Release to cancel' : holdUi === 'lock' ? 'Release to lock' : '‹ slide to cancel · ↑ lock'}
                      </span>
                    )}
                    {!holdUi && recLevels.length === 0 && <span className="text-xs">Recording…</span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => stopRecording(true)}
                    className="w-10 h-10 flex items-center justify-center bg-violet-600 text-white rounded-full hover:bg-violet-700 shrink-0"
                    title="Send voice message"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </>
              ) : (
                <>
                  {canQuick && <SlashReplyList s={slash} onManage={() => { slash.close(); setRichComposer('quick'); }} />}
                  <input
                    ref={fileInputRef}
                    type="file"
                    data-testid="chat-file-input"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      openAttach(e.target.files, pickKindRef.current === 'document');
                      e.target.value = '';
                    }}
                  />
                  {attachMenuOpen && !attachPanel && attachMenu}
                  <button
                    type="button"
                    data-attach-toggle
                    aria-label="Attach"
                    aria-expanded={attachMenuOpen}
                    onClick={() => {
                      closeEmojiDock();
                      setAttachMenuOpen((v) => !v);
                    }}
                    // A phone, as in WhatsApp: emoji, the text, 📎, camera, then the microphone / Send.
                    className="max-md:order-2 p-2.5 text-slate-600 hover:bg-slate-100 rounded-full shrink-0"
                  >
                    <Paperclip className="w-5 h-5" />
                  </button>
                  {/* Phone: Chat's own camera (tap = photo, hold = video). This input is only the
                      fallback when it can't open — the phone's photo camera. (Asking for photo OR
                      video here made the Android app open the video recorder only; an iPhone's
                      camera has both.) An iPhone always gets its own camera: a page there can't
                      take a real photo (lib/chatCameraShot.ts). */}
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept={canSendVideo && isAppleMobile() ? 'image/*,video/*' : 'image/*'}
                    capture="environment"
                    className="hidden"
                    data-testid="chat-camera-input"
                    onChange={(e) => {
                      openAttach(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <button type="button" onClick={openCamera} data-testid="chat-camera-button" className="md:hidden order-2 p-2.5 text-slate-600 hover:bg-slate-100 rounded-full shrink-0" aria-label="Camera" title="Camera">
                    <Camera className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    data-emoji-toggle
                    // The message box keeps the cursor.
                    onMouseDown={(e) => emojiInDock && e.preventDefault()}
                    onClick={() => (!emojiInDock ? setEmojiOpen((v) => !v) : emojiDock.on ? emojiDock.toKeyboard() : emojiDock.open())}
                    className={`p-2.5 rounded-full shrink-0 ${emojiOpen ? 'bg-slate-100 text-slate-800' : 'text-slate-600 hover:bg-slate-100'}`}
                    aria-label={emojiDock.on ? 'Keyboard' : 'Emoji'}
                    aria-expanded={emojiOpen || emojiDock.on}
                    title={emojiDock.on ? 'Keyboard' : 'Emoji'}
                  >
                    {emojiDock.on ? <KeyboardIcon className="w-5 h-5" /> : <Smile className="w-5 h-5" />}
                  </button>
                  {emojiOpen && (
                    <div ref={emojiBoxRef} className="absolute bottom-full left-2 mb-2 z-20 w-[23rem] max-w-[calc(100%-1rem)]">
                      <div className="liquid-glass liquid-glass-in rounded-[24px]">
                        <EmojiPicker className="rounded-[23px] bg-white/80 p-3" onPick={insertEmoji} stickers={stickerSend} />
                      </div>
                    </div>
                  )}
                  {messageInput.length > CHAT_TEXT_MAX - 500 && (
                    <span
                      data-testid="chat-length-counter"
                      className={`absolute bottom-full right-3 mb-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-white/90 ${messageInput.trim().length > CHAT_TEXT_MAX ? 'text-rose-600' : 'text-slate-500'}`}
                      role="status"
                    >
                      {messageInput.length.toLocaleString('en-US')} / {CHAT_TEXT_MAX.toLocaleString('en-US')}
                      {messageInput.trim().length > CHAT_TEXT_MAX ? ' — too long, split it' : ''}
                    </span>
                  )}
                  <div className="relative flex-1 min-w-0 flex">
                  <FormatBar box={messageInputRef} text={messageInput} onPick={format} />
                  <textarea
                    ref={messageInputRef}
                    onScroll={(e) => boxNamesRef.current && (boxNamesRef.current.scrollTop = e.currentTarget.scrollTop)}
                    style={boxNames ? { WebkitTextFillColor: 'transparent', scrollbarWidth: 'none' } : undefined}
                    value={messageInput}
                    onBlur={(e) => (caretRef.current = e.currentTarget.selectionStart)}
                    onSelect={(e) => (caretRef.current = e.currentTarget.selectionStart)}
                    onClick={() => emojiDock.on && emojiDock.toKeyboard()}
                    onChange={(e) => {
                      const el = e.target;
                      const caret = el.selectionStart ?? el.value.length;
                      // A phone's return key inside a list: the next number or bullet comes by itself.
                      const line = newLineTyped(messageInput, el.value, caret, (e.nativeEvent as InputEvent).inputType || '');
                      if (!line) return handleTyping(el.value, caret);
                      handleTyping(line.text, line.caret);
                      requestAnimationFrame(() => el.setSelectionRange(line.caret, line.caret));
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (!(Capacitor.isNativePlatform() || window.matchMedia?.('(pointer: coarse)').matches) && (mentionKey(e) || slash.onKey(e))) return;
                      const fk = formatKey(e);
                      if (fk) {
                        e.preventDefault();
                        format(fk);
                        return;
                      }
                      if (e.key !== 'Enter') return;
                      // A computer: Enter sends, Ctrl/Cmd+Enter (or Shift+Enter)
                      // starts a new line. A phone / the app keeps its
                      // keyboard's return key as a new line (Send button sends).
                      const touch = Capacitor.isNativePlatform() || !!window.matchMedia?.('(pointer: coarse)').matches;
                      if (e.ctrlKey || e.metaKey || (e.shiftKey && !touch)) {
                        e.preventDefault();
                        newLineBox(e.currentTarget, handleTyping);
                        return;
                      }
                      if (e.shiftKey || e.altKey || touch) return;
                      e.preventDefault();
                      sendTextMessage();
                    }}
                    placeholder={activeRoom.type !== 'direct' && window.innerWidth >= 768 ? 'Type a message, @ to mention' : 'Type a message'}
                    rows={1}
                    className="chat-box w-full py-2.5 px-2 bg-transparent border-0 resize-none selection:bg-sky-400/40 leading-5 max-h-32 overflow-y-hidden focus:outline-none focus:ring-0 text-[15px] placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis"
                  />
                  {boxNames && <MentionOverlay ref={boxNamesRef}>{boxNames}</MentionOverlay>}
                  </div>
                  <div className="order-3 shrink-0 flex">
                  {messageInput.trim() ? (
                    <button
                      type="button"
                      // Keep the keyboard up after Send (Messenger's way): the
                      // tap does not take focus off the message box, and the
                      // box gets it back at once if the browser moved it anyway.
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerDown={() => (keepTypingRef.current = document.activeElement === messageInputRef.current)}
                      onClick={() => {
                        const keep = keepTypingRef.current;
                        keepTypingRef.current = false;
                        sendTextMessage();
                        if (keep) messageInputRef.current?.focus({ preventScroll: true });
                      }}
                      disabled={sending}
                      className="w-10 h-10 flex items-center justify-center bg-violet-600 text-white rounded-full hover:bg-violet-700 disabled:opacity-40 shrink-0"
                      aria-label={editing ? 'Save edit' : 'Send'}
                    >
                      {editing ? <Check className="w-4 h-4" /> : <Send className="w-4 h-4" />}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onPointerDown={onMicPointerDown}
                      onClick={(e) => {
                        if (e.detail === 0) void startRecording(); // the keyboard (Enter / Space)
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                      className="w-10 h-10 flex items-center justify-center rounded-full shrink-0 touch-none select-none max-md:bg-[rgb(var(--g-accent-rgb,127,0,255))] max-md:text-white md:text-slate-600 md:hover:bg-slate-100"
                      title="Record a voice message"
                      aria-label="Record a voice message"
                      data-testid="chat-mic"
                    >
                      <Mic className="w-5 h-5" />
                    </button>
                  )}
                  </div>
                </>
              )}
            </div>
            </div>
            {attachMenuOpen && attachPanel && !isRecording && !cannotSend && attachMenu}
            </div>
            </div>
          </>
        )}
      </div>

      {/* Contact info (a direct chat) / Group & Community info */}
      {msgSearchOpen && activeRoom && !mailOpen && !calendarOpen && !showInfoPanel && (
        // Search messages (WhatsApp's way): a side panel on a computer, the whole
        // chat area on a phone. 📅 jumps to a date; typing lists matching messages.
        <div data-testid="chat-search-panel" className="w-full md:w-[340px] lg:w-[30%] lg:min-w-[340px] lg:max-w-[480px] shrink-0 border-l border-slate-200 bg-white solid-pop flex flex-col absolute md:relative inset-x-0 top-[var(--native-safe-area-inset-top,env(safe-area-inset-top,0px))] bottom-[var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px))] md:inset-auto z-10">
          <div className="px-4 h-[60px] flex items-center gap-3 border-b border-slate-100">
            <button type="button" onClick={() => setMsgSearchOpen(false)} aria-label="Close search" title="Close" className="p-1.5 -ml-1.5 text-slate-500 hover:bg-slate-100 rounded-full">
              <ArrowLeft className="w-5 h-5 md:hidden" />
              <X className="w-5 h-5 max-md:hidden" />
            </button>
            <h3 className="font-semibold text-slate-900">Search messages</h3>
          </div>
          <div className="px-3 py-3 flex items-center gap-2">
            <div className="relative shrink-0">
              <button
                type="button"
                data-testid="chat-search-date"
                disabled={msgDateBusy}
                onClick={() => {
                  const el = msgDateRef.current;
                  if (!el) return;
                  try {
                    el.showPicker();
                  } catch {
                    el.focus();
                    el.click();
                  }
                }}
                aria-label="Search by date"
                title="Search by date"
                className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                {msgDateBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <CalendarSearch className="w-5 h-5" />}
              </button>
              <input
                ref={msgDateRef}
                type="date"
                data-testid="chat-search-date-input"
                aria-label="Go to date"
                tabIndex={-1}
                max={(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; })()}
                onChange={(e) => {
                  const v = e.target.value;
                  e.target.value = '';
                  void jumpToDate(v);
                }}
                className="absolute inset-0 opacity-0 pointer-events-none"
              />
            </div>
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                autoFocus
                value={msgSearch}
                onChange={(e) => runMsgSearch(e.target.value)}
                placeholder="Search"
                aria-label="Search messages in this chat"
                className="w-full pl-10 pr-9 py-2.5 text-sm bg-slate-100 rounded-xl border border-transparent focus:bg-white focus:border-emerald-500 focus:outline-none"
              />
              {msgSearch && (
                <button type="button" onClick={() => runMsgSearch('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto" data-testid="chat-search-results">
            {msgResults === null ? (
              <p className="px-6 pt-8 text-center text-sm text-slate-500">
                {msgSearch.trim().length === 1
                  ? 'Type at least 2 letters.'
                  : activeRoom.type === 'direct'
                  ? `Search for messages with ${roomDisplayName(activeRoom, user.id)}.`
                  : `Search for messages in ${roomDisplayName(activeRoom, user.id)}.`}
              </p>
            ) : msgResults.length === 0 ? (
              <p className={`px-6 pt-8 text-center text-sm ${msgSearchErr ? 'text-rose-600' : 'text-slate-500'}`}>{msgSearchErr || 'No messages found.'}</p>
            ) : (
              msgResults.map((m) => {
                const q = msgSearch.trim();
                const text = hitText(m, q);
                const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
                // Show the words around the match, with the match itself in green.
                const start = i > 40 ? i - 30 : 0;
                const shown = i >= 0 ? (
                  <>
                    {start > 0 ? '…' : ''}
                    {text.slice(start, i)}
                    <span className="text-emerald-600 font-semibold">{text.slice(i, i + q.length)}</span>
                    {text.slice(i + q.length)}
                  </>
                ) : (
                  text
                );
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-testid="chat-search-hit"
                    onClick={() => {
                      if (window.innerWidth < 768) setMsgSearchOpen(false);
                      void jumpToMessage(m.id);
                    }}
                    className="w-full text-left px-5 py-3 hover:bg-slate-50 border-b border-slate-100"
                  >
                    <div className="text-xs text-slate-500">{formatDate(m.created_at)}</div>
                    <div className="mt-0.5 text-sm text-slate-700 line-clamp-2 break-words">
                      {activeRoom.type !== 'direct' || m.sender_id === user.id ? <span className="text-slate-500">{m.sender_id === user.id ? 'You' : m.sender_name}: </span> : null}
                      <HitIcon m={m} />
                      {shown}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
      {infoShown && infoMsg && activeRoom && !mailOpen && !calendarOpen && !showInfoPanel && !msgSearchOpen && (
        <MessageInfoPanel
          key={infoMsg.id}
          token={token}
          messageId={infoMsg.id}
          direct={activeRoom.type === 'direct'}
          background={wallpaperCss(activeRoom.wallpaper || usualWallpaper)}
          refreshKey={receipts.map((r) => `${Number(r.read >= infoMsg.id)}${Number(r.delivered >= infoMsg.id)}`).join('')}
          onClose={() => setInfoMsg(null)}
        >
          <div
            className={`chat-bubble-me max-w-full min-w-0 rounded-[18px] border border-[rgba(var(--g-accent-rgb,127,0,255),0.14)] text-[14.2px] leading-5 text-slate-900 ${infoMsg.message_type === 'image' ? 'p-1.5' : 'px-3 py-1.5'}`}
            style={{ background: 'linear-gradient(rgba(var(--g-accent-rgb,127,0,255),0.14), rgba(var(--g-accent-rgb,127,0,255),0.14)), #ffffff' }}
          >
            {infoMsg.message_type === 'image' && infoMsg.has_attachment ? (
              <div className="w-48 h-48 max-w-full rounded-[13px] overflow-hidden">
                <AttachmentImage tile token={token} messageId={infoMsg.id} onOpen={() => setPhotoViewer({ images: conversationPhotos(), startId: infoMsg.id })} />
              </div>
            ) : infoMsg.message_type !== 'text' ? (
              <p className="break-words">{infoMsg.message_type === 'video' ? '🎥 Video' : infoMsg.message_type === 'audio' ? '🎤 Voice message' : infoMsg.message_type === 'file' ? `📎 ${infoMsg.attachment_filename || 'File'}` : ({ poll: '📊 Poll', location: '📍 Location', contact: '👤 Contact', sticker: 'Sticker' } as Record<string, string>)[infoMsg.message_type] || 'Message'}</p>
            ) : null}
            {infoMsg.content && ['text', 'image', 'video', 'file', 'audio'].includes(infoMsg.message_type) && (
              <p className={`whitespace-pre-wrap break-words ${infoMsg.message_type === 'image' ? 'px-1.5 pt-1' : ''}`}>{renderMessageContent(infoMsg.content, members, messageMentionsAll(infoMsg), mentionLink(infoMsg), isFormatted(infoMsg.payload))}</p>
            )}
            <div className="flex items-center justify-end gap-1 text-[11px] text-slate-500">
              {timeOnly(infoMsg.created_at)}
              {minRead > 0 && infoMsg.id <= minRead ? <CheckCheck size={14} className="text-sky-500" /> : minDelivered > 0 && infoMsg.id <= minDelivered ? <CheckCheck size={14} /> : <Check size={14} />}
            </div>
          </div>
        </MessageInfoPanel>
      )}
      {showInfoPanel && activeRoom && !mailOpen && !calendarOpen && (
        // Phone: covers the conversation, but inside .chat-shell's safe-area
        // padding — `inset-0` would put its header under the status bar.
        // solid-pop: in Liquid glass a white box inside another is 55%
        // see-through, so the messages showed through the info (index.css).
        <div className="w-full md:w-[340px] lg:w-[30%] lg:min-w-[340px] lg:max-w-[540px] shrink-0 border-l border-slate-200 bg-white solid-pop flex flex-col absolute md:relative inset-x-0 top-[var(--native-safe-area-inset-top,env(safe-area-inset-top,0px))] bottom-[var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px))] md:inset-auto z-10">
          <div className="p-4 border-b border-slate-200 flex items-center gap-2">
            {/* Phone: ← back to the chat; computer: × closes the side panel (WhatsApp's way). */}
            <button type="button" onClick={() => setShowInfoPanel(false)} aria-label="Close info" title="Close" className="p-1.5 -ml-1.5 text-slate-500 hover:bg-slate-100 rounded-lg">
              <ArrowLeft className="w-5 h-5 md:hidden" />
              <X className="w-5 h-5 max-md:hidden" />
            </button>
            <h3 className="font-bold text-slate-900">{activeRoom.type === 'direct' ? 'Contact info' : activeRoom.type === 'community' ? 'Community info' : 'Group info'}</h3>
          </div>
          <div className="flex-1 overflow-y-auto chat-info-sections">
            {activeRoom.type !== 'direct' ? (
              <div>
              <GroupHeader
                token={token}
                room={activeRoom}
                color={avatarColor(roomDisplayName(activeRoom, user.id))}
                memberCount={members.length}
                canEditInfo={canEditGroupInfo}
                description={profile?.room.description || activeRoom.description || ''}
                createdBy={profile?.room.created_by_name}
                createdAt={profile?.room.created_at}
                confirm={(m) => confirmDialog(m, { tone: 'danger' })}
                onMembers={() => document.getElementById('chat-info-members')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                actions={
                  <>
              {/* Like WhatsApp: Voice · Video · Add · Search right under the name. Calls only with Calls access where
                  this account may send; Add only for the group's admins (same rules as before). */}
              <div className="pt-4 flex justify-center gap-2 flex-wrap" data-testid="group-info-actions">
                {canCall && !cannotSend &&
                  (['audio', 'video'] as const).map((k) => (
                    <button key={k} type="button" onClick={() => groupCallAction(activeRoom, k)} className={infoActionBtn}>
                      {k === 'audio' ? <Phone className="w-5 h-5" /> : <Video className="w-5 h-5" />} {k === 'audio' ? 'Voice' : 'Video'}
                    </button>
                  ))}
                {isRoomAdmin && (
                  <button type="button" onClick={() => setShowAddMembers(true)} className={infoActionBtn}>
                    <UserPlus className="w-5 h-5" /> Add
                  </button>
                )}
                <button type="button" onClick={() => openChatSearch()} className={infoActionBtn} data-testid="info-search">
                  <Search className="w-5 h-5" /> Search
                </button>
              </div>
                  </>
                }
                onChanged={() => {
                  fetchRooms();
                  setProfileTick((t) => t + 1);
                }}
              />
              </div>
            ) : (
            <div className="p-5 text-center">
              {activeRoom.type === 'direct' ? (
                <div className="flex justify-center mb-3">
                  <PersonPhoto key={activeRoom.id} userId={activeRoom.other_participant?.id} name={roomDisplayName(activeRoom, user.id)} token={token} className="w-24 h-24 text-2xl" />
                </div>
              ) : (
                <div
                  className="w-20 h-20 rounded-full flex items-center justify-center text-white font-bold text-lg mx-auto mb-3"
                  style={{ background: avatarColor(roomDisplayName(activeRoom, user.id)) }}
                >
                  {activeRoom.type === 'community' ? <Shield className="w-8 h-8" /> : <Users className="w-8 h-8" />}
                </div>
              )}
              <div className="font-semibold text-lg text-slate-900">{roomDisplayName(activeRoom, user.id)}</div>
              {activeRoom.type === 'direct' ? (
                <div className="text-xs text-slate-500">
                  <OnlineText userId={activeRoom.other_participant?.id} offline={profile?.person?.username ? `@${profile.person.username}` : 'Offline'} />
                </div>
              ) : (
                <div className="text-xs text-slate-400">{activeRoom.type === 'community' ? 'Community' : 'Group'} · {members.length} members</div>
              )}
              <div className="mt-3 flex justify-center gap-3">
                {activeRoom.type === 'direct' && activeRoom.other_participant && canCall &&
                  (['audio', 'video'] as const).map((k) => (
                    <button key={k} type="button" onClick={() => startCall(activeRoom, k)} className={infoActionBtn}>
                      {k === 'audio' ? <Phone className="w-5 h-5" /> : <Video className="w-5 h-5" />} {k === 'audio' ? 'Audio' : 'Video'}
                    </button>
                  ))}
                <button type="button" onClick={() => openChatSearch()} className={infoActionBtn} data-testid="info-search">
                  <Search className="w-5 h-5" /> Search
                </button>
              </div>
            </div>
            )}
            {activeRoom.type === 'direct' && (profile?.person ? <PersonDetails person={profile.person} /> : <div className="px-4 py-3 text-xs text-slate-400">Loading…</div>)}
            {profile && <SharedMedia media={profile.media} links={profile.links} renderImage={(id) => (
                  <AttachmentImage
                    token={token}
                    messageId={id}
                    onOpen={() =>
                      setPhotoViewer({
                        images: profile.media
                          .filter((m) => m.message_type === 'image')
                          .map(photoItem),
                        startId: id
                      })
                    }
                  />
                )} onOpenFile={(id) => openChatAttachment(id)} />}
            {/* Mute, starred messages, and (admins) the group settings. */}
            <div className="divide-y divide-slate-100">
              <MuteRow token={token} room={activeRoom} onChanged={fetchRooms} />
              <MentionsOnlyRow token={token} room={activeRoom} allowed={user.role === 'superadmin' || !!user.can_use_chat_notify_options} onChanged={fetchRooms} />
              <ChatSoundRow room={activeRoom} title={activeRoom.type === 'direct' ? String(activeRoom.other_participant?.name || activeRoom.title || '') : String(activeRoom.title || '')} allowed={user.role === 'superadmin' || !!user.can_use_chat_notify_options} />
              <ChatBubbleRow token={token} allowed={user.role === 'superadmin' || !!user.can_use_chat_bubbles} />
              <div data-info-row="disappear">
              <DisappearRow
                token={token}
                roomId={activeRoom.id}
                value={Number(profile?.room.disappear_seconds ?? activeRoom.disappear_seconds ?? 0)}
                canEdit={activeRoom.type === 'direct' || canEditGroupInfo}
                allowOn={user.role === 'superadmin' || !!user.can_use_disappearing}
                onChanged={() => {
                  fetchRooms();
                  setProfileTick((t) => t + 1);
                }}
              />
              </div>
              {activeRoom.type !== 'direct' && (isRoomAdmin || user.role === 'superadmin') && (
                <InviteLinkRow
                  token={token}
                  roomId={activeRoom.id}
                  code={profile?.room.invite_code}
                  controls={{ allowed: user.role === 'superadmin' || !!user.can_use_chat_join_controls, expiresAt: profile?.room.invite_expires_at, approval: profile?.room.join_approval }}
                  onChanged={() => setProfileTick((t) => t + 1)}
                  confirm={(m) => confirmDialog(m, { tone: 'danger' })}
                />
              )}
              {activeRoom.type === 'group' && (
                <LinkedGroupRow
                  token={token}
                  roomId={activeRoom.id}
                  allowed={user.role === 'superadmin' || !!user.can_use_chat_linked_groups}
                  isAdmin={isRoomAdmin || user.role === 'superadmin'}
                  linkType={profile?.room.link_type}
                  linkName={profile?.room.link_name}
                  linkId={profile?.room.link_id}
                  onChanged={() => { setProfileTick((t) => t + 1); fetchRooms(); }}
                  confirm={(m) => confirmDialog(m, { tone: 'danger' })}
                />
              )}
              {activeRoom.type !== 'direct' && (isRoomAdmin || user.role === 'superadmin') && (
                <JoinRequestsRow token={token} roomId={activeRoom.id} count={Number(profile?.room.pending_join_requests || 0)} onChanged={() => setProfileTick((t) => t + 1)} />
              )}
              <button type="button" onClick={() => setStarredFor({ roomId: activeRoom.id })} className="w-full px-4 py-3 flex items-center gap-3 text-sm text-slate-800 hover:bg-slate-50 text-left">
                <Star className="w-4 h-4 text-slate-500" />
                <span className="flex-1">Starred messages</span>
                {!!profile?.starredCount && <span className="text-xs text-slate-400">{profile.starredCount}</span>}
              </button>
              {activeRoom.type !== 'direct' && (isRoomAdmin || user.role === 'superadmin') && profile && (
                <GroupSettings
                  token={token}
                  roomId={activeRoom.id}
                  infoAdminsOnly={!!profile.room.info_admins_only}
                  sendAdminsOnly={!!profile.room.send_admins_only}
                  onChanged={() => {
                    fetchRooms();
                    setProfileTick((t) => t + 1);
                  }}
                />
              )}
            </div>
            {activeRoom.type === 'direct' && profile && (
              <CommonGroups token={token}
                groups={profile.commonGroups}
                onOpen={(id) => {
                  setShowInfoPanel(false);
                  void openRoom(id);
                }}
              />
            )}
            <div data-info-row="wallpaper">
              <WallpaperPicker token={token} roomId={activeRoom.id} current={activeRoom.wallpaper} onChanged={fetchRooms} />
            </div>
            {activeRoom.type !== 'direct' && (
              <div>
                <div className="px-4 py-2 flex items-center justify-between">
                  <span id="chat-info-members" className="text-xs font-semibold uppercase text-slate-400 scroll-mt-4">Members ({members.length})</span>
                  {isRoomAdmin && (
                    <button type="button" onClick={() => setShowAddMembers(true)} className="text-xs font-semibold text-blue-600 flex items-center gap-1">
                      <UserPlus className="w-3.5 h-3.5" /> Add
                    </button>
                  )}
                </div>
                {members.length > 8 && (
                  <div className="px-4 pb-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        data-testid="member-search"
                        value={memberSearch}
                        onChange={(e) => { setMemberSearch(e.target.value); setMemberLimit(MEMBERS_PAGE); }}
                        placeholder="Search name, ID, designation or department..."
                        aria-label="Search members"
                        className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
                {memberSearch.trim() && shownMembers.length === 0 && <div className="px-4 py-3 text-sm text-slate-500" data-testid="member-none">No member matches “{memberSearch.trim()}”.</div>}
                {shownMembers.slice(0, memberLimit).map((m) => (
                  <div
                    key={m.user_id}
                    data-testid="member-row"
                    // Tap a member (not yourself): their card, with Message (Chat: message a group member).
                    onClick={canMessageMember && m.user_id !== user.id ? () => setMemberSheet(m) : undefined}
                    role={canMessageMember && m.user_id !== user.id ? 'button' : undefined}
                    className={`px-4 py-2 flex items-center gap-3 ${canMessageMember && m.user_id !== user.id ? 'cursor-pointer hover:bg-slate-50' : ''}`}
                  >
                    <UserAvatar userId={m.user_id} name={m.name} token={token} className="w-9 h-9 text-xs" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm text-slate-900 truncate">{m.name}{m.user_id === user.id ? ' (You)' : ''}</div>
                      {memberSub(m) && <div className="text-[11px] text-slate-500 truncate">{memberSub(m)}</div>}
                      {m.role === 'admin' && <div className="text-[11px] text-emerald-600 font-medium">Admin</div>}
                    </div>
                    {isRoomAdmin && m.user_id !== user.id && (
                      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          title={m.role === 'admin' ? 'Demote to member' : 'Make admin'}
                          onClick={() => void toggleMemberAdmin(m)}
                          className="p-1 text-slate-400 hover:text-blue-600"
                        >
                          <Shield className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Remove"
                          onClick={() => void removeMember(m)}
                          className="p-1 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {shownMembers.length > memberLimit && (
                  <button type="button" data-testid="member-more" onClick={() => setMemberLimit((n) => n + MEMBERS_PAGE)} className="w-full px-4 py-2.5 text-sm font-medium text-blue-600 hover:bg-blue-50 text-left">
                    Show more ({shownMembers.length - memberLimit} more)
                  </button>
                )}
                {activeRoom.type === 'community' && isRoomAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowLinkGroup(true)}
                    className="w-full mt-2 px-4 py-2.5 flex items-center gap-2 text-sm font-medium text-blue-600 hover:bg-blue-50"
                  >
                    <LinkIcon className="w-4 h-4" /> Link an existing group
                  </button>
                )}
              </div>
            )}
            {/* Clear / Delete / Leave — at the end of the info, like WhatsApp, not a bar stuck under it. */}
            <div className="divide-y divide-slate-100" data-testid="info-danger">
            <button
              type="button"
              onClick={async () => {
                if (!(await confirmDialog('Clear this chat? Its messages are removed for you only (starred ones are kept). Others still see them.', { tone: 'danger' }))) return;
                const res = await fetch(apiUrl(`/api/chat/rooms/${activeRoom.id}/clear`), {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ keepStarred: true })
                });
                if (res.ok) {
                  setMessages((prev) => prev.filter((m) => m.starred));
                  fetchRooms();
                }
              }}
              className="w-full p-4 flex items-center gap-2 text-sm font-medium text-rose-600 hover:bg-rose-50"
            >
              <Eraser className="w-4 h-4" /> Clear chat
            </button>
            {activeRoom.type !== 'direct' && (
              <button
                type="button"
                onClick={async () => {
                  if (!(await confirmDialog('Leave this chat?', { tone: 'danger' }))) return;
                  await fetch(apiUrl(`/api/chat/rooms/${activeRoom.id}/members/${user.id}`), {
                    method: 'DELETE',
                    headers: { Authorization: `Bearer ${token}` }
                  });
                  setShowInfoPanel(false);
                  setActiveRoomId(null);
                  fetchRooms();
                }}
                className="w-full p-4 flex items-center gap-2 text-sm font-medium text-rose-600 hover:bg-rose-50"
              >
                <LogOut className="w-4 h-4" /> Leave {activeRoom.type === 'community' ? 'Community' : 'Group'}
              </button>
            )}
            {activeRoom.type !== 'direct' && (isRoomAdmin || user.role === 'superadmin') && (
              <button
                type="button"
                onClick={async () => {
                  const what = activeRoom.type === 'community' ? 'community' : 'group';
                  if (!(await confirmDialog(`Delete this ${what} for everyone? All its messages, photos and files are removed for every member. This can't be undone.`, { tone: 'danger', confirmLabel: `Delete ${what}` }))) return;
                  const res = await fetch(apiUrl(`/api/chat/rooms/${activeRoom.id}`), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
                  if (!res.ok) {
                    const d = await res.json().catch(() => ({}));
                    await confirmDialog(d.error || 'Could not delete it.', { tone: 'danger', confirmLabel: 'OK', cancelLabel: 'Close' });
                    return;
                  }
                  setShowInfoPanel(false);
                  setActiveRoomId(null);
                  fetchRooms();
                }}
                className="w-full p-4 flex items-center gap-2 text-sm font-medium text-rose-600 hover:bg-rose-50"
              >
                <Trash2 className="w-4 h-4" /> Delete {activeRoom.type === 'community' ? 'Community' : 'Group'} for everyone
              </button>
            )}
              {activeRoom.type === 'direct' && (
                <button
                  type="button"
                  onClick={async () => {
                    const name = roomDisplayName(activeRoom, user.id);
                    if (!(await confirmDialog(`Delete the chat with ${name}? Its messages are removed for you only; ${name} still sees them. A new message brings the chat back.`, { confirmLabel: 'Delete chat', tone: 'danger' }))) return;
                    const res = await fetch(apiUrl(`/api/chat/rooms/${activeRoom.id}/delete-for-me`), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
                    if (res.ok) {
                      setShowInfoPanel(false);
                      setActiveRoomId(null);
                      setMessages([]);
                      fetchRooms();
                    }
                  }}
                  className="w-full p-4 flex items-center gap-2 text-sm font-medium text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="w-4 h-4" /> Delete chat
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {joinCode !== null && (
        <JoinInvitePopup
          token={token}
          initialCode={joinCode}
          onClose={() => {
            setJoinCode(null);
            try {
              const u = new URL(window.location.href);
              if (u.searchParams.has('invite')) {
                u.searchParams.delete('invite');
                window.history.replaceState(null, '', u.toString());
              }
            } catch {
              // nothing to tidy
            }
          }}
          onJoined={async (roomId) => {
            setJoinCode(null);
            await fetchRooms();
            void openRoom(roomId);
          }}
        />
      )}

      {starredFor && (
        <StarredPopup
          token={token}
          roomId={starredFor.roomId}
          meId={user.id}
          roomName={(id) => {
            const r = rooms.find((x) => x.id === id);
            return r ? roomDisplayName(r, user.id) : 'Chat';
          }}
          onClose={() => setStarredFor(null)}
          onOpen={async (m) => {
            setStarredFor(null);
            setShowInfoPanel(false);
            if (activeRoomIdRef.current !== m.room_id) {
              await openRoom(m.room_id);
              setTimeout(() => void jumpToMessageRef.current(m.id), 400);
            } else void jumpToMessage(m.id);
          }}
        />
      )}

      {/* Message menu: react, reply, copy, delete for me / for everyone. */}
      {menuMsg && activeRoom && (
        <MessageMenu
          token={token}
          msg={menuMsg}
          at={menuAt}
          reactOnly={menuReactOnly && !!menuAt}
          meId={user.id}
          isRoomAdmin={activeRoom.type !== 'direct' && isRoomAdmin}
          confirm={(m) => confirmDialog(m, { tone: 'danger' })}
          onTranslate={canTranslate ? () => void translateMessage(menuMsg) : undefined}
          onTranscribe={canTranscribe ? () => void transcribeMessage(menuMsg) : undefined}
          onSave={menuMsg.has_attachment && !menuMsg.unsent_at && menuMsg.message_type !== 'sticker' ? () => void saveFiles([menuMsg]) : undefined}
          onSaveAll={menuAlbum.length > 1 ? () => void saveFiles(menuAlbum) : undefined}
          setIds={menuAlbum.map((m) => m.id)}
          onSelect={canSelect ? () => setSelectIds(selectableIdsOf(menuMsg.id).slice(0, SELECT_MAX)) : undefined}
          onReport={canReport ? () => setReportMsg(menuMsg) : undefined}
          onReplyPrivately={
            canMessageMember && activeRoom.type !== 'direct' && menuMsg.message_type !== 'system' && menuMsg.sender_id && menuMsg.sender_id !== user.id
              ? () => void replyPrivately(menuMsg, { id: activeRoom.id, title: roomDisplayName(activeRoom, user.id) })
              : undefined
          }
          onMessageSender={
            canMessageMember && activeRoom.type !== 'direct' && menuMsg.message_type !== 'system' && menuMsg.sender_id && menuMsg.sender_id !== user.id
              ? () => void openDirectWith(menuMsg.sender_id)
              : undefined
          }
          onClose={() => setMenuMsg(null)}
          onReply={() => {
            setEditing(null);
            setReplyTo(menuMsg);
            messageInputRef.current?.focus();
          }}
          onInfo={canMessageInfo && !activeRoom.is_self && menuMsg.sender_id === user.id && menuMsg.message_type !== 'system' && !menuMsg.unsent_at ? () => openMessageInfo(menuMsg) : undefined}
          onForward={() => setForwardMsg(menuMsg)}
          onForwardAll={menuAlbum.length > 1 ? () => forwardAll(menuMsg) : undefined}
          isPinned={pins.some((p) => p.message.id === menuMsg.id)}
          onPin={() => setPinMsg(menuMsg)}
          onUnpin={() => activeRoom && void fetchPins(activeRoom.id)}
          onStarred={(starred) => patchMessage(menuMsg.id, { starred })}
          onEdit={() => {
            setReplyTo(null);
            setEditError('');
            editStashRef.current = editing ? editStashRef.current : messageInput;
            setEditing(menuMsg);
            setMessageInput(menuMsg.content || '');
            setTimeout(() => messageInputRef.current?.focus(), 50);
          }}
          onReacted={(reactions) => patchMessage(menuMsg.id, { reactions })}
          onHidden={(ids) => setMessages((prev) => prev.filter((m) => !ids.includes(m.id)))}
          onUnsent={(ids) => ids.forEach((id) => patchMessage(id, unsentPatch))}
        />
      )}
      {canNotices && showNotices && (
        <NoticesPopup token={token} notices={chatNotices.notices} setNotices={chatNotices.setNotices} error={chatNotices.error} loaded={chatNotices.loaded} onClose={() => { setShowNotices(false); chatNotices.reload(); }} />
      )}
      {canThreads && threadRootId && activeRoomId && (
        <ThreadSheet
          token={token}
          rootId={threadRootId}
          meId={user.id}
          refreshKey={messages.reduce((a, m) => Math.max(a, m.id), 0)}
          onClose={() => setThreadRootId(null)}
          onSend={(text, root) => sendText(activeRoomId, text, root)}
          words={(m) => renderMessageContent(m.content || '', members, messageMentionsAll(m), mentionLink(m), isFormatted(m.payload))}
        />
      )}
      {/* After the thread popup: a name tapped there opens its card on top. */}
      {memberSheet && activeRoom && activeRoom.type !== 'direct' && (
        <MemberSheet
          token={token}
          roomId={activeRoom.id}
          member={memberSheet}
          isRoomAdmin={isRoomAdmin && memberSheet.user_id !== user.id}
          isMe={memberSheet.user_id === user.id}
          onClose={() => setMemberSheet(null)}
          onMessage={() => {
            const id = memberSheet.user_id;
            setMemberSheet(null);
            setThreadRootId(null);
            setShowInfoPanel(false);
            void openDirectWith(id);
          }}
          onCall={
            canCall
              ? () => {
                  const who = { id: memberSheet.user_id, name: memberSheet.name || '' };
                  setMemberSheet(null);
                  void callPerson(who, 'audio').then((problem) => problem && showToast(problem));
                }
              : undefined
          }
          onOpenGroup={(id) => {
            setMemberSheet(null);
            setThreadRootId(null);
            setShowInfoPanel(false);
            void openRoom(id);
          }}
          onToggleAdmin={() => {
            const m = memberSheet;
            setMemberSheet({ ...m, role: m.role === 'admin' ? 'member' : 'admin' });
            void toggleMemberAdmin(m);
          }}
          onRemove={async () => {
            if (await removeMember(memberSheet)) setMemberSheet(null);
          }}
        />
      )}
      {mentionChoice && activeRoom && (
        <MentionChooser
          token={token}
          people={mentionChoice}
          onClose={() => setMentionChoice(null)}
          onPick={(m) => {
            setMentionChoice(null);
            setMemberSheet(m);
          }}
        />
      )}
      {whoMsg && (
        <ReactionsWho token={token} msg={whoMsg} meId={user.id} onClose={() => setWhoMsg(null)} onReacted={(reactions) => patchMessage(whoMsg.id, { reactions })} />
      )}
      {pinMsg && activeRoom && (
        <PinPopup
          token={token}
          msg={pinMsg}
          pinnedCount={pins.length}
          onClose={() => setPinMsg(null)}
          onDone={(text) => {
            setPinMsg(null);
            setPinIndex(0);
            void fetchPins(activeRoom.id);
            setToast(text);
            setTimeout(() => setToast(''), 2500);
          }}
        />
      )}
      {showApprovals && <ChatApprovals token={token} onClose={() => setShowApprovals(false)} onChanged={reloadApprovalCount} />}
      {richComposer === 'schedule' && activeRoomId && activeRoom && (
        <ScheduleComposer token={token} roomId={activeRoomId} roomName={roomDisplayName(activeRoom, user.id)} initialText={messageInput} items={scheduled} onReload={reloadScheduled} onScheduled={() => setMessageInput('')} onClose={() => setRichComposer(null)} />
      )}
      {richComposer === 'quick' && canQuick && (
        <QuickRepliesPopup
          items={quick.items}
          call={quick.call}
          onUse={(text) => {
            setRichComposer(null);
            putInBox(/^\/\S*$/.test(messageInput) || !messageInput.trim() ? text : `${messageInput.trimEnd()} ${text}`);
          }}
          onClose={() => setRichComposer(null)}
        />
      )}
      {richComposer === 'poll' && activeRoomId && <PollComposer onClose={() => setRichComposer(null)} onSend={(r) => sendRich(activeRoomId, r, replyTo)} />}
      {richComposer === 'location' && activeRoomId && <LocationComposer onClose={() => setRichComposer(null)} onSend={(r) => sendRich(activeRoomId, r, replyTo)} />}
      {richComposer === 'contact' && activeRoomId && <ContactComposer directory={directory} meId={user.id} onClose={() => setRichComposer(null)} onSend={(r) => sendRich(activeRoomId, r, replyTo)} />}
      {cameraOpen && activeRoom && (
        <ChatCamera
          canVideo={canSendVideo}
          canRatio={user.role === 'superadmin' || !!user.can_set_chat_camera_ratio}
          roomName={roomDisplayName(activeRoom, user.id)}
          onClose={() => setCameraOpen(false)}
          onGallery={() => {
            setCameraOpen(false);
            fileInputRef.current?.click();
          }}
          // Words already in the message box are the caption here too; they leave the box only when it is sent.
          startCaption={cameraCaption}
          onSend={(file, caption) => {
            setCameraOpen(false);
            const mentionIds = keepMentions(caption, boxNow.current.people, mentionPicksRef.current);
            if (cameraCaption) {
              mentionPicksRef.current = [];
              setMessageInput('');
            }
            void sendDrafts([{ key: `cam-${Date.now()}`, file, caption, ...(mentionIds.length ? { mentionIds } : {}) }]);
          }}
          onUnavailable={(reason) => {
            setCameraOpen(false);
            setToast(`${reason} Opening the phone's camera instead.`);
            setTimeout(() => setToast(''), 3500);
            cameraInputRef.current?.click();
          }}
        />
      )}
      {attachOpen && attachDrafts && attachDrafts.length > 0 && activeRoom && (
        <ChatAttachPreview
          token={token}
          drafts={attachDrafts}
          roomName={roomDisplayName(activeRoom, user.id)}
          accept={attachAccept}
          startKey={attachStart}
          onChange={changeDrafts}
          // Closing keeps the files as this chat's draft; removing the last one ends it.
          onCancel={() => setAttachOpen(false)}
          onSend={(d) => void sendDrafts(d)}
          canEdit={user.role === 'superadmin' || !!user.can_edit_chat_photos}
          // @ in a caption: the group's members (the same list as the message box's), and @all for whoever may.
          mentionMembers={captionPeople}
          canMentionAll={captionAll}
          replyTo={
            replyTo
              ? {
                  name: replyTo.sender_id === user.id ? 'yourself' : replyTo.sender_name || '',
                  quote: quoteOfMessage(replyTo)
                }
              : null
          }
        />
      )}
      {/* Photos / files / a link shared from another app on the phone (Chat: share from phone). */}
      {variant === 'fullscreen' && !inBubble && (user.role === 'superadmin' || !!user.can_share_to_chat) && (
        <ShareToChat {...sendToProps} />
      )}
      {/* "Send document" on the welcome card (computer): the files first, then who they are for. */}
      {filesToSend && (
        <SendFilesTo files={filesToSend} onClose={() => setFilesToSend(null)} {...sendToProps} />
      )}
      {reportMsg && (
        <ReportPopup
          token={token}
          msg={reportMsg}
          onClose={() => setReportMsg(null)}
          onDone={(text) => {
            setReportMsg(null);
            setToast(text);
            setTimeout(() => setToast(''), 3500);
          }}
        />
      )}
      {forwardMany && forwardMany.length > 0 && (
        <ForwardPopup
          token={token}
          msg={forwardMany[0]}
          msgs={forwardMany}
          meId={user.id}
          rooms={rooms}
          directory={directory}
          roomName={(r) => roomDisplayName(r, user.id)}
          onClose={() => setForwardMany(null)}
          onDone={(text) => {
            setForwardMany(null);
            setSelectIds(null);
            setToast(text);
            setTimeout(() => setToast(''), 3500);
            fetchRooms();
          }}
        />
      )}
      {forwardMsg && (
        <ForwardPopup
          token={token}
          msg={forwardMsg}
          meId={user.id}
          rooms={rooms}
          directory={directory}
          roomName={(r) => roomDisplayName(r, user.id)}
          onClose={() => setForwardMsg(null)}
          onDone={(text) => {
            setForwardMsg(null);
            setToast(text);
            setTimeout(() => setToast(''), 2500);
            fetchRooms();
          }}
        />
      )}
      {toast && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[100] px-4 py-2 rounded-full bg-slate-900/85 text-white text-xs shadow-lg">{toast}</div>
      )}
      {showAutoReply && autoReply.info && <AutoReplySheet info={autoReply.info} onSave={autoReply.save} onClose={() => setShowAutoReply(false)} />}
      {showChatInstall && canInstallChat && <ChatInstallSheet onClose={() => setShowChatInstall(false)} />}
      {showMyAbout && <MyAboutPopup token={token} onClose={() => setShowMyAbout(false)} privacyEnabled={canPrivacy} onPrivacyChanged={reloadPrivacy} />}

      {/* New Chat / Group / Community modal */}
      {showNewChatModal && (
        <NewRoomModal
          type={showNewChatModal}
          directory={directory}
          loaded={dirLoaded}
          onClose={() => setShowNewChatModal(null)}
          onCreate={createRoom}
          onSelf={canNotes ? openSelf : undefined}
        />
      )}

      {/* Add members modal (reuses NewRoomModal's picker in "pick only" mode) */}
      {showAddMembers && activeRoom && (
        <MemberPickerModal
          directory={directory.filter((d) => !members.some((m) => m.user_id === d.id))}
          loaded={dirLoaded}
          title="Add Members"
          onClose={() => setShowAddMembers(false)}
          onConfirm={async (ids) => {
            await fetch(apiUrl(`/api/chat/rooms/${activeRoom.id}/members`), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ userIds: ids })
            });
            setShowAddMembers(false);
            fetchMembers(activeRoom.id);
          }}
        />
      )}

      {/* Link an existing (admin-of-mine) group into this community */}
      {((showLinkGroup && activeRoom) || linkGroupFor !== null) && (
        <LinkGroupModal
          candidateGroups={rooms.filter((r) => r.type === 'group' && r.my_role === 'admin' && !r.parent_room_id && r.id !== (linkGroupFor ?? activeRoom?.id))}
          onClose={() => {
            setShowLinkGroup(false);
            setLinkGroupFor(null);
          }}
          onConfirm={async (groupRoomId) => {
            const communityId = linkGroupFor ?? activeRoom!.id;
            setLinkGroupFor(null);
            await fetch(apiUrl(`/api/chat/rooms/${communityId}/subgroups`), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ groupRoomId })
            });
            setShowLinkGroup(false);
            fetchRooms();
          }}
        />
      )}
      {emojiDock.shown && activeRoom && (
        <div
          data-testid="emoji-dock"
          data-keyboard-pinned=""
          className="absolute inset-x-0 bottom-0 z-[5] bg-white border-t border-slate-200 rounded-t-2xl overflow-hidden"
          style={{ height: emojiDock.pad, paddingBottom: emojiDock.covered || undefined }}
        >
          <EmojiPicker dock={{ searching: emojiDock.searching, setSearching: emojiDock.setSearch, onDelete: deleteBeforeCaret }} className="h-full" onPick={insertEmoji} stickers={stickerSend} />
        </div>
      )}
      {docViewer && <ChatDocViewer token={token} item={docViewer} actions={viewerActions} onClose={() => setDocViewer(null)} />}
      {photoViewer && (
        <ChatImageViewer
          token={token}
          images={photoViewer.images}
          startId={photoViewer.startId}
          onClose={() => setPhotoViewer(null)}
          actions={viewerActions}
          mentions={{ people: captionPeople, all: captionAll }}
          // ✎ Mark -> the marked copy goes into this chat as a reply to the photo (only where this account may send).
          onSendMarked={
            cannotSend
              ? undefined
              : (blob, filename, replyToId, caption, mentionIds) =>
                  void uploadAttachmentMessage({ blob, messageType: 'image', filename, mimetype: 'image/jpeg', replyToId, caption, mentionIds })
          }
        />
      )}
    </div>
  );
};
