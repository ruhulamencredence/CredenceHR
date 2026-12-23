/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Tiny pieces of the chat screen that show live state (lib/chatLive.ts): each
// re-renders on its own when someone starts typing or comes online, so the
// rest of the chat screen is not redrawn.

import { AwayPill } from './ChatAutoReply';
import type { ReactNode } from 'react';
import { useIsOnline, useRoomTyping } from '../../lib/chatLive';

export function OnlineDot({ userId }: { userId: number | null | undefined }) {
  return useIsOnline(userId) ? <span className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-500 border-2 border-white rounded-full" /> : null;
}

export function OnlineText({ userId, offline }: { userId: number | null | undefined; offline: ReactNode }) {
  return <>{useIsOnline(userId) ? 'Online' : offline}</>;
}

/** The line under the chat's name in its header: typing / Online / last seen / members. */
export function HeadStatus({
  roomId,
  isSelf,
  isDirect,
  otherId,
  lastSeenText,
  memberNames,
  away,
}: {
  roomId: number;
  isSelf: boolean;
  isDirect: boolean;
  otherId: number | null | undefined;
  lastSeenText: string | null | undefined;
  memberNames: string;
  // Their auto reply is answering (ChatAutoReply.tsx).
  away?: { until: string | null } | null;
}) {
  const typing = useRoomTyping(roomId);
  const online = useIsOnline(isDirect ? otherId : null);
  if (away && isDirect && !isSelf && !typing) return <AwayPill until={away.until} />;
  return (
    <span className="block text-[13px] leading-[18px] text-slate-500 truncate" title={!typing && !isDirect ? memberNames : undefined}>
      {isSelf
        ? 'শুধু আপনি দেখতে পান · নিজের জন্য লিখে রাখুন'
        : typing
        ? 'typing...'
        : isDirect
        ? online
          ? 'Online'
          : lastSeenText || 'Tap for contact info'
        : memberNames || 'Tap for group info'}
    </span>
  );
}
