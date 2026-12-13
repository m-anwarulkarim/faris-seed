import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const hashValue = async (val: string) => {
  const data = new TextEncoder().encode(val.trim().toLowerCase());
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

function normalizeBDPhone(raw: string): string {
  const digits = String(raw || "").replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("880")) return digits;
  if (digits.startsWith("0")) return "880" + digits.slice(1);
  if (digits.length === 10 && digits.startsWith("1")) return "880" + digits;
  return digits;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { event_name, event_id, custom_data, user_data, event_source_url } = await req.json();

    if (!event_name) {
      return new Response(JSON.stringify({ error: "event_name is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const { data: settings } = await supabase
      .from("app_settings")
      .select("key, value")
      .in("key", ["meta_pixel_id", "meta_capi_token", "meta_test_event_code"]);

    const settingsMap: Record<string, string> = {};
    settings?.forEach((r: { key: string; value: string }) => {
      settingsMap[r.key] = r.value;
    });

    const pixelId = settingsMap["meta_pixel_id"] || Deno.env.get("META_PIXEL_ID");
    const capiToken = settingsMap["meta_capi_token"] || Deno.env.get("META_CAPI_TOKEN");
    const testEventCode = settingsMap["meta_test_event_code"];

    if (!pixelId || !capiToken) {
      return new Response(JSON.stringify({ ok: true, skipped: "capi_not_configured" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const rawUserData = user_data || {};
    const hashedUserData: Record<string, unknown> = {};

    if (rawUserData.ph) {
      const phone = normalizeBDPhone(rawUserData.ph);
      if (phone.length >= 10) hashedUserData.ph = [await hashValue(phone)];
    }
    if (rawUserData.fn) {
      const parts = String(rawUserData.fn).trim().split(/\s+/).filter(Boolean);
      if (parts.length > 0) hashedUserData.fn = [await hashValue(parts[0])];
      if (!rawUserData.ln && parts.length > 1) {
        hashedUserData.ln = [await hashValue(parts.slice(1).join(" "))];
      }
    }
    if (rawUserData.ln) hashedUserData.ln = [await hashValue(rawUserData.ln)];
    if (rawUserData.em) hashedUserData.em = [await hashValue(rawUserData.em)];
    if (rawUserData.ct) hashedUserData.ct = [await hashValue(rawUserData.ct)];
    if (rawUserData.external_id) hashedUserData.external_id = [await hashValue(rawUserData.external_id)];
    hashedUserData.country = [await hashValue(rawUserData.country || "bd")];

    if (rawUserData.fbp) hashedUserData.fbp = rawUserData.fbp;
    if (rawUserData.fbc) hashedUserData.fbc = rawUserData.fbc;

    const clientIp =
      req.headers.get("cf-connecting-ip") ||
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      null;
    const clientUa = req.headers.get("user-agent") || null;

    if (clientIp) hashedUserData.client_ip_address = clientIp;
    if (clientUa) hashedUserData.client_user_agent = clientUa;

    const eventData: Record<string, unknown> = {
      event_name,
      event_time: Math.floor(Date.now() / 1000),
      action_source: "website",
      event_source_url: event_source_url || "",
      user_data: hashedUserData,
    };

    if (event_id) eventData.event_id = event_id;
    if (custom_data) eventData.custom_data = custom_data;

    const fbResponse = await fetch(
      `https://graph.facebook.com/v21.0/${pixelId}/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: [eventData],
          access_token: capiToken,
          ...(testEventCode ? { test_event_code: testEventCode } : {}),
        }),
      }
    );

    const fbResult = await fbResponse.json();
    if (!fbResponse.ok) {
      console.error("Facebook CAPI error:", fbResult);
      return new Response(JSON.stringify({ error: "Facebook API error", details: fbResult }), {
        status: fbResponse.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ success: true, result: fbResult }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("CAPI edge function error:", error);
    const msg = error instanceof Error ? error.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
