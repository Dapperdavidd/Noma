-- Complete listing economics. A seeker must be able to see the whole amount
-- required before moving in, not only the headline price.
ALTER TABLE properties
ADD COLUMN service_charge bigint
    CHECK (service_charge IS NULL OR (service_charge >= 0 AND service_charge <= 9007199254740991)),
ADD COLUMN caution_deposit bigint
    CHECK (caution_deposit IS NULL OR (caution_deposit >= 0 AND caution_deposit <= 9007199254740991)),
ADD COLUMN agency_fee bigint
    CHECK (agency_fee IS NULL OR (agency_fee >= 0 AND agency_fee <= 9007199254740991)),
ADD COLUMN legal_fee bigint
    CHECK (legal_fee IS NULL OR (legal_fee >= 0 AND legal_fee <= 9007199254740991)),
ADD COLUMN other_fees bigint
    CHECK (other_fees IS NULL OR (other_fees >= 0 AND other_fees <= 9007199254740991)),
ADD COLUMN fees_note text
    CHECK (fees_note IS NULL OR length(fees_note) BETWEEN 1 AND 1000),
ADD COLUMN move_in_total bigint GENERATED ALWAYS AS (
    price
    + COALESCE(service_charge, 0)
    + COALESCE(caution_deposit, 0)
    + COALESCE(agency_fee, 0)
    + COALESCE(legal_fee, 0)
    + COALESCE(other_fees, 0)
) STORED,
ADD COLUMN available_from date,
ADD COLUMN availability_confirmed_at timestamptz,
ADD COLUMN stale_reminder_sent_at timestamptz,
ADD COLUMN closed_reason text
    CHECK (closed_reason IS NULL OR length(closed_reason) BETWEEN 3 AND 500);

-- Published listings count as confirmed at the moment they were published.
UPDATE properties
SET availability_confirmed_at = COALESCE(published_at, updated_at)
WHERE status = 'active';

-- Review queue for listings whose availability has not been reconfirmed.
CREATE INDEX properties_stale_confirmation
ON properties(availability_confirmed_at NULLS FIRST, id)
WHERE status = 'active';

-- Every status change is recorded so the listing lifecycle can be audited.
CREATE TABLE property_status_events (
    id uuid PRIMARY KEY,
    property_id uuid NOT NULL REFERENCES properties ON DELETE CASCADE,
    actor_id uuid REFERENCES users ON DELETE SET NULL,
    from_status text NOT NULL,
    to_status text NOT NULL,
    reason text CHECK (reason IS NULL OR length(reason) BETWEEN 3 AND 500),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX property_status_events_property
ON property_status_events(property_id, created_at DESC);

-- Normalised address used to surface likely duplicate listings for review.
-- Comparison only: it never replaces the human decision.
CREATE INDEX properties_duplicate_fingerprint
ON properties(city_id, listing_type, price, lower(regexp_replace(address, '[^a-zA-Z0-9]', '', 'g')));
