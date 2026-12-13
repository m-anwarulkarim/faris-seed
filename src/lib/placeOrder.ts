import { supabase } from "@/integrations/supabase/client";
import { detectTrafficSource } from "@/lib/trafficSource";
import { trackEvent } from "@/hooks/useAnalyticsTracker";
import { clearIncompleteOrder } from "@/lib/incompleteOrders";

export interface PlaceOrderItem {
  productId?: string;
  catalogId?: string;
  productName: string;
  productImage?: string | null;
  quantity: number;
  unitPrice: number;
}

export interface PlaceOrderInput {
  customerName: string;
  phone: string;
  address: string;
  altPhone?: string | null;
  note?: string | null;
  deliveryCharge: number;
  discount?: number;
  items: PlaceOrderItem[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve product IDs (UUID or slug) to real UUIDs from the products table.
 */
async function resolveProductUuidMap(items: PlaceOrderItem[]): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  const slugsToLookup: string[] = [];

  for (const item of items) {
    const raw = (item.productId || "").trim();
    if (!raw) continue;
    if (UUID_RE.test(raw)) {
      map[raw] = raw;
    } else {
      slugsToLookup.push(raw);
    }
  }

  if (slugsToLookup.length > 0) {
    try {
      const { data } = await supabase
        .from("products")
        .select("id, slug")
        .in("slug", Array.from(new Set(slugsToLookup)));
      data?.forEach((p: any) => {
        if (p.slug && p.id) map[p.slug] = p.id;
      });
    } catch {
      /* non-fatal */
    }
  }

  return map;
}

/**
 * Validate cached visitor_id exists in visitors table before attaching to orders
 * so foreign key constraints never fail.
 */
async function getValidatedVisitorId(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  try {
    const cached = localStorage.getItem("visitor-id");
    if (!cached || !UUID_RE.test(cached)) return null;
    const { data } = await supabase
      .from("visitors")
      .select("id")
      .eq("id", cached)
      .maybeSingle();
    return data?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Saves an order into the backend database (orders + order_items)
 * so it appears in the admin dashboard and generates a customer invoice.
 */
export async function placeOrder(input: PlaceOrderInput) {
  const subtotal = input.items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  const discount = input.discount ?? 0;
  const grandTotal = subtotal + input.deliveryCharge - discount;

  // 1. Run pre-insert lookups in parallel (invoice sequence, product UUIDs, visitor check)
  const [seqResult, productUuidMap, validVisitorId] = await Promise.all([
    Promise.resolve(supabase.rpc("get_next_invoice_number" as any))
      .then((r) => (r.data ? String(r.data) : null))
      .catch(() => null),
    resolveProductUuidMap(input.items),
    getValidatedVisitorId(),
  ]);

  let trafficSource = "web";
  try {
    if (typeof window !== "undefined") {
      const detected = detectTrafficSource();
      if (detected?.traffic_source) trafficSource = detected.traffic_source;
    }
  } catch {
    /* fallback to web */
  }

  // 2. Insert into orders table
  const insertPayload: any = {
    customer_name: input.customerName.trim(),
    phone: input.phone.trim(),
    alt_phone: input.altPhone?.trim() || null,
    address: input.address.trim(),
    total_amount: grandTotal,
    delivery_charge: input.deliveryCharge,
    discount: discount,
    status: "pending",
    note: input.note?.trim() || null,
    traffic_source: trafficSource,
    visitor_id: validVisitorId,
  };
  if (seqResult) {
    insertPayload.order_id = seqResult;
    insertPayload.customer_facing_id = seqResult;
  }

  const { data: order, error: orderErr } = await supabase
    .from("orders")
    .insert(insertPayload as any)
    .select()
    .single();

  if (orderErr || !order) {
    console.error("Order insertion error:", orderErr);
    throw orderErr || new Error("Order creation failed");
  }

  // 3. Insert into order_items table (with resolved UUID product_id)
  const { error: itemsErr } = await supabase.from("order_items").insert(
    input.items.map((i) => {
      const rawId = (i.productId || "").trim();
      const resolvedId = rawId ? productUuidMap[rawId] || (UUID_RE.test(rawId) ? rawId : null) : null;
      return {
        order_id: order.id,
        product_id: resolvedId,
        product_name: i.productName,
        product_image: i.productImage || null,
        quantity: i.quantity,
        unit_price: i.unitPrice,
      };
    })
  );

  if (itemsErr) {
    console.error("Order items insertion error:", itemsErr);
    throw itemsErr;
  }

  // 4. Clear any incomplete order for this phone & track funnel event
  void clearIncompleteOrder(input.phone);
  void trackEvent("order_placed", {
    metadata: {
      orderId: order.customer_facing_id || order.order_id || order.id,
      total: grandTotal,
      itemCount: input.items.length,
    },
  });

  // 5. Save local snapshot for thank-you page / invoice
  try {
    localStorage.setItem(
      "last_order_invoice",
      JSON.stringify({
        order_id: order.id,
        invoice_no: order.customer_facing_id || order.order_id || order.id.slice(0, 8).toUpperCase(),
        created_at: new Date().toISOString(),
        customer_name: input.customerName,
        phone: input.phone,
        address: input.address,
        delivery_charge: input.deliveryCharge,
        discount,
        total_amount: grandTotal,
        product_ids: input.items
          .map((i) => (i.productId ? productUuidMap[i.productId] || i.productId : null))
          .filter(Boolean),
        catalog_ids: input.items
          .map((i) => i.catalogId || (i.productId ? productUuidMap[i.productId] || i.productId : null))
          .filter(Boolean),
        num_items: input.items.reduce((s, i) => s + (i.quantity || 1), 0),
        items: input.items.map((i) => ({
          product_id: i.productId ? productUuidMap[i.productId] || i.productId : undefined,
          product_name: i.productName,
          quantity: i.quantity,
          unit_price: i.unitPrice,
        })),
      })
    );
  } catch {
    /* storage unavailable */
  }

  return order;
}
