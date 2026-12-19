-- Up Migration

-- Request a Product (V1). Admin screenshots for Ask Apex (SHOT-01).
-- Each row holds one image and the text description Bedrock wrote for it.
-- Spec: design-docs/request-a-product.md

CREATE TABLE product_request_screenshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg')),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  storage_path TEXT NOT NULL,
  description TEXT NOT NULL CHECK (length(trim(description)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_product_request_screenshots_request
  ON product_request_screenshots (request_id, created_at);

-- Down Migration

DROP TABLE IF EXISTS product_request_screenshots;
