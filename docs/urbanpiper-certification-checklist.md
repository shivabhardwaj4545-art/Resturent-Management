# UrbanPiper POS-Partner Integration Certification Checklist

Mapped to `https://api-docs.urbanpiper.com/downstream/integration-certification/testing-and-validation` and `certification`.
Support contact: `pos.support@urbanpiper.com`

| # | Area | Test Case / Requirement | Endpoint / Module | Status |
|---|---|---|---|---|
| 1 | Auth & Headers | Every outbound request sends `Authorization: apikey <user>:<key>` and `X-UPR-Biz-Id` | `client.ts` | PASS / FAIL |
| 2 | Webhook Auth | Inbound webhooks verify `X-UPR-Biz-Id` and `x_api_token` with `timingSafeEqual`; 401 on mismatch | `webhooks.controller.ts` | PASS / FAIL |
| 3 | Fast Ack & Retry | Persist `UrbanPiperEvent` + `UrbanPiperJob` before 200; return 422 only on invalid schema | `webhooks.controller.ts` | PASS / FAIL |
| 4 | Order Relay | `order_placed` returns `{"order_ref_id": "<id>"}` and emits live Socket.IO alert | `webhooks.controller.ts`, `service.ts` | PASS / FAIL |
| 5 | Idempotency | Duplicate `order_placed` / `order_status_update` returns 2xx and does not duplicate order | `service.ts`, `urbanpiper.test.ts` | PASS / FAIL |
| 6 | Unmapped Item | Unknown `merchant_id` still creates order, flags `UNMAPPED_ITEM`, and alerts owner | `order.mapper.ts` | PASS / FAIL |
| 7 | Modified Order | Swiggy `modified_from` links to original order; `is_modified` shown as `MODIFIED` | `order.mapper.ts`, `service.ts` | PASS / FAIL |
| 8 | Outbound Status | Forward-only `Acknowledged` -> `Food Ready` -> `Dispatched` -> `Cancelled`; India aggregator `Completed` blocked | `service.ts` | PASS / FAIL |
| 9 | Cancellation Rules | Uses `reason_code`; `item_out_of_stock` passes `unavailable`; Swiggy `can_reject_order=false` blocked without retry | `service.ts` | PASS / FAIL |
| 10 | Zomato Customer Cancel | `customer_cancelled` prompts Accept/Reject on owner UI with `timeout_secs` | `service.ts`, `OwnerOrdersPage.tsx` | PASS / FAIL |
| 11 | Rider Info | `rider_status_update` stores rider name, phone, status and renders on order card | `service.ts`, `OwnerOrdersPage.tsx` | PASS / FAIL |
| 12 | Store Sync | `POST /external/api/v1/stores/` + `store_creation` callback updates `upStoreId` and `syncStatus` | `store.mapper.ts`, `service.ts` | PASS / FAIL |
| 13 | Menu Push | Bulk push (`categories -> items -> option_groups -> options -> taxes -> charges`), 1/5s throttle, Zod pre-check | `menu.mapper.ts`, `service.ts` | PASS / FAIL |
| 14 | Store & Item Availability | `/hub/api/v1/location/` (`turn_on_at` 5m–30d) & `/hub/api/v1/items/`; handles `editable=false` | `service.ts`, `UrbanPiperPanel.tsx` | PASS / FAIL |
| 15 | Rate Limit & Recovery | 429 backoff (60s lockout) + Webhook Order Retry API reconciliation job | `client.ts`, `urbanpiper.job.ts` | PASS / FAIL |

## Open TODOs to Confirm with `pos.support@urbanpiper.com`
- `TODO`: Confirm partner-level vs per-restaurant `X-UPR-Biz-Id` credential model for multi-tenant SaaS in production.
- `TODO`: Confirm canonical rider phone field name (`extra.rider_phone` vs `extra.rider_phone_number`) on `Dispatched` for self-delivery in sandbox.
- `TODO`: Confirm exact query/body filter parameters for the Webhook Order Retry API (`/external/api/v1/orders/retry/`) in production.
