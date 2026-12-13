import { supabase } from "@/integrations/supabase/client";

const SMS_ENDPOINT = "/api/sms-api";
const PROD_SMS_FALLBACK = "https://farisshop.com/api/sms-api";

export async function invokeSmsApi(body: Record<string, unknown>): Promise<{ data: any; error: Error | null }> {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData?.session?.access_token;
    if (!token) {
      return { data: null, error: new Error("Admin session not found. Please login again.") };
    }

    const endpoint =
      typeof window !== "undefined" && window.location.hostname === "localhost"
        ? PROD_SMS_FALLBACK
        : SMS_ENDPOINT;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });

    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        data: json,
        error: new Error(json?.error || json?.message || `SMS API error (${res.status})`),
      };
    }

    return { data: json, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: err instanceof Error ? err : new Error(String(err || "SMS API request failed")),
    };
  }
}
