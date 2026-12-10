-- Saved searches, and new-listing alerts for them.
--
-- Alerts are opt-in per saved search and off when a search is first created:
-- saving a search is a convenience, and agreeing to be emailed is a separate
-- decision. Everything needed to stop them is reachable without signing in,
-- because an unsubscribe link that demands a password is not an unsubscribe
-- link.

CREATE TABLE saved_searches (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    -- The filters, stored in the same shape the public search endpoint accepts,
    -- so what an alert matches cannot drift from what the site searches.
    filters jsonb NOT NULL DEFAULT '{}'::jsonb,
    -- A readable rendering of those filters, so a notification and an email can
    -- say what was being watched without re-deriving it from the filters.
    summary text NOT NULL DEFAULT '',
    alerts_enabled boolean NOT NULL DEFAULT false,
    frequency text NOT NULL DEFAULT 'daily'
        CHECK (frequency IN ('hourly', 'daily', 'weekly')),
    -- Listings published after this have not been reported for this search yet.
    -- Set to the creation time so saving a search never immediately emails the
    -- entire existing catalogue.
    watermark timestamptz NOT NULL DEFAULT now(),
    last_alert_at timestamptz,
    last_match_count integer NOT NULL DEFAULT 0 CHECK (last_match_count >= 0),
    -- A single-purpose capability, used only to switch this search's alerts
    -- off from an email link. It cannot read anything or delete anything, and
    -- it is replaced whenever alerts are switched back on.
    unsubscribe_token text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- One name per person, compared without case or surrounding space, so "Lekki
-- 2 bed" and "lekki 2 bed " cannot both exist and confuse their owner.
CREATE UNIQUE INDEX saved_searches_one_name_per_person
    ON saved_searches(user_id, lower(btrim(name)));

-- The alert pass reads only enabled rows, oldest attempt first.
CREATE INDEX saved_searches_due
    ON saved_searches(last_alert_at NULLS FIRST)
    WHERE alerts_enabled;

CREATE INDEX saved_searches_owner ON saved_searches(user_id, created_at DESC);

-- A separate email switch from general activity email: somebody may want to
-- hear about their inquiries but not about new listings, and the reverse.
ALTER TABLE notification_preferences
    ADD COLUMN email_saved_searches boolean NOT NULL DEFAULT true;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
    'inquiry_received',
    'inquiry_updated',
    'inspection_requested',
    'inspection_updated',
    'inspection_meeting_set',
    'location_share_started',
    'listing_confirmation_due',
    'review_received',
    'admin_access_granted',
    'admin_sign_in_alert',
    'saved_search_matches'
));
