import { supabase } from "@/integrations/supabase/client";

const CAPI_ENDPOINT = "/api/meta-capi";
const PROD_CAPI_FALLBACK = "https://farisshop.com/api/meta-capi";
const FBC_SESSION_KEY = "meta_fbc_cached";

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/** Capture fbclid early and format _fbc per Meta spec if cookie not yet set */
export function ensureFbcFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const existingCookie = readCookie("_fbc");
  if (existingCookie) return existingCookie;

  try {
    const params = new URLSearchParams(window.location.search);
    const fbclid = params.get("fbclid");
    if (fbclid) {
      const fbc = `fb.1.${Date.now()}.${fbclid}`;
      try {
        sessionStorage.setItem(FBC_SESSION_KEY, fbc);
      } catch {}
      try {
        const expires = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toUTCString();
        document.cookie = `_fbc=${encodeURIComponent(fbc)}; expires=${expires}; path=/; SameSite=Lax`;
      } catch {}
      return fbc;
    }
    return sessionStorage.getItem(FBC_SESSION_KEY);
  } catch {
    return null;
  }
}

export function getMetaBrowserUserData(): {
  fbp?: string;
  fbc?: string;
  external_id?: string;
} {
  if (typeof window === "undefined") return {};
  const fbp = readCookie("_fbp") || undefined;
  const fbc = ensureFbcFromUrl() || undefined;
  let external_id: string | undefined;
  try {
    external_id = localStorage.getItem("visitor-id") || undefined;
  } catch {}
  return { fbp, fbc, external_id };
}

export interface MetaCapiUserData {
  ph?: string;
  em?: string;
  fn?: string;
  ln?: string;
  ct?: string;
  country?: string;
  fbp?: string;
  fbc?: string;
  external_id?: string;
}

export async function sendMetaCapiEvent(params: {
  event_name: string;
  event_id?: string;
  event_source_url?: string;
  custom_data?: Record<string, unknown>;
  user_data?: MetaCapiUserData;
}): Promise<void> {
  if (typeof window === "undefined") return;

  const browserData = getMetaBrowserUserData();
  const payload = {
    event_name: params.event_name,
    event_id: params.event_id,
    event_source_url: params.event_source_url || window.location.href,
    custom_data: params.custom_data,
    user_data: {
      ...browserData,
      ...(params.user_data || {}),
    },
  };

  try {
    const res = await fetch(CAPI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    if (!res.ok && res.status !== 404) {
      console.warn(`CAPI ${params.event_name} status:`, res.status);
    }
  } catch (err) {
    console.warn(`CAPI ${params.event_name} failed:`, err);
  }
}

export interface MetaCapiTestResult {
  ok: boolean;
  pixel?: { id: string; name: string | null; is_unavailable: boolean };
  test_event_sent?: boolean;
  test_event_code_used?: string | null;
  result?: unknown;
  error?: string;
  message?: string;
  details?: unknown;
}

export async function testMetaCapiConnection(testEventCode?: string): Promise<MetaCapiTestResult> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) {
    return { ok: false, error: "Admin session not found. Please login again." };
  }

  const endpoint =
    typeof window !== "undefined" && window.location.hostname === "localhost"
      ? PROD_CAPI_FALLBACK
      : CAPI_ENDPOINT;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      mode: "test",
      test_event_code: testEventCode?.trim() || undefined,
      event_source_url: typeof window !== "undefined" ? window.location.href : "https://farisshop.com/",
    }),
  });

  const json = (await res.json().catch(() => null)) as MetaCapiTestResult | null;
  if (!json) {
    return { ok: false, error: `Unexpected server response (${res.status})` };
  }
  return json;
}
