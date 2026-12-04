-- Paid features stay off until the owner approves prices, plan terms and a
-- refund policy, and connects a payment account. Listing a property and
-- contacting a lister are free in the meantime.
--
-- Turning a product on is a deliberate act: set `active` to true for that row
-- after its price and terms are approved.
UPDATE billing_products SET active = false, updated_at = now();

COMMENT ON COLUMN billing_products.active IS
'Off until the owner has approved this product''s price, duration, benefit, cancellation and refund terms. A product that is off is never offered or charged for.';

-- Refunds and reversals are recorded as their own events rather than by
-- overwriting the purchase, so the payment history can be reconciled against
-- the provider and read back in order.
CREATE TABLE billing_events (
    id uuid PRIMARY KEY,
    purchase_id uuid NOT NULL REFERENCES billing_purchases ON DELETE RESTRICT,
    kind text NOT NULL CHECK (kind IN (
        'initialized', 'succeeded', 'failed', 'refunded', 'reversed', 'manual_adjustment'
    )),
    amount_kobo bigint NOT NULL CHECK (amount_kobo >= 0),
    currency char(3) NOT NULL DEFAULT 'NGN',
    provider_reference text,
    -- Who recorded a manual correction. Provider-driven events have no actor.
    actor_id uuid REFERENCES users ON DELETE SET NULL,
    note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX billing_events_purchase ON billing_events(purchase_id, created_at);
CREATE INDEX billing_events_recent ON billing_events(created_at DESC, id DESC);

-- The same guarantee the administrative history has: a recorded money event is
-- not rewritable through the application.
CREATE TRIGGER billing_events_no_rewrite
BEFORE UPDATE OR DELETE ON billing_events
FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_append_only();

-- The price and terms a customer actually agreed to, captured at purchase so a
-- later price change cannot rewrite what was charged.
ALTER TABLE billing_purchases
ADD COLUMN product_name_at_purchase text,
ADD COLUMN price_kobo_at_purchase bigint
    CHECK (price_kobo_at_purchase IS NULL OR price_kobo_at_purchase > 0),
ADD COLUMN duration_days_at_purchase integer
    CHECK (duration_days_at_purchase IS NULL OR duration_days_at_purchase BETWEEN 1 AND 366),
ADD COLUMN terms_at_purchase text,
ADD COLUMN refunded_at timestamptz,
ADD COLUMN refund_reason text
    CHECK (refund_reason IS NULL OR length(refund_reason) BETWEEN 5 AND 2000),
ADD COLUMN refunded_by uuid REFERENCES users ON DELETE SET NULL;

INSERT INTO billing_events(id, purchase_id, kind, amount_kobo, currency, provider_reference, created_at)
SELECT gen_random_uuid(), id,
       CASE status WHEN 'initialized' THEN 'initialized' ELSE status END,
       amount_kobo, currency, provider_reference, created_at
FROM billing_purchases;
