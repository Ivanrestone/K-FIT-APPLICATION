import { getClerkInstance, isClerkAPIResponseError } from "@clerk/expo";
import { router } from "expo-router";
import { Platform } from "react-native";

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface SignupCredentials {
  email: string;
  password: string;
  data?: {
    first_name?: string;
    last_name?: string;
  };
}

export interface AuthResponse {
  success: boolean;
  error?: string;
  data?: any;
  redirecting?: boolean;
}

export interface ClerkUserLike {
  id?: string;
  primaryEmailAddress?: { emailAddress?: string | null } | null;
  emailAddresses?: { emailAddress?: string | null }[];
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  publicMetadata?: Record<string, unknown>;
}

export type AppRole = "admin" | "coach" | "member";

export interface SupabaseUserProfile {
  id: string;
  role: AppRole;
  first_name: string | null;
  last_name: string | null;
}

export function normalizeRole(value: unknown): AppRole | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "admin" ||
    normalized === "coach" ||
    normalized === "member"
  ) {
    return normalized;
  }
  return null;
}

export function extractClerkMetadataRole(
  clerkUser: ClerkUserLike | null | undefined,
): AppRole | null {
  return normalizeRole(clerkUser?.publicMetadata?.role);
}

export function getRoleDashboardPath(
  role: AppRole,
): "/admin/dashboard" | "/coach/dashboard" | "/member/dashboard" {
  if (role === "admin") return "/admin/dashboard";
  if (role === "coach") return "/coach/dashboard";
  return "/member/dashboard";
}

let activeClerkInstance: any = null;

export function setClerkInstance(clerk: any) {
  activeClerkInstance = clerk;
}

export function formatClerkError(error: unknown, fallback: string): string {
  if (isClerkAPIResponseError(error)) {
    const first = error.errors?.[0];
    if (first?.longMessage) return first.longMessage;
    if (first?.message) return first.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "errors" in error) {
    const errs = (error as { errors?: { longMessage?: string; message?: string }[] }).errors;
    const first = errs?.[0];
    if (first?.longMessage) return first.longMessage;
    if (first?.message) return first.message;
  }
  return fallback;
}

async function resolveClerk(): Promise<any | null> {
  if (activeClerkInstance) {
    if (typeof activeClerkInstance.load === "function" && !activeClerkInstance.loaded) {
      await activeClerkInstance.load();
    }
    return activeClerkInstance;
  }

  if (Platform.OS === "web" && typeof window !== "undefined") {
    const webClerk = (window as { Clerk?: any }).Clerk;
    if (webClerk) {
      if (typeof webClerk.load === "function" && !webClerk.loaded) {
        await webClerk.load();
      }
      return webClerk;
    }
    return null;
  }

  const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!publishableKey) return null;

  const instance = getClerkInstance({ publishableKey });
  if (typeof instance.load === "function" && !instance.loaded) {
    await instance.load();
  }
  return instance;
}

function extractClerkEmail(clerkUser: ClerkUserLike | null | undefined): string | null {
  const raw =
    clerkUser?.primaryEmailAddress?.emailAddress ||
    clerkUser?.emailAddresses?.[0]?.emailAddress ||
    clerkUser?.email ||
    null;
  return raw ? raw.trim().toLowerCase() : null;
}

/**
 * Extracts query and hash parameters from an OAuth redirect URL.
 */
export function extractAuthParams(url: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!url) return params;

  const hashIndex = url.indexOf("#");
  const queryIndex = url.indexOf("?");

  if (queryIndex !== -1) {
    const queryEnd = hashIndex !== -1 && hashIndex > queryIndex ? hashIndex : url.length;
    const queryString = url.slice(queryIndex + 1, queryEnd);
    new URLSearchParams(queryString).forEach((value, key) => {
      params[key] = value;
    });
  }

  if (hashIndex !== -1) {
    const fragment = url.slice(hashIndex + 1);
    new URLSearchParams(fragment).forEach((value, key) => {
      params[key] = value;
    });
  }

  return params;
}

/**
 * Extracts any OAuth error message present in a redirect URL.
 */
export function getOAuthErrorFromUrl(url: string): string | null {
  const params = extractAuthParams(url);
  return params.error_description || params.error || null;
}

/**
 * Reloads the active Clerk user so fresh `publicMetadata` changes are picked up.
 */
export async function reloadClerkUser(): Promise<ClerkUserLike | null> {
  try {
    const clerk = await resolveClerk();
    const user = clerk?.user;
    if (!user) return null;
    if (typeof user.reload === "function") {
      await user.reload();
    }
    return clerk?.user ?? user;
  } catch (error) {
    console.warn("reloadClerkUser failed:", error);
    return null;
  }
}

/**
 * Looks up or upserts the Clerk-authenticated user's profile in Supabase `public.users`
 * by email so all role checks and database queries resolve to their Supabase UUID and role.
 * Clerk `publicMetadata.role` ('admin' | 'coach') is authoritative and forces `approved = true`.
 */
