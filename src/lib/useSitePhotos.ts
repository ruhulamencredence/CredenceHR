/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The Project Photos row in the chat list: what this account may do there, how many are new, the last line.

import { useEffect, useState } from 'react';
import { siteCall, SITE_PHOTOS_CHANGED, type SiteMe } from './sitePhotos';

export function useSitePhotos(token: string, on: boolean) {
  const [me, setMe] = useState<SiteMe | null>(null);
  useEffect(() => {
    if (!on) return setMe(null);
    let live = true;
    const load = () => siteCall<SiteMe>(token, '/me').then((d) => live && setMe(d)).catch((e) => live && e.status === 403 && setMe(null));
    void load();
    const seen = () => document.visibilityState === 'visible' && void load();
    window.addEventListener(SITE_PHOTOS_CHANGED, load);
    document.addEventListener('visibilitychange', seen);
    return () => {
      live = false;
      window.removeEventListener(SITE_PHOTOS_CHANGED, load);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [token, on]);
  return me;
}
