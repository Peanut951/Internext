# Storefront rollout

## Before production

- Run [supabase/storefront.sql](../supabase/storefront.sql) in the project's SQL editor. The two new tables are server-only. Confirm SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set on Vercel. Do not expose secrets to Vite.
- Check CRON_SECRET, ALLOYS_CATALOG_XML_FEED_URL (or ALLOYS_CATALOG_FEED_URL) and LEADER_DATA_FEED_URL in Vercel Production. Optional LEADER_BACKUP_FEED_URL must be another authorised URL with the same Leader feed format. LEADER_MIN_PRODUCTS defaults to 1,000; choose a threshold appropriate for the contracted catalogue.
- Confirm the scheduled download rate with the suppliers. The four-minute Vercel stock job is separate from the daily paid DataForSEO job. It can run 360 times per day, plus retries and cold starts.
- Keep the existing order and tracking flows, Stripe configuration, and shipping rates. Standard eligible delivery remains $15 ex GST ($16.50 incl GST). Freight quotes remain separate. Arrival ranges are conditional on dispatch and are not carrier commitments.

## After deploy

1. Check Vercel's /api/cron/stock logs across two scheduled runs. Expect HTTP 200, a current updatedAt, a plausible products count and pending: 0. A 503 with pending items means Leader returned insufficient data. Inspect the supplier response status, endpoint, permissions, format and backup access. A build snapshot preserves listings, not permission to sell unverified inventory.
2. Compare known Leader, Alloys and 4Cabling products against the supplier and signed-out store. Check out-of-stock, quotation and manually adjusted stock as well. Compare the public price with the price shown in cart; separately check reseller ex-GST pricing.
3. Keep the primary Merchant Center source at https://www.internext.com.au/google-products.xml and link the supplemental source https://www.internext.com.au/api/google/products.xml?feed=stock by id for price and availability. Enable scheduled fetches for both. Preview a few IDs after the first successful import. A 503 means the stock update was withheld; inspect the stock refresh before re-fetching. The website cron does not force Google to crawl.
4. Check the next scheduled scan in Admin > Competitor pricing. Verify both active mode and database switch, review rejected reasons and inspect an actual recommendation before assuming discounts are live. Only set COMPETITOR_PROVIDER_PRICES_INCLUDE_GST or COMPETITOR_PROVIDER_PRICES_INCLUDE_SHIPPING to true if the entire provider feed meets that condition. Keep the supplier exclusions and fixed-price list in place.
5. In a test environment, complete a Stripe test purchase and revisit the product on the same browser within 90 days. Submit a review. An admin can publish or hide it on that product page. Check publication from a signed-out browser. Never use live payment details for this check.

## Optional saved-cart reminders

Disabled by default. Create a separate Power Automate HTTPS trigger for type customer_cart_reminder. Map to, subject and html to an email action and preserve the unsubscribe link and business contact details. The request also contains text, source, submittedAt and unsubscribe. Set POWER_AUTOMATE_CART_REMINDER_WEBHOOK_URL and CART_REMINDERS_ENABLED=true only after testing this flow with an internal address. Redeploy after changing settings.

Only signed-in customers who explicitly select the checkbox are included. The job runs at minutes 7 and 37, starting four hours after opt-in. It skips newer orders, defers open Stripe sessions and stops checking after 48 hours. The email links back to /cart?resume=1. The same account can restore available items at current prices; existing cart quantities are retained. A sent status means the webhook accepted the message, not proof of delivery. Check Power Automate run history for delivery failures. Set CART_REMINDERS_ENABLED=false and redeploy to pause reminders without changing order or tracking emails.
