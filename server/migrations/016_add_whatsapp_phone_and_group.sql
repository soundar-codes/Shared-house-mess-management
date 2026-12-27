-- 016_add_whatsapp_phone_and_group.sql
-- Adds normalized WhatsApp phone number storage on users and common WhatsApp group config on households.
-- Preserves all existing user records and never seeds fake phone numbers.

ALTER TABLE users
ADD COLUMN IF NOT EXISTS whatsapp_phone VARCHAR(20);

ALTER TABLE households
ADD COLUMN IF NOT EXISTS whatsapp_group_name VARCHAR(255),
ADD COLUMN IF NOT EXISTS whatsapp_group_link TEXT;
