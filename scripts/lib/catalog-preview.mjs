export const buildCatalogPreview = (product, { detail = false } = {}) => ({
  code: product.code,
  supplierCode: product.supplierCode,
  supplierSource: product.supplierSource,
  catalogAliases: product.catalogAliases,
  manufacturer: product.manufacturer,
  name: product.name,
  description: product.description || product.name,
  longDescription: detail ? product.longDescription : product.longDescription?.slice(0, 320),
  category: product.category,
  subcategory: product.subcategory,
  productType: product.productType,
  imageUrl: product.imageUrl || product.imageUrls?.[0],
  ...(detail ? {
    imageUrls: product.imageUrls,
    gtin: product.gtin,
    weightKg: product.weightKg,
    heightCm: product.heightCm,
    widthCm: product.widthCm,
    depthCm: product.depthCm,
  } : {}),
  price: product.quoteRequired ? null : product.price ?? null,
  resellerPrice: product.quoteRequired ? null : product.resellerPrice ?? null,
  rrp: product.rrp ?? null,
  quoteRequired: Boolean(product.quoteRequired),
  supplierCatalogUpdatedAt: product.supplierCatalogUpdatedAt,
});

export const serializeProductPreview = (product) =>
  JSON.stringify(buildCatalogPreview(product, { detail: true })).replace(/</g, "\\u003c");
