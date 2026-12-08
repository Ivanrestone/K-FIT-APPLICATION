# Phase 26 — Sync Clerk Admin/Coach Metadata Role with Supabase & Bypass Pending Member Gate

## Trigger
When the user says **"build phase 26"**, execute this entire phase end-to-end without stopping unless a manual Supabase Dashboard action is required.

## Problem
When an admin user (with `"role": "admin"` set in Clerk `publicMetadata`) signs in, `syncClerkProfile()` in `src/lib/auth.ts` reads or creates their row in Supabase `public.users` with `role = 'member'` and `approved = false`. As a result, admin and coach accounts are routed to `/member/qr` and blocked by the **"Account Pending Verification"** screen.

## Agent Execution Instructions
1. **Inspect Role Sync & Verification Guards**
   - Read `src/lib/auth.ts` (`syncClerkProfile`, `getCurrentUser`, `redirectByRole`, `requireRole`), `src/lib/verification.ts`, `src/app/login.tsx`, `src/app/member/qr.tsx`, and any layout guards under `src/app/admin/`, `src/app/coach/`, and `src/app/member/`.
   - Check `supabase/migrations/20261114000000_member_verification.sql` and `supabase/migrations/20261123000000_member_login_tracking.sql` to see how `public.users.role` and `public.users.approved` are structured and enforced.

2. **Make Clerk `publicMetadata.role` Authoritative for Admin & Coach (`src/lib/auth.ts`)**
   - Read `(clerkUser.publicMetadata?.role as string | undefined)?.trim().toLowerCase()` and normalize valid roles (`'admin' | 'coach' | 'member'`).
   - When Clerk `publicMetadata.role` is `'admin'` or `'coach'`:
     - Sync `public.users` in Supabase (matching by email case-insensitively) so `role` is updated to `'admin'` or `'coach'` and `approved` is set to `true` (using the service role client if available so RLS does not block the update).
     - Do not create or require a `public.members` row when `role === 'admin' || role === 'coach'`.
     - Ensure `getCurrentUser()` and `redirectByRole()` always honor Clerk `publicMetadata.role` (`'admin'` or `'coach'`) even if Supabase `public.users` previously held `'member'`, routing immediately to `/admin/dashboard` or `/coach/dashboard`.

3. **Prevent Member Verification Gate From Blocking Admin & Coach (`src/lib/verification.ts` & Guards)**
   - Update `src/lib/verification.ts` and any member/verification screen checks so users with `role === 'admin'` or `role === 'coach'` are automatically treated as verified (`approved = true`) and are never redirected to `/member/qr`.
   - Ensure the **"I HAVE BEEN VERIFIED — REFRESH"** button re-syncs the user's Clerk metadata and Supabase profile and routes via `redirectByRole()` if their role was updated to `'admin'` or `'coach'`.

4. **Keep Hardware & Check-In Files Untouched**
   - Leave `src/app/admin/scan-qr.tsx` (`scan_member_checkin`), `src/lib/local-door.ts`, `Raspberrypi/kiosk_relay.py`, and `Raspberrypi/lock_test4.py` untouched.

5. **Lint, Typecheck & Report**
   - Run `npx eslint` on all modified files, plus `npx expo lint` and `npx tsc --noEmit`, confirming 0 new errors.
   - Write a brief summary of the changes and any optional Supabase SQL cleanup in `docs/diagnostics/phase-26-role-sync.md`.