# GreenCrate

Serverless grocery store that cuts food waste with expiry-based discounts.
CA4 project, Introduction to Cloud Computing.

**Live site:** https://d3rc5k63hs08o6.cloudfront.net

## The idea

Stores receive the same product in batches with different expiry dates, and staff cannot re-price every batch every day. GreenCrate does it automatically:

- Every batch is **Fresh** (full price) or **Eco-Saver** (discounted, short-dated).
- Prices drop as the expiry date gets closer.
- Expired batches disappear from the storefront.
- To protect normal sales, Eco-Saver items unlock only when the basket has at least **AED 20.00 of Fresh items**.
- Staff add new stock from an admin page (form or QR scan) and see customer orders on a dashboard.
- The store manager gets a nightly email listing what is expired or about to expire.

## Pricing rules

| Days to expiry | Discount | Type |
|---|---|---|
| More than 3 | 0% | Fresh |
| 3 | 20% | Eco-Saver |
| 2 | 30% | Eco-Saver |
| 1 | 60% | Eco-Saver |
| 0 (expiry date reached) | hidden | Removed |

- Each batch can sell at most **8 units** at an Eco-Saver price.
- The AED 20 rule is checked in the browser **and again on the server** at checkout.
- Prices are stored in fils (AED x 100). "Today" is the Dubai date (UTC+4).
- The discount is never stored. It is calculated from the expiry date on every catalog request.

## Architecture

All serverless, in `eu-north-1` (Stockholm), built to stay inside the AWS Free Tier.

| Service | Role |
|---|---|
| S3 + CloudFront | Hosts the website over HTTPS |
| Lambda `GreenCrateApi` (Function URL, CORS on) | Catalog, checkout and admin API |
| Lambda `GreenCrateAlerts` | Builds the nightly expiry report |
| DynamoDB | Products, batches, orders (see the Database section) |
| EventBridge Scheduler | Runs the alerts Lambda every night at 00:05 (Asia/Dubai) |
| SNS | Emails the report to the store manager |
| CloudWatch | Lambda logs and errors |
| IAM | Execution roles for the Lambdas, and a limited deploy user for GitHub Actions |
| GitHub Actions | Deploys the website and both Lambdas on every push to `main` |

## API

| Method | Path | Auth | What it does |
|---|---|---|---|
| GET | `/catalog` | none | Active products with priced batches |
| POST | `/checkout` | none | Validates the basket, enforces the AED 20 rule, writes the order, reduces stock |
| GET | `/admin/products` | `x-admin-key` | Product list for the admin form |
| POST | `/admin/batch` | `x-admin-key` | Adds a stock batch |
| GET | `/admin/orders` | `x-admin-key` | Latest 100 order receipts, newest first |

The admin password is the `ADMIN_PASSWORD` environment variable of `GreenCrateApi`. It is not in this repo. Lambda handlers: `api.handler` and `alerts.handler`.

## Pages

| Page | Purpose |
|---|---|
| `index.html` | Customer storefront: browse Fresh and Eco-Saver batches, basket, checkout |
| `admin.html` | Staff page: add a batch by form or by scanning a QR code (the scan fills the form, staff confirm before saving) |
| `orders.html` | Staff dashboard: live customer orders with totals. Approve and Cancel buttons are a **UI preview only** (they show a message and grey out a card in the browser, nothing is saved) |
| `qr-generator.html` | Demo tool: makes batch QR codes for each expiry tier. Never touches AWS |

Batch QR format: `GC1|product-id|quantity|expiry|production` (production date optional), for example `GC1|olive-oil|24|2026-12-14|2026-12-04`.

## Project structure

```
greencrate/
├── .github/workflows/deploy.yml   Deployment pipeline
├── frontend/
│   ├── index.html                 Storefront markup
│   ├── style.css                  Storefront styles
│   ├── script.js                  Storefront logic, calls the API
│   ├── admin.html                 Add stock (form + QR scan)
│   ├── orders.html                Orders dashboard
│   └── qr-generator.html          Demo QR codes
├── backend/
│   ├── api.mjs                    Request router
│   ├── pricing.mjs                Discount tiers, expiry and basket rules
│   ├── checkout.mjs               Order placement and stock updates
│   ├── admin.mjs                  Admin auth, batch creation, order listing
│   └── dynamodb.mjs               DynamoDB client and helpers
├── alerts/
│   └── alerts.mjs                 Nightly expiry report
└── README.md
```

## Deployment

Every push to `main` runs `.github/workflows/deploy.yml`, which:

