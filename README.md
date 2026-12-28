# RoomVoice

One phone is the mic, the others are speakers. The voice goes directly between phones on the same Wi-Fi or hotspot.

## Use it
1. Put all phones on the same Wi-Fi and open the app's link on each.
2. On one phone, tap **Start a room as the mic**.
3. The room appears on the other phones by itself. Tap **Join as a speaker**.
4. Keep every screen on, and keep speakers away from the mic. Start at low volume.

While a room is open, other phones on that Wi-Fi can only join it. Anyone on the Wi-Fi with the link can listen.

## If phones can't connect
- **Android 17:** Settings > Apps > Chrome > Permissions > Nearby devices > Allow, then force stop Chrome. Do this on both phones.
- Turn off VPNs. Avoid guest Wi-Fi, or use the mic phone's hotspot.

## Hosting
GitHub Pages: Settings > Pages > Deploy from a branch > `main` and `/docs`.

PeerJS's free public server introduces the phones to each other. It does not carry the voice. To use your own, edit `docs/config.js`.

## Tests
`npm install && npm test` (needs Playwright with Chromium)
