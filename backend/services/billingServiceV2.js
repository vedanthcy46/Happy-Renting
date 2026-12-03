'use strict';

/**
 * billingServiceV2.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Automated billing for the new ledger-based payment system
 */

require('../models/User');
require('../models/Room');
require('../models/Property');
const Tenant = require('../models/Tenant');
const MonthlyRentRecord = require('../models/MonthlyRentRecord');
const MonthlyBill = require('../models/MonthlyBill');
const RecurringCharge = require('../models/RecurringCharge');
const MigrationHistory = require('../models/MigrationHistory');
const paymentServiceV2 = require('./paymentServiceV2');
const cloudinary = require('../config/cloudinaryConfig');
const logger = require('../config/logger');
const emailService = require('./emailService');
const notificationService = require('./notificationService');
const { getCurrentBillingMonth, daysPastDue, istDayNumber, startOfNextISTDay } = require('../utils/billingCalculationService');

/**
 * ensureMonthlyBillDraft(tenant, month, rentRecord)
 * Idempotently creates a DRAFT MonthlyBill for the given tenant/month if one
 * doesn't already exist. Auto-populates rent + active recurring charges.
 * Called by the cron after a MonthlyRentRecord is created.
 */
const ensureMonthlyBillDraft = async (tenant, month) => {
  const { calculateBillDueDate, calculateOccupiedDays, calculateProratedRent } = require('../utils/billingCalculationService');
  const dueDate = calculateBillDueDate(month);
  const existing = await MonthlyBill.findOne({ tenantId: tenant._id, month });
  if (existing) return existing;

  const baseRent = tenant.roomId?.monthlyRent || 0;
  
  // Calculate prorated rent if this is the join month or exit month
  const joinDate = new Date(tenant.moveInDate || tenant.joinDate || Date.now());
  const exitDate = tenant.exitDate ? new Date(tenant.exitDate) : null;
  const { occupiedDays, totalDays, isProrated } = calculateOccupiedDays(month, joinDate, exitDate);
  const billedRent = isProrated ? calculateProratedRent(baseRent, occupiedDays, totalDays) : baseRent;

  const items = [{
    type: 'RENT',
    description: isProrated ? `Monthly Rent (Prorated ${occupiedDays}/${totalDays} days)` : 'Monthly Rent',
    amount: billedRent,
    effectiveAmount: billedRent,
  }];

  const recurring = await RecurringCharge.find({ tenantId: tenant._id, isActive: true });
  for (const charge of recurring) {
    items.push({
      type: charge.type,
      description: charge.description,
      amount: charge.amount,
      effectiveAmount: charge.amount,
    });
  }

  try {
    const bill = await MonthlyBill.create({
      tenantId  : tenant._id,
      userId    : tenant.userId._id || tenant.userId,
      roomId    : tenant.roomId._id || tenant.roomId,
      propertyId: tenant.propertyId,
      ownerId   : tenant.ownerId,
      month,
      dueDate   : dueDate,
      items,
      status    : 'DRAFT',
    });
    logger.info(`[MONTHLY BILL] Auto-created DRAFT bill ${bill._id} for tenant ${tenant._id} month=${month}`);
    return bill;
  } catch (err) {
    if (err.code === 11000) return MonthlyBill.findOne({ tenantId: tenant._id, month });
    throw err;
  }
};

/**
 * generateMonthlyBills(ownerId, tenantId)
 * Performs automated calendar-month billing orchestration.
 * Idempotently generates bills from join month to current month.
 */
