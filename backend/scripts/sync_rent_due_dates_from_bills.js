'use strict';

/**
 * sync_rent_due_dates_from_bills.js
 * ─────────────────────────────────────────────────────────────────────────────
 * One-off repair (the daily cron also does this automatically): publishing a bill used to
 * recompute the rent record's due date instead of using the bill's, so a bill with a future
 * due date could be marked overdue. Re-aligns every published, unpaid rent record's dueDate
 * with its MonthlyBill and re-evaluates the pending/overdue status.
 *
 * Usage:
 *   node scripts/sync_rent_due_dates_from_bills.js --dry-run   # preview
 *   node scripts/sync_rent_due_dates_from_bills.js             # apply
 */

require('dotenv').config({ path: __dirname + '/../.env' });
const mongoose = require('mongoose');
const billingServiceV2 = require('../services/billingServiceV2');

const dryRun = process.argv.includes('--dry-run');

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const res = await billingServiceV2.syncRentDueDatesFromBills({ dryRun });
  console.log(`Checked ${res.checked} records, ${dryRun ? 'would fix' : 'fixed'} ${res.fixed}.`);
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => {
  console.error('Script failed:', err);
  process.exit(1);
});
