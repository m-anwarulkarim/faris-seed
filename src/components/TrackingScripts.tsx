import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { ttFire } from "@/components/TikTokPixel";
import { trackEvent } from "@/hooks/useAnalyticsTracker";
import { ensureVisitorTracked } from "@/lib/visitorTracking";
import { ensureFbcFromUrl, sendMetaCapiEvent } from "@/lib/metaCapiClient";

// Prevent duplicate script injection across re-renders while supporting runtime pixel changes
let initializedPixelId: string | null = null;
let gtmInitialized = false;
let lastMetaPageViewPath = "";
let lastAnalyticsPageViewPath = "";

// Global short-window dedup so the same event can never be sent twice
const recentEvents = new Map<string, number>();
export function isDuplicateEvent(key: string, windowMs = 10000) {
  const now = Date.now();
  for (const [k, t] of recentEvents) if (now - t > 60000) recentEvents.delete(k);
  const last = recentEvents.get(key);
  if (last && now - last < windowMs) return true;
  recentEvents.set(key, now);
  return false;
}

// Active Pixel ID (from app_settings) — used with trackSingle so events reach exactly
// ONE pixel instance, even if GTM also initialises the same Pixel ID.
let activePixelId: string | null = null;
const browserEventIds = new Set<string>();
const capiEventIds = new Set<string>();
let eventSequence = 0;

function createEventId(prefix: string) {
  eventSequence += 1;
  return `${prefix}_${Date.now()}_${eventSequence}`;
}

export function getActivePixelId() {
  return activePixelId;
}

export function fbqTrackSingle(eventName: string, customData: Record<string, unknown> = {}, eventId?: string) {
  const w = window as any;
  const opts = eventId ? { eventID: eventId } : undefined;
  if (!activePixelId || !w.fbq) return false;
  if (eventId && browserEventIds.has(eventId)) return true;
  if (opts) w.fbq("trackSingle", activePixelId, eventName, customData, opts);
  else w.fbq("trackSingle", activePixelId, eventName, customData);
  if (eventId) browserEventIds.add(eventId);
  return true;
}

function fireFbqTrack(eventName: string, customData: Record<string, unknown> = {}, eventId?: string, attempt = 0) {
  if (typeof window === "undefined") return;
  const w = window as any;
  if (eventId && browserEventIds.has(eventId)) return;
  if (w.fbq && activePixelId) {
    try {
      fbqTrackSingle(eventName, customData, eventId);
    } catch (e) {
      console.warn("fbq track failed", eventName, e);
    }
    return;
  }
  if (attempt < 300) {
    setTimeout(() => fireFbqTrack(eventName, customData, eventId, attempt + 1), 100);
  }
}

/** Push a GTM dataLayer event (GA4 tags in GTM listen for these). Safe no-op if GTM not loaded. */
export function dlPush(event: string, payload: Record<string, unknown> = {}) {
  if (typeof window === "undefined") return;
  const w = window as any;
  if (window.location.pathname.startsWith("/lp/") && (w.google_tag_manager || document.getElementById("gtm-script"))) return;
  if (isDuplicateEvent(`dl:${event}:${JSON.stringify(payload)}`, 5000)) return;
  w.dataLayer = w.dataLayer || [];
  if (payload.ecommerce !== undefined) w.dataLayer.push({ ecommerce: null });
  w.dataLayer.push({ event, ...payload });
}