const generateMonthlyBills = async (ownerId, tenantId) => {
  try {
    // Bills are generated on the 1st for the CURRENT month (IST), due on the 5th.
    const currentMonthStr = getCurrentBillingMonth();
    const [currentYear, currentMonthNum] = currentMonthStr.split('-').map(Number);

    logger.info(`[CRON-V2] Generating bills up to billing month ${currentMonthStr} (IST)`);
    const billingResults = { created: 0, skipped: 0, errors: 0 };

    // Query stays that are billable (exclude deleted / deletion-requested)
    const activeQuery = {
      status: { $in: ['active', 'vacated'] }
    };
    if (ownerId) activeQuery.ownerId = ownerId;
    if (tenantId) activeQuery._id = tenantId;

    const tenancies = await Tenant.find(activeQuery)
      .populate('roomId')
      .populate('userId')
      .populate('ownerId')
      .populate('propertyId');

    logger.info(`[CRON-V2] Found ${tenancies.length} eligible tenants`);

    // Bulk pre-fetch existing records (both legacy and new) to avoid N+1 queries in the loop
    const allLegacyRecords = await MonthlyRentRecord.find({
      tenantId: { $in: tenancies.map(t => t._id) }
    }).select('tenantId month status').lean();

    const allNewBills = await MonthlyBill.find({
      tenantId: { $in: tenancies.map(t => t._id) }
    }).select('tenantId month status').lean();

    const existingMap = new Map();
    for (const r of allLegacyRecords) {
      existingMap.set(`${r.tenantId}_${r.month}`, r.status);
    }
    for (const r of allNewBills) {
      existingMap.set(`${r.tenantId}_${r.month}`, r.status);
    }

    const ownerSummaryMap = new Map(); // Track billing counts for consolidated owner notification

    for (const tenant of tenancies) {
      try {
        const tenantMonthlyRent = tenant.roomId?.monthlyRent || 0;
        
        // Billing start: get month of moveInDate or joinDate
        const joinDate = new Date(tenant.moveInDate || tenant.joinDate || Date.now());
        const startYear = joinDate.getFullYear();
        const startMonthIndex = joinDate.getMonth(); // 0-11

        // FAILSAFE: Prevent infinite loops if joinDate is completely invalid
        if (isNaN(startYear) || isNaN(startMonthIndex)) {
          logger.warn(`[BILLING SKIPPED] Invalid joinDate for tenant ${tenant._id}`);
          continue;
        }

        // Default: bill up to and including the current month (generated on the 1st).
        let endYear = currentYear;
        let endMonthIndex = currentMonthNum - 1;

        if (['deleted', 'pending_deletion', 'deletion_requested'].includes(tenant.status)) {
          logger.info(`[BILLING SKIPPED] Tenant ${tenant._id} has status ${tenant.status}`);
          continue;
        }

        // Move-Out / Vacated / Exit Date Settlement Exception:
        // Cap billing strictly to the month of exitDate. Do not generate bills for months after exitDate.
        if (tenant.status === 'vacated' || tenant.exitDate) {
          if (tenant.exitDate) {
            const exitDate = new Date(tenant.exitDate);
            const exitYear = exitDate.getFullYear();
            const exitMonth = exitDate.getMonth();
            
            if (!isNaN(exitYear) && !isNaN(exitMonth)) {
              endYear = exitYear;
              endMonthIndex = exitMonth;
            }
          } else if (tenant.status === 'vacated') {
            logger.info(`[BILLING SKIPPED] Tenant ${tenant._id} is vacated but has no exitDate. Skipping to prevent over-billing.`);
            continue;
          }
        }

        // Loop from start month to end month
        let iterYear = startYear;
        let iterMonth = startMonthIndex;

        // Records created for this tenant in this run (for consolidated emailing)
        const createdRecords = [];

        // Failsafe iteration counter to absolutely guarantee no infinite loops
        let circuitBreaker = 0;

        while (circuitBreaker < 120) { // Max 10 years backfill per tenant
          circuitBreaker++;

          // Check if we have exceeded the end month
          if (iterYear > endYear || (iterYear === endYear && iterMonth > endMonthIndex)) {
            break;
          }

          const iterMonthStr = `${iterYear}-${String(iterMonth + 1).padStart(2, '0')}`;
          const existingStatus = existingMap.get(`${tenant._id}_${iterMonthStr}`);
          
          if (existingStatus) {
            // Already generated, skip
            billingResults.skipped++;
            
            // OPTIMIZATION: Only recalculate the current month or the final move-out month, not historical months!
            const isFinalMonth = tenant.status === 'vacated' && tenant.exitDate && new Date(tenant.exitDate).toISOString().slice(0, 7) === iterMonthStr;
            const isCurrentMonth = iterMonthStr === currentMonthStr;

            // Legacy MonthlyRentRecord logic removed.
          } else {
            // Auto-create a DRAFT MonthlyBill (single source of truth)
            const bill = await ensureMonthlyBillDraft(tenant, iterMonthStr).catch(err =>
              logger.error(`[MONTHLY BILL] Failed to create draft bill for tenant ${tenant._id} month=${iterMonthStr}: ${err.message}`)
            );

            if (bill) {
              billingResults.created++;
              logger.info(`[CRON-V2] Created MonthlyBill for tenant ${tenant._id}`);

              if (!tenant.isMigratedTenant || tenant.migrationBackfillCompleted) {
                createdRecords.push(bill);

                if (tenant.ownerId) {
                  const ownerIdKey = String(tenant.ownerId._id || tenant.ownerId);
                  const currentData = ownerSummaryMap.get(ownerIdKey) || { owner: tenant.ownerId, count: 0 };
                  currentData.count++;
                  ownerSummaryMap.set(ownerIdKey, currentData);
                }
              }
            }
          }

          // Increment month
          iterMonth++;
          if (iterMonth > 11) {
            iterMonth = 0;
            iterYear++;
          }
        }

        // ── Email newly created bills ──
        // DRAFT bills are not emailed to tenants automatically. 
        // Owners must finalize and send them.
        
        // Mark backfill completed if it was a migrated tenant
        if (tenant.isMigratedTenant && !tenant.migrationBackfillCompleted) {
          tenant.migrationBackfillCompleted = true;
          await tenant.save();
        }

        // IMPORTANT: Auto-apply any advance balances to newly generated bills!
        try {
          await paymentServiceV2.applyAdvanceBalance(tenant._id);
        } catch (advanceErr) {
          logger.error(`[BILLING ERROR] Failed to apply advance balance for tenant ${tenant._id}: ${advanceErr.message}`);
        }

      } catch (tenantErr) {
        logger.error(`[BILLING ERROR] Failed for tenant ${tenant._id}: ${tenantErr.message}`);
        logger.error(`[CRON-V2] Failed for tenant ${tenant._id}`, tenantErr);
        billingResults.errors++;
      }
    }

    // Send consolidated owner summary emails
    const targetMonthLabel = currentMonthStr;

    for (const [ownerId, data] of ownerSummaryMap.entries()) {
      if (data.count > 0) {
        // Push: drafts must be published by the owner before tenants can see/pay them.
        notificationService.sendPushNotification({
          userId: data.owner._id || data.owner,
          i18nKey: 'bill.draftsReady.title',
          i18nBodyKey: 'bill.draftsReady.body',
          i18nVars: { count: data.count, month: targetMonthLabel },
          type: 'billing',
          data: { month: targetMonthLabel, draftCount: data.count },
        }).catch((err) => {
          logger.error(`[BILLING SUMMARY ERROR] Failed to push draft-bills notice to owner ${ownerId}: ${err.message}`);
        });

        await emailService.sendOwnerBillingSummaryEmail(data.owner, data.count, targetMonthLabel).catch((err) => {
          logger.error(`[BILLING SUMMARY ERROR] Failed to send email to owner ${ownerId}: ${err.message}`);
        });
      }
    }

    if (billingResults.created > 0) {
      logger.info(`[CRON-V2] Generated ${billingResults.created} monthly rent records`);
      logger.info(`[BILLING] Generated ${billingResults.created} bills${ownerId ? ` for owner=${ownerId}` : ' globally'}`);
    } else {
      logger.info(`[CRON-V2] Generated 0 monthly rent records`);
    }

    return billingResults;
  } catch (err) {
    logger.error(`[BILLING ERROR] generateMonthlyBills: ${err.message}`);
    emailService.sendSystemFailureAlert('generateMonthlyBills Failed', err.stack).catch(() => null);
    throw err;
  }
};

