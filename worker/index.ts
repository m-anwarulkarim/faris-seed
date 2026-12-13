interface Env {
  ASSETS: {
    fetch: (request: Request) => Promise<Response>;
  };
  SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

const DEFAULT_SUPABASE_URL = "https://nubvbenwbrytvzqeysxr.supabase.co";
const DEFAULT_PUBLISHABLE_KEY = "sb_publishable_pOKowQfGx75riR3as_3LWw_xzglGE-g";
const SITE = "https://farisshop.com";
const META_GRAPH_VERSION = "v21.0";

const ALLOWED_EVENTS = new Set([
  "PageView",
  "ViewContent",
  "AddToCart",
  "InitiateCheckout",
  "Purchase",
  "Lead",
  "Contact",
  "Search",
  "AddToWishlist",
  "AddPaymentInfo",
  "CompleteRegistration",
]);

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
    "Vary": "Origin",
  };
}

function jsonResponse(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(req),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const normalized = value.trim().toLowerCase();
  const data = new TextEncoder().encode(normalized);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeBDPhoneForMeta(raw: string): string {
  const digits = String(raw || "").replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("880")) return digits;
  if (digits.startsWith("0")) return "880" + digits.slice(1);
  if (digits.length === 10 && digits.startsWith("1")) return "880" + digits;
  return digits;
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name && val) {
      try {
        out[name] = decodeURIComponent(val);
      } catch {
        out[name] = val;
      }
    }
  }
  return out;
}

function extractFbclid(sourceUrl?: string): string | null {
  if (!sourceUrl) return null;
  try {
    const u = new URL(sourceUrl);
    return u.searchParams.get("fbclid");
  } catch {
    return null;
  }
}

async function fetchMetaSettings(env: Env): Promise<{
  pixelId: string;
  capiToken: string;
  testEventCode: string;
  hasServiceKey: boolean;
}> {
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const serviceKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || "";

  if (!serviceKey) {
    return { pixelId: "", capiToken: "", testEventCode: "", hasServiceKey: false };
  }

  const headers: Record<string, string> = { apikey: serviceKey };
  if (!serviceKey.startsWith("sb_")) {
    headers.Authorization = `Bearer ${serviceKey}`;
  }
  const res = await fetch(
    `${supabaseUrl}/rest/v1/app_settings?key=in.(meta_pixel_id,meta_capi_token,meta_test_event_code)&select=key,value`,
    { headers }
  );

  if (!res.ok) {
    throw new Error(`Supabase settings read failed (${res.status})`);
  }

  const rows = (await res.json()) as Array<{ key: string; value: string }>;
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }

  return {
    pixelId: (map.meta_pixel_id || "").trim(),
    capiToken: (map.meta_capi_token || "").trim(),
    testEventCode: (map.meta_test_event_code || "").trim(),
    hasServiceKey: true,
  };
}

