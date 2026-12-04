import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { timingSafeEqual } from "node:crypto";
import { readTable, tables } from "./dynamodb.mjs";
import { StoreError, dateSerial, dubaiDate } from "./pricing.mjs";

export function checkAdmin(event) {
  const expected = process.env.ADMIN_PASSWORD ?? "";
  const given = event.headers?.["x-admin-key"] ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new StoreError("Wrong admin password.", 401);
  }
}

export async function listProducts(document) {
  const products = await readTable(document, tables.products);
  return {
    products: products
      .map(p => ({ id: p.id, name: p.name, unit: p.unit }))
      .sort((a, b) => a.name.localeCompare(b.name))
  };
}

export async function listOrders(document) {
  const items = await readTable(document, tables.orders);
  const orders = items
    .map(item => item.receipt)
    .filter(receipt => receipt?.id && receipt?.placedAt)
    .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
    .slice(0, 100);
  return { orders };
}

export async function addBatch(document, body) {
  const today = dubaiDate();
  const [products, batches] = await Promise.all([
    readTable(document, tables.products),
    readTable(document, tables.batches)
  ]);

  const product = products.find(p => p.id === body?.productId);
  if (!product) throw new StoreError("Pick a product from the list.");

  const quantity = body.quantity;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    throw new StoreError("Quantity must be a whole number from 1 to 999.");
  }

  const expiryDate = body.expiryDate;
  if (!(dateSerial(expiryDate) > dateSerial(today))) {
    throw new StoreError("Expiry date must be after today.");
  }

  const productionDate = body.productionDate || "";
  if (productionDate && !(dateSerial(productionDate) <= dateSerial(today))) {
    throw new StoreError("Production date must be today or earlier.");
  }

  // Batch ID: reuse the product's existing prefix (e.g. SD), then next number
  const prefix =
    batches.find(b => b.productId === product.id)?.id.split("-")[0] ??
    product.name.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase();
  const used = batches
    .filter(b => b.id.startsWith(prefix + "-"))
    .map(b => Number(b.id.split("-")[1]))
    .filter(Number.isFinite);
  const id = `${prefix}-${Math.max(100, ...used) + 1}`;

  const item = {
    id,
    productId: product.id,
    quantity,
    ecoSold: 0,
    expiryDate,
    ...(productionDate ? { productionDate } : {})
  };

  try {
    await document.send(new PutCommand({
      TableName: tables.batches,
      Item: item,
      ConditionExpression: "attribute_not_exists(id)"
    }));
  } catch (error) {
    if (error.name === "ConditionalCheckFailedException") {
      throw new StoreError("That batch ID was just taken. Try again.", 409);
    }
    throw error;
  }
  return { batch: item, productName: product.name };
}
