import { loadCartCatalogProducts } from "@/lib/liveCatalog";
import { getCartItems, toCartProduct, type CartItem } from "@/lib/orderManagement";
import { getCartPricedProduct } from "@/lib/pricing";

export async function refreshCartItems(items: CartItem[], role?: string) {
  if (!items.length) return items;
  const products = await loadCartCatalogProducts(items.map(item => item.code));
  const byCode = new Map(products.map(product => [product.code.toLowerCase(), product]));
  // Quantities and removals may have changed while the supplier request was in flight.
  return getCartItems().map(item => {
    const live = byCode.get(item.code.toLowerCase());
    if (!live || live.quoteRequired) {
      return items.some(old => old.code === item.code)
        ? { ...item, stockQuantity: 0, availabilityText: "Unavailable" } : item;
    }
    const priced = getCartPricedProduct({ ...live, rrp: live.rrp ?? null }, role);
    return { ...toCartProduct(priced), qty: item.qty };
  });
}
