const billingService = require('../services/billingService');
const customBillingService = require('../services/customBillingService');

async function generateMonthlyBills(req, res, next) {
    try {
        const { householdId } = req.user;
        const { billingMonth } = req.body;

        if (!billingMonth) {
            return res.status(400).json({ error: { message: 'billingMonth (YYYY-MM) is required', status: 400 } });
        }

        const bills = await billingService.generateMonthlyBills(householdId, billingMonth, req.user);
        res.status(200).json({ bills });
    } catch (err) {
        next(err);
    }
}

async function getBills(req, res, next) {
    try {
        const { householdId } = req.user;
        const { month, userId } = req.query;

        const bills = await billingService.getBills(householdId, {
            billingMonth: month,
            userId,
            actingUser: req.user
        });

        res.status(200).json({ bills });
    } catch (err) {
        next(err);
    }
}

async function getBillById(req, res, next) {
    try {
        const { householdId } = req.user;
        const billId = parseInt(req.params.id, 10);

        if (isNaN(billId)) {
            return res.status(400).json({ error: { message: 'Invalid bill ID', status: 400 } });
        }

        const bill = await billingService.getBillById(householdId, billId, req.user);
        res.status(200).json({ bill });
    } catch (err) {
        next(err);
    }
}

async function recordPayment(req, res, next) {
    try {
        const { householdId } = req.user;
        const billId = parseInt(req.params.id, 10);
        const { amountPaise, idempotencyKey } = req.body;

        if (isNaN(billId)) {
            return res.status(400).json({ error: { message: 'Invalid bill ID', status: 400 } });
        }

        const payment = await billingService.recordPayment(householdId, billId, {
            amountPaise,
            idempotencyKey,
            actingUser: req.user
        });

        res.status(payment.isIdempotentReplay ? 200 : 201).json({ payment });
    } catch (err) {
        next(err);
    }
}

async function getBillPayments(req, res, next) {
    try {
        const { householdId } = req.user;
        const billId = parseInt(req.params.id, 10);

        if (isNaN(billId)) {
            return res.status(400).json({ error: { message: 'Invalid bill ID', status: 400 } });
        }

        const payments = await billingService.getBillPayments(householdId, billId, req.user);
        res.status(200).json({ payments });
    } catch (err) {
        next(err);
    }
}

async function revokePayment(req, res, next) {
    try {
        const { householdId } = req.user;
        const paymentId = parseInt(req.params.paymentId, 10);
        const { reason } = req.body || {};

        if (isNaN(paymentId)) {
            return res.status(400).json({ error: { message: 'Invalid payment ID', status: 400 } });
        }

        const payment = await billingService.revokePayment(householdId, paymentId, {
            actingUser: req.user,
            reason
        });

        res.status(200).json({ payment });
    } catch (err) {
        next(err);
    }
}

async function updatePaidAmount(req, res, next) {
    try {
        const { householdId } = req.user;
        const billId = parseInt(req.params.id, 10);
        const { paidAmountPaise, reason } = req.body;

        if (isNaN(billId)) {
            return res.status(400).json({ error: { message: 'Invalid bill ID', status: 400 } });
        }

        const bill = await billingService.updateBillPaidAmount(householdId, billId, {
            paidAmountPaise,
            reason,
            actingUser: req.user
        });

        res.status(200).json({ bill });
    } catch (err) {
        next(err);
    }
}

async function finalizeBill(req, res, next) {
    try {
        const { householdId } = req.user;
        const billId = parseInt(req.params.id, 10);

        if (isNaN(billId)) {
            return res.status(400).json({ error: { message: 'Invalid bill ID', status: 400 } });
        }

        const bill = await billingService.finalizeBill(householdId, billId, req.user);
        res.status(200).json({ bill });
    } catch (err) {
        next(err);
    }
}

async function reopenBill(req, res, next) {
    try {
        const { householdId } = req.user;
        const billId = parseInt(req.params.id, 10);
        const { reason } = req.body;

        if (isNaN(billId)) {
            return res.status(400).json({ error: { message: 'Invalid bill ID', status: 400 } });
        }

        const bill = await billingService.reopenBill(householdId, billId, reason, req.user);
        res.status(200).json({ bill });
    } catch (err) {
        next(err);
    }
}

async function getMemberCycles(req, res, next) {
    try {
        const { householdId } = req.user;
        const members = await billingService.getMemberCycleSummary(householdId, req.user);
        res.status(200).json({ members });
    } catch (err) {
        next(err);
    }
}

async function updateMemberMessStartDate(req, res, next) {
    try {
        const { householdId } = req.user;
        const { userId } = req.params;
        const { messStartDate } = req.body;

        const updated = await billingService.updateMemberMessStartDate(
            householdId,
            userId,
            messStartDate,
            req.user
        );

        res.status(200).json({ membership: updated });
    } catch (err) {
        next(err);
    }
}

async function getAutomationStatus(req, res, next) {
    try {
        const { householdId } = req.user;
        const automationStatus = await billingService.getLatestAutomationStatus(householdId);
        res.status(200).json({ automationStatus });
    } catch (err) {
        next(err);
    }
}

async function previewCustomInvoices(req, res, next) {
    try {
        const { householdId } = req.user;
        const { userId, startDate, endDate, presetType } = req.body || {};
        const previews = await customBillingService.previewCustomInvoices(householdId, {
            userId: userId || 'ALL',
            startDate,
            endDate,
            presetType
        });
        res.status(200).json({ previews });
    } catch (err) {
        next(err);
    }
}