1. Syncs `frontend/` to the S3 bucket.
2. Invalidates the CloudFront cache.
3. Zips `backend/` and `alerts/` and updates `GreenCrateApi` and `GreenCrateAlerts`.

AWS credentials come from GitHub repository secrets (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) belonging to an IAM user limited to the site bucket, the CloudFront distribution and the two functions. Edit code in GitHub, not in the Lambda console, because the next push overwrites console edits.

## Database

Three DynamoDB tables (on-demand). Prices are in fils (AED x 100). The discount is never stored.

**GreenCrateProducts** (partition key `id`, 8 items)

| Attribute | Type | Notes |
|---|---|---|
| `id` | String | Slug, e.g. `olive-oil` |
| `name`, `category`, `description`, `unit`, `image` | String | Display fields. Categories: Bakery, Dairy, Produce, Drinks, Snacks, Pantry |
| `basePriceCents` | Number | Full price, e.g. `3200` = AED 32.00 |
| `rank` | Number | Sort order in the catalog |

**GreenCrateBatches** (partition key `id`)

| Attribute | Type | Notes |
|---|---|---|
| `id` | String | Product prefix + number, e.g. `WM-102` |
| `productId` | String | Links to `GreenCrateProducts.id` |
| `quantity` | Number | Units left |
| `expiryDate` | String | `YYYY-MM-DD` (Dubai date) |
| `productionDate` | String | Optional |
| `ecoSold` | Number | Units sold at an Eco-Saver price (cap 8) |

New batch IDs come from the admin route: the product's existing prefix, then the highest number + 1. The write is conditional, so an existing batch is never overwritten.

**GreenCrateOrders** (partition key `requestId`)

| Attribute | Type | Notes |
|---|---|---|
| `requestId` | String | 32-character hex ID made by the browser per checkout, so a double click cannot create two orders |
| `fingerprint` | String | Identifies the basket. Reusing a `requestId` with a changed basket is rejected (409) |
| `receipt` | Map | `id`, `placedAt`, `pickupName`, `lines[]` (batch, product, mode, quantity, price), `units`, `totalCents`, `savingsCents`, `freshCents` |

Relationships: `Products.id` to `Batches.productId`, and `Batches.id` to `Orders.receipt.lines[].batchId`. Tables are small, so the API uses scans.

## Setup (summary)

1. Create the three DynamoDB tables from the Database section and add products and batches.
2. Create `GreenCrateApi` (Node.js, handler `api.handler`) with a Function URL, CORS allowing the `content-type` and `x-admin-key` headers, and the `ADMIN_PASSWORD` variable.
3. Create `GreenCrateAlerts` (handler `alerts.handler`), an SNS topic with an email subscription, and an EventBridge schedule `5 0 * * ? *` in `Asia/Dubai`.
4. Create the S3 bucket and CloudFront distribution, add the repository secrets, and push to `main`.

## Test plan

| Area | Test | Expected |
|---|---|---|
| Pricing | Batches at 4, 3, 2, 1 and 0 days to expiry | 0%, 20%, 30%, 60%, hidden |
| Basket rule | Eco-Saver with less than AED 20 Fresh | Rejected |
| Basket rule | Eco-Saver with AED 20 or more Fresh | Order placed |
| Checkout | Place an order | Row appears in `GreenCrateOrders`, batch stock goes down |
| Stock | Order more than available | Rejected |
| Eco cap | Buy past 8 Eco-Saver units in one batch | Rejected |
| Admin | Wrong password | 401, nothing loads |
| Admin | Valid batch | Appears in `GreenCrateBatches` and in the store |
| Admin | Past expiry date | Rejected |
| QR | Scan a generated code | Form fills, nothing saved until confirmed |
| Orders | Open the dashboard | Real orders and totals match the database |
| Alerts | Scheduled run | Email arrives, CloudWatch log is clean |
| Deployment | Push to `main` | Workflow turns green, change is live |

## Known limitations and future work

- Approve and Cancel on the orders dashboard are not connected to the database. A real version needs an order status in DynamoDB, and cancelling must return stock.
- The admin pages use one shared password, not individual accounts (Cognito would be the next step).
- The store does not load in the Zen browser (cause unknown). It works in Edge and Firefox.
- Possible additions: barcode lookup per product, CSV upload of batches, emailed HTML reports through SES.

## Team

Asghar Ali (website, hosting), Mohammed Ehsan (pricing tiers, AED 20 rule), Aaron Jojo Thomas (database, batch upload), Nair Neharika (alerts, scheduling, monitoring), Mustansir Abdullah (GitHub, AWS account, deployment pipeline).
