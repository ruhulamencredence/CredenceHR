/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Opens a protected file in the app's own viewer (AttachmentViewer: pictures
// and PDFs shown in place, Download / Share from there, anything else offers
// Download) — for places that used to do window.open(blobUrl), which does
// nothing useful inside the phone app (29 Nov 2026). Mounts itself into
// <body>; no provider needed.
//
//   openAttachment(token, `/api/chat/messages/${id}/attachment`, fileName)

import React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { AttachmentViewer } from '../components/AttachmentViewer';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

export function openAttachment(token: string, src: string, name?: string | null, opts?: { load?: () => Promise<Blob>; type?: string | null }): void {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  const close = () => root?.render(<></>);
  root!.render(<AttachmentViewer key={`${src}|${Date.now()}`} token={token} src={src} name={name} load={opts?.load} type={opts?.type} onClose={close} />);
}
