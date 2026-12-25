# GreenCrate

A grocery store on AWS that lowers the price of each batch as its expiry date gets closer. It was built as a five-person group project for Introduction to Cloud Computing at Symbiosis International University, Dubai.

It ran on AWS in December 2026 and is now being retired, so this page is the record of what it did and how it worked.

![Walkthrough: browsing batches, the basket rule, checkout, scanning in stock, the orders dashboard and the nightly email](docs/images/walkthrough.gif)

The walkthrough above runs for 82 seconds and has no sound. [Download the sharper video](docs/walkthrough.mp4?raw=true) (MP4, 5.7 MB).

## The problem

Shops receive the same product in batches with different expiry dates. Customers take the freshest one, and nobody has time to re-price the rest every day, so older stock gets thrown away.

GreenCrate works the price out from the expiry date every time someone opens the store. Nobody has to edit a price, and expired food disappears by itself.

![Price of an AED 15.00 yogurt: full price until four days left, then 12.00, 10.50 and 6.00, then not for sale](docs/images/pricing.png)

Two rules stop the discounts from replacing normal sales:

- Discounted items, called Eco-Saver, can only be bought with at least **AED 20.00 of full-price Fresh items**.
- Each batch sells at most **8 units** at a discount.

## The store

![Storefront with Fresh and Eco-Saver prices on each product](docs/images/storefront.jpg)

Each product card shows its Fresh and Eco-Saver batches with their own price and expiry date.

| Checkout locked | Order placed |
|---|---|
| ![Basket with one Eco-Saver item and checkout disabled](docs/images/basket-locked.jpg) | ![Receipt after a successful order](docs/images/receipt.jpg) |
| An Eco-Saver item on its own cannot be bought. | With enough Fresh items, the order goes through and stock drops. |

## The staff side

| Adding stock | Orders |
|---|---|
| ![A scanned QR code showing product, quantity and dates](docs/images/admin-scan.png) | ![Orders dashboard with totals and itemised orders](docs/images/orders.png) |
| Staff type in a batch or scan its QR code. Nothing is saved until they confirm. | Every order with its items, savings and total, refreshed every 30 seconds. |

At 00:05 each night the store manager gets an email listing what has expired and what is about to.

![Expiry report email received on 5 December 2026](docs/images/expiry-email.png)

## How it fits together

![Architecture: browser to CloudFront and S3, browser to the API Lambda and DynamoDB, a nightly alerts Lambda to SNS, and deployment from GitHub Actions](docs/images/architecture.png)

Everything is serverless and runs in `eu-north-1` (Stockholm). The code only runs when a request or the nightly schedule calls it.

| Part | What it does |
|---|---|
| S3 and CloudFront | Hold and serve the three pages. The bucket is private and only CloudFront can read it. |
| Lambda `GreenCrateApi` | Catalog, checkout and staff requests |
| Lambda `GreenCrateAlerts` | Builds the nightly expiry report |
| DynamoDB | Products, batches and orders, with on-demand capacity |
| EventBridge Scheduler and SNS | Start the report and email it |
| CloudWatch | Logs from both functions |
| GitHub Actions | Deployed the site and both functions on every push to `main` |

The tables and the API function as they were in the AWS console:

![DynamoDB console listing the three GreenCrate tables](docs/images/aws-dynamodb.png)

![Lambda console showing the function URL and CORS settings](docs/images/aws-lambda.png)

## What happens at checkout

The browser applies the rules so the customer gets quick feedback. The server applies them again, because anything in a browser can be changed.

![Checkout checks in order, with the response for each failure](docs/images/checkout.png)

The code is in [`checkout.mjs`](backend/checkout.mjs) and [`pricing.mjs`](backend/pricing.mjs).

## Problems we ran into

**A saved discount goes out of date.** We store only the expiry date and calculate the discount on each request.

**A double click could place two orders.** The browser creates one ID per checkout. If the same ID arrives again, the server returns the first receipt instead of saving another order.

**Two customers can want the last item.** The order and the stock change are written in one transaction, which fails if the stock moved after it was read.

