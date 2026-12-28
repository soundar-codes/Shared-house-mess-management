-- 017_add_whatsapp_notification_center.sql
-- Creates editable WhatsApp templates and PostgreSQL notification history tables.

CREATE TABLE IF NOT EXISTS whatsapp_templates (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    notification_type VARCHAR(50) NOT NULL CHECK (
        notification_type IN (
            'PAYMENT_RECEIVED',
            'MESS_UNAVAILABLE',
            'MESS_UNAVAILABLE_REVOKED',
            'LEAVE_CREATED',
            'LEAVE_UPDATED',
            'LEAVE_CANCELLED',
            'CUSTOM_ANNOUNCEMENT'
        )
    ),
    name VARCHAR(150) NOT NULL,
    title_template VARCHAR(255),
    body_template TEXT NOT NULL,
    default_recipient_mode VARCHAR(40) NOT NULL DEFAULT 'INDIVIDUAL' CHECK (
        default_recipient_mode IN ('GROUP', 'INDIVIDUAL', 'MULTIPLE', 'ALL', 'GROUP_AND_INDIVIDUALS')
    ),
    updated_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(household_id, notification_type)
);

CREATE TABLE IF NOT EXISTS whatsapp_notifications (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    notification_type VARCHAR(50) NOT NULL CHECK (
        notification_type IN (
            'PAYMENT_RECEIVED',
            'MESS_UNAVAILABLE',
            'MESS_UNAVAILABLE_REVOKED',
            'LEAVE_CREATED',
            'LEAVE_UPDATED',
            'LEAVE_CANCELLED',
            'CUSTOM_ANNOUNCEMENT'
        )
    ),
    title VARCHAR(255),
    message_content TEXT NOT NULL,
    related_entity_type VARCHAR(50),
    related_entity_id VARCHAR(100),
    event_key VARCHAR(255),
    recipient_mode VARCHAR(40) NOT NULL DEFAULT 'INDIVIDUAL' CHECK (
        recipient_mode IN ('GROUP', 'INDIVIDUAL', 'MULTIPLE', 'ALL', 'GROUP_AND_INDIVIDUALS')
    ),
    include_group BOOLEAN NOT NULL DEFAULT FALSE,
    selected_recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(40) NOT NULL DEFAULT 'PREPARED' CHECK (
        status IN ('DRAFT', 'PREPARED', 'WHATSAPP_OPENED', 'MANUALLY_CONFIRMED', 'CANCELLED')
    ),
    whatsapp_open_count INT NOT NULL DEFAULT 0,
    last_opened_at TIMESTAMP WITH TIME ZONE,
    opened_recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
    manually_confirmed_at TIMESTAMP WITH TIME ZONE,
    manually_confirmed_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    confirmation_note TEXT,
    created_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_notif_event_key
ON whatsapp_notifications (household_id, event_key)
WHERE event_key IS NOT NULL AND status <> 'CANCELLED';

CREATE INDEX IF NOT EXISTS idx_whatsapp_notif_lookup
ON whatsapp_notifications (household_id, notification_type, status, created_at DESC);

-- Seed default templates for household 1 without overwriting any existing templates
INSERT INTO whatsapp_templates (household_id, notification_type, name, title_template, body_template, default_recipient_mode)
SELECT 1, v.notification_type, v.name, v.title_template, v.body_template, v.default_recipient_mode
FROM (VALUES
    (
        'PAYMENT_RECEIVED',
        'Payment Received',
        'Mess Payment Received',
        E'Hello {member_name},\n\nYour mess payment of ₹{amount} has been received successfully.\n\nPayment Date: {payment_date}\nPayment Month: {month}\n\nThank you!',
        'INDIVIDUAL'
    ),
    (
        'MESS_UNAVAILABLE',
        'Mess Unavailable',
        'Mess Unavailability Notice',
        E'Hello everyone,\n\nThe mess will be unavailable on {date}.\n\nAffected Meals: {meals}\nReason: {reason}\n\nPlease make the necessary arrangements.',
        'GROUP'
    ),
    (
        'MESS_UNAVAILABLE_REVOKED',
        'Mess Unavailability Revoked',
        'Mess Resumed Notice',
        E'Hello everyone,\n\nMess unavailability for {date} ({meals}) has been cancelled. The mess will be available as usual.\n\nReason: {reason}',
        'GROUP'
    ),
    (
        'LEAVE_CREATED',
        'Leave Created',
        'Mess Leave Recorded',
        E'Hello {member_name},\n\nYour mess leave has been recorded.\n\nFrom: {start_date}\nTo: {end_date}\nMeals: {meals}\nReason: {reason}',
        'INDIVIDUAL'
    ),
    (
        'LEAVE_UPDATED',
        'Leave Updated',
        'Mess Leave Updated',
        E'Hello {member_name},\n\nYour mess leave details have been updated.\n\nUpdated Period: {start_date} to {end_date}\nMeals: {meals}',
        'INDIVIDUAL'
    ),
    (
        'LEAVE_CANCELLED',
        'Leave Cancelled',
        'Mess Leave Cancelled',
        E'Hello {member_name},\n\nYour mess leave request for {start_date} to {end_date} has been cancelled.',
        'INDIVIDUAL'
    ),
    (
        'CUSTOM_ANNOUNCEMENT',
        'Custom Announcement',
        'Household Announcement',
        E'Hello everyone,\n\n{message}',
        'GROUP'
    )
) AS v(notification_type, name, title_template, body_template, default_recipient_mode)
WHERE EXISTS (SELECT 1 FROM households WHERE id = 1)
ON CONFLICT (household_id, notification_type) DO NOTHING;
