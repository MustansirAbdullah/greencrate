// Pricing and checkout rules adapted from the GreenCrate storefront preview.
const DAY_MS = 86_400_000;
const DUBAI_OFFSET_MS = 4 * 3_600_000;
const MINIMUM_FRESH_CENTS = 2000;
const ECO_STOCK_CAP = 8;
const DISCOUNTS = Object.freeze({ 1: 60, 2: 30, 3: 20 });
const MAX_ORDER_LINES = 24;
const MAX_PER_LINE = 99;
const idPattern = /^[a-z0-9][a-z0-9-]{0,47}$/i;
const requestIdPattern = /^[a-f0-9]{32}$/;

class StoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function dubaiDate(now = Date.now()) {
  return new Date(Number(now) + DUBAI_OFFSET_MS).toISOString().slice(0, 10);
}

function dateSerial(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const timestamp = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date
    ? timestamp
    : NaN;
}

function offsetDate(date, days) {
  return new Date(dateSerial(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function remainingDays(expiryDate, today) {
  return (dateSerial(expiryDate) - dateSerial(today)) / DAY_MS;
}

function priceBatch(product, batch, today) {
  const daysLeft = remainingDays(batch.expiryDate, today);
  if (!(daysLeft > 0) || batch.quantity <= 0) return null;

  const discount = DISCOUNTS[daysLeft] ?? 0;
  const available = discount
    ? Math.min(batch.quantity, Math.max(0, ECO_STOCK_CAP - (batch.ecoSold ?? 0)))
    : batch.quantity;
  if (!available) return null;

  return {
    id: batch.id,
    productId: product.id,
    ...(batch.productionDate ? { productionDate: batch.productionDate } : {}),
    expiryDate: batch.expiryDate,
    daysLeft,
    available,
    discount,
    mode: discount ? "eco" : "fresh",
    basePriceCents: product.basePriceCents,
    priceCents: Math.round(product.basePriceCents * (100 - discount) / 100)
  };
}

function buildCatalog(products, batches, today = dubaiDate()) {
  const byProduct = new Map(products.map(product => [product.id, []]));
  const productLookup = new Map(products.map(product => [product.id, product]));
  for (const batch of batches) {
    const product = productLookup.get(batch.productId);
    if (!product) continue;
    const priced = priceBatch(product, batch, today);
    if (priced) byProduct.get(product.id).push(priced);
  }
  const items = products.flatMap(product => {
    const priced = byProduct.get(product.id);
    if (!priced.length) return [];
    priced.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.id.localeCompare(b.id));
    return [{ ...product, batches: priced }];
  });
  items.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  return { today, minimumFreshCents: MINIMUM_FRESH_CENTS, products: items };
}

function basketTotals(lines) {
  return lines.reduce((totals, line) => {
    const subtotal = line.priceCents * line.quantity;
    totals.units += line.quantity;
    totals.totalCents += subtotal;
    totals.savingsCents += (line.basePriceCents - line.priceCents) * line.quantity;
    if (line.mode === "fresh") totals.freshCents += subtotal;
    else totals.hasEco = true;
    return totals;
  }, { units: 0, totalCents: 0, savingsCents: 0, freshCents: 0, hasEco: false });
}

function readOrderRequest(request) {
  const pickupName = typeof request?.pickupName === "string" ? request.pickupName.trim() : "";
  if (!pickupName || pickupName.length > 60 || /[\u0000-\u001f\u007f]/.test(pickupName)) {
    throw new StoreError("Enter a pickup name of up to 60 characters.");
  }
  if (typeof request?.requestId !== "string" || !requestIdPattern.test(request.requestId)) {
    throw new StoreError("Start a new checkout.");
  }
  if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > MAX_ORDER_LINES) {
    throw new StoreError("Your basket must contain between 1 and 24 different batches.");
  }
  const ids = new Set();
  const lines = request.lines.map(line => {
    if (typeof line?.batchId !== "string" || !idPattern.test(line.batchId) || ids.has(line.batchId)) {
      throw new StoreError("Your basket contains an invalid batch.");
    }
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_PER_LINE ||
        !Number.isInteger(line.priceCents) || line.priceCents < 0) {
      throw new StoreError("Check the quantities and prices in your basket.");
    }
    ids.add(line.batchId);
    return { batchId: line.batchId, quantity: line.quantity, priceCents: line.priceCents };
  });
  lines.sort((a, b) => a.batchId.localeCompare(b.batchId));
  return { pickupName, requestId: request.requestId, lines };
}

function quoteOrder(catalog, request) {
  const batches = new Map(catalog.products.flatMap(product =>
    product.batches.map(batch => [batch.id, { ...batch, productName: product.name, unit: product.unit }])
  ));
  const lines = request.lines.map(line => {
    const batch = batches.get(line.batchId);
    if (!batch || line.quantity > batch.available) {
      throw new StoreError("A batch changed or sold out. Review your basket and try again.", 409);
    }
    if (line.priceCents !== batch.priceCents) {
      throw new StoreError("A batch price changed. Review your basket and try again.", 409);
    }
    return { ...batch, batchId: batch.id, quantity: line.quantity };
  });
  const totals = basketTotals(lines);
  if (totals.hasEco && totals.freshCents < MINIMUM_FRESH_CENTS) {
    throw new StoreError("Eco-Saver orders need at least AED 20.00 in Fresh groceries.", 422);
  }
  return { pickupName: request.pickupName, lines, ...totals };
}

function createReceipt(request, quote, now = new Date()) {
  return {
    id: "GC-" + request.requestId.slice(0, 10).toUpperCase(),
    placedAt: now.toISOString(),
    pickupName: quote.pickupName,
    lines: quote.lines.map(line => ({
      batchId: line.batchId,
      productName: line.productName,
      unit: line.unit,
      ...(line.productionDate ? { productionDate: line.productionDate } : {}),
      expiryDate: line.expiryDate,
      mode: line.mode,
      quantity: line.quantity,
      priceCents: line.priceCents
    })),
    units: quote.units,
    totalCents: quote.totalCents,
    savingsCents: quote.savingsCents,
    freshCents: quote.freshCents
  };
}

export { StoreError, dateSerial, dubaiDate, offsetDate, buildCatalog, readOrderRequest, quoteOrder, createReceipt };
