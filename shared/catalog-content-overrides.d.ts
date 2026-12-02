export function applyCatalogContentOverride<T extends {
  code?: string;
  supplierCode?: string;
  name?: string;
  description?: string;
  longDescription?: string;
}>(product: T): T;

export function applyCatalogContentOverrides<T extends {
  code?: string;
  supplierCode?: string;
  name?: string;
  description?: string;
  longDescription?: string;
}>(products: T[]): T[];
