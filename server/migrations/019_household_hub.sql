-- 019_household_hub.sql
-- Adds Household Hub tables: shared_expenses, expense_shares, expense_audit_history,
-- house_menus, pantry, pantry_transactions, upi_accounts, upi_payment_submissions,
-- browser_devices, push_queue, notification_preferences, and enhances notifications.
-- Preserves all existing users, households, bills, payments, food_records, and chore data.

-- 1. Enhance notifications table for Personal vs Group isolation, categories, and deep links
ALTER TABLE notifications
ADD COLUMN IF NOT EXISTS household_id INT REFERENCES households(id) ON DELETE CASCADE,
ADD COLUMN IF NOT EXISTS scope VARCHAR(30) NOT NULL DEFAULT 'PERSONAL' CHECK (scope IN ('PERSONAL', 'GROUP', 'EMERGENCY')),
ADD COLUMN IF NOT EXISTS category VARCHAR(50) NOT NULL DEFAULT 'GENERAL',
ADD COLUMN IF NOT EXISTS link_url VARCHAR(255) DEFAULT '/notifications',
ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS sender_id VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_user_scope_read
ON notifications (user_id, scope, is_read, created_at DESC);

-- 2. Notification preferences per user
CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id VARCHAR(255) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    food_reminders BOOLEAN NOT NULL DEFAULT TRUE,
    chore_reminders BOOLEAN NOT NULL DEFAULT TRUE,
    payment_reminders BOOLEAN NOT NULL DEFAULT TRUE,
    expense_updates BOOLEAN NOT NULL DEFAULT TRUE,
    announcements BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 3. Browser devices (Web Push subscriptions)
CREATE TABLE IF NOT EXISTS browser_devices (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh_key TEXT NOT NULL,
    auth_key TEXT NOT NULL,
    device_label VARCHAR(255),
    user_agent TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_browser_devices_user_active
ON browser_devices (user_id, is_active);

-- 4. Push delivery queue & status tracking
CREATE TABLE IF NOT EXISTS push_queue (
    id SERIAL PRIMARY KEY,
    notification_id INT REFERENCES notifications(id) ON DELETE CASCADE,
    user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id INT REFERENCES browser_devices(id) ON DELETE SET NULL,
    payload JSONB NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'ACCEPTED', 'FAILED', 'EXPIRED_DEVICE')),
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 3,
    last_error TEXT,
    provider_status_code INT,
    next_retry_at TIMESTAMPTZ,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_push_queue_status_retry
ON push_queue (status, next_retry_at)
WHERE status IN ('QUEUED', 'FAILED');

CREATE INDEX IF NOT EXISTS idx_push_queue_user_notif
ON push_queue (user_id, notification_id);

-- 5. Shared expenses
CREATE TABLE IF NOT EXISTS shared_expenses (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(50) NOT NULL CHECK (
        category IN ('Rent', 'Groceries', 'Electricity', 'Water', 'Gas', 'Wi-Fi', 'Cleaning', 'Maintenance', 'Emergency', 'Other')
    ),
    total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise > 0),
    paid_by_user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    split_type VARCHAR(30) NOT NULL DEFAULT 'EQUAL' CHECK (split_type IN ('EQUAL', 'CUSTOM', 'SELECTED')),
    expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
    idempotency_key VARCHAR(255),
    status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
    created_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shared_expenses_idempotency
ON shared_expenses (household_id, idempotency_key)
WHERE idempotency_key IS NOT NULL AND status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_shared_expenses_household_date
ON shared_expenses (household_id, expense_date DESC, status);