async function verifyAdminAuth(req: Request, env: Env): Promise<boolean> {
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const pubKey = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || DEFAULT_PUBLISHABLE_KEY;
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/is_admin_or_moderator`, {
      method: "POST",
      headers: {
        apikey: pubKey,
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!res.ok) return false;
    const isAdmin = await res.json();
    return isAdmin === true;
  } catch {
    return false;
  }
}

async function handleMetaCapi(req: Request, env: Env): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }

  if (req.method !== "POST") {
    return jsonResponse(req, { error: "Method not allowed" }, 405);
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, { ok: false, error: "Invalid JSON body" }, 400);
  }

  const mode = body?.mode === "test" ? "test" : "event";
  if (mode === "test") {
    const isAdmin = await verifyAdminAuth(req, env);
    if (!isAdmin) {
      return jsonResponse(req, { ok: false, error: "Unauthorized: admin session required" }, 401);
    }
  }

  let settings: Awaited<ReturnType<typeof fetchMetaSettings>>;
  try {
    settings = await fetchMetaSettings(env);
  } catch (err: any) {
    const status = mode === "test" ? 500 : 200;
    return jsonResponse(req, { ok: false, error: err?.message || "Failed to load settings" }, status);
  }

  if (!settings.hasServiceKey) {
    if (mode === "test") {
      return jsonResponse(
        req,
        {
          ok: false,
          error: "missing_server_env",
          message: "Worker environment missing SUPABASE_SECRET_KEY",
        },
        500
      );
    }
    return jsonResponse(req, { ok: false, skipped: "missing_server_env" }, 200);
  }

  const pixelId = settings.pixelId;
  const capiToken = settings.capiToken;

  if (!pixelId || !capiToken) {
    if (mode === "test") {
      return jsonResponse(
        req,
        {
          ok: false,
          error: "capi_not_configured",
          message: "Meta Pixel ID ও Conversions API Token উভয়ই আগে সেভ করুন।",
          hasPixelId: Boolean(pixelId),
          hasCapiToken: Boolean(capiToken),
        },
        400
      );
    }
    return jsonResponse(req, { ok: true, skipped: "capi_not_configured" }, 200);
  }

  // Test / Verify mode triggered from Admin Panel TrackingDialog
  if (mode === "test") {
    // 1. Verify Pixel ID & Token via Graph API
    const verifyRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}?fields=id,name,is_unavailable&access_token=${encodeURIComponent(capiToken)}`
    );
    const verifyJson = (await verifyRes.json()) as any;
    if (!verifyRes.ok || verifyJson?.error) {
      return jsonResponse(
        req,
        {
          ok: false,
          stage: "token_verification",
          error: verifyJson?.error?.message || "Meta Graph API verification failed",
          details: verifyJson?.error || verifyJson,
        },
        400
      );
    }

    const overrideTestCode = typeof body?.test_event_code === "string" ? body.test_event_code.trim() : "";
    const testCode = overrideTestCode || settings.testEventCode;

    // 2. If test_event_code is present, also send a real test PageView event so admin sees it in Events Manager
    let testEventResult: any = null;
    if (testCode) {
      const clientIp = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined;
      const clientUa = req.headers.get("user-agent") || undefined;
      const evPayload = {
        data: [
          {
            event_name: "PageView",
            event_time: Math.floor(Date.now() / 1000),
            event_id: `admin_test_${Date.now()}`,
            action_source: "website",
            event_source_url: body?.event_source_url || `${SITE}/`,
            user_data: {
              ...(clientIp ? { client_ip_address: clientIp } : {}),
              ...(clientUa ? { client_user_agent: clientUa } : {}),
              country: [await sha256Hex("bd")],
            },
          },
        ],
        test_event_code: testCode,
        access_token: capiToken,
      };

      const sendRes = await fetch(
        `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(evPayload),
        }
      );
      testEventResult = await sendRes.json();
      if (!sendRes.ok || testEventResult?.error) {
        return jsonResponse(
          req,
          {
            ok: false,
            stage: "send_test_event",
            pixel: verifyJson,
            error: testEventResult?.error?.message || "Failed to send test event",
            details: testEventResult?.error || testEventResult,
          },
          400
        );
      }
    }

    return jsonResponse(req, {
      ok: true,
      pixel: {
        id: verifyJson.id,
        name: verifyJson.name || null,
        is_unavailable: Boolean(verifyJson.is_unavailable),
      },
      test_event_sent: Boolean(testCode),
      test_event_code_used: testCode || null,
      result: testEventResult,
    });
  }

  // Normal tracking event
  const eventName = String(body?.event_name || "").trim();
  if (!eventName || (!ALLOWED_EVENTS.has(eventName) && eventName.length > 64)) {
    return jsonResponse(req, { ok: false, error: "Invalid event_name" }, 400);
  }

  const rawUserData = (body?.user_data && typeof body.user_data === "object") ? body.user_data : {};
  const userData: Record<string, unknown> = {};

  // Phone -> 8801XXXXXXXXX -> SHA-256 array
  if (rawUserData.ph) {
    const normalizedPhone = normalizeBDPhoneForMeta(String(rawUserData.ph));
    if (normalizedPhone.length >= 10) {
      userData.ph = [await sha256Hex(normalizedPhone)];
    }
  }

  // Name: split full name into first & last if ln wasn't provided explicitly
  if (rawUserData.fn) {
    const parts = String(rawUserData.fn).trim().split(/\s+/).filter(Boolean);
    if (parts.length > 0) userData.fn = [await sha256Hex(parts[0])];
    if (!rawUserData.ln && parts.length > 1) {
      userData.ln = [await sha256Hex(parts.slice(1).join(" "))];
    }
  }
  if (rawUserData.ln) {
    userData.ln = [await sha256Hex(String(rawUserData.ln))];
  }
  if (rawUserData.em) {
    userData.em = [await sha256Hex(String(rawUserData.em))];
  }
  if (rawUserData.ct) {
    userData.ct = [await sha256Hex(String(rawUserData.ct))];
  }
  if (rawUserData.external_id) {
    userData.external_id = [await sha256Hex(String(rawUserData.external_id))];
  }
  userData.country = [await sha256Hex(String(rawUserData.country || "bd"))];

  // Extract _fbp and _fbc from payload OR cookies OR fbclid query param (NOT hashed per Meta CAPI spec)
  const cookies = parseCookies(req.headers.get("cookie"));
  const fbp = String(rawUserData.fbp || cookies._fbp || "").trim();
  let fbc = String(rawUserData.fbc || cookies._fbc || "").trim();
  if (!fbc) {
    const fbclid = extractFbclid(body?.event_source_url);
    if (fbclid) fbc = `fb.1.${Date.now()}.${fbclid}`;
  }
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;

  const clientIp = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
  const clientUa = req.headers.get("user-agent") || "";
  if (clientIp) userData.client_ip_address = clientIp;
  if (clientUa) userData.client_user_agent = clientUa;

  // Sanitize custom_data
  let customData: Record<string, unknown> | undefined;
  if (body?.custom_data && typeof body.custom_data === "object") {
    const cd = { ...body.custom_data } as Record<string, unknown>;
    if (cd.value !== undefined && cd.value !== null) {
      const numericVal = Number(cd.value);
      if (Number.isFinite(numericVal) && numericVal >= 0) {
        cd.value = numericVal;
        if (!cd.currency) cd.currency = "BDT";
      } else {
        delete cd.value;
      }
    }
    if (Array.isArray(cd.content_ids)) {
      cd.content_ids = cd.content_ids.map((id) => String(id).trim()).filter(Boolean);
      if ((cd.content_ids as string[]).length === 0) delete cd.content_ids;
      else if (!cd.content_type) cd.content_type = "product";
    }
    customData = Object.keys(cd).length > 0 ? cd : undefined;
  }

  const eventPayload: Record<string, unknown> = {
    event_name: eventName,
    event_time: Math.floor(Date.now() / 1000),
    action_source: "website",
    event_source_url: typeof body?.event_source_url === "string" ? body.event_source_url : `${SITE}/`,
    user_data: userData,
  };
  if (body?.event_id) eventPayload.event_id = String(body.event_id);
  if (customData) eventPayload.custom_data = customData;

  const fbBody: Record<string, unknown> = {
    data: [eventPayload],
    access_token: capiToken,
  };
  if (settings.testEventCode) {
    fbBody.test_event_code = settings.testEventCode;
  }

  const fbResponse = await fetch(
    `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fbBody),
    }
  );

  const fbResult = await fbResponse.json();
  if (!fbResponse.ok) {
    console.error("Meta CAPI error:", fbResult);
    return jsonResponse(req, { ok: false, error: "Facebook API error", details: fbResult }, fbResponse.status);
  }

  return jsonResponse(req, { ok: true, result: fbResult }, 200);
}

