const db = require('../utils/db');

async function getAnalyticsDashboard({ householdId, userId, role, month = null }) {
    const targetMonth = (month && /^\d{4}-\d{2}$/.test(month))
        ? month
        : new Date().toISOString().slice(0, 7);

    // 1. Individual food bill & payments for targetMonth
    const myBillRes = await db.query(
        `SELECT COALESCE(SUM(total_amount_paise), 0)::int AS food_total_paise,
                COALESCE(SUM(paid_amount_paise), 0)::int AS food_paid_paise
         FROM bills
         WHERE household_id = $1 AND user_id = $2 AND billing_month = $3`,
        [householdId, userId, targetMonth]
    );

    // 2. Individual shared expense shares for targetMonth
    const mySharesRes = await db.query(
        `SELECT COALESCE(SUM(es.share_amount_paise), 0)::int AS expense_total_paise,
                COALESCE(SUM(es.paid_amount_paise), 0)::int AS expense_paid_paise
         FROM expense_shares es
         JOIN shared_expenses se ON se.id = es.expense_id
         WHERE se.household_id = $1 AND se.status = 'ACTIVE' AND es.user_id = $2
           AND TO_CHAR(se.expense_date, 'YYYY-MM') = $3`,
        [householdId, userId, targetMonth]
    );

    // 3. Food attendance stats for user in targetMonth
    const foodStatsRes = await db.query(
        `SELECT status, COUNT(*)::int AS count
         FROM food_records
         WHERE household_id = $1 AND user_id = $2 AND TO_CHAR(record_date, 'YYYY-MM') = $3
         GROUP BY status`,
        [householdId, userId, targetMonth]
    );
    const foodAttendance = { FOOD_REQUIRED: 0, CANCELLED: 0 };
    for (const r of foodStatsRes.rows) {
        foodAttendance[r.status] = r.count;
    }

    // 4. Category-wise spending (household-wide for admin, personal shares for member)
    const categoryRes = role === 'ADMIN'
        ? await db.query(
            `SELECT category, COALESCE(SUM(total_amount_paise), 0)::int AS amount_paise
             FROM shared_expenses
             WHERE household_id = $1 AND status = 'ACTIVE' AND TO_CHAR(expense_date, 'YYYY-MM') = $2
             GROUP BY category
             ORDER BY amount_paise DESC`,
            [householdId, targetMonth]
        )
        : await db.query(
            `SELECT se.category, COALESCE(SUM(es.share_amount_paise), 0)::int AS amount_paise
             FROM expense_shares es
             JOIN shared_expenses se ON se.id = es.expense_id
             WHERE se.household_id = $1 AND se.status = 'ACTIVE' AND es.user_id = $2
               AND TO_CHAR(se.expense_date, 'YYYY-MM') = $3
             GROUP BY se.category
             ORDER BY amount_paise DESC`,
            [householdId, userId, targetMonth]
        );

    // 5. Monthly comparison (last 6 months)
    const monthlyRes = await db.query(
        `SELECT TO_CHAR(se.expense_date, 'YYYY-MM') AS month,
                COALESCE(SUM(CASE WHEN $3 = 'ADMIN' THEN se.total_amount_paise ELSE es.share_amount_paise END), 0)::int AS expense_paise
         FROM shared_expenses se
         LEFT JOIN expense_shares es ON es.expense_id = se.id AND es.user_id = $2
         WHERE se.household_id = $1 AND se.status = 'ACTIVE'
           AND se.expense_date >= (DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '5 months')
         GROUP BY TO_CHAR(se.expense_date, 'YYYY-MM')
         ORDER BY month ASC`,
        [householdId, userId, role]
    );

    // 6. Grocery consumption & purchase stats
    const groceryRes = await db.query(
        `SELECT transaction_type,
                COALESCE(SUM(ABS(quantity_delta)), 0)::numeric(10,2) AS total_qty,
                COALESCE(SUM(cost_paise), 0)::int AS total_cost_paise
         FROM pantry_transactions
         WHERE household_id = $1 AND TO_CHAR(created_at, 'YYYY-MM') = $2
         GROUP BY transaction_type`,
        [householdId, targetMonth]
    );

    // 7. Household-level totals & member contribution summary (authorized for ADMIN)
    let householdSummary = null;
    let memberContributions = [];
    if (role === 'ADMIN') {
        const hhBillRes = await db.query(
            `SELECT COALESCE(SUM(total_amount_paise), 0)::int AS food_total_paise,
                    COALESCE(SUM(paid_amount_paise), 0)::int AS food_paid_paise
             FROM bills
             WHERE household_id = $1 AND billing_month = $2`,
            [householdId, targetMonth]
        );
        const hhExpRes = await db.query(
            `SELECT COALESCE(SUM(total_amount_paise), 0)::int AS expense_total_paise
             FROM shared_expenses
             WHERE household_id = $1 AND status = 'ACTIVE' AND TO_CHAR(expense_date, 'YYYY-MM') = $2`,
            [householdId, targetMonth]
        );
        householdSummary = {
            foodTotalPaise: hhBillRes.rows[0].food_total_paise,
            foodPaidPaise: hhBillRes.rows[0].food_paid_paise,
            expenseTotalPaise: hhExpRes.rows[0].expense_total_paise,
            totalExpenditurePaise: hhBillRes.rows[0].food_total_paise + hhExpRes.rows[0].expense_total_paise
        };

        const contribRes = await db.query(
            `SELECT u.id AS user_id, u.name,
                    COALESCE((SELECT SUM(b.total_amount_paise) FROM bills b WHERE b.household_id = $1 AND b.user_id = u.id AND b.billing_month = $2), 0)::int AS food_bill_paise,
                    COALESCE((SELECT SUM(es.share_amount_paise) FROM expense_shares es JOIN shared_expenses se ON se.id = es.expense_id WHERE se.household_id = $1 AND se.status = 'ACTIVE' AND es.user_id = u.id AND TO_CHAR(se.expense_date, 'YYYY-MM') = $2), 0)::int AS expense_share_paise,
                    COALESCE((SELECT SUM(es.paid_amount_paise) FROM expense_shares es JOIN shared_expenses se ON se.id = es.expense_id WHERE se.household_id = $1 AND se.status = 'ACTIVE' AND es.user_id = u.id AND TO_CHAR(se.expense_date, 'YYYY-MM') = $2), 0)::int AS expense_paid_paise
             FROM household_memberships hm
             JOIN users u ON u.id = hm.user_id
             WHERE hm.household_id = $1
             ORDER BY u.name ASC`,
            [householdId, targetMonth]
        );
        memberContributions = contribRes.rows.map(r => ({
            userId: r.user_id,
            name: r.name,
            foodBillPaise: r.food_bill_paise,
            expenseSharePaise: r.expense_share_paise,
            expensePaidPaise: r.expense_paid_paise
        }));
    }

    const foodTotal = myBillRes.rows[0].food_total_paise;
    const foodPaid = myBillRes.rows[0].food_paid_paise;
    const expTotal = mySharesRes.rows[0].expense_total_paise;
    const expPaid = mySharesRes.rows[0].expense_paid_paise;

    return {
        month: targetMonth,
        individual: {
            foodBillPaise: foodTotal,
            foodPaidPaise: foodPaid,
            expenseSharePaise: expTotal,
            expensePaidPaise: expPaid,
            totalExpenditurePaise: foodTotal + expTotal,
            totalPaidPaise: foodPaid + expPaid,
            outstandingPaise: Math.max(0, (foodTotal - foodPaid) + (expTotal - expPaid)),
            foodAttendance
        },
        householdSummary,
        memberContributions,
        categoryBreakdown: categoryRes.rows.map(r => ({ category: r.category, amountPaise: r.amount_paise })),
        monthlyComparison: monthlyRes.rows.map(r => ({ month: r.month, expensePaise: r.expense_paise })),
        groceryStats: groceryRes.rows.map(r => ({
            type: r.transaction_type,
            totalQuantity: Number(r.total_qty),
            totalCostPaise: r.total_cost_paise
        }))
    };
}

