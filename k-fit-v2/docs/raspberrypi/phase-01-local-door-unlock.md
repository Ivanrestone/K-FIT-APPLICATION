# Raspberry Pi Phase 01: Zero-Delay Local Wi-Fi Door Unlock (`lock_test4.py`)

## Objective
Eliminate cloud database latency during QR door check-ins by triggering `lock_test4.py` directly over local Wi-Fi in ~20–50ms without hardcoding a changing DHCP IP address, while keeping **Supabase completely unchanged** so `kiosk_relay.py` continues operating normally.

## Core Constraints
- **Zero Supabase Changes**: Do NOT add, alter, or remove any Supabase tables, columns, RPCs (`parse_qr_token`, `scan_member_checkin`, `scan_member_checkout`), or Edge Functions.
- **Preserve `kiosk_relay.py` Compatibility**: `scan_member_checkin` must continue recording new rows in `public.attendance` exactly as it does today so `kiosk_relay.py` (which polls `attendance` and pulses GPIO 17) keeps working without interruption.
- **No Hardcoded IP Address**: Resolve the Raspberry Pi dynamically via mDNS (`http://kfit-door.local:5000`), `AsyncStorage` IP caching, and parallel `GET /ping` LAN auto-discovery.

---

## Architecture Flow
1. **Preloaded Member Token Cache (`src/app/admin/scan-qr.tsx`)**: On mount, the scanner preloads active member `qr_token` records from existing `members` / `users` tables into an in-memory `Map` (refreshing silently every 60s) so QR validation takes ~1ms locally.
2. **Instant Local LAN Unlock (`src/lib/local-door.ts`)**: When a scanned QR matches an active member token in memory, the app immediately sends `POST /unlock` to `lock_test4.py` over local Wi-Fi (~20–50ms), releasing the Arduino magnetic lock right away.
3. **Background Attendance Sync (`scan_member_checkin`)**: Immediately after firing the local unlock, the app runs `supabase.rpc("scan_member_checkin", { qr_value })` asynchronously in the background to log attendance in `public.attendance` (which also triggers `kiosk_relay.py` as before).
4. **Live Lookup Fallback**: If a scanned QR token is not yet in the local cache (e.g., brand-new member), the scanner falls back to the existing live Supabase lookup/check-in flow and triggers `unlockDoorLocally()` upon confirmation.

---

## Scope & Implementation Tasks

### 1.1 Raspberry Pi Local Server (`Raspberrypi/lock_test4.py`)
- Run `lock_test4.py` on port `5000` communicating with Arduino Uno over `/dev/ttyUSB0` (`9600` baud, `'U'` to unlock for `10s`, `'L'` to re-lock).
- Expose `GET /ping` returning `{"service": "kfit-door", "version": "4.0", "status": "ok"}` for fast subnet auto-discovery.
- Enable mDNS on the Raspberry Pi (`sudo hostnamectl set-hostname kfit-door && sudo systemctl enable --now avahi-daemon`) so `http://kfit-door.local:5000` resolves across Wi-Fi even after DHCP IP changes.

### 1.2 Auto-Discovering LAN Unlock Client (`k-fit-v2/src/lib/local-door.ts`)
- Implement `unlockDoorLocally(options?: { source?: string; memberName?: string })`:
  1. **mDNS Hostname**: Send `POST http://kfit-door.local:5000/unlock` (`350ms` timeout).
  2. **Cached LAN IP**: Read `kfit_pi_base_url` from `AsyncStorage` and send `POST <cached>/unlock` (`350ms` timeout).
  3. **Parallel Subnet Auto-Discovery**: Sweep common local subnets (`192.168.1.x`, `192.168.254.x`, `192.168.100.x`, `192.168.0.x`) in batches of 60 using `GET /ping` (`250ms` timeout, verifying `data?.service === "kfit-door"`), save the matched base URL to `AsyncStorage`, and immediately send `POST /unlock`.
- Treat both HTTP `200` (unlocked) and HTTP `429` (`"Door is currently unlocked. Entry window active."`) as successful unlocks.