function xmlEscape(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

async function handleCatalogFeed(format: "xml" | "csv", env: Env): Promise<Response> {
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || DEFAULT_PUBLISHABLE_KEY;

  const catHeaders: Record<string, string> = { apikey: supabaseKey };
  if (!supabaseKey.startsWith("sb_")) {
    catHeaders.Authorization = `Bearer ${supabaseKey}`;
  }
  const res = await fetch(
    `${supabaseUrl}/rest/v1/products?is_hidden=eq.false&select=id,name,slug,short_description,full_description,product_image,regular_price,offer_price,stock,category,sku,stock_status_override&order=created_at.desc`,
    { headers: catHeaders }
  );

  if (!res.ok) {
    return new Response("Failed to fetch products", { status: 500 });
  }

  const products = (await res.json()) as any[];

  const rows = products.map((p) => {
    const price = Number(p.offer_price || p.regular_price || 0);
    const link = `${SITE}/product/${p.slug || p.id}`;
    const image = p.product_image?.startsWith("http")
      ? p.product_image
      : `${SITE}${p.product_image || ""}`;
    const availability =
      p.stock_status_override === "out_of_stock"
        ? "out of stock"
        : p.stock_status_override === "in_stock" || p.stock_status_override === "low_stock"
          ? "in stock"
          : (p.stock ?? 0) > 0
            ? "in stock"
            : "out of stock";
    const description = (p.short_description || p.full_description || p.name || "")
      .replace(/<[^>]+>/g, "")
      .slice(0, 4900);

    return {
      id: p.sku || p.id,
      title: (p.name || "Product").slice(0, 150),
      description,
      availability,
      condition: "new",
      price: `${price.toFixed(2)} BDT`,
      link,
      image_link: image,
      brand: "Faris Seed",
      product_type: p.category || "Flower Seeds",
      google_product_category: "Home & Garden > Plants > Seeds",
    };
  });

  if (format === "csv") {
    const headers = [
      "id", "title", "description", "availability", "condition",
      "price", "link", "image_link", "brand", "product_type", "google_product_category",
    ];
    const csv = [
      headers.join(","),
      ...rows.map((r) => headers.map((h) => csvEscape((r as any)[h])).join(",")),
    ].join("\n");

    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      },
    });
  }

  const items = rows
    .map(
      (r) => `    <item>
      <g:id>${xmlEscape(r.id)}</g:id>
      <g:title>${xmlEscape(r.title)}</g:title>
      <g:description>${xmlEscape(r.description)}</g:description>
      <g:availability>${xmlEscape(r.availability)}</g:availability>
      <g:condition>${xmlEscape(r.condition)}</g:condition>
      <g:price>${xmlEscape(r.price)}</g:price>
      <g:link>${xmlEscape(r.link)}</g:link>
      <g:image_link>${xmlEscape(r.image_link)}</g:image_link>
      <g:brand>${xmlEscape(r.brand)}</g:brand>
      <g:product_type>${xmlEscape(r.product_type)}</g:product_type>
      <g:google_product_category>${xmlEscape(r.google_product_category)}</g:google_product_category>
    </item>`
    )
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Faris Seed Catalog</title>
    <link>${SITE}</link>
    <description>Product catalog for Faris Seed (Facebook / Meta Commerce)</description>
${items}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/meta-capi") {
      return handleMetaCapi(request, env);
    }

    if (url.pathname === "/facebook-catalog.xml") {
      return handleCatalogFeed("xml", env);
    }

    if (url.pathname === "/facebook-catalog.csv") {
      return handleCatalogFeed("csv", env);
    }

    return env.ASSETS.fetch(request);
  },
};
