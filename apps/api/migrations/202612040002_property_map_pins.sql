-- Map coordinates with a deliberate privacy boundary.
--
-- `latitude`/`longitude` hold the precise pin the lister placed. They are only
-- ever returned to the lister and to administrators. `public_latitude` and
-- `public_longitude` hold the coordinates served to the public: identical to the
-- precise pin when the lister chose to publish an exact location, and snapped to
-- a coarse grid otherwise, so an occupied home cannot be pinpointed from a
-- public listing.
ALTER TABLE properties
ADD COLUMN location_precision text NOT NULL DEFAULT 'approximate'
    CHECK (location_precision IN ('exact', 'approximate')),
ADD COLUMN public_latitude numeric(9,6)
    CHECK (public_latitude IS NULL OR public_latitude BETWEEN -90 AND 90),
ADD COLUMN public_longitude numeric(9,6)
    CHECK (public_longitude IS NULL OR public_longitude BETWEEN -180 AND 180),
ADD COLUMN coordinates_source text
    CHECK (coordinates_source IS NULL OR coordinates_source IN ('lister_pin', 'address_search', 'admin_correction')),
ADD COLUMN coordinates_updated_at timestamptz,
-- A public pin is meaningless without the precise pin it was derived from.
ADD CONSTRAINT properties_public_pin_requires_pin
    CHECK ((public_latitude IS NULL) = (public_longitude IS NULL)),
ADD CONSTRAINT properties_pin_pairs
    CHECK ((latitude IS NULL) = (longitude IS NULL));

-- Bounds and radius queries filter on the public pin, never the precise one.
CREATE INDEX properties_map_bounds
ON properties(public_latitude, public_longitude)
WHERE status = 'active' AND public_latitude IS NOT NULL;

-- Listings that still need a pin before they can appear on the map.
CREATE INDEX properties_missing_pin
ON properties(created_at, id)
WHERE status = 'active' AND public_latitude IS NULL;