export default function TrackingScripts() {
  const [pixelId, setPixelId] = useState<string | null>(null);
  const [gtmId, setGtmId] = useState<string | null>(null);
  const location = useLocation();
  const prevPathRef = useRef<string>("");
  const isAdmin =
    location.pathname.startsWith("/admin") ||
    location.pathname.startsWith("/e") ||
    location.pathname === "/ecomah";
  const isLandingPage = location.pathname.startsWith("/lp/");

  // Capture fbclid -> _fbc immediately and ensure visitor session tracking on public visits
  useEffect(() => {
    if (!isAdmin) {
      ensureFbcFromUrl();
      ensureVisitorTracked().catch(() => {});
    }
  }, [isAdmin, location.search]);

  // Fetch dashboard-controlled tracking IDs with retry
  useEffect(() => {
    if (isAdmin) return;
    let cancelled = false;
    let retryTimer: number | undefined;
    const load = async (attempt = 0) => {
      const { data, error } = await supabase
        .from("app_settings")
        .select("key, value")
        .in("key", ["meta_pixel_id", "gtm_id"]);
      if (cancelled) return;
      if (error) {
        if (attempt < 5) retryTimer = window.setTimeout(() => void load(attempt + 1), 500 * (attempt + 1));
        return;
      }
      const nextPixel = data?.find((r) => r.key === "meta_pixel_id")?.value?.trim() || null;
      const nextGtm = data?.find((r) => r.key === "gtm_id")?.value?.trim() || null;
      activePixelId = nextPixel;
      setPixelId(nextPixel);
      if (nextGtm) setGtmId(nextGtm);
    };
    void load();
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [isAdmin]);

  // Meta Pixel — inject once (or initialize new Pixel ID if admin changed it)
  useEffect(() => {
    if (!pixelId || initializedPixelId === pixelId || isAdmin) return;
    initializedPixelId = pixelId;

    const w = window as any;
    if (!w.fbq) {
      const fbq: any = function (...args: any[]) {
        if (fbq.callMethod) fbq.callMethod.apply(fbq, args);
        else fbq.queue.push(args);
      };
      w.fbq = fbq;
      w._fbq = fbq;
      fbq.push = fbq;
      fbq.loaded = true;
      fbq.version = "2.0";
      fbq.queue = [];
    }

    const queuedInit =
      Array.isArray(w.fbq.queue) &&
      w.fbq.queue.some((args: unknown[]) => args?.[0] === "init" && String(args?.[1]) === pixelId);
    let initializedAlready = queuedInit;
    try {
      const state = w.fbq.getState?.();
      initializedAlready =
        initializedAlready || !!state?.pixels?.some((p: { id?: string }) => String(p.id) === pixelId);
    } catch {}
    if (!initializedAlready) w.fbq("init", pixelId);

    if (!document.getElementById("meta-pixel-script")) {
      const script = document.createElement("script");
      script.id = "meta-pixel-script";
      script.async = true;
      script.src = "https://connect.facebook.net/en_US/fbevents.js";
      document.head.appendChild(script);
    }

    if (!document.getElementById("meta-pixel-noscript")) {
      const noscript = document.createElement("noscript");
      noscript.id = "meta-pixel-noscript";
      noscript.innerHTML = `<img height="1" width="1" style="display:none" src="https://www.facebook.com/tr?id=${encodeURIComponent(pixelId)}&ev=PageView&noscript=1"/>`;
      document.body.appendChild(noscript);
    }
  }, [pixelId, isAdmin]);

  // Track PageView on mount + route changes (Pixel + CAPI + internal analytics)
  useEffect(() => {
    if (isAdmin) return;
    prevPathRef.current = location.pathname;

    if (lastAnalyticsPageViewPath !== location.pathname) {
      lastAnalyticsPageViewPath = location.pathname;
      void trackEvent("page_view", { pagePath: location.pathname });
    }

    // Wait until pixelId is loaded before firing Meta PageView so initial page view never drops
    if (!pixelId) return;
    if (lastMetaPageViewPath === location.pathname) return;
    const isInitialPageView = lastMetaPageViewPath === "";
    lastMetaPageViewPath = location.pathname;

    const pvEventId = createEventId("pv");
    fireFbqTrack("PageView", {}, pvEventId);

    if (!capiEventIds.has(pvEventId)) {
      capiEventIds.add(pvEventId);
      void sendMetaCapiEvent({
        event_name: "PageView",
        event_id: pvEventId,
        custom_data: {},
      });
    }

    if (!isInitialPageView) {
      dlPush("page_view", { page_path: location.pathname, page_location: window.location.href });
    }
  }, [location.pathname, pixelId, isAdmin]);

  // GTM — inject ONCE
  useEffect(() => {
    if (!gtmId || gtmInitialized || isAdmin || isLandingPage) return;
    gtmInitialized = true;

    const script = document.createElement("script");
    script.id = "gtm-script";
    script.innerHTML = `
      (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
      new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
      j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
      'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
      })(window,document,'script','dataLayer','${gtmId}');
    `;
    document.head.appendChild(script);
  }, [gtmId, isAdmin, isLandingPage]);

  return null;
}

/**
 * Helper: Fire a Meta Pixel + CAPI Purchase event with deduplication.
 */
export function trackPurchase(
  orderId: string,
  value: number,
  currency = "BDT",
  phone?: string,
  customerName?: string,
  contentIds?: string[],
  numItems?: number
) {
  const eventId = `purchase_${orderId}`;
  if (isDuplicateEvent(`meta:${eventId}`, 3600000)) return;

  const cleanIds = (contentIds || []).map((id) => String(id).trim()).filter(Boolean);
  const customData: Record<string, unknown> = {
    value,
    currency,
    content_type: "product",
    ...(cleanIds.length > 0 ? { content_ids: cleanIds } : {}),
    ...(numItems && numItems > 0 ? { num_items: numItems } : cleanIds.length > 0 ? { num_items: cleanIds.length } : {}),
  };

  // 1. Browser-side Pixel
  fireFbqTrack("Purchase", customData, eventId);

  // 2. GTM dataLayer (GA4 purchase)
  dlPush("purchase", {
    ecommerce: {
      transaction_id: orderId,
      value,
      currency,
      items: cleanIds.map((id) => ({ item_id: id, quantity: 1 })),
    },
  });

  // 3. Server-side Conversions API (deduplicated by same event_id)
  const userData: Record<string, string> = {};
  if (phone) userData.ph = phone;
  if (customerName) userData.fn = customerName;

  if (!capiEventIds.has(eventId)) {
    capiEventIds.add(eventId);
    void sendMetaCapiEvent({
      event_name: "Purchase",
      event_id: eventId,
      custom_data: customData,
      user_data: userData,
    });
  }
  ttFire(
    "Purchase",
    eventId,
    { value, currency, content_type: "product", ...(cleanIds.length > 0 ? { content_ids: cleanIds } : {}) },
    userData
  );
}

/**
 * Helper: Fire AddToCart event with deduplication + server-side CAPI.
 */
export function trackAddToCart(productId: string, value: number, currency = "BDT") {
  const eventId = createEventId(`atc_${productId}`);
  const customData = {
    value,
    currency,
    content_ids: [productId],
    content_type: "product",
  };

  // 1. Browser-side Pixel
  fireFbqTrack("AddToCart", customData, eventId);

  // 2. GTM dataLayer (GA4 add_to_cart)
  dlPush("add_to_cart", {
    ecommerce: {
      currency,
      value,
      items: [{ item_id: productId, quantity: 1, price: value }],
    },
  });

  // 3. Server-side CAPI
  if (!capiEventIds.has(eventId)) {
    capiEventIds.add(eventId);
    void sendMetaCapiEvent({
      event_name: "AddToCart",
      event_id: eventId,
      custom_data: customData,
    });
  }
  ttFire("AddToCart", eventId, customData);
}

/**
 * Helper: Fire InitiateCheckout event with deduplication + server-side CAPI.
 */
export function trackInitiateCheckout(
  value: number,
  numItems: number,
  currency = "BDT",
  contentIds?: string[]
) {
  const eventId = createEventId("ic");
  const cleanIds = (contentIds || []).map((id) => String(id).trim()).filter(Boolean);
  const customData: Record<string, unknown> = {
    value,
    currency,
    num_items: numItems,
    content_type: "product",
    ...(cleanIds.length > 0 ? { content_ids: cleanIds } : {}),
  };

  // 1. Browser-side Pixel
  fireFbqTrack("InitiateCheckout", customData, eventId);

  // 2. GTM dataLayer (GA4 begin_checkout)
  dlPush("begin_checkout", {
    ecommerce: {
      currency,
      value,
      items:
        cleanIds.length > 0
          ? cleanIds.map((id) => ({ item_id: id, quantity: 1 }))
          : Array.from({ length: numItems }, (_, i) => ({ item_id: `item_${i}`, quantity: 1 })),
    },
  });

  // 3. Server-side CAPI
  if (!capiEventIds.has(eventId)) {
    capiEventIds.add(eventId);
    void sendMetaCapiEvent({
      event_name: "InitiateCheckout",
      event_id: eventId,
      custom_data: customData,
    });
  }
  ttFire("InitiateCheckout", eventId, {
    value,
    currency,
    content_type: "product",
    ...(cleanIds.length > 0 ? { content_ids: cleanIds } : {}),
  });
}
