# Phase 25 — Auth Diagnosis & Clerk Migration Report

## 1. Recent Commits & Modified Auth Files

Recent repository history (`git log -n 15 --oneline` / `git log -S "clerk"`):

| Commit | Summary |
|---|---|
| `45d4608` | Move project files from `k-fit-v2` to repository root |
| `e16c149` | Merge pull request #15 from `Ivanrestone/slave` |
| `6f2d57b` | `fix local aumatic oor unlock` |
| `ca21332` | Add K-Fit V2 project (replaced V1 Clerk + `@clerk/expo` setup with Supabase Auth) |
| `0418a6b` | `fix loading card` (V1 with `@clerk/expo` and `expo-secure-store`) |

Modified files for Clerk authentication + Supabase (`ahicsoctvqxcutjbvnfl`) profile lookup:
- [`package.json`](../../package.json) & [`app.json`](../../app.json) (installed `@clerk/expo` & `expo-secure-store` via `npx expo install`, added config plugins)
- [`src/app/_layout.tsx`](../../src/app/_layout.tsx)
- [`src/lib/auth.ts`](../../src/lib/auth.ts)
- [`src/app/login.tsx`](../../src/app/login.tsx)
- [`src/app/signup.tsx`](../../src/app/signup.tsx)
- [`src/app/forgot-password.tsx`](../../src/app/forgot-password.tsx)
- [`src/lib/supabase.ts`](../../src/lib/supabase.ts) (AsyncStorage persistence + client config)
- [`src/app/index.tsx`](../../src/app/index.tsx)

Untouched protected files confirmed intact:
- [`src/app/admin/scan-qr.tsx`](../../src/app/admin/scan-qr.tsx) (`scan_member_checkin`)
- [`src/lib/local-door.ts`](../../src/lib/local-door.ts)
- [`Raspberrypi/kiosk_relay.py`](../../Raspberrypi/kiosk_relay.py)
- [`Raspberrypi/lock_test4.py`](../../Raspberrypi/lock_test4.py)

---

## 2. Environment & Project Ref Check

| Source | Value | Status |
|---|---|---|
| `.env.local` (`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`) | Configured (`handy-camel-6730.clerk.accounts.dev` instance, key redacted) | Active Clerk provider |
| `supabase/config.toml` & `supabase/.temp/project-ref` | `ahicsoctvqxcutjbvnfl` (`Kfitaccounts`) | Matches Supabase DB |
| `.env.local` (`EXPO_PUBLIC_SUPABASE_URL` & keys) | Updated from stale `fbkqieclbrypiyufzhnv` to `https://ahicsoctvqxcutjbvnfl.supabase.co` | Aligned with `Kfitaccounts` |

Note on packages:
- `@clerk/clerk-expo` is deprecated on npm in favor of `@clerk/expo` (Core 3, compatible with Expo SDK 58 / React 19.3.0), which matches the project's prior V1 history (`ca21332^:package.json`). Installed `@clerk/expo` (`4.18.4`) and `expo-secure-store` (`~58.0.x`) via `npx expo install @clerk/expo expo-secure-store`.

---

## 3. Root Causes Found

### Email/Password Login (`"Invalid login credentials"`)
1. **Auth provider mismatch**: K-Fit V2 (`ca21332`) switched `src/lib/auth.ts` and `src/app/login.tsx` to Supabase `signInWithPassword`, while the active user directory/auth provider is **Clerk** (`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` in `.env.local`).
2. **Stale `.env.local` Supabase URL**: `.env.local` still pointed to the old V1 Supabase project (`fbkqieclbrypiyufzhnv`) instead of `ahicsoctvqxcutjbvnfl`, and lacked `EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY`.

### Google OAuth Login (`"Continue with Google"`)
1. **Wrong OAuth provider & missing Clerk wrapper**: `login.tsx` called Supabase `signInWithOAuth` (initially against `fbkqieclbrypiyufzhnv` where Google was disabled) instead of Clerk's `useSSO()` (`strategy: 'oauth_google'`), and `_layout.tsx` had no `<ClerkProvider>` or `tokenCache`.
2. **Deep link & session completion**: Native `Linking.createURL("/login")` produced a triple-slash URI (`kfit:///login`) and `WebBrowser.maybeCompleteAuthSession()` was not called.

---

## 4. Code Fixes Applied

1. **Dependencies & Plugins** ([`package.json`](../../package.json), [`app.json`](../../app.json)):
   - Installed `@clerk/expo` and `expo-secure-store` via `npx expo install @clerk/expo expo-secure-store` (which also registered `@clerk/expo` and `expo-secure-store` plugins in `app.json`).
