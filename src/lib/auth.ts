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

export interface SupabaseUserProfile {
  id: string;
  role: string;
  first_name: string | null;
  last_name: string | null;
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
 * Looks up or upserts the Clerk-authenticated user's profile in Supabase `public.users`
 * by email so all role checks and database queries resolve to their Supabase UUID and role.
 */
export async function syncClerkProfile(
  clerkUserOverride?: ClerkUserLike | null,
): Promise<SupabaseUserProfile | null> {
  try {
    const clerk = clerkUserOverride ? null : await resolveClerk();
    const clerkUser: ClerkUserLike | null = clerkUserOverride ?? clerk?.user ?? null;
    if (!clerkUser) return null;

    const email = extractClerkEmail(clerkUser);
    if (!email) return null;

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
      first_name: string | null;
      last_name: string | null;
    };

    let { data: row } = (await admin
      .from("users")
      .select("id, email, role, first_name, last_name")
      .ilike("email", email)
      .limit(1)
      .maybeSingle()) as { data: UsersRow | null };

    if (!row) {
      const { data: insertedRow, error: insertError } = (await admin
        .from("users")
        .insert({
          email,
          role: "member",
          first_name: first || null,
          last_name: last || null,
        } as any)
        .select("id, email, role, first_name, last_name")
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
              role: "member",
            },
          })
          .catch(() => null);

        const { data: createdRow } = (await admin
          .from("users")
          .select("id, email, role, first_name, last_name")
          .ilike("email", email)
          .limit(1)
          .maybeSingle()) as { data: UsersRow | null };
        row = createdRow;
      } else if (insertError) {
        console.error(
          "syncClerkProfile: failed to create users row:",
          insertError,
        );
        return null;
      }
    } else {
      const updates: { first_name?: string; last_name?: string } = {};
      if (!row.first_name && first) updates.first_name = first;
      if (!row.last_name && last) updates.last_name = last;
      if (Object.keys(updates).length > 0) {
        await (admin.from("users") as any).update(updates).eq("id", row.id);
      }
    }

    if (!row) return null;

    const role = row.role || "member";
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

  const { getSupabaseClient, getServiceRoleClient } = await import("./supabase");
  const hasServiceRoleKey = Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY,
  );
  const client = hasServiceRoleKey
    ? getServiceRoleClient()
    : getSupabaseClient();

  const { data: userData } = (await client
    .from("users")
    .select("id, role, first_name, last_name")
    .ilike("email", email)
    .limit(1)
    .maybeSingle()) as {
    data: {
      id: string;
      role?: string;
      first_name?: string;
      last_name?: string;
    } | null;
  };

  const resolvedProfile = userData ?? (await syncClerkProfile(clerkUser));
  const metadataRole =
    typeof clerkUser.publicMetadata?.role === "string"
      ? clerkUser.publicMetadata.role
      : undefined;

  return {
    id: resolvedProfile?.id || clerkUser.id || "",
    clerk_id: clerkUser.id,
    email,
    user_metadata: {
      role: resolvedProfile?.role || metadataRole || "member",
      first_name:
        resolvedProfile?.first_name || clerkUser.firstName || undefined,
      last_name: resolvedProfile?.last_name || clerkUser.lastName || undefined,
    },
  };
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

  const role = user.user_metadata?.role || "member";

  if (role !== expected) {
    if (role === "admin") router.replace("/admin/dashboard");
    else if (role === "coach") router.replace("/coach/dashboard");
    else if (role === "member") router.replace("/member/dashboard");
    else router.replace("/login");

    return null;
  }

  return user;
}
