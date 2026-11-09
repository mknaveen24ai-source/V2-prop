-- FD-1: immutable recognition evidence, once per buyer/affiliate profile, never per code.
-- No historical rewrite, backfill or invoice reservation. Caller serializes on the buyer row.
CREATE FUNCTION public.affiliate_first_purchase_evidence(p_buyer uuid, p_affiliate uuid, p_exclude_payment uuid DEFAULT NULL)
RETURNS TABLE(source text, source_id uuid, payment_id uuid, eligibility text)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH evidence AS (
    SELECT 'ROLLING'::text AS source, e.id AS source_id, e.payment_id,
           CASE WHEN e.category = 'FIRST_PURCHASE' THEN 'CONSUMED' ELSE 'UNPROVEN' END AS eligibility
      FROM public.affiliate_commission_events e
      JOIN public.payments p ON p.id = e.payment_id
      JOIN public.affiliate_attribution_periods a ON a.id = e.attribution_period_id
      JOIN public.billing_obligations o ON o.id = e.obligation_id
     WHERE e.affiliate_id = p_affiliate AND (p.user_id = p_buyer OR a.buyer_user_id = p_buyer)
       AND e.event_kind = 'RECOGNITION' AND e.basis > 0
       AND (e.category = 'FIRST_PURCHASE' OR o.purpose IN ('SUBSCRIPTION_PURCHASE','FUNDED_ACTIVATION'))
    UNION ALL
    SELECT 'WEEKLY', w.id, w.payment_id,
           CASE WHEN w.rate = 40 THEN 'CONSUMED' ELSE 'UNPROVEN' END
      FROM public.weekly_affiliate_commissions w
      JOIN public.payments p ON p.id = w.payment_id
      JOIN public.billing_obligations o ON o.id = w.obligation_id
     WHERE w.affiliate_id = p_affiliate AND p.user_id = p_buyer AND w.basis > 0
       AND (w.rate = 40 OR o.purpose IN ('SUBSCRIPTION_PURCHASE','FUNDED_ACTIVATION'))
    UNION ALL
    SELECT 'GENERIC', c.id, c.source_payment_id,
           CASE WHEN c.qualifying_purchase_count_snapshot = 1 THEN 'CONSUMED' ELSE 'UNPROVEN' END
      FROM public.affiliate_commissions c
      JOIN public.affiliate_attributions a ON a.id = c.attribution_id
      JOIN public.payments p ON p.id = c.source_payment_id
     WHERE c.affiliate_id = p_affiliate AND (a.buyer_user_id = p_buyer OR p.user_id = p_buyer)
       AND c.commission_basis > 0
  )
  SELECT * FROM evidence e WHERE p_exclude_payment IS NULL OR e.payment_id <> p_exclude_payment
  UNION ALL
  SELECT 'LEGACY_LINK', l.user_id, NULL::uuid, 'UNPROVEN'
    FROM public.affiliate_customer_links l
   WHERE l.user_id = p_buyer AND l.affiliate_id = p_affiliate AND l.qualifying_purchase_count > 0
     AND NOT EXISTS (SELECT 1 FROM evidence)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.affiliate_first_purchase_evidence(uuid,uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_affiliate_first_purchase() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  buyer uuid;
  code_affiliate uuid;
  evidence_payment uuid;
  attribution_buyer uuid;
  attribution_affiliate uuid;
  attribution_code uuid;
  captured_code uuid;
  captured_period uuid;
  captured_purpose text;
  payment_checkout uuid;
  order_checkout uuid;
BEGIN
  IF TG_TABLE_NAME = 'affiliate_commission_events' THEN
    IF NEW.category <> 'FIRST_PURCHASE' THEN RETURN NEW; END IF;
    evidence_payment := NEW.payment_id;
    SELECT p.user_id INTO buyer FROM public.payments p
      WHERE p.id = evidence_payment AND p.billing_obligation_id = NEW.obligation_id
        AND EXISTS (SELECT 1 FROM public.billing_obligations o WHERE o.id=NEW.obligation_id
                    AND o.attribution_period_id=NEW.attribution_period_id
                    AND o.affiliate_code_id=NEW.affiliate_code_id);
    SELECT a.buyer_user_id,a.affiliate_id,a.affiliate_code_id
      INTO attribution_buyer,attribution_affiliate,attribution_code
      FROM public.affiliate_attribution_periods a WHERE a.id = NEW.attribution_period_id;
    IF buyer IS NULL OR buyer IS DISTINCT FROM attribution_buyer
       OR NEW.affiliate_id IS DISTINCT FROM attribution_affiliate
       OR NEW.affiliate_code_id IS DISTINCT FROM attribution_code THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_MISMATCH' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'weekly_affiliate_commissions' THEN
    IF NEW.rate <> 40 THEN RETURN NEW; END IF;
    evidence_payment := NEW.payment_id;
    SELECT s.user_id,o.affiliate_code_id,o.attribution_period_id,o.purpose
      INTO buyer,captured_code,captured_period,captured_purpose
      FROM public.payments p
      JOIN public.billing_obligations o ON o.id=p.billing_obligation_id
      JOIN public.weekly_subscriptions s ON s.id=o.subscription_id
     WHERE p.id=evidence_payment AND o.id=NEW.obligation_id
       AND p.user_id=s.user_id AND p.purpose=o.purpose
       AND (o.purpose <> 'SUBSCRIPTION_PURCHASE' OR p.challenge_checkout_id=s.initial_checkout_id);
    IF buyer IS NULL THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_MISMATCH' USING ERRCODE = '23514';
    END IF;
    -- The mutable customer link is not historical attribution authority. A legacy purchase must
    -- carry its code; a rolling obligation must additionally carry the matching immutable period.
    IF captured_code IS NULL OR (captured_period IS NULL AND captured_purpose <> 'SUBSCRIPTION_PURCHASE') THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_UNPROVEN' USING ERRCODE = '23514';
    END IF;
    SELECT c.affiliate_id INTO code_affiliate FROM public.affiliate_codes c WHERE c.id = NEW.affiliate_code_id;
    IF NEW.affiliate_code_id IS DISTINCT FROM captured_code
       OR NEW.affiliate_id IS DISTINCT FROM code_affiliate THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_MISMATCH' USING ERRCODE = '23514';
    END IF;
    IF captured_period IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.affiliate_attribution_periods a
       WHERE a.id=captured_period AND a.buyer_user_id=buyer
         AND a.affiliate_id=NEW.affiliate_id AND a.affiliate_code_id=NEW.affiliate_code_id
    ) THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_MISMATCH' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.qualifying_purchase_count_snapshot <> 1 AND NEW.applied_rate <> 40 THEN RETURN NEW; END IF;
    evidence_payment := NEW.source_payment_id;
    SELECT p.user_id,p.challenge_checkout_id,o.checkout_id
      INTO buyer,payment_checkout,order_checkout
      FROM public.payments p CROSS JOIN public.challenge_orders o
     WHERE p.id=evidence_payment AND o.id=NEW.challenge_order_id;
    IF buyer IS NULL OR payment_checkout IS NULL OR order_checkout IS NULL THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_UNPROVEN' USING ERRCODE = '23514';
    END IF;
    -- One payment can fund multiple children/items of its exact checkout. It cannot fund an
    -- unrelated same-buyer order, and a challenge from another order is not sale evidence.
    IF payment_checkout IS DISTINCT FROM order_checkout OR NOT EXISTS (
      SELECT 1 FROM public.affiliate_attributions a
      JOIN public.affiliate_codes c ON c.id=a.affiliate_code_id AND c.affiliate_id=a.affiliate_id
      JOIN public.challenge_orders o ON o.id=a.challenge_order_id AND o.user_id=a.buyer_user_id
      JOIN public.challenge_checkouts checkout ON checkout.id=o.checkout_id AND checkout.user_id=o.user_id
      JOIN public.challenges challenge ON challenge.id=NEW.source_challenge_id
       AND challenge.challenge_order_id=o.id AND challenge.user_id=o.user_id
     WHERE a.id=NEW.attribution_id AND a.challenge_order_id=NEW.challenge_order_id
       AND a.buyer_user_id=buyer AND a.affiliate_id=NEW.affiliate_id
       AND o.source='PURCHASE' AND checkout.id=payment_checkout
       AND (challenge.challenge_order_item_id IS NULL OR EXISTS (
         SELECT 1 FROM public.challenge_order_items item
         JOIN public.challenge_checkout_items line ON line.id=item.checkout_item_id
          AND line.checkout_id=checkout.id AND line.challenge_product_id=item.challenge_product_id
         WHERE item.id=challenge.challenge_order_item_id AND item.order_id=o.id
       ))
    ) THEN
      RAISE EXCEPTION 'FIRST_PURCHASE_IDENTITY_MISMATCH' USING ERRCODE = '23514';
    END IF;
  END IF;
  PERFORM id FROM public.users WHERE id = buyer FOR UPDATE;
  -- A separate statement after the lock sees the previous transaction's committed recognition.
  IF EXISTS (SELECT 1 FROM public.affiliate_first_purchase_evidence(buyer,NEW.affiliate_id,evidence_payment)) THEN
    RAISE EXCEPTION 'FIRST_PURCHASE_RELATIONSHIP_POLICY_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_first_purchase() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_commission_events_first_purchase BEFORE INSERT ON public.affiliate_commission_events
FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_first_purchase();
--> statement-breakpoint
CREATE TRIGGER weekly_affiliate_commissions_first_purchase BEFORE INSERT ON public.weekly_affiliate_commissions
FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_first_purchase();
--> statement-breakpoint
CREATE TRIGGER affiliate_commissions_first_purchase BEFORE INSERT ON public.affiliate_commissions
FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_first_purchase();
