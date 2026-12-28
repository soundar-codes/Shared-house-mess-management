-- 018_add_affected_meals_to_food_and_leaves.sql
-- Adds affected_meals metadata to mess unavailability declarations and member leaves
-- while preserving all existing attendance and billing calculations.

ALTER TABLE mess_unavailability_declarations
ADD COLUMN IF NOT EXISTS affected_meals VARCHAR(100) NOT NULL DEFAULT 'all';

ALTER TABLE member_leaves
ADD COLUMN IF NOT EXISTS affected_meals VARCHAR(100) NOT NULL DEFAULT 'all';
