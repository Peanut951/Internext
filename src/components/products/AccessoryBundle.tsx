import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ShoppingCart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type CatalogProductWithLive, loadCartCatalogProducts } from "@/lib/liveCatalog";
import { getCartItems, saveCartItems, toCartProduct } from "@/lib/orderManagement";
import { formatStoredPrice, getCartPricedProduct } from "@/lib/pricing";
import { buildProductDisplayTitle } from "@/lib/productTitles";
import { trackAddToCart } from "@/lib/analytics";
import { getOptionalProductImage } from "@/lib/productImages";

export function AccessoryBundle({ code, role, onAdded }: { code: string; role?: string; onAdded: () => void }) {
  const [products, setProducts] = useState<CatalogProductWithLive[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setProducts([]);
    setSelected([]);
    setMessage("");
    void (async () => {
      const response = await fetch("/data/compatible-products.json", { signal });
      if (!response.ok) return;
      const codes = (await response.json())[code];
      if (!Array.isArray(codes) || !codes.length) return;
      const data = await loadCartCatalogProducts([code, ...codes], signal);
      if (!signal.aborted) setProducts(data.filter(p => !p.quoteRequired && (p.stockQuantity ?? 0) > 0));
    })().catch(() => undefined);
    return () => controller.abort();
  }, [code]);
  const priced = products.map(p => getCartPricedProduct(p, role)).filter(p => (p.price ?? 0) > 0);
  const base = priced.find(p => p.code === code);
  const extras = priced.filter(p => p.code !== code).slice(0, 4);
  if (!base || !extras.length) return null;
  const chosen = [base, ...extras.filter(p => selected.includes(p.code))];
  const cart = getCartItems();
  const inCart = cart.some(item => item.code === code);
  const additions = inCart ? chosen.slice(1) : chosen;
  const total = additions.reduce((sum, p) => sum + (p.price ?? 0), 0);

  const add = () => {
    const next = getCartItems();
    for (const product of additions) {
      const existing = next.find(item => item.code === product.code);
      if ((existing?.qty || 0) + 1 > (product.stockQuantity ?? 0)) {
        setMessage("Not enough stock for another " + product.code + ".");
        return;
      }
      if (existing) existing.qty++;
      else next.push({ ...toCartProduct({ ...product, rrp: product.rrp ?? null }), qty: 1 });
    }
    if (!saveCartItems(next)) return setMessage("Could not update cart. Try again.");
    for (const p of additions) trackAddToCart({ item_id: p.code, item_name: buildProductDisplayTitle(p), price: p.price!, quantity: 1 });
    setSelected([]);
    setMessage("Added to cart.");
    onAdded();
  };

  return <section className="mt-8 border-t pt-6">
    <h2 className="text-xl font-semibold">Compatible accessories</h2>
    <div className="mt-4 divide-y border-y">
      {extras.map(p => {
        const image = getOptionalProductImage(p);
        const title = buildProductDisplayTitle(p);
        return <div key={p.code} className="flex flex-wrap items-center gap-3 py-4 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-primary" checked={selected.includes(p.code)}
            aria-label={"Include " + title} onChange={e => {
              setMessage("");
              setSelected(e.target.checked ? [...selected, p.code] : selected.filter(c => c !== p.code));
            }} />
          {image && <img loading="lazy" className="h-14 w-14 object-contain" src={image} alt="" />}
          <Link className="min-w-32 flex-1 break-words font-medium hover:underline" to={"/products/item/" + encodeURIComponent(p.code)}>{title}</Link>
          <span>{formatStoredPrice(p.price, p.priceText)}</span>
        </div>;
      })}
    </div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p role="status" className="text-sm">{message || (inCart ? "Main item already in cart" : "Bundle includes one " + code)}</p>
      {selected.length > 0 && <Button onClick={add} className="h-auto min-h-11 whitespace-normal">
        <ShoppingCart className="mr-2 h-4 w-4" />{inCart ? "Add accessories" : "Add bundle"} · {formatStoredPrice(total, base.priceText)}
      </Button>}
    </div>
  </section>;
}