export async function syncClerkProfile(
  clerkUserOverride?: ClerkUserLike | null,
): Promise<SupabaseUserProfile | null> {
  try {
    const needsClerkResolve =
      !clerkUserOverride ||
      !clerkUserOverride.id ||
      clerkUserOverride.publicMetadata === undefined;
    const clerk = needsClerkResolve ? await resolveClerk() : null;
    const liveUser: ClerkUserLike | null = clerk?.user ?? null;
    const clerkUser: ClerkUserLike | null = clerkUserOverride
      ? {
          ...liveUser,
          ...clerkUserOverride,
          publicMetadata:
            clerkUserOverride.publicMetadata ?? liveUser?.publicMetadata,
        }
      : liveUser;
    if (!clerkUser) return null;

    const email = extractClerkEmail(clerkUser);
    if (!email) return null;

    const metadataRole = extractClerkMetadataRole(clerkUser);
    const isPrivilegedMetadataRole =
      metadataRole === "admin" || metadataRole === "coach";
    const initialRole: AppRole = metadataRole ?? "member";

    let first = clerkUser.firstName?.trim() || "";
    let last = clerkUser.lastName?.trim() || "";
    if (!first && !last && clerkUser.fullName) {
      const parts = clerkUser.fullName.trim().split(/\s+/).filter(Boolean);
      first = parts[0] || "";
      last = parts.slice(1).join(" ");
    }

    const { getSupabaseClient, getServiceRoleClient } =
      await import("./supabase");
    const hasServiceRoleKey = Boolean(
      process.env.EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY,
    );
    const admin = hasServiceRoleKey
      ? getServiceRoleClient()
      : getSupabaseClient();

    type UsersRow = {
      id: string;
      email: string | null;
      role: string | null;
      approved?: boolean | null;
      first_name: string | null;
      last_name: string | null;
    };

    let { data: row } = (await admin
      .from("users")
      .select("id, email, role, approved, first_name, last_name")
      .ilike("email", email)
      .limit(1)
      .maybeSingle()) as { data: UsersRow | null };

    if (!row) {
      const nowIso = new Date().toISOString();
      const { data: insertedRow, error: insertError } = (await admin
        .from("users")
        .insert({
          email,
          role: initialRole,
          first_name: first || null,
          last_name: last || null,
          ...(isPrivilegedMetadataRole
            ? { approved: true, approved_at: nowIso }
            : {}),
        } as any)
        .select("id, email, role, approved, first_name, last_name")
        .maybeSingle()) as { data: UsersRow | null; error: any };

      if (!insertError && insertedRow) {
        row = insertedRow;
      } else if (hasServiceRoleKey) {
        // Fallback when public.users.id references auth.users(id) via trigger
        await (admin as any).auth.admin
          .createUser({
            email,
            email_confirm: true,
            user_metadata: {
              first_name: first || undefined,
              last_name: last || undefined,
              role: initialRole,
            },
          })
          .catch(() => null);

        const { data: createdRow } = (await admin
          .from("users")
          .select("id, email, role, approved, first_name, last_name")
          .ilike("email", email)
          .limit(1)
          .maybeSingle()) as { data: UsersRow | null };
        row = createdRow;

        if (
          row &&
          isPrivilegedMetadataRole &&
          (normalizeRole(row.role) !== metadataRole || row.approved !== true)
        ) {
          await (admin.from("users") as any)
            .update({
              role: metadataRole,
              approved: true,
              approved_at: nowIso,
            })
            .eq("id", row.id);
          row = { ...row, role: metadataRole, approved: true };
        }
      } else if (insertError) {
        console.error(
          "syncClerkProfile: failed to create users row:",
          insertError,
        );
        return null;
      }
    } else {
      const updates: Record<string, unknown> = {};
      if (!row.first_name && first) updates.first_name = first;
      if (!row.last_name && last) updates.last_name = last;
      if (isPrivilegedMetadataRole) {
        if (normalizeRole(row.role) !== metadataRole) {
          updates.role = metadataRole;
        }
        if (row.approved !== true) {
          updates.approved = true;
          updates.approved_at = new Date().toISOString();
        }
      }
      if (Object.keys(updates).length > 0) {
        const { error: updateError } = await (admin.from("users") as any)
          .update(updates)
          .eq("id", row.id);
        if (updateError) {
          console.warn(
            "syncClerkProfile: failed to update users row:",
            updateError,
          );
        } else {
          row = {
            ...row,
            ...(updates.role ? { role: updates.role as string } : {}),
            ...(updates.approved !== undefined
              ? { approved: updates.approved as boolean }
              : {}),
          };
        }
      }
    }

    if (!row) return null;

    const role: AppRole = isPrivilegedMetadataRole
      ? metadataRole
      : normalizeRole(row.role) ?? metadataRole ?? "member";

    if (role !== "admin" && role !== "coach") {
      const { data: memberRow } = await admin
        .from("members")
        .select("id")
        .eq("id", row.id)
        .maybeSingle();

      if (!memberRow) {
        const { error: memberError } = await admin
          .from("members")
          .insert({ id: row.id } as any);
        if (memberError) {
          console.error(
            "syncClerkProfile: failed to create members row:",
            memberError,
          );
        }
      }
    }

    if (role !== "admin") {
      await (admin.from("users") as any)
        .update({ last_login_at: new Date().toISOString() })
        .eq("id", row.id);
    }

    return {
      id: row.id,
      role,
      first_name: row.first_name || first || null,
      last_name: row.last_name || last || null,
    };
  } catch (error) {
    console.error("syncClerkProfile failed:", error);
    return null;
  }
}

