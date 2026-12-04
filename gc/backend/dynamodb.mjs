import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";

export const tables = Object.freeze({
  products: "GreenCrateProducts",
  batches: "GreenCrateBatches",
  orders: "GreenCrateOrders"
});

export function connect({ region, endpoint = process.env.GREENCRATE_DYNAMODB_LOCAL } = {}) {
  const options = region ? { region } : {};
  if (endpoint) {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname) ||
        url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Use a loopback HTTP address for DynamoDB Local, such as http://127.0.0.1:8000.");
    }
    options.endpoint = url.origin;
    options.region ??= "us-east-1";
    options.credentials = { accessKeyId: "greencratelocal", secretAccessKey: "local-only" };
  }
  const client = new DynamoDBClient(options);
  return { client, document: DynamoDBDocumentClient.from(client) };
}

export async function getItem(document, table, key) {
  const result = await document.send(new GetCommand({
    TableName: table,
    Key: key,
    ConsistentRead: true
  }));
  return result.Item;
}

export async function readTable(document, table) {
  const items = [];
  let lastKey;
  do {
    const page = await document.send(new ScanCommand({
      TableName: table,
      ConsistentRead: true,
      ...(lastKey ? { ExclusiveStartKey: lastKey } : {})
    }));
    items.push(...(page.Items ?? []));
    lastKey = page.LastEvaluatedKey;
  } while (lastKey);
  return items;
}
