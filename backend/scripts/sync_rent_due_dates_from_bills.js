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
  console.log(`Bills with a due date in the past of their generation month ${dryRun ? 'to move' : 'moved'}: ${res.normalized}`);
  console.log(`Records checked ${res.checked}, ${dryRun ? 'would fix' : 'fixed'} ${res.fixed}.`);
  if (dryRun) console.log('(Record counts do not include records that follow bills moved above; run for real to apply both.)');
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => {
  console.error('Script failed:', err);
  process.exit(1);
});
