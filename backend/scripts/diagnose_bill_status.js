'use strict';

/**
 * diagnose_bill_status.js  (read-only)
 * Lists every published, unpaid bill with its due date, the linked rent record's due date and
 * status, and the status the rules say it should have today (overdue only once the due day has
 * fully passed, in IST). Flags anything that disagrees.
 *
 *   node scripts/diagnose_bill_status.js
 */

require('dotenv').config({ path: __dirname + '/../.env' });
const mongoose = require('mongoose');
require('../models/User'); // registers the model used by populate('userId')
const MonthlyBill = require('../models/MonthlyBill');
const MonthlyRentRecord = require('../models/MonthlyRentRecord');
const { isPastDueDate, daysPastDue, getISTDateString } = require('../utils/billingCalculationService');

const ist = (d) => (d ? getISTDateString(new Date(d)) : '—');

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const now = new Date();
  console.log(`Today (IST): ${getISTDateString(now)}\n`);

  const bills = await MonthlyBill.find({ isPublished: true, status: { $nin: ['DRAFT', 'PAID', 'WAIVED'] } })
    .populate('userId', 'name').sort({ month: 1 }).lean();
  const records = await MonthlyRentRecord.find({ _id: { $in: bills.map(b => b.rentRecordId).filter(Boolean) } }).lean();
  const recById = new Map(records.map(r => [String(r._id), r]));

  const rows = bills.map((b) => {
    const r = recById.get(String(b.rentRecordId));
    const expected = !r ? '?' : (r.totalPaid > 0 ? 'partial' : (isPastDueDate(r.dueDate) ? 'overdue' : 'pending'));
    const flags = [];
    if (!r) flags.push('NO RECORD');
    else {
      if (ist(r.dueDate) !== ist(b.dueDate)) flags.push('DUE DATES DIFFER');
      if (r.status !== expected && r.status !== 'paid') flags.push('STATUS != EXPECTED');
      if (b.status.toLowerCase() !== r.status && !(b.status === 'PARTIAL' && r.status === 'partial')) flags.push('BILL/RECORD STATUS DIFFER');
    }
    return {
      tenant: b.userId?.name || String(b.tenantId),
      month: b.month,
      published: ist(b.publishedAt),
      billDue: ist(b.dueDate),
      recordDue: ist(r?.dueDate),
      daysPastDue: r ? daysPastDue(r.dueDate, now) : '',
      billStatus: b.status,
      recordStatus: r?.status || '—',
      expected,
      flags: flags.join(', '),
    };
  });
  console.table(rows);
  await mongoose.disconnect();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
