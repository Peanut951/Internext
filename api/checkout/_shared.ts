type CheckoutLineItem = {
  code: string;
  description: string;
  manufacturer: string;
  qty: number;
  price: number | null;
  priceText?: string;
};

type CheckoutCustomer = {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  company?: string;
};

type CheckoutShipping = {
  name: string;
  price: number;
};

type CheckoutDiscount = {
  name: string;
  rate: number;
};

type RequestHeaders = Record<string, string | string[] | undefined>;

export const readEnv = (key: string) => process.env[key]?.trim() || "";

export const getStripeSecretKey = () =>
  readEnv("STRIPE_SECRET_KEY") || readEnv("STRIPE_API_KEY") || readEnv("STRIPE_PRIVATE_KEY");

export const getStripeConfigStatus = () => {
  const configuredNames = ["STRIPE_SECRET_KEY", "STRIPE_API_KEY", "STRIPE_PRIVATE_KEY"].filter((key) =>
    Boolean(readEnv(key)),
  );

  return {
    configured: configuredNames.length > 0,
    configuredNames,
    checkedNames: ["STRIPE_SECRET_KEY", "STRIPE_API_KEY", "STRIPE_PRIVATE_KEY"],
    vercelEnv: readEnv("VERCEL_ENV") || "unknown",
    vercelUrlPresent: Boolean(readEnv("VERCEL_URL")),
  };
};

export const getMissingStripeConfigMessage = () =>
  "Stripe checkout is not configured on the server. Add STRIPE_SECRET_KEY to the Vercel environment for this deployment and redeploy.";

const getHeader = (headers: RequestHeaders | undefined, key: string) => {
  if (!headers) {
    return "";
  }

  const value = headers[key] ?? headers[key.toLowerCase()];
  return Array.isArray(value) ? value[0] || "" : value || "";
};

export const getRequestOrigin = (headers: RequestHeaders | undefined, fallbackOrigin?: string) => {
  const forwardedProto = getHeader(headers, "x-forwarded-proto");
  const forwardedHost = getHeader(headers, "x-forwarded-host");
  const host = forwardedHost || getHeader(headers, "host");

  if (host) {
    return `${forwardedProto || "https"}://${host}`.replace(/\/$/, "");
  }

  return (fallbackOrigin || readEnv("SITE_URL") || readEnv("VERCEL_PROJECT_PRODUCTION_URL") || "").replace(/\/$/, "");
};

