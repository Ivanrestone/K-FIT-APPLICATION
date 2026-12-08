# QR Code & Scanner Architecture

This document describes how QR code generation, security, and scanning are implemented in **k-fit-v2**.

## Dependencies

From `package.json`:
- `expo-camera` (`~58.0.14`) — Back-camera QR code scanning (`CameraView`, `useCameraPermissions`)
- `react-native-qrcode-svg` (`^6.3.54`) — Rendering QR code SVGs on member and coach pass screens
- `expo-screen-capture` (`~58.0.6`) — Screenshot prevention and detection on QR pass screens

---

## 1. QR Code Generation

### Member QR Pass (`src/app/member/qr.tsx`)
- **Access & Auth**: Checks the current user via `getCurrentUser()` and verifies membership access via `getMembershipAccess(currentUser.id)`. Users with `"none"` access are redirected to `/member/membership`.
- **Payload & Rotation**:
  - Fetches the member's `qr_token` from the `members` table.
  - Calls the Supabase RPC `get_my_qr_payload` to obtain a time-bound QR payload.
  - Uses a **5-second** refresh window (`QR_WINDOW_SECONDS = 5`) with a live countdown timer.
- **Rendering**: Displays the payload using `QRCode` from `react-native-qrcode-svg` with an animated scanning laser line (`scanLineAnim`).
- **Security (Native platforms)**:
  - Calls `ScreenCapture.preventScreenCaptureAsync()` on mount (and `allowScreenCaptureAsync()` on unmount).
  - Listens for screenshot attempts via `ScreenCapture.addScreenshotListener()` and temporarily sets `isScreenshotBlocked` for 3 seconds.
  - Listens to `AppState` changes and sets `isAppBackgrounded` when the app leaves `"active"` state.

### Coach QR Pass (`src/app/coach/qr.tsx`)
- **Access & Auth**: Enforces coach role via `requireRole("coach")`.
- **Payload & Rotation**:
  - Generates a local URI payload: `kfit://coach/${user.id}?t=${timestamp}`.
  - Uses a **15-second** refresh window (`QR_WINDOW_SECONDS = 15`) with a live countdown timer.
- **Rendering & Security**: Uses `QRCode` (`react-native-qrcode-svg`), an animated laser line, and the same `ScreenCapture` + `AppState` protections as the Member QR screen.

### Smart Gate Pass Modal (`src/components/member/GatePassModal.tsx`)
- A modal sheet (`ModalSheet`) for quick gate entry.
- Renders a static `Ionicons` `qr-code` icon alongside a **30-second** rotating 6-digit backup door PIN (`XXX-XXX`), with **Scan QR Entry** and **Use PIN** action buttons that invoke `onCheckIn(method)`.

---

## 2. Admin QR Scanner (`src/app/admin/scan-qr.tsx`)

- **Access & Auth**: Restricted to users with `role === "admin"`.
- **Camera Setup**:
  - Requests camera permissions via `useCameraPermissions()`.
  - Renders `CameraView` with `facing="back"` and `barcodeScannerSettings={{ barcodeTypes: ["qr"] }}`.
  - Includes a corner-bracket scan frame and an animated vertical scan line (`scanLineAnim`).
- **Scan Debouncing & Cooldown**:
  - `handleBarcodeScanned` ignores consecutive identical reads (`lastScannedRef.current`).
  - `resetScan()` sets a **10-second** cooldown (`ignoreRef.current`) for the base token (`rawValue.split(":")[0]`) so the same QR code is not immediately re-triggered.
- **Validation & Member Lookup**:
  1. `processScan(data)` calls the Supabase RPC `parse_qr_token` with `{ qr_value: data }`. If `parsed === null`, it plays a `"warning"` sound and marks `qrExpired` as `true`.
  2. `lookupMember(data)` extracts `baseToken = rawValue.split(":")[0]`, queries `members` by `qr_token`, and loads the member's `users` profile, membership details, and attendance records.
- **Check-In & Check-Out**:
  - **Check-In** (`handleCheckIn`): Calls Supabase RPC `scan_member_checkin` with `{ qr_value: qrToken }`.
  - **Check-Out** (`handleCheckOut`): Calls Supabase RPC `scan_member_checkout` with `{ qr_value: qrToken }` (and fetches `check_out` from `attendance` on success).
  - Plays audio feedback (`useSoundEffects` — `"tap"`, `"warning"`, `"scanOut"`) and displays inline `actionFeedback` banners.

---

## 3. End-to-End Scan Verification & Database Flow

When an admin scans a member's QR code, the data travels from the device camera to Supabase and back to the device UI in four stages:

```mermaid
sequenceDiagram
    participant Device as Admin Device (CameraView)
    participant App as scan-qr.tsx
    participant DB as Supabase (RPC & Tables)

    Device->>App: onBarcodeScanned({ data })
    App->>App: Debounce (lastScannedRef) & 10s cooldown (ignoreRef)
    App->>DB: rpc("parse_qr_token", { qr_value: data })
    DB-->>App: parsed token or null (expired)
    alt parsed === null
        App-->>Device: Play "warning" sound + show Expired QR state
    else valid token
        App->>DB: SELECT id FROM members WHERE qr_token = baseToken
        App->>DB: Parallel SELECT on users, memberships, attendance
        DB-->>App: Member profile, plan, & attendance status
        App-->>Device: Render ScannedMember card + Check-In / Check-Out buttons
        Device->>App: Admin taps Check-In or Check-Out
        App->>DB: rpc("scan_member_checkin" / "scan_member_checkout", { qr_value })
        DB-->>App: { success, message, attendance_id }
        App->>DB: (On checkout) SELECT check_out FROM attendance WHERE id = attendance_id
        App-->>Device: Play sound + show actionFeedback banner
    end
```

### Step-by-Step Breakdown
1. **Camera Capture & Debounce (Device)**:
   `CameraView` triggers `handleBarcodeScanned({ data })`. It ignores duplicate consecutive reads (`lastScannedRef.current`) and any token within the 10-second `ignoreRef` cooldown after `resetScan()`. On acceptance, it plays a `"tap"` sound.
2. **Token Verification (Device -> Supabase -> Device)**:
   `processScan(data)` sends `{ qr_value: data }` to the Supabase RPC `parse_qr_token`.
   - If `parse_qr_token` returns `null`, the QR code is treated as expired (`setQrExpired(true)`) and a `"warning"` sound plays.
   - If the RPC errors, `lookupError` is set and a `"warning"` sound plays.
3. **Member & Attendance Lookup (Device -> Supabase -> Device)**:
   `lookupMember(data)` splits `rawValue` on `":"` to get `baseToken`, queries `members` (`eq("qr_token", baseToken)`), and runs parallel queries against `users`, memberships, and `attendance` to populate `ScannedMember` on screen.
4. **Check-In / Check-Out Execution (Device -> Supabase -> Device)**:
   - Tapping **Check-In** calls `supabase.rpc("scan_member_checkin", { qr_value: qrToken })`.
   - Tapping **Check-Out** calls `supabase.rpc("scan_member_checkout", { qr_value: qrToken })` and, on success, queries `attendance` for the `check_out` timestamp.
   - Both return `{ success, message, attendance_id }`, which drives the `"scanOut"` / `"warning"` sound and the `actionFeedback` banner on the device.
