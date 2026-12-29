import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { type AuthSession } from "@/lib/auth";
import { loadCartCatalogProducts } from "@/lib/liveCatalog";
import { getCartItems, toCartProduct, type CartItem } from "@/lib/orderManagement";
import { getCartPricedProduct } from "@/lib/pricing";

type SavedLine = Pick<CartItem, "code" | "qty">;
type Preference = { enabled: boolean; active: boolean; cart?: SavedLine[] };

export function CartReminder({ session, items, onRestore }: {
  session: AuthSession | null; items: CartItem[]; onRestore: (items: CartItem[]) => void;
}) {
  const [params] = useSearchParams();
  const resume = params.has("resume");
  const [pref, setPref] = useState<Preference>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    fetch("/api/cart-reminders" + (resume ? "?resume=1" : ""), { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (controller.signal.aborted) return;
        setPref(data);
        if (resume && !data?.cart?.length) setMessage("No saved cart is available for this account.");
      }).catch(() => {
        if (resume && !controller.signal.aborted) setMessage("Could not retrieve your saved cart. Try again later.");
      });
    return () => controller.abort();
  }, [session?.email, resume]);

  if (!session) return resume ? <Link className="mb-4 block underline" to="/login?redirect=%2Fcart%3Fresume%3D1">Sign in to retrieve your saved cart</Link> : null;

  async function change(consent: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/cart-reminders", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consent, cart: items.map(({ code, qty }) => ({ code, qty })) }),
      });
      const result = await response.json();
      if (!response.ok || !result.enabled) throw new Error();
      setPref(result);
      setMessage(consent ? "Saved this cart for one email reminder." : "Reminder cancelled.");
    } catch {
      setMessage("Could not update your reminder. Please try again later.");
    } finally { setBusy(false); }
  }

  async function restore(lines: SavedLine[]) {
    setBusy(true);
    try {
      const products = await loadCartCatalogProducts(lines.map(p => p.code));
      const next = getCartItems();
      let unavailable = 0;
      for (const line of lines) {
        if (next.some(item => item.code === line.code)) continue;
        const current = products.find(p => p.code === line.code);
        const product = current && getCartPricedProduct(current, session!.role);
        if (!product || product.quoteRequired || !(product.price! > 0) || (product.stockQuantity ?? 0) < line.qty) {
          unavailable++;
          continue;
        }
        next.push({ ...toCartProduct({ ...product, rrp: product.rrp ?? null }), qty: line.qty });
      }
      onRestore(next);
      setMessage(unavailable ? unavailable + " saved item(s) unavailable at the requested quantity." : "Your saved items are in the cart.");
      setPref(undefined);
    } catch {
      setMessage("Could not check current prices and stock. Please try again.");
    } finally { setBusy(false); }
  }

  if (!message && !pref?.enabled) return null;
  return <div className="mb-4 space-y-2 text-sm">
    {pref?.cart?.length ? <Button disabled={busy} onClick={() => restore(pref.cart!)}>Restore saved items</Button>
      : pref?.enabled && (items.length > 0 || pref.active) && <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" className="h-5 w-5 accent-primary" disabled={busy} checked={pref.active}
          onChange={e => change(e.target.checked)} />
        Email me one reminder about these items if I don't complete my order.
      </label>}
    {message && <p role="status">{message}</p>}
  </div>;
}
