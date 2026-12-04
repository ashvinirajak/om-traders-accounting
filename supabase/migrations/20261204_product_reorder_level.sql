-- Add per-product reorder thresholds for stock alerts.
-- Existing products default to 5 units; owners can adjust each threshold in Stock Items.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS reorder_level numeric NOT NULL DEFAULT 5;

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_reorder_level_nonnegative;

ALTER TABLE public.products
  ADD CONSTRAINT products_reorder_level_nonnegative
  CHECK (reorder_level >= 0);

COMMENT ON COLUMN public.products.reorder_level IS
  'Per-product low-stock alert threshold in the product unit.';