/**
 * remindOwnersOfUnappliedCredit()
 * A moved-out tenant's overpaid rent credit is not part of the deposit refund, so nothing else
 * ever brings it up. Pushes each owner a summary 1, 7, 30 and 60 days after a tenant's exit while
 * credit is still sitting unused. Stateless: relies on the once-per-IST-day cron.
 */
const CREDIT_REMINDER_DAYS = [1, 7, 30, 60];
const remindOwnersOfUnappliedCredit = async () => {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 70 * 24 * 60 * 60 * 1000);
  const vacated = await Tenant.find({ status: 'vacated', exitDate: { $gte: cutoff } })
    .select('ownerId exitDate').lean();
  const due = vacated.filter(t => CREDIT_REMINDER_DAYS.includes(daysPastDue(t.exitDate, now)));
  if (due.length === 0) return 0;

  const credits = await MonthlyRentRecord.aggregate([
    { $match: { tenantId: { $in: due.map(t => t._id) }, advanceBalance: { $gt: 0 } } },
    { $group: { _id: '$tenantId', amount: { $sum: '$advanceBalance' } } },
  ]);
  const creditByTenant = new Map(credits.map(c => [String(c._id), c.amount]));

  const byOwner = new Map();
  for (const t of due) {
    const amount = creditByTenant.get(String(t._id));
    if (!amount) continue;
    const o = byOwner.get(String(t.ownerId)) || { ownerId: t.ownerId, count: 0, amount: 0 };
    o.count++; o.amount += amount;
    byOwner.set(String(t.ownerId), o);
  }

  let sent = 0;
  for (const o of byOwner.values()) {
    try {
      await notificationService.sendPushNotification({
        userId: o.ownerId,
        i18nKey: 'credit.unapplied.title',
        i18nBodyKey: 'credit.unapplied.body',
        i18nVars: { count: o.count, amount: o.amount },
        type: 'billing',
        data: { unappliedCredit: o.amount, tenantCount: o.count },
      });
      sent++;
    } catch (err) {
      logger.error(`[BILLING] Failed to push unapplied-credit reminder to owner ${o.ownerId}: ${err.message}`);
    }
  }
  logger.info(`[BILLING] Unapplied-credit reminders sent to ${sent} owner(s)`);
  return sent;
};

