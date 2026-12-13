import { describe, it, expect, beforeEach, vi } from "vitest";
import { ensureFbcFromUrl, getMetaBrowserUserData, sendMetaCapiEvent } from "@/lib/metaCapiClient";
import worker from "../../worker/index";

describe("Meta CAPI Client & Cookie Tracking", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.cookie = "_fbp=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    document.cookie = "_fbc=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    window.history.replaceState({}, "", "/");
  });

  it("extracts fbclid from URL into _fbc format and collects _fbp + visitor-id", () => {
    window.history.replaceState({}, "", "/product/multi-color-zinnia-seeds?fbclid=IwAR_TEST_123");
    document.cookie = "_fbp=fb.1.1700000000.999999; path=/";
    localStorage.setItem("visitor-id", "visitor-uuid-123");

    const fbc = ensureFbcFromUrl();
    expect(fbc).toMatch(/^fb\.1\.\d+\.IwAR_TEST_123$/);

    const userData = getMetaBrowserUserData();
    expect(userData.fbp).toBe("fb.1.1700000000.999999");
    expect(userData.fbc).toBe(fbc);
    expect(userData.external_id).toBe("visitor-uuid-123");
  });

  it("posts tracking event with merged browser user_data to /api/meta-capi", async () => {
    document.cookie = "_fbp=fb.1.1700000000.111111; path=/";
    localStorage.setItem("visitor-id", "vis-abc");

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendMetaCapiEvent({
      event_name: "Purchase",
      event_id: "purchase_101",
      custom_data: { value: 250, currency: "BDT", content_ids: ["122"], num_items: 1 },
      user_data: { ph: "01712345678", fn: "Rafiqul Islam" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/meta-capi");
    expect(init.method).toBe("POST");
    const parsed = JSON.parse(init.body);
    expect(parsed.event_name).toBe("Purchase");
    expect(parsed.event_id).toBe("purchase_101");
    expect(parsed.user_data.fbp).toBe("fb.1.1700000000.111111");
    expect(parsed.user_data.external_id).toBe("vis-abc");
    expect(parsed.user_data.ph).toBe("01712345678");
    expect(parsed.custom_data.content_ids).toEqual(["122"]);

    vi.unstubAllGlobals();
  });
});

describe("Cloudflare Worker Meta CAPI & Catalog Handler", () => {
  it("normalizes and SHA-256 hashes user_data and forwards to Meta Graph API", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/rest/v1/app_settings")) {
        return new Response(
          JSON.stringify([
            { key: "meta_pixel_id", value: "1089526986992087" },
            { key: "meta_capi_token", value: "EAAS_TEST_TOKEN_1234567890" },
          ]),
          { status: 200 }
        );
      }
      if (url.includes("graph.facebook.com")) {
        const payload = JSON.parse(String(init?.body));
        expect(payload.access_token).toBe("EAAS_TEST_TOKEN_1234567890");
        expect(payload.data[0].event_name).toBe("Purchase");
        expect(payload.data[0].event_id).toBe("purchase_500");
        expect(payload.data[0].user_data.fbp).toBe("fb.1.100.200");
        expect(payload.data[0].user_data.client_ip_address).toBe("103.1.2.3");
        expect(Array.isArray(payload.data[0].user_data.ph)).toBe(true);
        expect(payload.data[0].user_data.ph[0]).toHaveLength(64); // SHA-256 hex
        expect(payload.data[0].user_data.fn[0]).toHaveLength(64);
        expect(payload.data[0].user_data.ln[0]).toHaveLength(64);
        expect(payload.data[0].user_data.country[0]).toHaveLength(64);
        return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
      }
      return new Response("unexpected url", { status: 500 });
    });

    vi.stubGlobal("fetch", mockFetch);

    const req = new Request("https://farisshop.com/api/meta-capi", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "103.1.2.3",
        "user-agent": "Mozilla/5.0 Test",
        cookie: "_fbp=fb.1.100.200",
      },
      body: JSON.stringify({
        event_name: "Purchase",
        event_id: "purchase_500",
        event_source_url: "https://farisshop.com/thank-you?fbclid=FBCLID99",
        custom_data: { value: "350", content_ids: ["BARI-12"] },
        user_data: { ph: "01711223344", fn: "Karim Mia", external_id: "vis-1" },
      }),
    });

    const res = await worker.fetch(req, {
      ASSETS: { fetch: async () => new Response("asset") },
      SUPABASE_SECRET_KEY: "sb_secret_test",
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.result.events_received).toBe(1);

    vi.unstubAllGlobals();
  });

  it("blocks unauthorized mode=test requests", async () => {
    const req = new Request("https://farisshop.com/api/meta-capi", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "test" }),
    });

    const res = await worker.fetch(req, {
      ASSETS: { fetch: async () => new Response("asset") },
      SUPABASE_SECRET_KEY: "sb_secret_test",
    });

    expect(res.status).toBe(401);
  });

  it("generates catalog XML with /product/ route links", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify([
            {
              id: "uuid-1",
              sku: "122",
              slug: "multi-color-zinnia-seeds",
              name: "জিনিয়া বীজ",
              regular_price: 250,
              offer_price: 180,
              stock: 10,
              category: "Flower Seeds",
              product_image: "https://farisshop.com/assets/product-zinnia.webp",
            },
          ]),
          { status: 200 }
        )
      )
    );

    const req = new Request("https://farisshop.com/facebook-catalog.xml");
    const res = await worker.fetch(req, {
      ASSETS: { fetch: async () => new Response("asset") },
    });

    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain("<g:id>122</g:id>");
    expect(xml).toContain("<g:link>https://farisshop.com/product/multi-color-zinnia-seeds</g:link>");

    vi.unstubAllGlobals();
  });
});
