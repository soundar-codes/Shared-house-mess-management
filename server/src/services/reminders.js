const db = require('../utils/db');
const notificationService = require('./notificationService');
const webPushService = require('./webPush');
const whatsappCloud = require('./whatsappCloud');

function getISTDateParts(now = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });
    const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
    const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
    const hour = parseInt(parts.hour, 10) % 24;
    const minute = parseInt(parts.minute, 10);

    const tomorrowDate = new Date(`${dateStr}T00:00:00+05:30`);
    tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
    const tomorrowParts = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(tomorrowDate).map(p => [p.type, p.value])
    );
    const tomorrowStr = `${tomorrowParts.year}-${tomorrowParts.month}-${tomorrowParts.day}`;

    return { dateStr, tomorrowStr, hour, minute };
}

function detectSlotFromIST({ hour, minute }) {
    const totalMinutes = hour * 60 + minute;
    if (totalMinutes >= 6 * 60 + 45 && totalMinutes < 7 * 60 + 45) return 'morning_duties';
    if (totalMinutes >= 7 * 60 + 45 && totalMinutes < 9 * 60) return 'morning_menu';
    if (totalMinutes >= 17 * 60 + 45 && totalMinutes < 19 * 60) return 'evening_duties';
    if (totalMinutes >= 19 * 60 + 45 && totalMinutes < 21 * 60) return 'evening_payments';
    if (totalMinutes >= 21 * 60 + 15 && totalMinutes < 22 * 60 + 30) return 'night_food';
    return null;
}

/**
 * Returns all scheduled slots whose target IST time has been reached today,
 * allowing delayed cron runners to catch up safely without duplicates (deduplicationKey).
 */
function getEligibleSlotsUpToIST({ hour, minute }) {
    const totalMinutes = hour * 60 + minute;
    const schedule = [
        { slot: 'morning_duties', min: 7 * 60 },
        { slot: 'morning_menu', min: 8 * 60 },
        { slot: 'evening_duties', min: 18 * 60 },
        { slot: 'evening_payments', min: 20 * 60 },
        { slot: 'night_food', min: 21 * 60 + 30 }
    ];
    return schedule.filter(s => totalMinutes >= s.min).map(s => s.slot);
}

async function getApprovedLeaveUserIds(householdId, targetDate) {
    const res = await db.query(
        `SELECT DISTINCT user_id
         FROM member_leaves
         WHERE household_id = $1
           AND status = 'APPROVED'
           AND start_date <= $2::date
           AND end_date >= $2::date`,
        [householdId, targetDate]
    );
    return new Set(res.rows.map(r => r.user_id));
}

async function runDutyReminders(householdId, dateStr, slotName) {
    const onLeave = await getApprovedLeaveUserIds(householdId, dateStr);
    const res = await db.query(
        `SELECT ca.id, ca.user_id, cd.name AS chore_name
         FROM chore_assignments ca
         JOIN chore_definitions cd ON cd.id = ca.chore_id
         WHERE cd.household_id = $1
           AND ca.assigned_date = $2::date
           AND ca.status = 'PENDING'
           AND ca.user_id IS NOT NULL`,
        [householdId, dateStr]
    );

    let sent = 0;
    for (const row of res.rows) {
        if (onLeave.has(row.user_id)) continue;
        const isMorning = slotName === 'morning_duties';
        const notif = await notificationService.sendPersonalNotification({
            userId: row.user_id,
            householdId,
            title: isMorning ? `Today's Duty: ${row.chore_name}` : `Pending Duty Reminder: ${row.chore_name}`,
            message: isMorning
                ? `You are assigned "${row.chore_name}" today (${dateStr}). Please complete it on time.`
                : `Reminder: "${row.chore_name}" for today (${dateStr}) is still pending.`,
            category: 'CHORE',
            linkUrl: '/chores',
            deduplicationKey: `reminder:${slotName}:${dateStr}:${row.id}:${row.user_id}`
        });
        if (notif) sent++;
    }
    return { slot: slotName, householdId, sent };
}

async function runMenuReminder(householdId, dateStr) {
    const menuRes = await db.query(
        `SELECT breakfast, lunch, dinner, is_published
         FROM house_menus
         WHERE household_id = $1 AND menu_date = $2::date AND is_published = TRUE`,
        [householdId, dateStr]
    );

    if (menuRes.rowCount === 0) {
        return { slot: 'morning_menu', householdId, sent: 0, skipped: 'NO_PUBLISHED_MENU' };
    }

    const m = menuRes.rows[0];
    const parts = [];
    if (m.breakfast) parts.push(`Breakfast: ${m.breakfast}`);
    if (m.lunch) parts.push(`Lunch: ${m.lunch}`);
    if (m.dinner) parts.push(`Dinner: ${m.dinner}`);
    const summary = parts.join(' | ') || 'Today’s menu is available.';

    const res = await notificationService.sendGroupNotification({
        householdId,
        title: `Today's Mess Menu (${dateStr})`,
        message: summary,
        category: 'MENU',
        linkUrl: '/food',
        deduplicationKeyPrefix: `reminder:morning_menu:${dateStr}`,
        scope: 'GROUP'
    });
    return { slot: 'morning_menu', householdId, sent: res.deliveredCount };
}