/**
 * syncRentDueDatesFromBills()
 * The MonthlyBill is the source of truth for the due date. Repairs published, unpaid rent records
 * whose dueDate disagrees with their bill (e.g. records created before bills' due dates were
 * honoured on publish), so a bill showing a future due date is not marked overdue. Saving the
 * record re-evaluates its pending/overdue status; the bill status is then aligned with it.
 * Idempotent; safe to run every day.
 * @param {{dryRun?: boolean}} [opts]
 * @returns {Promise<{checked: number, fixed: number}>}
 */
const syncRentDueDatesFromBills = async ({ dryRun = false } = {}) => {
  // 1. Bills generated after their month's due day must not be due in the past: move such due
  //    dates forward to the due day of the generation month (never earlier).
  const { calculateBillDueDate } = require('../utils/billingCalculationService');
  const unpaid = await MonthlyBill.find({ status: { $in: ['DRAFT', 'PENDING', 'PARTIAL', 'OVERDUE'] } })
    .select('month dueDate createdAt').lean();
  let normalized = 0;
  for (const b of unpaid) {
    const expected = calculateBillDueDate(b.month, b.createdAt);
    if (b.dueDate && new Date(b.dueDate).getTime() >= expected.getTime()) continue;
    normalized++;
    logger.info(`[DUE DATE SYNC] bill=${b._id} month=${b.month} due ${b.dueDate && new Date(b.dueDate).toISOString()} -> ${expected.toISOString()} (generated ${new Date(b.createdAt).toISOString()})${dryRun ? ' (dry run)' : ''}`);
    if (!dryRun) await MonthlyBill.updateOne({ _id: b._id }, { $set: { dueDate: expected } });
  }

  // 2. Rent records follow their bill.
  const STATUS_MAP = { pending: 'PENDING', partial: 'PARTIAL', overdue: 'OVERDUE' };
  const bills = await MonthlyBill.find({
    isPublished: true,
    rentRecordId: { $ne: null },
    status: { $in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
  }).select('rentRecordId dueDate status').lean();

  const billByRecord = new Map(bills.map(b => [String(b.rentRecordId), b]));
  const records = await MonthlyRentRecord.find({
    _id: { $in: [...billByRecord.keys()] },
    status: { $in: ['pending', 'partial', 'overdue'] },
  });

  let fixed = 0;
  for (const record of records) {
    const bill = billByRecord.get(String(record._id));
    if (!bill || !bill.dueDate) continue;
    if (new Date(record.dueDate).getTime() === new Date(bill.dueDate).getTime()) continue;

    logger.info(`[DUE DATE SYNC] record=${record._id} month=${record.month} due ${record.dueDate && new Date(record.dueDate).toISOString()} -> ${new Date(bill.dueDate).toISOString()}${dryRun ? ' (dry run)' : ''}`);
    fixed++;
    if (dryRun) continue;

    try {
      record.dueDate = bill.dueDate;
      await record.save(); // pre-save hook recalculates status
      const billStatus = STATUS_MAP[record.status];
      if (billStatus && billStatus !== bill.status) {
        await MonthlyBill.updateOne({ _id: bill._id }, { $set: { status: billStatus } });
      }
    } catch (err) {
      logger.error(`[DUE DATE SYNC] Failed for record ${record._id}: ${err.message}`);
    }
  }
  logger.info(`[DUE DATE SYNC] bills normalized=${normalized} records checked=${records.length} fixed=${fixed}${dryRun ? ' (dry run)' : ''}`);
  return { checked: records.length, fixed, normalized };
};

/**
 * remindOwnersOfUnpublishedBills()
 * Drafts are invisible to tenants until the owner publishes them, so they can never be paid
 * or go overdue. Nudge each owner with unpublished drafts on the due day and then again
 * 3, 7, 14 and 30 days later, measured from the oldest draft's due date. Runs once per IST day
 * (daily cron), so no per-owner state is needed.
 */
const DRAFT_REMINDER_DAYS = [0, 3, 7, 14, 30];
const remindOwnersOfUnpublishedBills = async () => {
  const now = new Date();
  const groups = await MonthlyBill.aggregate([
    { $match: { status: 'DRAFT', isPublished: false, dueDate: { $lt: startOfNextISTDay(now) } } },
    { $group: { _id: '$ownerId', count: { $sum: 1 }, oldestDue: { $min: '$dueDate' }, oldestMonth: { $min: '$month' } } },
  ]);

  let sent = 0;
  for (const g of groups) {
    if (!DRAFT_REMINDER_DAYS.includes(daysPastDue(g.oldestDue, now))) continue;
    try {
      await notificationService.sendPushNotification({
        userId: g._id,
        i18nKey: 'bill.draftsPending.title',
        i18nBodyKey: 'bill.draftsPending.body',
        i18nVars: { count: g.count, month: g.oldestMonth },
        type: 'billing',
        data: { month: g.oldestMonth, draftCount: g.count },
      });
      sent++;
    } catch (err) {
      logger.error(`[BILLING] Failed to push unpublished-bills reminder to owner ${g._id}: ${err.message}`);
    }
  }
  logger.info(`[BILLING] Unpublished-bill reminders sent to ${sent} owner(s)`);
  return sent;
};

/**
 * processBillingRemindersAndOverdue(ownerId?, tenantId?)
 * Marks records as overdue and implements the 1, 7, 15, 21, 30 day overdue cadence.
 */
const updateOverduePayments = async (ownerId, forceReminders = false, tenantId) => {
  try {
    // All day math below is done on IST calendar days (see billingCalculationService)
    // so the 01:00 IST cron behaves the same on a UTC server.
    const now = new Date();
    const todayDay = istDayNumber(now);

    const query = {
      status: { $in: ['pending', 'partial', 'overdue'] },
    };
    if (ownerId) query.ownerId = ownerId;
    if (tenantId) query.tenantId = tenantId;

    const records = await MonthlyRentRecord.find(query)
      .populate('userId')
      .populate('propertyId')
      .populate('roomId')
      .populate('ownerId');

    let overdueMarked = 0;
    const ownerAlertMap = new Map();

    for (const record of records) {
      if (!record.dueDate) continue;

      const dueDate = new Date(record.dueDate);

      // Guard: skip bills created on the same IST day so a newly published
      // bill is not marked overdue during the very same cron run.
      if (record.createdAt && istDayNumber(record.createdAt) === todayDay) {
        logger.info(`[OVERDUE DEBUG] Skipping overdue processing for newly generated bill ${record._id}`);
        continue;
      }

      // Signed IST-day difference: negative before the due day, 0 on the due day
      // (e.g. the 5th - still payable), positive once it has passed (from the 6th).
      const diffDays = daysPastDue(dueDate, now);

      logger.info(`[OVERDUE DEBUG] now=${now.toISOString()} dueDate=${dueDate.toISOString()} billMonth=${record.month} generatedAt=${record.createdAt ? record.createdAt.toISOString() : 'Unknown'} diffDays=${diffDays}`);

      // Mark as overdue if past due date (Only for pending. Partial stays partial)
      if (diffDays > 0 && record.status === 'pending') {
        try {
          const result = await MonthlyRentRecord.updateOne(
            {
              _id: record._id,
              status: 'pending'
            },
            {
              $set: {
                status: 'overdue',
                overdueMarkedAt: new Date()
              }
            }
          );
          
          if (result.modifiedCount > 0 || result.upsertedCount > 0) {
            record.status = 'overdue'; // Update local object for subsequent email logic
            overdueMarked++;
            logger.info(`[OVERDUE UPDATE] record=${record._id} status set to overdue`);
            // Keep the invoice (MonthlyBill) status in step with the ledger record
            await MonthlyBill.updateOne(
              { rentRecordId: record._id, status: 'PENDING' },
              { $set: { status: 'OVERDUE' } }
            );
          }
        } catch (updateErr) {
          logger.error(`[BILLING ERROR] Failed to mark record ${record._id} overdue: ${updateErr.message}`);
          continue;
        }
      } else if (diffDays > 0 && record.status === 'overdue' && record.totalPaid > 0) {
        // SELF-HEALING: Revert records that were incorrectly marked overdue by older cron versions
        try {
          await MonthlyRentRecord.updateOne(
            { _id: record._id },
            { $set: { status: 'partial' } }
          );
          record.status = 'partial';
          await MonthlyBill.updateOne(
            { rentRecordId: record._id, status: 'OVERDUE' },
            { $set: { status: 'PARTIAL' } }
          );
          logger.info(`[OVERDUE HEALED] record=${record._id} reverted to partial`);
        } catch (healErr) {
          logger.error(`[BILLING HEAL ERROR] ${healErr.message}`);
        }
      }

      // Check if we already sent a reminder today
      if (record.reminderSentAt && !forceReminders) {
        if (istDayNumber(record.reminderSentAt) === todayDay) continue;
      }

      // Check Cadence rules (Robust milestone-based logic)
      let shouldSend = false;
      let emailType = '';

      if (diffDays === -1) {
        shouldSend = true;
        emailType = 'due_tomorrow';
      } else if (diffDays === 0) {
        shouldSend = true;
        emailType = 'due_today';
      } else if (diffDays > 0 && (record.status === 'overdue' || record.status === 'partial' || record.status === 'pending')) {
        // Milestones: 1, 5, 10, 15, 20, 25 days
        const milestones = [1, 5, 10, 15, 20, 25, 30];
        
        // Find the highest milestone currently reached
        const currentHighestMilestone = [...milestones].reverse().find(m => diffDays >= m);
        logger.info(`[OVERDUE DEBUG] MilestoneReached=${currentHighestMilestone || 'None'}`);

        if (currentHighestMilestone) {
          if (!record.reminderSentAt) {
            // Never sent an overdue reminder yet
            shouldSend = true;
            emailType = 'overdue';
            logger.info(`[OVERDUE DEBUG] Decided: SEND (Never sent before)`);
          } else {
            // We have sent a reminder before. 
            // We need to check if the last one was for an EARLIER milestone.
            // Calculate how many days past due it was when we last sent it
            const lastDiffDays = daysPastDue(dueDate, record.reminderSentAt);
            
            // What was the highest milestone reached at the time of the last reminder?
            const lastMilestoneReached = [...milestones].reverse().find(m => lastDiffDays >= m);
            logger.info(`[OVERDUE DEBUG] LastMilestoneWas=${lastMilestoneReached || 'None'}`);

            // If the current milestone is strictly greater than the last one reached, we send a new one
            if (!lastMilestoneReached || currentHighestMilestone > lastMilestoneReached) {
              shouldSend = true;
              emailType = 'overdue';
              logger.info(`[OVERDUE DEBUG] Decided: SEND (New milestone)`);
            } else {
              logger.info(`[OVERDUE DEBUG] Decided: SKIP (Milestone already notified)`);
            }
          }
        } else {
          logger.info(`[OVERDUE DEBUG] Decided: SKIP (No milestone reached yet)`);
        }
      }

      if (shouldSend) {
        let ownerAlertData = null;
        if (record.ownerId) {
          const ownerKey = String(record.ownerId._id || record.ownerId);
          ownerAlertData = ownerAlertMap.get(ownerKey) || { owner: record.ownerId, dueTomorrow: 0, dueToday: 0, overdue: 0 };
        }

        if (emailType === 'due_tomorrow' && record.userId) {
          await emailService.sendDueSoonReminderEmail(record.userId, record, record.propertyId, record.roomId).catch(() => null);
          if (ownerAlertData) ownerAlertData.dueTomorrow++;
          notificationService.sendPushNotification({
            userId: record.userId._id || record.userId,
            i18nKey: 'reminder.dueTomorrow.title',
            i18nBodyKey: 'reminder.dueTomorrow.body',
            i18nVars: { amount: record.remainingAmount || record.totalRent, month: record.month },
            type: 'rent_reminder',
            data: { rentRecordId: record._id }
          }).catch(() => null);
        } else if (emailType === 'due_today' && record.userId) {
          await emailService.sendDueTodayReminderEmail(record.userId, record, record.propertyId, record.roomId).catch(() => null);
          if (ownerAlertData) ownerAlertData.dueToday++;
          notificationService.sendPushNotification({
            userId: record.userId._id || record.userId,
            i18nKey: 'reminder.dueToday.title',
            i18nBodyKey: 'reminder.dueToday.body',
            i18nVars: { amount: record.remainingAmount || record.totalRent, month: record.month },
            type: 'rent_reminder',
            data: { rentRecordId: record._id }
          }).catch(() => null);
        } else if (emailType === 'overdue' && record.userId) {
          await emailService.sendOverdueAlert(record.userId, record, record.propertyId, record.roomId, record.ownerId).catch(() => null);
          if (ownerAlertData) ownerAlertData.overdue++;
          notificationService.sendPushNotification({
            userId: record.userId._id || record.userId,
            i18nKey: 'reminder.overdue.title',
            i18nBodyKey: 'reminder.overdue.body',
            i18nVars: { amount: record.remainingAmount || record.totalRent, month: record.month },
            type: 'rent_overdue',
            data: { rentRecordId: record._id }
          }).catch(() => null);
        }

        if (ownerAlertData && record.ownerId) {
          ownerAlertMap.set(String(record.ownerId._id || record.ownerId), ownerAlertData);
        }
        try {
          await MonthlyRentRecord.updateOne(
            { _id: record._id },
            { 
              $set: { 
                reminderSent: true, 
                reminderSentAt: new Date() 
              } 
            }
          );
          record.reminderSent = true;
          record.reminderSentAt = new Date();
        } catch (updateErr) {
          logger.error(`[BILLING ERROR] Failed to save reminder status for record ${record._id}: ${updateErr.message}`);
        }
      }
    }

    if (overdueMarked > 0) {
      logger.info(`[BILLING] Marked ${overdueMarked} records as overdue${ownerId ? ` for owner=${ownerId}` : ' globally'}`);
    }

    // Send global alert summary to owners
    for (const [ownerIdKey, data] of ownerAlertMap.entries()) {
      if (data.dueTomorrow > 0 || data.dueToday > 0 || data.overdue > 0) {
        await emailService.sendOwnerAlertSummaryEmail(data.owner, data).catch((err) => {
          logger.error(`[BILLING SUMMARY ERROR] Failed to send alert summary to owner ${ownerIdKey}: ${err.message}`);
        });
      }
    }

    return overdueMarked;
  } catch (err) {
    logger.error(`[BILLING ERROR] updateOverduePayments: ${err.message}`);
    emailService.sendSystemFailureAlert('updateOverduePayments Failed', err.stack).catch(() => null);
    throw err;
  }
};

/**
 * getSummaryMetrics(ownerId, filters?)
 * Returns aggregated payment metrics for owner
 */
const getSummaryMetrics = async (ownerId, filters = {}) => {
  try {
    const query = {};
    if (ownerId) query.ownerId = ownerId;

    if (filters.propertyId) {
      query.propertyId = filters.propertyId;
    }
    
    if (filters.month) {
      query.month = filters.month;
    }

    // ── All-time aggregate from MonthlyRentRecords ──
    const metrics = await MonthlyRentRecord.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          totalDue: { $sum: '$totalRent' },
          totalCollected: { $sum: '$totalPaid' },
          totalOutstanding: { $sum: '$remainingAmount' },
          totalPending: {
            $sum: {
              $cond: [
                { $in: ['$status', ['pending', 'partial']] },
                '$remainingAmount',
                0
              ]
            }
          },
          totalOverdue: {
            $sum: {
              $cond: [
                { $eq: ['$status', 'overdue'] },
                '$remainingAmount',
                0
              ]
            }
          },
          paidCount: {
            $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] }
          },
          partialCount: {
            $sum: { $cond: [{ $eq: ['$status', 'partial'] }, 1, 0] }
          },
          pendingCount: {
            $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] }
          },
          overdueCount: {
            $sum: { $cond: [{ $eq: ['$status', 'overdue'] }, 1, 0] }
          },
        }
      }
    ]);

    // ── Today's collections from PaymentTransactions ──
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const txQuery = { status: 'completed', paymentDate: { $gte: todayStart, $lte: todayEnd }, transactionType: { $ne: 'waiver' } };
    if (ownerId) txQuery.ownerId = ownerId;
    if (filters.propertyId) txQuery.propertyId = filters.propertyId;
    txQuery.amount = { $gt: 0 };

    const PaymentTransaction = require('../models/PaymentTransaction');
    const todayResult = await PaymentTransaction.aggregate([
      { $match: txQuery },
      { $group: { _id: null, collectionsToday: { $sum: '$amount' } } }
    ]);
    const collectionsToday = todayResult.length > 0 ? todayResult[0].collectionsToday : 0;

    const base = metrics.length > 0 ? metrics[0] : {
      totalDue: 0,
      totalCollected: 0,
      totalOutstanding: 0,
      totalPending: 0,
      totalOverdue: 0,
      paidCount: 0,
      partialCount: 0,
      pendingCount: 0,
      overdueCount: 0,
    };

    return { ...base, collectionsToday };
  } catch (err) {
    logger.error(`[BILLING ERROR] getSummaryMetrics: ${err.message}`);
    throw err;
  }
};


