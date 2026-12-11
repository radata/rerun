-- A coworker could read Shopify orders but not ship them (RER-981). cob-shopify-mcp has the fulfillment
-- tools, but the catalog turned them off, and its create_fulfillment ships a whole fulfillment order: there
-- was no way to ship one line of it. Shopify now runs Rerun's fork of the server, whose create_fulfillment
-- takes the lines to ship and whose get_fulfillment_orders names each line. The four fulfillment tools are
-- on again, the connection guide asks for the fulfillment order scopes, and the skill says how to ship.
-- An app already connected keeps its old server until Shopify is saved again from Rerun, which it has to
-- be anyway once the store's app has the new scopes.
update public.services
   set manifest = jsonb_set(
         replace(replace(replace(
           manifest::text,
           'cob-shopify-mcp@0.12.1',
           'github:Rerun-build/cob-shopify-mcp#v0.12.1-rerun.1'),
           'sales_comparison,create_fulfillment,update_fulfillment_tracking,get_fulfillment_orders,get_order_fulfillment_status,create_draft_order',
           'sales_comparison,create_draft_order'),
           '`read_customers`, `write_customers`, `read_reports`, then click **Release**',
           '`read_customers`, `write_customers`, `read_reports`, `read_merchant_managed_fulfillment_orders`, `write_merchant_managed_fulfillment_orders`, `read_third_party_fulfillment_orders`, `write_third_party_fulfillment_orders`, then click **Release**'
         )::jsonb,
         '{skills,0,body}',
         to_jsonb(replace(
           manifest #>> '{skills,0,body}',
           $old$

Confirm the target store before any write$old$,
           $new$
- Ship an order: find it (`get_order_by_name`, `search_orders`), call `get_fulfillment_orders` with its GID, then `create_fulfillment` once per fulfillment order with `tracking_company`, `tracking_number` and `tracking_url`. To ship only some items, pass `line_items` with the fulfillment order line item ids and quantities that `get_fulfillment_orders` returned. Set `notify_customer: true` only when the user asked for the customer to be emailed. Correct a tracking number already sent with `update_fulfillment_tracking`.
- An `Access denied` on these tools means the store's app lacks the fulfillment order scopes: ask the user to add them to it (in the Shopify Dev Dashboard, then release it; or, for an app made before 2026, in the Shopify admin under Settings → Apps → Develop apps), then save Shopify again in Rerun.

Confirm the target store before any write$new$
         ))
       ),
       updated_at = now()
 where slug = 'shopify'
   and manifest #>> '{skills,0,name}' = 'shopify-usage'
   and position('cob-shopify-mcp@0.12.1' in manifest::text) > 0
   and position($old$

Confirm the target store before any write$old$ in manifest #>> '{skills,0,body}') > 0;
