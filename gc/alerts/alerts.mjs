import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";

const topicArn = "arn:aws:sns:eu-north-1:161877660095:GreenCrate-ExpiryAlerts";
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});

async function readTable(TableName) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await db.send(new ScanCommand({ TableName, ExclusiveStartKey }));
    items.push(...page.Items);
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

export async function handler() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
  const [products, batches] = await Promise.all([
    readTable("GreenCrateProducts"),
    readTable("GreenCrateBatches")
  ]);
  const names = new Map(products.map(p => [p.id, p.name]));
  const due = batches
    .map(b => ({ ...b, days: (Date.parse(b.expiryDate) - Date.parse(today)) / 86400000 }))
    .filter(b => b.quantity > 0 && b.days <= 3)
    .sort((a, b) => a.days - b.days);

  const fmt = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

  const groups = [
    { title: "🔴 EXPIRED, pull from shelf", test: d => d <= 0 },
    { title: "🟠 EXPIRES TOMORROW", test: d => d === 1 },
    { title: "🟡 2 DAYS LEFT", test: d => d === 2 },
    { title: "🟢 3 DAYS LEFT", test: d => d === 3 }
  ];

  const sections = groups
    .map(g => {
      const items = due.filter(b => g.test(b.days));
      if (!items.length) return null;
      const rows = items.map(b => {
        const name = names.get(b.productId) ?? b.productId;
        const expired = b.days <= 0 ? `, expired ${b.days === 0 ? "today" : fmt(b.expiryDate)}` : "";
        return `  • ${name} (${b.id}) x${b.quantity}${expired}`;
      });
      return `${g.title} (${items.length})\n${rows.join("\n")}`;
    })
    .filter(Boolean);

  const message = sections.length
    ? `🥬 GreenCrate Expiry Report: ${fmt(today)} ${today.slice(0, 4)}\n\n${sections.join("\n\n")}`
    : "🥬 GreenCrate: nothing expired or expiring in the next 3 days.";

  await sns.send(new PublishCommand({
    TopicArn: topicArn,
    Subject: `GreenCrate expiry report ${today}`,
    Message: message
  }));

  return { today, batchesReported: due.length };
}