### 1.3 Optimistic QR Scanner Flow (`k-fit-v2/src/app/admin/scan-qr.tsx`)
- Preload active member tokens (`qr_token`, member id, name, membership status) into an in-memory `Map` when `scan-qr.tsx` mounts, with a 60-second background refresh.
- On `handleBarcodeScanned`:
  1. Keep existing `lastScannedRef` debounce and 10-second `ignoreRef` cooldown logic intact.
  2. Extract `baseToken = data.split(":")[0]` and check the in-memory active-member `Map`.
  3. On a cache hit, trigger `unlockDoorLocally({ source: "admin_qr", memberName })` immediately without awaiting Supabase first, play `"scanOut"`, and display immediate unlock feedback.
  4. Fire `supabase.rpc("scan_member_checkin", { qr_value: data })` in the background to persist attendance in Supabase (keeping `kiosk_relay.py` working identically) and reconcile UI state if the RPC reports an expired/invalid token.
  5. On a cache miss, fall back to the existing Supabase `parse_qr_token` / `lookupMember` / `scan_member_checkin` flow and trigger `unlockDoorLocally()` when check-in succeeds.

### 1.4 Android Cleartext Traffic Config (`k-fit-v2/app.json`)
- Ensure `expo-build-properties` includes `"android": { "usesCleartextTraffic": true }` so preview and release Android APKs permit local `http://` LAN requests to port `5000`.

---

## Verification Checklist
- [ ] Zero changes made to Supabase SQL migrations, tables, or RPC functions.
- [ ] `kiosk_relay.py` continues receiving new `attendance` rows from `scan_member_checkin` and pulsing GPIO 17 as before.
- [ ] `GET http://kfit-door.local:5000/ping` returns `200` with `{"service": "kfit-door", "version": "4.0", "status": "ok"}`.
- [ ] Scanning an active member QR triggers `lock_test4.py` over local Wi-Fi in <300ms before Supabase check-in finishes.
- [ ] Changing the Raspberry Pi's Wi-Fi IP or clearing `kfit_pi_base_url` automatically rediscovers the Pi via `/ping` and unlocks the door.
- [ ] `npx tsc --noEmit` exits with `0` errors.

---

## IDE Agent Implementation Prompt

Copy and paste the prompt below into your IDE Agent to implement this phase:

```text
Implement `docs/raspberrypi/phase-01-local-door-unlock.md` in `k-fit-v2` without making ANY changes to Supabase (do not touch `supabase/migrations`, RPCs, or database schema so `kiosk_relay.py` continues polling `attendance` and working normally):

1. Create `k-fit-v2/src/lib/local-door.ts` that connects to `Raspberrypi/lock_test4.py` on port 5000 without any hardcoded IP address:
   - Try `POST [http://kfit-door.local:5000/unlock](http://kfit-door.local:5000/unlock)` first (350ms timeout).
   - Fallback to the last cached base URL in `AsyncStorage` (`kfit_pi_base_url`, 350ms timeout).
   - If both fail (e.g., DHCP assigned a new Wi-Fi IP), sweep `192.168.1.x`, `192.168.254.x`, `192.168.100.x`, and `192.168.0.x` in parallel batches of 60 using `GET /ping` (verifying `data?.service === "kfit-door"`), save the discovered URL to `AsyncStorage`, and send `POST /unlock` immediately.
   - Treat both HTTP 200 and HTTP 429 ("Door is currently unlocked") as success.

2. Update `k-fit-v2/src/app/admin/scan-qr.tsx`:
   - Preload active member `qr_token` entries into an in-memory `Map` when the scanner screen mounts (refreshing silently every 60s) using existing Supabase queries—do not add new RPCs or tables.
   - When a scanned QR (`baseToken = data.split(":")[0]`) matches an active member in the cache, call `unlockDoorLocally({ source: "admin_qr", memberName })` immediately over Wi-Fi (~30ms) without waiting on Supabase, and run `supabase.rpc("scan_member_checkin", { qr_value: data })` asynchronously in the background so `attendance` is still recorded for `kiosk_relay.py`.
   - If the token is not found in the local cache, keep the existing live Supabase verification/check-in flow and call `unlockDoorLocally()` upon check-in success.

3. Check `k-fit-v2/app.json` and ensure `expo-build-properties` sets `"android": { "usesCleartextTraffic": true }` so release/preview Android APKs allow local `http://` LAN traffic to port 5000.

4. Run `npx tsc --noEmit` inside `k-fit-v2` and verify 0 TypeScript errors.