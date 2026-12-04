import { connect, readTable, tables } from "./dynamodb.mjs";
import { buildCatalog, StoreError } from "./pricing.mjs";
import { placeOrder } from "./checkout.mjs";
import { checkAdmin, listProducts, listOrders, addBatch } from "./admin.mjs";

const maxBodyBytes = 16_384;
const { document } = connect();

function json(statusCode, data) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(data)
  };
}

function readBody(event) {
  const body = Buffer.from(event.body ?? "", event.isBase64Encoded ? "base64" : "utf8");
  if (body.length > maxBodyBytes) throw new StoreError("The request is too large.", 413);
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new StoreError("Send the details as JSON.");
  }
}

export async function handler(event) {
  const method = event.requestContext?.http?.method;
  const path = event.rawPath;
  try {
    if (method === "GET" && path === "/catalog") {
      const [products, batches] = await Promise.all([
        readTable(document, tables.products),
        readTable(document, tables.batches)
      ]);
      return json(200, buildCatalog(products, batches));
    }
    if (method === "POST" && path === "/checkout") {
      return json(200, await placeOrder(document, readBody(event)));
    }
    if (method === "GET" && path === "/admin/products") {
      checkAdmin(event);
      return json(200, await listProducts(document));
    }
    if (method === "GET" && path === "/admin/orders") {
      checkAdmin(event);
      return json(200, await listOrders(document));
    }
    if (method === "POST" && path === "/admin/batch") {
      checkAdmin(event);
      return json(200, await addBatch(document, readBody(event)));
    }
    return json(404, { message: "Route not found." });
  } catch (error) {
    if (error instanceof StoreError) return json(error.status, { message: error.message });
    console.error("GreenCrate request failed", { path, error: error.name, requestId: event.requestContext?.requestId });
    return json(500, { message: "GreenCrate could not complete that request. Please try again." });
  }
}
