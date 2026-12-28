-- Rollback script for 021_push_queue_cancelled_status.sql
BEGIN;

UPDATE push_queue SET status = 'EXPIRED_DEVICE' WHERE status = 'CANCELLED_STALE';

ALTER TABLE push_queue
DROP CONSTRAINT IF EXISTS push_queue_status_check;

ALTER TABLE push_queue
ADD CONSTRAINT push_queue_status_check CHECK (
    status IN ('QUEUED', 'ACCEPTED', 'FAILED', 'EXPIRED_DEVICE')
);

DELETE FROM migrations WHERE name = '021_push_queue_cancelled_status.sql';

COMMIT;