/**
 * Automatically scrub sensitive PII (idProof) from Cloudinary and MongoDB
 * for tenants who vacated more than X days ago.
 */
const purgePrivacyData = async () => {
  const retentionDays = parseInt(process.env.DATA_RETENTION_DAYS || '30', 10);
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

  try {
    const tenantsToPurge = await Tenant.find({
      status: 'vacated',
      exitDate: { $lte: cutoffDate },
      privacyDataPurged: false,
      idProof: { $ne: '' } // only those that still have a string
    });

    for (const tenant of tenantsToPurge) {
      try {
        let publicId = tenant.idProof;
        if (tenant.idProof.includes('res.cloudinary.com')) {
          const matches = tenant.idProof.match(/\/v\d+\/(.+)\.[a-z]+$/i);
          if (matches && matches[1]) {
            publicId = matches[1];
          }
        }
        
        if (publicId) {
          await cloudinary.uploader.destroy(publicId);
          logger.info(`[PRIVACY PURGE] Deleted Cloudinary file ${publicId} for tenant ${tenant._id}`);
        }

        tenant.idProof = '';
        tenant.privacyDataPurged = true;
        await tenant.save();

        logger.info(`[PRIVACY PURGE] Scrubbed PII for vacated tenant ${tenant._id}`);
      } catch (err) {
        logger.error(`[PRIVACY PURGE] Failed to purge data for tenant ${tenant._id}: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error(`[PRIVACY PURGE] Job failed: ${err.message}`);
  }
};

/**
 * migrateExistingTenants()
 * Safely runs a startup database backfill exactly once system-wide using MigrationHistory tracker.
 */
const migrateExistingTenants = async () => {
  const MIGRATION_ID = 'v2_billing_lifecycle_migration';
  try {
    const alreadyMigrated = await MigrationHistory.findOne({ migrationId: MIGRATION_ID });
    if (alreadyMigrated) {
      logger.info(`[MIGRATION] Migration '${MIGRATION_ID}' already completed. Skipping.`);
      return;
    }

    const legacyTenants = await Tenant.find({ moveInDate: { $exists: false } });
    if (legacyTenants.length > 0) {
      logger.info(`[MIGRATION] Found ${legacyTenants.length} legacy stays to migrate to new billing fields...`);
      for (const tenant of legacyTenants) {
        await tenant.save();
        logger.info(`[MIGRATION] Successfully updated stayId=${tenant._id} with new lifecycle parameters.`);
      }
      logger.info(`[MIGRATION] All legacy stays updated successfully.`);
    }

    await MigrationHistory.create({ migrationId: MIGRATION_ID });
    logger.info(`[MIGRATION] Recorded completion of migration '${MIGRATION_ID}' successfully.`);
  } catch (err) {
    logger.error(`[MIGRATION ERROR] Failed to run legacy tenant stay migration: ${err.message}`);
  }
};

module.exports = {
  ensureMonthlyBillDraft,
  generateMonthlyBills,
  updateOverduePayments,
  remindOwnersOfUnpublishedBills,
  syncRentDueDatesFromBills,
  remindOwnersOfUnappliedCredit,
  getSummaryMetrics,
  purgePrivacyData,
  migrateExistingTenants
};
