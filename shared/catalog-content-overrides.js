const normalizeKey = (value) => String(value || "").trim().toLowerCase();

const CONTENT_OVERRIDES = [{
  keys: new Set(["ivk-55b", "4c-ivk-55b"]),
  longDescription: [
    "The iVSEC IVK-55B kit includes four NC340ADXB 12MP turret cameras and an NR3082XB-4TB 8-channel PoE network video recorder with 4TB of storage.",
    "The NC340ADXB camera housings are rated IP67. Follow iVSEC's installation instructions for outdoor mounting and cable connections.",
    "Camera features include infrared and white-light night viewing, a built-in microphone and speaker, and active deterrence with a siren and adjustable warning lights.",
  ].join("\n\n"),
}];

const CLAIM_REWRITES = [
  [/\b(?:(?:100\s*%|completely|totally|absolutely|fully)\s+)?weather[ -]?proof(ing)?\b/gi, (suffix) => suffix ? "weather resistance" : "weather-resistant"],
  [/\b(?:(?:100\s*%|completely|totally|absolutely|fully)\s+)?water[ -]?proof(ing)?\b/gi, (suffix) => suffix ? "water resistance" : "water-resistant"],
  [/\b(?:(?:100\s*%|completely|totally|absolutely|fully)\s+)?dust[ -]?proof\b/gi, "dust-resistant"],
  [/\bguaranteed\s+(?:to be\s+)?100\s*%\s+compatible\b/gi, "designed for compatibility"],
  [/\b(?:100\s*%|completely|totally|absolutely|fully)\s+compatible\b/gi, "compatible"],
  [/\b(?:100\s*%|completely|totally|absolutely|fully)\s+(secure|safe|protected)\b/gi, (word) => ({ secure: "security-focused", safe: "safety-focused", protected: "designed for protection" })[word.toLowerCase()]],
  [/\b(?:(?<!\bnot )guaranteed\s+to\s+(?=[a-z])|never\s+fails\s+to\s+)/gi, "designed to "],
  [/\bguaranteed\s+(?=(?:performance|reliability|durability|protection|coverage|uptime)\b)/gi, ""],
  [/\bguaranteed\s+(?=(?:strong|fast|reliable|secure|optimal|stable|uninterrupted|error-free)\b)/gi, "designed for "],
  [/\bwe guarantee that this product is\b/gi, "The supplier lists this product as"],
  [/\b(?<!\b(?:not|cannot|can't|no|consumer|statutory|legal) )guarantee(s|ing)?(?=\s+(?:that|it|you|your network)\b)/gi, (suffix) => ({ s: "helps ensure", ing: "helping ensure" })[suffix?.toLowerCase()] || "help ensure"],
  [/\bguaranteeing\b/gi, "helping support"],
  [/\b(?<!\b(?:consumer|statutory|legal|warranty) )guarantees(?=\s+(?:a|an|the|consistent|reliable|long-lasting|smooth|durability|strength|effortless|robust|secure|faster|seamless|compatibility|exceptional|maximum|superior|stable|high)\b)/gi, "helps support"],
  [/\b(?<!\b(?:not|cannot|can't|no) )guarantee(?=\s+(?:a|an|the|long-term|reliable|consistent|fast|faster|robust|durability|quality|performance|optimal|uninterrupted|network|smooth|high|wide)\b)/gi, "help support"],
  [/\b(?<!\b(?:help|helps|helping|not|cannot|can't) )ensure(s)?\b/gi, (suffix) => suffix ? "helps ensure" : "help ensure"],
  [/\b(?<!\bhelping )ensuring\b/gi, "helping ensure"],
  [/\b(?:zero|no)[ -]downtime(?=\b)/gi, "reduced downtime"],
  [/\b(?:eliminate|remove)(s)? (?:all |any |the )risk of\b/gi, (suffix) => suffix ? "reduces the risk of" : "reduce the risk of"],
  [/\b(?:eliminate|remove)(s)? (tripping|trip) hazards?\b/gi, (suffix) => suffix ? "reduces trip hazards" : "reduce trip hazards"],
  [/\bin (?:all|any) weather conditions?\b/gi, "in suitable outdoor conditions"],
  [/\s*(?:each and every time|every single time|every time)\b/gi, ""],
  [/\b(?:unmatched|flawless|unbeatable)\s+/gi, ""],
];

const matchCase = (source, replacement) =>
  source[0] && /[A-Z]/.test(source[0])
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;

const qualifyClaims = (text) => {
  if (typeof text !== "string") return text;

  return CLAIM_REWRITES.reduce((copy, [pattern, replacement]) =>
    copy.replace(pattern, (match, firstCapture) => {
      const result = typeof replacement === "function"
        ? replacement(firstCapture)
        : replacement;
      return matchCase(match, result);
    }), text);
};

const findContentOverride = (product) => {
  const keys = [product?.code, product?.supplierCode].map(normalizeKey).filter(Boolean);
  return CONTENT_OVERRIDES.find((override) => keys.some((key) => override.keys.has(key)));
};

export const applyCatalogContentOverride = (product) => {
  const override = findContentOverride(product);
  const changes = {};
  for (const field of ["name", "description", "longDescription"]) {
    const copy = qualifyClaims(field === "longDescription" && override ? override.longDescription : product[field]);
    if (copy !== product[field]) changes[field] = copy;
  }

  return Object.keys(changes).length ? { ...product, ...changes } : product;
};

export const applyCatalogContentOverrides = (products) =>
  products.map((product) => applyCatalogContentOverride(product));
