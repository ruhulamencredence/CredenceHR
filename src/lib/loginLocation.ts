/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The position taken when signing in on the Android app (AuthScreen.tsx,
// SsoConsume.tsx). Permission is asked for by the caller first.
//
// 8 Dec 2026: sign-in asked only for a fresh high-accuracy GPS fix within
// 15 s. Indoors the phone often can't get one in time, so people with
// Location on and the permission given were stopped with "Couldn't get your
// location". Only the latest login's spot is kept, so a rough one is enough:
// try GPS first, then the phone's network / last known position (up to 10
// minutes old). Check In / Out keeps its own stricter rules (currentCoords.ts).

type Geo = typeof import('@capacitor/geolocation').Geolocation;

const OFF = /disabled|not enabled|location services|provider/i;

export async function loginPosition(Geolocation: Geo): Promise<{ latitude: number; longitude: number }> {
  let last: any = null;
  const tries = [
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
  ];
  for (const opts of tries) {
    try {
      const pos = await Geolocation.getCurrentPosition(opts);
      return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
    } catch (e) {
      last = e;
      // Location switched off on the phone: a second try won't help.
      if (OFF.test(String((e as any)?.message || ''))) break;
    }
  }
  if (OFF.test(String(last?.message || ''))) {
    throw new Error("Your phone's Location is turned off. Turn it on (swipe down → Location) and try again.");
  }
  throw new Error("Couldn't get your location. Turn on Location (and Google Location Accuracy), move near a window or outside for a moment, and try again.");
}