function formatRupees(paise) {
    return `Rs. ${(Number(paise || 0) / 100).toFixed(2)}`;
}

async function generateCsvReport({ householdId, userId, role, month }) {
    const data = await getAnalyticsDashboard({ householdId, userId, role, month });
    const lines = [
        '\uFEFFSection,Metric,Value',
        `Summary,Month,${data.month}`,
        `Individual,Monthly Food Bill,${(data.individual.foodBillPaise / 100).toFixed(2)}`,
        `Individual,Monthly Food Paid,${(data.individual.foodPaidPaise / 100).toFixed(2)}`,
        `Individual,Shared Expense Share,${(data.individual.expenseSharePaise / 100).toFixed(2)}`,
        `Individual,Shared Expense Paid,${(data.individual.expensePaidPaise / 100).toFixed(2)}`,
        `Individual,Outstanding Balance,${(data.individual.outstandingPaise / 100).toFixed(2)}`,
        `Food Attendance,Meals Required Days,${data.individual.foodAttendance.FOOD_REQUIRED || 0}`,
        `Food Attendance,Meals Cancelled Days,${data.individual.foodAttendance.CANCELLED || 0}`
    ];

    for (const c of data.categoryBreakdown) {
        lines.push(`Category Spending,${c.category},${(c.amountPaise / 100).toFixed(2)}`);
    }
    if (data.householdSummary) {
        lines.push(`Household Total,Total Expenditure,${(data.householdSummary.totalExpenditurePaise / 100).toFixed(2)}`);
    }
    for (const m of data.memberContributions) {
        lines.push(`Member Contribution,${m.name} (Food + Expenses),${((m.foodBillPaise + m.expenseSharePaise) / 100).toFixed(2)}`);
    }

    return lines.join('\n');
}

