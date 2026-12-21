// Match the checkout rule, even if the supplier's display text says "available to order".
export const getGoogleAvailability = product =>
  !product.quoteRequired && Number.isFinite(product.price) && product.price > 0 &&
  Number.isFinite(product.stockQuantity) && product.stockQuantity > 0
    ? "in_stock" : "out_of_stock";
