import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { tables, getItem } from "./dynamodb.mjs";
import { StoreError, buildCatalog, createReceipt, dubaiDate, quoteOrder, readOrderRequest } from "./pricing.mjs";

function previousReceipt(order, fingerprint) {
  if (order.fingerprint !== fingerprint) {
    throw new StoreError("Start a new checkout for your changed basket.", 409);
  }
  return order.receipt;
}

function stockUpdate(batch, line) {
  const ecoUpdate = line.mode === "eco" ? ", #sold = if_not_exists(#sold, :zero) + :units" : "";
  const sold = batch.ecoSold ?? 0;
  const soldMatches = sold === 0 ? "(attribute_not_exists(#sold) OR #sold = :sold)" : "#sold = :sold";
  return {
    Update: {
      TableName: tables.batches,
      Key: { id: batch.id },
      UpdateExpression: "SET #qty = #qty - :units" + ecoUpdate,
      ConditionExpression: "#qty = :qty AND #expiry = :expiry AND #product = :product AND " + soldMatches,
      ExpressionAttributeNames: {
        "#qty": "quantity", "#expiry": "expiryDate", "#product": "productId", "#sold": "ecoSold"
      },
      ExpressionAttributeValues: {
        ":qty": batch.quantity,
        ":expiry": batch.expiryDate,
        ":product": batch.productId,
        ":sold": sold,
        ":units": line.quantity,
        ...(line.mode === "eco" ? { ":zero": 0 } : {})
      }
    }
  };
}

export async function placeOrder(document, payload, clock = () => new Date()) {
  const request = readOrderRequest(payload);
  const { requestId } = request;
  const fingerprint = JSON.stringify(request);
  const orderKey = { requestId };
  const existing = await getItem(document, tables.orders, orderKey);
  if (existing) return previousReceipt(existing, fingerprint);

  const records = await Promise.all(request.lines.map(line =>
    getItem(document, tables.batches, { id: line.batchId })
  ));
  const batches = records.filter(Boolean);
  const productIds = [...new Set(batches.map(batch => batch.productId))];
  const products = (await Promise.all(productIds.map(id =>
    getItem(document, tables.products, { id })
  ))).filter(Boolean);
  const now = clock();
  const quote = quoteOrder(buildCatalog(products, batches, dubaiDate(now)), request);
  const receipt = createReceipt(request, quote, now);
  const originalBatches = new Map(batches.map(batch => [batch.id, batch]));
  const actions = [
    {
      Put: {
        TableName: tables.orders,
        Item: { requestId, fingerprint, receipt },
        ConditionExpression: "attribute_not_exists(#key)",
        ExpressionAttributeNames: { "#key": "requestId" }
      }
    },
    ...quote.lines.map(line => stockUpdate(originalBatches.get(line.batchId), line)),
    ...products.map(product => ({
      ConditionCheck: {
        TableName: tables.products,
        Key: { id: product.id },
        ConditionExpression: "#basePrice = :basePrice",
        ExpressionAttributeNames: { "#basePrice": "basePriceCents" },
        ExpressionAttributeValues: { ":basePrice": product.basePriceCents }
      }
    }))
  ];

  try {
    await document.send(new TransactWriteCommand({ TransactItems: actions }));
  } catch (error) {
    if (error.name !== "TransactionCanceledException") throw error;
    const latest = await getItem(document, tables.orders, orderKey);
    if (latest) return previousReceipt(latest, fingerprint);
    const codes = (error.CancellationReasons ?? []).map(reason => reason.Code);
    if (codes.some(code => !["None", "ConditionalCheckFailed", "TransactionConflict"].includes(code))) throw error;
    throw new StoreError("Stock or prices changed. Review your basket and try again.", 409);
  }
  return receipt;
}
