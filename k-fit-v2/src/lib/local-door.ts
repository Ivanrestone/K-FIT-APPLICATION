import AsyncStorage from "@react-native-async-storage/async-storage";

const PI_CACHE_KEY = "kfit_pi_base_url";
const PI_PORT = 5000;
const MDNS_BASE_URLS = [
  `http://chuy.local:${PI_PORT}`,
  `http://kfit-door.local:${PI_PORT}`,
] as const;

const UNLOCK_TIMEOUT_MS = 350;
const PING_TIMEOUT_MS = 250;
const DISCOVERY_BATCH_SIZE = 60;
const SUBNET_PREFIXES = [
  "192.168.1",
  "192.168.254",
  "192.168.100",
  "192.168.0",
] as const;

export interface UnlockDoorOptions {
  source?: string;
  memberName?: string;
  holdSeconds?: number;
}

export interface LocalDoorResult {
  unlocked: boolean;
  alreadyUnlocked?: boolean;
  status?: number;
  message?: string;
  baseUrl?: string;
  method?: "mdns" | "cache" | "discovery";
}

let discoveryInFlight: Promise<string | null> | null = null;

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort);
    }
  }

  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

async function postUnlock(
  baseUrl: string,
  options?: UnlockDoorOptions,
): Promise<{ ok: boolean; alreadyUnlocked?: boolean; status?: number; message?: string }> {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const payload: Record<string, string | number> = {
    source: options?.source ?? "admin_qr",
    member_name: options?.memberName ?? "",
  };
  if (typeof options?.holdSeconds === "number") {
    payload.hold_seconds = options.holdSeconds;
  }

  try {
    const response = await fetchWithTimeout(
      `${cleanBase}/unlock`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      UNLOCK_TIMEOUT_MS,
    );

    let message: string | undefined;
    try {
      const data = (await response.json()) as { message?: string };
      message = data?.message;
    } catch {
      // Ignore non-JSON body; HTTP status determines success.
    }

    if (response.status === 200) {
      return { ok: true, status: 200, message };
    }

    if (response.status === 429) {
      return {
        ok: true,
        alreadyUnlocked: true,
        status: 429,
        message: message || "Door is currently unlocked. Entry window active.",
      };
    }

    return { ok: false, status: response.status, message };
  } catch {
    return { ok: false };
  }
}

async function pingPi(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const response = await fetchWithTimeout(
      `${baseUrl}/ping`,
      { method: "GET" },
      PING_TIMEOUT_MS,
      signal,
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { service?: string };
    return data?.service === "kfit-door" ? baseUrl : null;
  } catch {
    return null;
  }
}

function firstTruthyInBatch(
  urls: string[],
  probe: (url: string, signal: AbortSignal) => Promise<string | null>,
): Promise<string | null> {
  return new Promise((resolve) => {
    if (urls.length === 0) {
      resolve(null);
      return;
    }

    const batchController = new AbortController();
    let remaining = urls.length;
    let settled = false;

    for (const url of urls) {
      probe(url, batchController.signal)
        .then((match) => {
          if (match && !settled) {
            settled = true;
            batchController.abort();
            resolve(match);
            return;
          }
          remaining -= 1;
          if (remaining === 0 && !settled) {
            settled = true;
            resolve(null);
          }
        })
        .catch(() => {
          remaining -= 1;
          if (remaining === 0 && !settled) {
            settled = true;
            resolve(null);
          }
        });
    }
  });
}

function buildDiscoveryCandidates(): string[] {
  const candidates: string[] = [];
  for (const prefix of SUBNET_PREFIXES) {
    for (let host = 1; host <= 254; host += 1) {
      candidates.push(`http://${prefix}.${host}:${PI_PORT}`);
    }
  }
  return candidates;
}

async function sweepSubnetsForPi(): Promise<string | null> {
  if (discoveryInFlight) {
    return discoveryInFlight;
  }

  discoveryInFlight = (async () => {
    const candidates = buildDiscoveryCandidates();
    for (let i = 0; i < candidates.length; i += DISCOVERY_BATCH_SIZE) {
      const batch = candidates.slice(i, i + DISCOVERY_BATCH_SIZE);
      const matched = await firstTruthyInBatch(batch, pingPi);
      if (matched) {
        try {
          await AsyncStorage.setItem(PI_CACHE_KEY, matched);
        } catch {
          // Non-fatal if AsyncStorage write fails.
        }
        return matched;
      }
    }
    return null;
  })();

  try {
    return await discoveryInFlight;
  } finally {
    discoveryInFlight = null;
  }
}

/**
 * Trigger the local Raspberry Pi door lock server (`lock_test4.py`) over LAN Wi-Fi
 * without any hardcoded IP address:
 * 1. Try mDNS hostnames (`http://chuy.local:5000`, then `http://kfit-door.local:5000`).
 * 2. Fallback to the last cached LAN IP in AsyncStorage (`kfit_pi_base_url`).
 * 3. Sweep common local subnets in parallel batches of 60 via `GET /ping`, cache the
 *    matched base URL, and immediately issue `POST /unlock`.
 */
export async function unlockDoorLocally(
  options?: UnlockDoorOptions,
): Promise<LocalDoorResult> {
  // 1. Try mDNS hostnames first
  for (const mdnsUrl of MDNS_BASE_URLS) {
    const res = await postUnlock(mdnsUrl, options);
    if (res.ok) {
      return {
        unlocked: true,
        alreadyUnlocked: res.alreadyUnlocked,
        status: res.status,
        message: res.message,
        baseUrl: mdnsUrl,
        method: "mdns",
      };
    }
  }

  // 2. Fallback to cached LAN IP
  let cachedUrl: string | null = null;
  try {
    cachedUrl = await AsyncStorage.getItem(PI_CACHE_KEY);
  } catch {
    cachedUrl = null;
  }

  if (cachedUrl) {
    const cleanCached = normalizeBaseUrl(cachedUrl);
    if (
      cleanCached &&
      !MDNS_BASE_URLS.includes(cleanCached as (typeof MDNS_BASE_URLS)[number])
    ) {
      const res = await postUnlock(cleanCached, options);
      if (res.ok) {
        return {
          unlocked: true,
          alreadyUnlocked: res.alreadyUnlocked,
          status: res.status,
          message: res.message,
          baseUrl: cleanCached,
          method: "cache",
        };
      }
    }
  }

  // 3. Parallel subnet auto-discovery via GET /ping
  const discoveredUrl = await sweepSubnetsForPi();
  if (!discoveredUrl) {
    return {
      unlocked: false,
      message: "Local Raspberry Pi door server not reachable on LAN",
    };
  }

  const res = await postUnlock(discoveredUrl, options);
  if (res.ok) {
    return {
      unlocked: true,
      alreadyUnlocked: res.alreadyUnlocked,
      status: res.status,
      message: res.message,
      baseUrl: discoveredUrl,
      method: "discovery",
    };
  }

  return {
    unlocked: false,
    status: res.status,
    message: res.message || "Discovered door server but unlock request failed",
    baseUrl: discoveredUrl,
  };
}