**Midnight in Dubai is not midnight on AWS.** Lambda runs on UTC, so both functions work out today's date for UTC+4, and the schedule uses the Asia/Dubai time zone.

**The first automatic deployment broke the store.** The functions still pointed at `index.handler` after the files were renamed. The CloudWatch logs showed the missing module, and changing the handlers to `api.handler` and `alerts.handler` fixed it.

## What was tested

These rules were checked against the backend code in this repository, running with a local DynamoDB. The checks are not part of the repository.

| Case | Result |
|---|---|
| 3, 2 and 1 days left | 20%, 30% and 60% off |
| More than 3 days left | Full price |
| Expiry date reached | Hidden from the store |
| Eco-Saver with no Fresh items | Rejected, 422 |
| Eco-Saver with AED 20.00 or more of Fresh | Order placed |
| Same order sent twice | One order, same receipt |
| Same order ID with a different basket | Rejected, 409 |
| More units than in stock | Rejected, 409 |
| Price changed in the browser | Rejected, 409 |
| Nine Eco-Saver units from one batch | Rejected, 409 |
| Wrong staff password | Rejected, 401 |
| New batch with a past expiry date | Rejected, 400 |

## Limitations

- Approve and Cancel on the orders page only change what is on screen. Saving them needs an order status, and cancelling would have to return the stock.
- Staff share one password. Separate accounts would be the next step.
- There is no online payment. Orders are for pickup.
- The API reads whole tables, which suits 8 products but not a large shop.

## Reference

<details>
<summary>API</summary>

| Method | Path | Staff password | Purpose |
|---|---|---|---|
| GET | `/catalog` | No | Products with priced batches |
| POST | `/checkout` | No | Check the basket, save the order, reduce stock |
| GET | `/admin/products` | Yes | Products for the stock form |
| POST | `/admin/batch` | Yes | Add a batch |
| GET | `/admin/orders` | Yes | Latest 100 orders |

The staff password is sent in the `x-admin-key` header and compared with the `ADMIN_PASSWORD` environment variable. It was never stored in this repository.

</details>

<details>
<summary>Database</summary>

Prices are whole numbers in fils (AED x 100).

| Table | Key | Fields |
|---|---|---|
| `GreenCrateProducts` | `id` | `name`, `category`, `description`, `unit`, `image`, `basePriceCents`, `rank` |
| `GreenCrateBatches` | `id` | `productId`, `quantity`, `expiryDate`, `productionDate` (optional), `ecoSold` |
| `GreenCrateOrders` | `requestId` | `fingerprint` (the basket that was sent), `receipt` (items, totals, pickup name, time) |

</details>

<details>
<summary>Batch QR codes</summary>

`GC1|product|quantity|expiry|production`, for example `GC1|olive-oil|24|2026-12-14|2026-12-04`. The production date is optional.

</details>

<details>
<summary>Files</summary>

```
frontend/   index.html, style.css, script.js   storefront
            admin.html                         add stock
            orders.html                        orders dashboard
backend/    api.mjs                            request routing
            pricing.mjs                        discounts and basket rules
            checkout.mjs                       orders and stock
            admin.mjs                          staff actions
            dynamodb.mjs                       database access
alerts/     alerts.mjs                         nightly report
docs/       images and walkthrough video
```

</details>

<details>
<summary>Running it on AWS again</summary>

1. Create the three DynamoDB tables and add products and batches.
2. Create `GreenCrateApi` (Node.js, handler `api.handler`) with a Function URL, the `ADMIN_PASSWORD` variable, and CORS allowing the `content-type` and `x-admin-key` headers.
3. Create `GreenCrateAlerts` (handler `alerts.handler`), an SNS topic with an email subscription, and an EventBridge schedule of `5 0 * * ? *` in Asia/Dubai.
4. Create a private S3 bucket behind CloudFront.
5. Replace the API address in `script.js`, `admin.html` and `orders.html`, the topic in `alerts.mjs`, and the bucket and distribution in `deploy.yml`.
6. Add `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` as repository secrets, then turn on the deploy workflow, which is currently disabled.

</details>

The walkthrough and store screenshots show the code in this repository running locally with sample stock and made-up orders. The email and AWS console images are from the live deployment.
