-- P0-BIZ-001 TASK 01: read-only planning inventory, NOT a deletion script.
-- Prepared from schema/source. Not executed against development or production.
-- Every historical financial, subscription, risk and affiliate dependency needs
-- separate review and explicit deletion approval before any future maintenance.

SELECT m.model_code, m.challenge_type, m.status,
       count(p.id) AS product_versions,
       count(p.id) FILTER (WHERE p.billing_kind='ONE_TIME') AS one_time_versions,
       count(p.id) FILTER (WHERE p.account_size=5000) AS five_k_versions,
       count(p.id) FILTER (WHERE p.status='ACTIVE') AS active_versions
FROM public.challenge_models m
LEFT JOIN public.challenge_products p ON p.model_id=m.id
GROUP BY m.model_code,m.challenge_type,m.status
ORDER BY m.model_code;

WITH candidates AS (
  SELECT p.id,p.account_size,p.billing_kind,p.status,m.model_code
  FROM public.challenge_products p
  LEFT JOIN public.challenge_models m ON m.id=p.model_id
  WHERE p.billing_kind='ONE_TIME' OR p.account_size=5000
     OR p.challenge_type IN ('TWO_STEP','THREE_STEP')
     OR m.model_code IS DISTINCT FROM 'PROP_VENTURAS_ONE_STEP'
)
SELECT c.*,
  (SELECT count(*) FROM public.challenge_checkouts x WHERE x.challenge_product_id=c.id) AS checkouts,
  (SELECT count(*) FROM public.challenge_checkout_items x WHERE x.challenge_product_id=c.id) AS checkout_items,
  (SELECT count(*) FROM public.challenge_orders x WHERE x.challenge_product_id=c.id) AS orders,
  (SELECT count(*) FROM public.challenge_order_items x WHERE x.challenge_product_id=c.id) AS order_items,
  (SELECT count(*) FROM public.challenges x JOIN public.challenge_orders o ON o.id=x.challenge_order_id WHERE o.challenge_product_id=c.id) AS challenges,
  (SELECT count(*) FROM public.payments p JOIN public.challenge_checkouts x ON x.id=p.challenge_checkout_id WHERE x.challenge_product_id=c.id) AS payments,
  (SELECT count(*) FROM public.weekly_subscriptions s JOIN public.challenge_checkouts x ON x.id=s.initial_checkout_id WHERE x.challenge_product_id=c.id) AS subscriptions
FROM candidates c ORDER BY c.model_code,c.account_size,c.id;

-- Live FK dependency graph: do not infer that a RETIRED product is deletable.
SELECT child.relname AS dependent_table,parent.relname AS referenced_table,
       con.conname AS foreign_key,pg_get_constraintdef(con.oid) AS definition
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class child ON child.oid=con.conrelid
JOIN pg_catalog.pg_class parent ON parent.oid=con.confrelid
JOIN pg_catalog.pg_namespace n ON n.oid=parent.relnamespace
WHERE con.contype='f' AND n.nspname='public'
  AND parent.relname IN (
    'challenge_models','challenge_model_rule_versions','challenge_products',
    'challenge_checkouts','challenge_orders','challenge_order_items','challenges',
    'trading_accounts','funded_accounts','payments','affiliate_profiles',
    'affiliate_codes','weekly_subscriptions','billing_obligations')
ORDER BY parent.relname,child.relname,con.conname;

-- Historical paid purchases still classify first-ever customer eligibility.
-- Deleting this evidence can falsely restore a customer's 40% classification.
SELECT p.user_id,count(*) AS historical_confirmed_purchase_payments,
       links.qualifying_purchase_count AS durable_customer_count
FROM public.payments p
LEFT JOIN public.affiliate_customer_links links ON links.user_id=p.user_id
WHERE p.purpose='CHALLENGE_PURCHASE' AND p.status='CONFIRMED'
GROUP BY p.user_id,links.qualifying_purchase_count ORDER BY p.user_id;
