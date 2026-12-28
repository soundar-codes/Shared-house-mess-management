-- 021_push_queue_cancelled_status.sql
-- Allows CANCELLED_STALE status on push_queue when a browser device is logged out or reassigned.

ALTER TABLE push_queue
DROP CONSTRAINT IF EXISTS push_queue_status_check;

ALTER TABLE push_queue
ADD CONSTRAINT push_queue_status_check CHECK (
    status IN ('QUEUED', 'ACCEPTED', 'FAILED', 'EXPIRED_DEVICE', 'CANCELLED_STALE')
);