2. **Root Clerk Provider** ([`src/app/_layout.tsx`](../../src/app/_layout.tsx)):
   - Wrapped the app in `<ClerkProvider publishableKey={process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!} tokenCache={tokenCache}>` using `@clerk/expo/token-cache` (`expo-secure-store` on native platforms).
   - Added `ClerkAuthBridge` (`useClerk()` -> `setClerkInstance`) so imperative helpers in `src/lib/auth.ts` (`getCurrentUser`, `getSession`, `logout`, `requireRole`) work uniformly across Web, iOS, and Android.
3. **Clerk + Supabase Profile Bridge** ([`src/lib/auth.ts`](../../src/lib/auth.ts)):
   - Added `syncClerkProfile()` to look up or upsert the authenticated Clerk user in Supabase `public.users` (`ahicsoctvqxcutjbvnfl`) by email (case-insensitive `ilike`), ensure a `public.members` row exists for members, and update `last_login_at`.
   - Updated `getCurrentUser()`, `getSession()`, `logout()`, and `resetPassword()` to read the active Clerk session/user and resolve the Supabase `public.users` UUID + `role` (`admin` | `coach` | `member`) so all existing dashboard, profile, and QR screens continue working without changes.
4. **Login, Signup, and Password Reset Screens**:
   - [`src/app/login.tsx`](../../src/app/login.tsx): Email/password uses `useSignIn` (`@clerk/expo/legacy`) -> `signIn.create({ identifier, password })` + `setActive({ session })`. Google login uses `useSSO()` -> `startSSOFlow({ strategy: 'oauth_google', redirectUrl: Linking.createURL('login') })` with `WebBrowser.maybeCompleteAuthSession()`. Routes based on Supabase `public.users.role` (`/admin/dashboard`, `/coach/dashboard`, or `/member/dashboard`).
   - [`src/app/signup.tsx`](../../src/app/signup.tsx): Uses `useSignUp` (`@clerk/expo/legacy`) with email verification (`prepareEmailAddressVerification` / `attemptEmailAddressVerification` for `email_code`) and syncs the new user to Supabase `public.users` / `public.members`.
   - [`src/app/forgot-password.tsx`](../../src/app/forgot-password.tsx): Implements two-step `reset_password_email_code` flow via `useSignIn` (`signIn.create` -> `signIn.attemptFirstFactor`) and activates the session on completion.

---

## 5. Verification Results

- **ESLint on modified auth files** (`npx eslint src/lib/auth.ts src/app/_layout.tsx src/app/login.tsx src/app/signup.tsx src/app/forgot-password.tsx`): **Passed** (`ESLINT_EXIT=0`, 0 errors, 0 warnings).
- **Repo ESLint** (`npx expo lint`): **Passed** with exit code `0` (`0 errors, 6 warnings`; all 6 warnings are pre-existing `react-hooks/exhaustive-deps` in unrelated `coach/` and `member/` files).
- **TypeScript check** (`npx tsc --noEmit`): **0 errors** in all modified auth files (`src/lib/auth.ts`, `src/app/_layout.tsx`, `src/app/login.tsx`, `src/app/signup.tsx`, `src/app/forgot-password.tsx`, `src/app/index.tsx`, `src/lib/supabase.ts`). Pre-existing errors remain in `src/components/app-tabs.web.tsx` (1 `TS2322` error) and Deno edge functions under `supabase/functions/`.

---

## 6. Manual Steps Needed in Clerk / Supabase / Google Console

1. **Clerk Dashboard (`handy-camel-6730.clerk.accounts.dev`)**:
   - Under **Native applications**, ensure **Native API** is enabled.
   - Under **SSO Connections → Google**, ensure Google OAuth is enabled and configured.
   - Under **Paths / Redirect URLs**, ensure `kfit://login` (and `exp://**` if testing in Expo Go, plus `http://localhost:8081/login` for web) is allowed as a redirect URL.
   - Confirm your test accounts (e.g., `trainer@gmail.com`) exist in Clerk Users and have matching `email` and `role` (`admin` | `coach` | `member`) in Supabase `public.users` (`ahicsoctvqxcutjbvnfl`).
2. **Note on Native Development Build**:
   - Because `expo-secure-store` and `@clerk/expo` config plugins were added, rebuild your development client / EAS APK (`npx expo run:android` or `eas build --profile development`) before testing native OAuth (`kfit://login`), or use `npx expo start -c` for web / Expo Go testing.
