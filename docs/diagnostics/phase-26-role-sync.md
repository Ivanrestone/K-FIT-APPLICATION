# Phase 26 — Clerk Admin/Coach Role Sync & Verification Gate Bypass

## Summary of Changes

1. **Authoritative Clerk `publicMetadata.role` Sync (`src/lib/auth.ts`)**
   - Added `AppRole`, `normalizeRole()`, `extractClerkMetadataRole()`, `getRoleDashboardPath()`, `reloadClerkUser()`, and `redirectByRole()`.
   - Updated `syncClerkProfile()` to read `(clerkUser.publicMetadata?.role as string | undefined)?.trim().toLowerCase()` and treat `'admin'` and `'coach'` as authoritative:
     - When `publicMetadata.role` is `'admin'` or `'coach'`, `public.users` is inserted/updated (matched case-insensitively by email) with `role = 'admin' | 'coach'` and `approved = true`, `approved_at = <timestamp>`.
     - Handles the `auth.admin.createUser` fallback trigger (`handle_new_auth_user`) by ensuring `public.users` is updated to `role = metadataRole` and `approved = true` when the trigger defaults `approved` to `false`.
     - Skips creating a `public.members` row when `role === 'admin' || role === 'coach'`.
     - Merges `clerkUserOverride` with the live Clerk user so callers passing `{ email }` after `setActive()` still pick up `publicMetadata` from Clerk.
   - Updated `getCurrentUser()` to re-sync `public.users` if Clerk `publicMetadata.role` is `'admin'` or `'coach'` and the Supabase row is stale or unapproved, and to always return the authoritative `'admin'` or `'coach'` role in `user_metadata.role`.
   - Updated `requireRole()` and `src/app/login.tsx` to use the shared `getRoleDashboardPath()` and `redirectByRole()` helpers.

2. **Member Verification Gate & Route Guards (`src/lib/verification.ts`, `src/app/member/_layout.tsx`, `src/app/member/qr.tsx`)**
   - Updated `getApprovalStatus()` in `src/lib/verification.ts` to normalize `user?.publicMetadata?.role ?? user?.user_metadata?.role` and immediately return `'approved'` for `'admin'` and `'coach'`.
   - Updated `checkApproval()` in `src/app/member/_layout.tsx` (used on mount and by the **"I have been verified — Refresh"** button in `src/components/member/PendingVerification.tsx`) to reload the Clerk user (`reloadClerkUser()`), sync the Supabase profile (`syncClerkProfile()`), and redirect `'admin'` or `'coach'` users via `redirectByRole()` to `/admin/dashboard` or `/coach/dashboard`.
   - Updated `src/app/member/qr.tsx` so `'admin'` and `'coach'` users are redirected to their dashboards via `redirectByRole()` instead of querying `public.members`.

3. **Hardware & Check-In Files**
   - `src/app/admin/scan-qr.tsx`, `src/lib/local-door.ts`, `Raspberrypi/kiosk_relay.py`, and `Raspberrypi/lock_test4.py` were left untouched.

## Optional Supabase SQL Cleanup

If an existing admin or coach account was previously created in Supabase `public.users` with `role = 'member'`, `approved = false`, and an unwanted `public.members` row before this fix, you can run the following optional cleanup in the Supabase SQL Editor (replacing the email):

```sql
-- 1) Promote existing account in public.users and mark approved
UPDATE public.users
SET role = 'admin', -- or 'coach'
    approved = true,
    approved_at = COALESCE(approved_at, now())
WHERE lower(email) = lower('admin@example.com');

-- 2) Remove any stray public.members row for that admin/coach user
DELETE FROM public.members
WHERE id IN (
  SELECT id FROM public.users
  WHERE lower(email) = lower('admin@example.com')
    AND role IN ('admin', 'coach')
);
```