async function runPaymentReminders(householdId, dateStr) {
    // Outstanding mess bills + pending expense shares
    const billsRes = await db.query(
        `SELECT user_id, SUM(total_amount_paise - paid_amount_paise)::int AS due_paise
         FROM bills
         WHERE household_id = $1
           AND status IN ('OPEN', 'REOPENED', 'FINALIZED')
           AND total_amount_paise > paid_amount_paise
         GROUP BY user_id`,
        [householdId]
    );

    const sharesRes = await db.query(
        `SELECT es.user_id, SUM(es.share_amount_paise - es.paid_amount_paise)::int AS due_paise
         FROM expense_shares es
         JOIN shared_expenses se ON se.id = es.expense_id
         WHERE se.household_id = $1
           AND se.status = 'ACTIVE'
           AND es.user_id <> se.paid_by_user_id
           AND es.payment_status IN ('PENDING', 'REJECTED')
           AND es.share_amount_paise > es.paid_amount_paise
         GROUP BY es.user_id`,
        [householdId]
    );

    const dueByUser = new Map();
    for (const r of billsRes.rows) {
        dueByUser.set(r.user_id, (dueByUser.get(r.user_id) || 0) + r.due_paise);
    }
    for (const r of sharesRes.rows) {
        dueByUser.set(r.user_id, (dueByUser.get(r.user_id) || 0) + r.due_paise);
    }

    let sent = 0;
    for (const [userId, totalDuePaise] of dueByUser.entries()) {
        if (totalDuePaise <= 0) continue;
        const rupees = (totalDuePaise / 100).toFixed(2);
        const notif = await notificationService.sendPersonalNotification({
            userId,
            householdId,
            title: 'Payment Reminder',
            message: `You have an outstanding balance of ₹${rupees}. Please settle it when convenient.`,
            category: 'PAYMENT',
            linkUrl: '/billing',
            deduplicationKey: `reminder:evening_payments:${dateStr}:${userId}`
        });
        if (notif) sent++;
    }
    return { slot: 'evening_payments', householdId, sent };
}

async function runTomorrowFoodReminder(householdId, tomorrowStr) {
    // Check if mess is unavailable tomorrow
    const unavailRes = await db.query(
        `SELECT id FROM mess_unavailability_declarations
         WHERE household_id = $1 AND declaration_date = $2::date AND status = 'ACTIVE'`,
        [householdId, tomorrowStr]
    );
    if (unavailRes.rowCount > 0) {
        return { slot: 'night_food', householdId, sent: 0, skipped: 'MESS_UNAVAILABLE' };
    }

    const onLeave = await getApprovedLeaveUserIds(householdId, tomorrowStr);
    const cancelledRes = await db.query(
        `SELECT user_id FROM food_records
         WHERE household_id = $1 AND record_date = $2::date AND status = 'CANCELLED'`,
        [householdId, tomorrowStr]
    );
    const alreadyCancelled = new Set(cancelledRes.rows.map(r => r.user_id));

    const membersRes = await db.query(
        `SELECT user_id FROM household_memberships WHERE household_id = $1`,
        [householdId]
    );

    let sent = 0;
    for (const m of membersRes.rows) {
        if (onLeave.has(m.user_id) || alreadyCancelled.has(m.user_id)) continue;
        const notif = await notificationService.sendPersonalNotification({
            userId: m.user_id,
            householdId,
            title: `Tomorrow's Food Cutoff Reminder`,
            message: `If you do not need mess food tomorrow (${tomorrowStr}), please cancel before the nightly cutoff.`,
            category: 'FOOD',
            linkUrl: '/food',
            deduplicationKey: `reminder:night_food:${tomorrowStr}:${m.user_id}`
        });
        if (notif) sent++;
    }
    return { slot: 'night_food', householdId, sent };
}

async function executeScheduledReminders({ slot = null, now = new Date() } = {}) {
    const ist = getISTDateParts(now);
    const slotsToRun = slot
        ? [slot]
        : getEligibleSlotsUpToIST(ist);

    // Always retry any failed push & WhatsApp deliveries
    const pushRetries = await webPushService.retryFailedPushes();
    const waRetries = await whatsappCloud.retryFailedWhatsApp();

    if (slotsToRun.length === 0) {
        return {
            executed: false,
            reason: 'BEFORE_FIRST_REMINDER_WINDOW',
            istTime: `${String(ist.hour).padStart(2, '0')}:${String(ist.minute).padStart(2, '0')} IST`,
            pushRetries: pushRetries.length,
            whatsappRetries: waRetries.length
        };
    }

    const householdsRes = await db.query(`SELECT id FROM households ORDER BY id ASC`);
    const results = [];

    for (const activeSlot of slotsToRun) {
        for (const h of householdsRes.rows) {
            if (activeSlot === 'morning_duties' || activeSlot === 'evening_duties') {
                results.push(await runDutyReminders(h.id, ist.dateStr, activeSlot));
            } else if (activeSlot === 'morning_menu') {
                results.push(await runMenuReminder(h.id, ist.dateStr));
            } else if (activeSlot === 'evening_payments') {
                results.push(await runPaymentReminders(h.id, ist.dateStr));
            } else if (activeSlot === 'night_food') {
                results.push(await runTomorrowFoodReminder(h.id, ist.tomorrowStr));
            }
        }
    }

    return {
        executed: true,
        slot: slotsToRun.length === 1 ? slotsToRun[0] : slotsToRun,
        slotsExecuted: slotsToRun,
        dateIST: ist.dateStr,
        results,
        pushRetries: pushRetries.length,
        whatsappRetries: waRetries.length
    };
}

module.exports = {
    getISTDateParts,
    detectSlotFromIST,
    getEligibleSlotsUpToIST,
    executeScheduledReminders,
    runDutyReminders,
    runMenuReminder,
    runPaymentReminders,
    runTomorrowFoodReminder
};
