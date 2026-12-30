-- What the lister says they hold to prove the title of a property for sale.
-- This is their claim, not something NOMA has checked, and the listing says so.
-- Existing sale listings stay as they are and show that nothing was declared;
-- a sale cannot be published, or edited while public, without an answer.
ALTER TABLE properties
ADD COLUMN title_document text
    CONSTRAINT properties_title_document_check CHECK (title_document IN (
        'certificate_of_occupancy','governors_consent','right_of_occupancy',
        'registered_deed','excision_or_gazette','unregistered_papers'
    )),
ADD CONSTRAINT properties_title_document_sale_only
    CHECK (title_document IS NULL OR listing_type='sale');