-- 6. Expense shares
CREATE TABLE IF NOT EXISTS expense_shares (
    id SERIAL PRIMARY KEY,
    expense_id INT NOT NULL REFERENCES shared_expenses(id) ON DELETE CASCADE,
    user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    share_amount_paise INTEGER NOT NULL CHECK (share_amount_paise >= 0),
    paid_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_paise >= 0),
    payment_status VARCHAR(40) NOT NULL DEFAULT 'PENDING' CHECK (
        payment_status IN ('PENDING', 'PENDING_VERIFICATION', 'PAID', 'REJECTED', 'WAIVED')
    ),
    payment_reference VARCHAR(255),
    payment_submitted_at TIMESTAMPTZ,
    confirmed_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    confirmed_at TIMESTAMPTZ,
    rejection_reason TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(expense_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_expense_shares_user_status
ON expense_shares (user_id, payment_status);

-- 7. Expense audit history
CREATE TABLE IF NOT EXISTS expense_audit_history (
    id SERIAL PRIMARY KEY,
    expense_id INT NOT NULL REFERENCES shared_expenses(id) ON DELETE CASCADE,
    actor_id VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(50) NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'REVERSED', 'PAYMENT_SUBMITTED', 'PAYMENT_CONFIRMED', 'PAYMENT_REJECTED')),
    previous_data JSONB,
    new_data JSONB,
    reason TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 8. House menus (Breakfast, Lunch, Dinner)
CREATE TABLE IF NOT EXISTS house_menus (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    menu_date DATE NOT NULL,
    breakfast TEXT DEFAULT '',
    lunch TEXT DEFAULT '',
    dinner TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    published_at TIMESTAMPTZ,
    published_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(household_id, menu_date)
);

-- Configurable food cancellation deadline on households (default 22:00 IST)
ALTER TABLE households
ADD COLUMN IF NOT EXISTS food_cancel_deadline_hour INT NOT NULL DEFAULT 22,
ADD COLUMN IF NOT EXISTS food_cancel_deadline_minute INT NOT NULL DEFAULT 0;

-- 9. Pantry (Grocery Inventory)
CREATE TABLE IF NOT EXISTS pantry (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    item_name VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL DEFAULT 'Groceries',
    unit VARCHAR(50) NOT NULL DEFAULT 'kg',
    quantity NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    min_threshold NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (min_threshold >= 0),
    last_unit_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK (last_unit_cost_paise >= 0),
    updated_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(household_id, item_name)
);

CREATE TABLE IF NOT EXISTS pantry_transactions (
    id SERIAL PRIMARY KEY,
    pantry_id INT NOT NULL REFERENCES pantry(id) ON DELETE CASCADE,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    transaction_type VARCHAR(30) NOT NULL CHECK (transaction_type IN ('PURCHASE', 'CONSUME', 'ADJUST')),
    quantity_delta NUMERIC(10, 2) NOT NULL,
    cost_paise INTEGER NOT NULL DEFAULT 0 CHECK (cost_paise >= 0),
    expense_id INT REFERENCES shared_expenses(id) ON DELETE SET NULL,
    notes TEXT,
    created_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 10. UPI accounts & payment verification submissions
CREATE TABLE IF NOT EXISTS upi_accounts (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    upi_id VARCHAR(255) NOT NULL,
    payee_name VARCHAR(255) NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(household_id, user_id, upi_id)
);

CREATE TABLE IF NOT EXISTS upi_payment_submissions (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    payer_user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_user_id VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    target_type VARCHAR(30) NOT NULL CHECK (target_type IN ('BILL', 'EXPENSE_SHARE')),
    target_id INT NOT NULL,
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    upi_id VARCHAR(255) NOT NULL,
    payment_reference VARCHAR(255) NOT NULL,
    status VARCHAR(40) NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK (
        status IN ('PENDING_VERIFICATION', 'CONFIRMED', 'REJECTED')
    ),
    rejection_reason TEXT,
    confirmed_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 11. Ensure additional household duty definitions exist for Household 1 if Household 1 exists
INSERT INTO chore_definitions (household_id, name, description)
SELECT 1, v.name, v.description
FROM (VALUES
    ('Kitchen Cleaning', 'Clean kitchen counter, stove, and sink area'),
    ('Room Cleaning', 'Sweep and mop shared living/dining room'),
    ('Bathroom Cleaning', 'Clean shared bathroom and replenish supplies')
) AS v(name, description)
WHERE EXISTS (SELECT 1 FROM households WHERE id = 1)
  AND NOT EXISTS (
    SELECT 1 FROM chore_definitions cd WHERE cd.household_id = 1 AND cd.name = v.name
  );