async function createCustomInvoices(req, res, next) {
    try {
        const { householdId } = req.user;
        const { userId, startDate, endDate, presetType, finalize } = req.body || {};
        const invoices = await customBillingService.createCustomInvoices(
            householdId,
            { userId: userId || 'ALL', startDate, endDate, presetType, finalize: Boolean(finalize) },
            req.user
        );
        res.status(201).json({ invoices });
    } catch (err) {
        next(err);
    }
}

async function listCustomInvoices(req, res, next) {
    try {
        const { householdId } = req.user;
        const { userId } = req.query;
        const invoices = await customBillingService.listCustomInvoices(householdId, req.user, { userId });
        res.status(200).json({ invoices });
    } catch (err) {
        next(err);
    }
}

async function finalizeCustomInvoice(req, res, next) {
    try {
        const { householdId } = req.user;
        const invoiceId = parseInt(req.params.id, 10);
        if (isNaN(invoiceId)) {
            return res.status(400).json({ error: { message: 'Invalid invoice ID', status: 400 } });
        }
        const invoice = await customBillingService.finalizeCustomInvoice(householdId, invoiceId, req.user);
        res.status(200).json({ invoice });
    } catch (err) {
        next(err);
    }
}

async function recordCustomInvoicePayment(req, res, next) {
    try {
        const { householdId } = req.user;
        const invoiceId = parseInt(req.params.id, 10);
        if (isNaN(invoiceId)) {
            return res.status(400).json({ error: { message: 'Invalid invoice ID', status: 400 } });
        }
        const { amountPaise, paymentMethod, referenceNote, idempotencyKey } = req.body || {};
        const payment = await customBillingService.recordCustomInvoicePayment(
            householdId,
            invoiceId,
            { amountPaise, paymentMethod, referenceNote, idempotencyKey },
            req.user
        );
        res.status(payment.isIdempotentReplay ? 200 : 201).json({ payment });
    } catch (err) {
        next(err);
    }
}

async function getCustomInvoicePayments(req, res, next) {
    try {
        const { householdId } = req.user;
        const invoiceId = parseInt(req.params.id, 10);
        if (isNaN(invoiceId)) {
            return res.status(400).json({ error: { message: 'Invalid invoice ID', status: 400 } });
        }
        const payments = await customBillingService.getCustomInvoicePayments(householdId, invoiceId, req.user);
        res.status(200).json({ payments });
    } catch (err) {
        next(err);
    }
}

async function getCustomInvoiceReceipt(req, res, next) {
    try {
        const { householdId } = req.user;
        const invoiceId = parseInt(req.params.id, 10);
        if (isNaN(invoiceId)) {
            return res.status(400).json({ error: { message: 'Invalid invoice ID', status: 400 } });
        }
        const data = await customBillingService.getCustomInvoiceReceiptData(householdId, invoiceId, req.user);
        if (req.query.format === 'html') {
            const inv = data.invoice;
            const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            const fmt = (p) => `₹${((p || 0) / 100).toFixed(2)}`;
            const rowsHtml = (inv.snapshot_data?.dailyBreakdown || []).map(d => `
                <tr>
                    <td>${esc(d.date)}</td>
                    <td>${esc(d.dayPhase || 'ACTUAL')}</td>
                    <td>${esc(d.status)}</td>
                    <td>${fmt(d.actualPaise)}</td>
                    <td>${fmt(d.projectedPaise)}</td>
                </tr>`).join('');
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${esc(inv.invoice_number)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:24px auto;padding:16px;color:#111}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #ddd;padding:6px 8px;text-align:left;font-size:13px}th{background:#f3f4f6}</style></head>
<body><h2>Mess Invoice Receipt — ${esc(inv.invoice_number)}</h2>
<p><strong>Member:</strong> ${esc(inv.user_name)} | <strong>Period:</strong> ${esc(inv.start_date)} to ${esc(inv.end_date)} | <strong>Status:</strong> ${esc(inv.status)}</p>
<p><strong>Actual Billed:</strong> ${fmt(inv.actual_amount_paise)} | <strong>Projected (Future):</strong> ${fmt(inv.projected_amount_paise)} | <strong>Paid:</strong> ${fmt(inv.paid_amount_paise)} | <strong>Balance Due:</strong> ${fmt(inv.balancePaise)}</p>
<h3>Itemized Daily Breakdown</h3>
<table><thead><tr><th>Date</th><th>Phase</th><th>Status</th><th>Actual</th><th>Projected</th></tr></thead><tbody>${rowsHtml}</tbody></table>
</body></html>`;
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${inv.invoice_number}-receipt.html"`);
            return res.status(200).send(html);
        }
        res.status(200).json(data);
    } catch (err) {
        next(err);
    }
}

module.exports = {
    generateMonthlyBills,
    getBills,
    getBillById,
    recordPayment,
    revokePayment,
    updatePaidAmount,
    getBillPayments,
    finalizeBill,
    reopenBill,
    getMemberCycles,
    updateMemberMessStartDate,
    getAutomationStatus,
    previewCustomInvoices,
    createCustomInvoices,
    listCustomInvoices,
    finalizeCustomInvoice,
    recordCustomInvoicePayment,
    getCustomInvoicePayments,
    getCustomInvoiceReceipt
};

