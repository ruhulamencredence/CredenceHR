/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Bigger group calls through a LiveKit SFU (docs/plans/chat-big-group-calls.md). Off unless LIVEKIT_URL,
// LIVEKIT_API_KEY and LIVEKIT_API_SECRET are all set in .env — then group calls use the media server instead
// of one connection to every other person, and up to GCALL_SFU_MAX (default 40) people can be in one.
// One-to-one calls are never affected. Who may join a call is decided exactly as before (chat members who
// have Calls); this file only mints the short-lived credential the media server asks for.
//
//   LIVEKIT_URL          where the PHONES reach the media server, e.g. wss://meet.example.com (or ws://host:7880)
//   LIVEKIT_API_KEY      the key / secret pair of the LiveKit server (livekit.yaml `keys:`)
//   LIVEKIT_API_SECRET
//   GCALL_SFU_MAX        most people in one group call through the SFU (default 40)

import { AccessToken, TrackSource } from "livekit-server-sdk";

export interface SfuConfig {
  url: string;
  key: string;
  secret: string;
}

export function sfuConfig(): SfuConfig | null {
  const url = String(process.env.LIVEKIT_URL || "").trim();
  const key = String(process.env.LIVEKIT_API_KEY || "").trim();
  const secret = String(process.env.LIVEKIT_API_SECRET || "").trim();
  return url && key && secret ? { url, key, secret } : null;
}

export const sfuMaxParticipants = () => Math.min(Math.max(Number(process.env.GCALL_SFU_MAX) || 40, 9), 200);

/** What a person joining a call gets: the media server address and a token for this call's room only. */
export async function sfuJoinInfo(opts: { callId: string; userId: number; socketId: string; name: string; canShareScreen: boolean }): Promise<{ url: string; token: string; room: string; identity: string } | null> {
  const cfg = sfuConfig();
  if (!cfg) return null;
  const room = `gcall-${opts.callId}`;
  // One identity per connection (the same person on two devices is two participants; the server already
  // keeps only the newest one in the call).
  const identity = `${opts.userId}:${opts.socketId}`;
  const at = new AccessToken(cfg.key, cfg.secret, { identity, name: opts.name, ttl: "4h" });
  at.addGrant({
    room,
    roomJoin: true,
    canSubscribe: true,
    canPublish: true,
    canPublishData: false,
    // Screen sharing is allowed only to an account with "Chat: screen sharing" — enforced here by the media
    // server itself, so (unlike a peer-to-peer call) it cannot be got round from the browser.
    canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, ...(opts.canShareScreen ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : [])]
  });
  return { url: cfg.url, token: await at.toJwt(), room, identity };
}