export const isValidCheckoutOrigin = (origin: string) => {
  if (!origin) {
    return false;
  }

  try {
    const parsed = new URL(origin);
    return parsed.protocol === "https:" || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
};

export const sendJson = (
  res: {
    statusCode?: number;
    setHeader: (name: string, value: string) => void;
    end: (chunk?: string) => void;
  },
  statusCode: number,
  body: unknown,
) => {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
};

export const parseJsonBody = <T extends Record<string, unknown>>(
  body: string | T | undefined,
): T | null => {
  if (!body) {
    return null;
  }

  if (typeof body === "string") {
    try {
      return JSON.parse(body) as T;
    } catch {
      return null;
    }
  }

  return body;
};

const formatLineItemName = (item: CheckoutLineItem) => {
  const brand = item.manufacturer?.trim();
  if (brand && !item.description.toLowerCase().includes(brand.toLowerCase())) {
    return `${brand} ${item.description}`.trim();
  }

  return item.description.trim();
};

const normalizeMoney = (value: number) => Math.round(value * 100) / 100;

const getDiscountedUnitPrice = (price: number, discount?: CheckoutDiscount) => {
  if (!discount || discount.rate <= 0) {
    return normalizeMoney(price);
  }

  return normalizeMoney(price * (1 - Math.min(discount.rate, 0.9)));
};

export const validateCheckoutPayload = (
  customer: Partial<CheckoutCustomer> | undefined,
  items: CheckoutLineItem[] | undefined,
) => {
  if (!customer?.firstName?.trim() || !customer?.lastName?.trim() || !customer?.email?.trim()) {
    return "Customer details are incomplete.";
  }

  if (!Array.isArray(items) || items.length === 0) {
    return "No priced items were supplied for checkout.";
  }

  if (items.some((item) => !Number.isSafeInteger(item.qty) || item.qty <= 0)) {
    return "One or more line quantities are invalid.";
  }

  if (items.some((item) => item.price === null || item.price < 0)) {
    return "Online payment is only available for items with a fixed sell price.";
  }

  return null;
};

export const buildStripeCheckoutParams = (payload: {
  origin: string;
  orderNumber?: string;
  customer: CheckoutCustomer;
  items: CheckoutLineItem[];
  resellerEmail?: string;
  shipping?: CheckoutShipping;
  discount?: CheckoutDiscount;
  conversion?: {
    value: number;
    complete: boolean;
    basis: string;
  };
  successUrl?: string;
  cancelUrl?: string;
}) => {
  const params = new URLSearchParams();
  const orderNumber = payload.orderNumber?.trim();
  const discountRate = payload.discount?.rate && payload.discount.rate > 0
    ? Math.min(payload.discount.rate, 0.9)
    : 0;
  const discountName = payload.discount?.name?.trim() || "First order discount";
  const discountAmount = normalizeMoney(
    payload.items.reduce((total, item) => {
      if (item.price === null) {
        return total;
      }

      return total + (item.price - getDiscountedUnitPrice(item.price, payload.discount)) * item.qty;
    }, 0),
  );
  params.set("mode", "payment");
  params.set(
    "success_url",
    payload.successUrl || `${payload.origin}/checkout?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
  );
  params.set("cancel_url", payload.cancelUrl || `${payload.origin}/checkout?checkout=cancelled`);
  params.set("billing_address_collection", "required");
  params.set("phone_number_collection[enabled]", "true");
  params.set("customer_email", payload.customer.email.trim());
  params.set("client_reference_id", orderNumber || payload.customer.email.trim());
  params.set("metadata[customer_email]", payload.customer.email.trim());
  params.set(
    "metadata[customer_name]",
    `${payload.customer.firstName.trim()} ${payload.customer.lastName.trim()}`.trim(),
  );
  params.set("payment_intent_data[metadata][customer_email]", payload.customer.email.trim());
  params.set(
    "payment_intent_data[metadata][customer_name]",
    `${payload.customer.firstName.trim()} ${payload.customer.lastName.trim()}`.trim(),
  );

  if (payload.conversion) {
    const conversionValue = Number.isFinite(payload.conversion.value)
      ? Math.max(0, normalizeMoney(payload.conversion.value))
      : 0;
    const conversionComplete = payload.conversion.complete ? "complete" : "unavailable";
    const conversionBasis = payload.conversion.basis.trim();

    params.set("metadata[google_ads_conversion_value]", String(conversionValue));
    params.set("metadata[google_ads_conversion_status]", conversionComplete);
    params.set("metadata[google_ads_conversion_basis]", conversionBasis);
    params.set("payment_intent_data[metadata][google_ads_conversion_value]", String(conversionValue));
    params.set("payment_intent_data[metadata][google_ads_conversion_status]", conversionComplete);
    params.set("payment_intent_data[metadata][google_ads_conversion_basis]", conversionBasis);
  }

  if (discountRate > 0 && discountAmount > 0) {
    params.set("metadata[discount_name]", discountName);
    params.set("metadata[discount_rate]", String(discountRate));
    params.set("metadata[discount_amount]", String(discountAmount));
    params.set("payment_intent_data[metadata][discount_name]", discountName);
    params.set("payment_intent_data[metadata][discount_rate]", String(discountRate));
    params.set("payment_intent_data[metadata][discount_amount]", String(discountAmount));
  }

  if (orderNumber) {
    params.set("metadata[order_number]", orderNumber);
    params.set("metadata[invoice_number]", orderNumber);
    params.set("payment_intent_data[metadata][order_number]", orderNumber);
    params.set("payment_intent_data[metadata][invoice_number]", orderNumber);
    params.set("payment_intent_data[description]", `Internext invoice ${orderNumber}`);
  }

  if (payload.customer.phone?.trim()) {
    params.set("metadata[customer_phone]", payload.customer.phone.trim());
    params.set("payment_intent_data[metadata][customer_phone]", payload.customer.phone.trim());
  }

  if (payload.customer.company?.trim()) {
    params.set("metadata[customer_company]", payload.customer.company.trim());
    params.set("payment_intent_data[metadata][customer_company]", payload.customer.company.trim());
  }

  if (payload.resellerEmail?.trim()) {
    params.set("metadata[reseller_email]", payload.resellerEmail.trim());
    params.set("payment_intent_data[metadata][reseller_email]", payload.resellerEmail.trim());
  }

  const gstAmount = Math.round(
    payload.items.reduce((total, item) => {
      if (item.price === null || !/\bex\s*gst\b/i.test(item.priceText || "")) {
        return total;
      }

      return total + getDiscountedUnitPrice(item.price, payload.discount) * item.qty * 0.1;
    }, 0) * 100,
  ) / 100;

  payload.items.forEach((item, index) => {
    const unitAmount = Math.round(getDiscountedUnitPrice(item.price ?? 0, payload.discount) * 100);

    params.set(`line_items[${index}][quantity]`, String(item.qty));
    params.set(`line_items[${index}][price_data][currency]`, "aud");
    params.set(`line_items[${index}][price_data][unit_amount]`, String(unitAmount));
    params.set(
      `line_items[${index}][price_data][product_data][name]`,
      formatLineItemName(item),
    );
    params.set(`line_items[${index}][price_data][product_data][metadata][code]`, item.code);
    if (discountRate > 0 && discountAmount > 0) {
      params.set(`line_items[${index}][price_data][product_data][metadata][discount]`, discountName);
    }
  });

  let nextLineIndex = payload.items.length;
  if (gstAmount > 0) {
    params.set(`line_items[${nextLineIndex}][quantity]`, "1");
    params.set(`line_items[${nextLineIndex}][price_data][currency]`, "aud");
    params.set(
      `line_items[${nextLineIndex}][price_data][unit_amount]`,
      String(Math.round(gstAmount * 100)),
    );
    params.set(`line_items[${nextLineIndex}][price_data][product_data][name]`, "GST");
    params.set(`line_items[${nextLineIndex}][price_data][product_data][metadata][code]`, "GST");
    nextLineIndex += 1;
  }

  if (payload.shipping && payload.shipping.price > 0) {
    const index = nextLineIndex;
    params.set(`line_items[${index}][quantity]`, "1");
    params.set(`line_items[${index}][price_data][currency]`, "aud");
    params.set(
      `line_items[${index}][price_data][unit_amount]`,
      String(Math.round(payload.shipping.price * 100)),
    );
    params.set(
      `line_items[${index}][price_data][product_data][name]`,
      payload.shipping.name || "Shipping",
    );
    params.set(`line_items[${index}][price_data][product_data][metadata][code]`, "SHIPPING");
  }

  return params;
};

export const createStripeCheckoutSession = async (params: URLSearchParams) => {
  const stripeSecretKey = getStripeSecretKey();
  if (!stripeSecretKey) {
    return {
      ok: false as const,
      message: getMissingStripeConfigMessage(),
    };
  }

  try {
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    const payload = (await response.json()) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };

    if (!response.ok || !payload.url) {
      return {
        ok: false as const,
        message: payload.error?.message || "Stripe could not create a checkout session.",
      };
    }

    return {
      ok: true as const,
      id: payload.id || "",
      url: payload.url,
    };
  } catch (error) {
    return {
      ok: false as const,
      message:
        error instanceof Error
          ? `Unable to reach Stripe from the checkout service: ${error.message}`
          : "Unable to reach Stripe from the checkout service.",
    };
  }
};

export const retrieveStripeCheckoutSession = async (sessionId: string) => {
  const stripeSecretKey = getStripeSecretKey();
  if (!stripeSecretKey) {
    return {
      ok: false as const,
      message: getMissingStripeConfigMessage(),
    };
  }

  try {
    const response = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
        },
      },
    );

    const payload = (await response.json()) as {
      id?: string;
      payment_status?: string;
      status?: string;
      amount_total?: number | null;
      currency?: string | null;
      customer_details?: { email?: string | null } | null;
      metadata?: Record<string, string> | null;
      error?: { message?: string };
    };

    if (!response.ok) {
      return {
        ok: false as const,
        message: payload.error?.message || "Stripe could not verify this checkout session.",
      };
    }

    if (payload.payment_status !== "paid") {
      return {
        ok: false as const,
        message: "Payment has not completed yet for this Stripe session.",
      };
    }

    return {
      ok: true as const,
      session: {
        id: payload.id || sessionId,
        paymentStatus: payload.payment_status || "unpaid",
        status: payload.status || "open",
        amountTotal: payload.amount_total ?? 0,
        currency: payload.currency || "aud",
        customerEmail: payload.customer_details?.email || "",
        metadata: payload.metadata || {},
      },
    };
  } catch (error) {
    return {
      ok: false as const,
      message:
        error instanceof Error
          ? `Unable to reach Stripe from the checkout service: ${error.message}`
          : "Unable to reach Stripe from the checkout service.",
    };
  }
};