export async function syncOAuthProfile(): Promise<void> {
  await syncClerkProfile();
}

export async function resetPassword(email: string): Promise<AuthResponse> {
  try {
    const normalizedEmail = email.trim().toLowerCase();
    const clerk = await resolveClerk();
    const signInResource = clerk?.client?.signIn;
    if (!signInResource || typeof signInResource.create !== "function") {
      return {
        success: false,
        error: "Use the Forgot Password screen to reset your password.",
      };
    }

    await signInResource.create({
      strategy: "reset_password_email_code",
      identifier: normalizedEmail,
    });
    return { success: true };
  } catch (error: unknown) {
    return {
      success: false,
      error: formatClerkError(error, "Reset password failed"),
    };
  }
}

export async function logout(): Promise<AuthResponse> {
  try {
    const clerk = await resolveClerk();
    if (clerk && typeof clerk.signOut === "function") {
      await clerk.signOut();
    }
    return { success: true };
  } catch (error: unknown) {
    return {
      success: false,
      error: formatClerkError(error, "Logout failed"),
    };
  }
}

export async function getCurrentUser() {
  const clerk = await resolveClerk();
  const clerkUser: ClerkUserLike | null = clerk?.user ?? null;
  if (!clerkUser) return null;

  const email = extractClerkEmail(clerkUser);
  if (!email) return null;

  const metadataRole = extractClerkMetadataRole(clerkUser);
  const isPrivilegedMetadataRole =
    metadataRole === "admin" || metadataRole === "coach";

  const { getSupabaseClient, getServiceRoleClient } = await import("./supabase");
  const hasServiceRoleKey = Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY,
  );
  const client = hasServiceRoleKey
    ? getServiceRoleClient()
    : getSupabaseClient();

  const { data: userData } = (await client
    .from("users")
    .select("id, role, approved, first_name, last_name")
    .ilike("email", email)
    .limit(1)
    .maybeSingle()) as {
    data: {
      id: string;
      role?: string;
      approved?: boolean;
      first_name?: string;
      last_name?: string;
    } | null;
  };

  const needsRoleSync =
    !userData ||
    (isPrivilegedMetadataRole &&
      (normalizeRole(userData.role) !== metadataRole ||
        userData.approved !== true));

  const resolvedProfile = needsRoleSync
    ? await syncClerkProfile(clerkUser)
    : userData;

  const authoritativeRole: AppRole = isPrivilegedMetadataRole
    ? metadataRole
    : normalizeRole(resolvedProfile?.role) ?? metadataRole ?? "member";

  return {
    id: resolvedProfile?.id || userData?.id || clerkUser.id || "",
    clerk_id: clerkUser.id,
    email,
    user_metadata: {
      role: authoritativeRole,
      first_name:
        resolvedProfile?.first_name || clerkUser.firstName || undefined,
      last_name: resolvedProfile?.last_name || clerkUser.lastName || undefined,
    },
  };
}

export async function redirectByRole(
  userOverride?: ClerkUserLike | null,
): Promise<AppRole | null> {
  const syncedProfile = await syncClerkProfile(userOverride);
  const user = await getCurrentUser();
  if (!syncedProfile && !user) {
    router.replace("/login");
    return null;
  }

  const metadataRole = extractClerkMetadataRole(userOverride);
  const resolvedRole: AppRole =
    metadataRole === "admin" || metadataRole === "coach"
      ? metadataRole
      : normalizeRole(user?.user_metadata?.role) ??
        normalizeRole(syncedProfile?.role) ??
        "member";

  router.replace(getRoleDashboardPath(resolvedRole));
  return resolvedRole;
}

export async function getSession() {
  const clerk = await resolveClerk();
  return clerk?.session ?? null;
}

export async function requireRole(
  expected: "admin" | "coach" | "member",
): Promise<any | null> {
  const user = await getCurrentUser();

  if (!user) {
    router.replace("/login");
    return null;
  }

  const role = normalizeRole(user.user_metadata?.role) ?? "member";

  if (role !== expected) {
    router.replace(getRoleDashboardPath(role));
    return null;
  }

  return user;
}