function buildMinimalPdfBuffer(lines) {
    const escaped = lines.map(l => String(l).replace(/[()\\]/g, '\\$&')).join(') Tj T* (');
    const stream = `BT /F1 11 Tf 40 750 Td 16 TL (${escaped}) Tj ET`;
    const objects = [
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
        `4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj`,
        '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj'
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const obj of objects) {
        offsets.push(Buffer.byteLength(pdf));
        pdf += obj + '\n';
    }
    const xrefStart = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
        pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    return Buffer.from(pdf, 'utf-8');
}

async function generatePdfReport({ householdId, userId, role, month }) {
    const data = await getAnalyticsDashboard({ householdId, userId, role, month });
    let PDFDocument;
    try {
        const mod = await import('pdfkit');
        PDFDocument = mod.default || mod;
    } catch {
        return buildMinimalPdfBuffer([
            'Shared House Mess Management - Monthly Report',
            `Month: ${data.month}`,
            `Monthly Food Bill: ${formatRupees(data.individual.foodBillPaise)}`,
            `Shared Expense Share: ${formatRupees(data.individual.expenseSharePaise)}`,
            `Outstanding Balance: ${formatRupees(data.individual.outstandingPaise)}`
        ]);
    }
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ margin: 40 });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        doc.fontSize(18).text('Shared House Mess Management - Monthly Report', { align: 'left' });
        doc.fontSize(11).fillColor('#555555').text(`Month: ${data.month} | Generated: ${new Date().toISOString().slice(0, 10)}`);
        doc.moveDown();

        doc.fillColor('#000000').fontSize(14).text('Individual Summary');
        doc.fontSize(10)
            .text(`Monthly Food Bill: ${formatRupees(data.individual.foodBillPaise)} (Paid: ${formatRupees(data.individual.foodPaidPaise)})`)
            .text(`Shared Expense Share: ${formatRupees(data.individual.expenseSharePaise)} (Paid: ${formatRupees(data.individual.expensePaidPaise)})`)
            .text(`Total Outstanding Balance: ${formatRupees(data.individual.outstandingPaise)}`)
            .text(`Food Attendance: ${data.individual.foodAttendance.FOOD_REQUIRED || 0} days present, ${data.individual.foodAttendance.CANCELLED || 0} days cancelled`);
        doc.moveDown();

        if (data.categoryBreakdown.length > 0) {
            doc.fontSize(14).text('Category Breakdown');
            doc.fontSize(10);
            for (const c of data.categoryBreakdown) {
                doc.text(`- ${c.category}: ${formatRupees(c.amountPaise)}`);
            }
            doc.moveDown();
        }

        if (data.householdSummary) {
            doc.fontSize(14).text('Household Summary (Admin)');
            doc.fontSize(10)
                .text(`Total Household Food Bills: ${formatRupees(data.householdSummary.foodTotalPaise)}`)
                .text(`Total Shared Expenses: ${formatRupees(data.householdSummary.expenseTotalPaise)}`)
                .text(`Combined Household Expenditure: ${formatRupees(data.householdSummary.totalExpenditurePaise)}`);
            doc.moveDown();
        }

        if (data.memberContributions.length > 0) {
            doc.fontSize(14).text('Member Contributions');
            doc.fontSize(10);
            for (const m of data.memberContributions) {
                doc.text(`- ${m.name}: Food ${formatRupees(m.foodBillPaise)} + Expenses ${formatRupees(m.expenseSharePaise)}`);
            }
        }

        doc.end();
    });
}

module.exports = {
    getAnalyticsDashboard,
    generateCsvReport,
    generatePdfReport
};
