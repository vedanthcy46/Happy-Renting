'use strict';

const cron         = require('node-cron');
const Payment      = require('../models/Payment');
const emailService = require('../services/emailService');
const logger       = require('../config/logger');
const NotificationQueue = require('../models/NotificationQueue');
const LedgerJob = require('../models/LedgerJob');
const SystemHealth = require('../models/SystemHealth');
const { createConcurrencyGuard } = require('../utils/cronGuard');

/**
 * cronJobs.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Scheduled tasks for rent tracking and automated notifications.
 */

const billingServiceV2 = require('../services/billingServiceV2');
const backupService = require('../services/backupService');
const ledgerQueueService = require('../services/ledgerQueueService');
const walletService = require('../services/walletService');
const dailyDigestService = require('../services/dailyDigestService');
const dailyCronRunService = require('../services/dailyCronRunService');

const dailyJobsGuard = createConcurrencyGuard('daily-jobs', logger);
const queueProcessorGuard = createConcurrencyGuard('queue-processor', logger);
const digestWatchdogGuard = createConcurrencyGuard('digest-watchdog', logger);

const runV1RentChecks = async () => {
  const today    = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  // 1. Check for Pre-Due Reminders (Due Tomorrow)
  const pendingReminders = await Payment.find({
    status: { $nin: ['paid', 'processing'] },
    dueDate: { 
      $gte: tomorrow, 
      $lt: new Date(tomorrow.getTime() + 24 * 60 * 60 * 1000) 
    },
    reminderSent: false
  }).populate('userId ownerId propertyId roomId');

  for (const p of pendingReminders) {
    await emailService.sendRentDueReminder(p.userId, p, p.propertyId, p.roomId, p.ownerId);
    p.reminderSent = true;
    await p.save();
  }

  // 2. Check for Overdue Payments
  const overduePayments = await Payment.find({
    status: { $nin: ['paid', 'processing', 'overdue'] },
    dueDate: { $lt: today }
  }).populate('userId ownerId propertyId roomId');

  for (const p of overduePayments) {
    p.status = 'overdue';
    await p.save();
    await emailService.sendOverdueAlert(p.userId, p, p.propertyId, p.roomId, p.ownerId);
    logger.info(`[CRON-V1] Payment ${p._id} marked as OVERDUE`);
  }
};

/**
 * Runs the daily job at most once per IST day.
 * @param {object} [opts]
 * @param {string} [opts.source]      'scheduled' | 'manual' | 'secret'
 * @param {*}      [opts.triggeredBy] user id for manual runs
 * @returns {Promise<{skipped: boolean, reason?: string, run?: object}>}
 */
const runDailyJobs = async ({ source = 'scheduled', triggeredBy = null } = {}) => {
  const guarded = await dailyJobsGuard.run(async () => {
    const { claimed, run } = await dailyCronRunService.claimDailyRun({ source, triggeredBy });
    if (!claimed) {
      logger.info(`[CRON] Daily jobs already ${run?.status} for ${run?.runDate}; skipping (${source}).`);
      return { skipped: true, reason: 'already_done', run };
    }

    const failedSteps = [];
    let fatalError = null;
    const step = async (name, fn) => {
      try {
        await fn();
      } catch (err) {
        failedSteps.push(name);
        logger.error(`[CRON ERROR] ${name} failed: ${err.message}`);
      }
    };

    logger.info(`[CRON] Starting daily rent status check (IST timezone, source=${source})...`);

    try {
      await step('v1-rent-reminders-and-overdue', runV1RentChecks);

      logger.info('[CRON-V2] Generating V2 Monthly Rent Records...');
      await step('generateMonthlyBills', () => billingServiceV2.generateMonthlyBills()); // Globally for all owners

      await step('remindOwnersOfUnappliedCredit', () => billingServiceV2.remindOwnersOfUnappliedCredit());

      await step('syncRentDueDatesFromBills', () => billingServiceV2.syncRentDueDatesFromBills());

      await step('remindOwnersOfUnpublishedBills', () => billingServiceV2.remindOwnersOfUnpublishedBills());

      logger.info('[CRON-V2] Updating V2 Overdue Statuses...');
      await step('updateOverduePayments', () => billingServiceV2.updateOverduePayments()); // Globally

      logger.info('[CRON-V2] Purging Privacy Data for vacated tenants...');
      await step('purgePrivacyData', () => billingServiceV2.purgePrivacyData());

      logger.info('[CRON-V2] Charging landlord monthly subscriptions...');
      await step('chargeMonthlySubscriptions', () => walletService.chargeMonthlySubscriptions());
    } catch (err) {
      fatalError = err.message;
      logger.error(`[CRON ERROR] ${err.message}`);
    }

    // A run with failed steps is marked 'failed' so it can be retried (all steps are idempotent).
    await dailyCronRunService.finishDailyRun(run, { failedSteps, error: fatalError });
    logger.info(`[CRON] Daily check finished (failedSteps=${failedSteps.length}).`);
    const finished = await dailyCronRunService.getDailyRunStatus();
    return { skipped: false, run: finished.todayRun };
  });

  // The in-memory guard only skips when a run is in progress in this process.
  if (guarded.skipped) return { skipped: true, reason: 'running' };
  return guarded.result;
};

const startCronJobs = () => {
  // Run every day at 01:00 AM IST (Asia/Kolkata)
  cron.schedule('0 1 * * *', async () => {
    await runDailyJobs();
  }, {
    scheduled: true,
    timezone: 'Asia/Kolkata' // Timezone safety for Indian real estate
  });

  logger.info('[CRON] Scheduled jobs initialized (Timezone: Asia/Kolkata).');

  // Heartbeat Loop (every 30 seconds)
  setInterval(async () => {
    try {
      await SystemHealth.findOneAndUpdate(
        { key: 'worker' },
        { lastHeartbeatAt: new Date(), status: 'healthy' },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (err) {
      logger.error(`[WORKER HEARTBEAT] Failed to update: ${err.message}`);
    }
  }, 30000);

  // Background Notification Queue (Every 5 minutes)
  cron.schedule('*/5 * * * *', async () => {
    await queueProcessorGuard.run(async () => {
      try {
        await emailService.processNotificationQueue();
      } catch (err) {
        logger.error(`[CRON QUEUE ERROR] ${err.message}`);
      }
    });
  });
  logger.info('[CRON] Notification queue processor initialized (Every 5 mins).');

  // Ledger Job Watchdog (Every 5 minutes)
  cron.schedule('*/5 * * * *', async () => {
    try {
      await ledgerQueueService.runWatchdog();
    } catch (err) {
      logger.error(`[CRON LEDGER WATCHDOG ERROR] ${err.message}`);
    }
  });
  logger.info('[CRON] Ledger Watchdog initialized (Every 5 mins).');

  // Secure Database Backup (Every Sunday at 3:00 AM)
  cron.schedule('0 3 * * 0', () => {
    logger.info('[CRON] Starting weekly encrypted database backup...');
    backupService.runEncryptedBackup();
  });

  // Queue Backlog Monitor (Runs every hour)
  cron.schedule('0 * * * *', async () => {
    try {
      logger.info('[CRON] Running Queue Backlog Monitor...');
      const pendingCount = await LedgerJob.countDocuments({ status: 'pending' });
      const oldestPending = await LedgerJob.findOne({ status: 'pending' }).sort({ createdAt: 1 }).select('createdAt');
      
      let oldestAgeMinutes = 0;
      if (oldestPending) {
        oldestAgeMinutes = (Date.now() - oldestPending.createdAt.getTime()) / 60000;
      }

      if (pendingCount > 100 || oldestAgeMinutes > 15) {
        logger.warn(`[QUEUE BACKLOG ALERT] Pending: ${pendingCount}, Oldest Age: ${Math.round(oldestAgeMinutes)} mins`);
        await emailService.sendSystemFailureAlert(
          'Ledger Queue Backlog Alert',
          `The ledger queue is experiencing a backlog.\nPending Jobs: ${pendingCount}\nOldest Job Age: ${Math.round(oldestAgeMinutes)} minutes.`
        );
      }
    } catch (err) {
      logger.error(`[CRON ERROR] Queue Backlog Monitor failed: ${err.message}`);
    }
  });

  // Periodic Digest Evaluator — runs daily at 21:00 IST to check and send digests once every DIGEST_INTERVAL_DAYS (default 15)
  // An email is only generated and sent to an owner/admin if at least DIGEST_INTERVAL_DAYS have elapsed since their last digest.
  const digestIntervalDays = parseInt(process.env.DIGEST_INTERVAL_DAYS || '15', 10);
  const defaultEvaluatorCron = '0 21 * * *';

  const ownerCron = process.env.OWNER_DIGEST_CRON || defaultEvaluatorCron;
  cron.schedule(ownerCron, async () => {
    try {
      await dailyDigestService.generateOwnerDigests();
    } catch (err) {
      logger.error(`[CRON ERROR] generateOwnerDigests failed: ${err.message}`);
    }
  }, { timezone: 'Asia/Kolkata' });
  logger.info(`[CRON] Owner digest evaluator scheduled: "${ownerCron}" (delivery interval: once every ${digestIntervalDays} days)`);

  const adminCron = process.env.ADMIN_DIGEST_CRON || defaultEvaluatorCron;
  cron.schedule(adminCron, async () => {
    try {
      await dailyDigestService.generateAdminDigests();
    } catch (err) {
      logger.error(`[CRON ERROR] generateAdminDigests failed: ${err.message}`);
    }
  }, { timezone: 'Asia/Kolkata' });
  logger.info(`[CRON] Admin digest evaluator scheduled: "${adminCron}" (delivery interval: once every ${digestIntervalDays} days)`);

  // Scheduled Account Deletion Processing (Every 6 hours)
  const accountDeletionService = require('../services/accountDeletionService');
  cron.schedule('0 */6 * * *', async () => {
    try {
      logger.info('[CRON] Processing scheduled account deletions...');
      await accountDeletionService.processScheduledDeletions();
      logger.info('[CRON] Scheduled deletion processing completed.');
    } catch (err) {
      logger.error(`[CRON ERROR] processScheduledDeletions failed: ${err.message}`);
    }
  });
  logger.info('[CRON] Scheduled deletion processor initialized (Every 6 hours).');

  // Daily Digest Processor (Every 5 minutes)
  cron.schedule('*/5 * * * *', async () => {
    try {
      await dailyDigestService.processDigestQueue();
    } catch (err) {
      logger.error(`[CRON ERROR] processDigestQueue failed: ${err.message}`);
    }
  });

  // Daily Digest Watchdog (Every 5 minutes)
  cron.schedule('*/5 * * * *', async () => {
    await digestWatchdogGuard.run(async () => {
      try {
        await dailyDigestService.runDigestWatchdog();
      } catch (err) {
        logger.error(`[CRON ERROR] runDigestWatchdog failed: ${err.message}`);
      }
    });
  });

  // Phase 4 - AI Automation: daily rent reminders
  const reminderCron = process.env.RENT_REMINDER_CRON || '0 9 * * *';
  cron.schedule(reminderCron, async () => {
    try {
      const automationService = require('../services/automationService');
      const res = await automationService.runDailyAutomation();
      if (res && res.skipped) return;
      logger.info(
        `[CRON] Rent reminder automation ran: sent=${res?.sent ?? 0} found=${res?.totalFound ?? 0}`
      );
    } catch (err) {
      logger.error(`[CRON ERROR] daily automation failed: ${err.message}`);
    }
  }, { timezone: 'Asia/Kolkata' });
  logger.info(`[CRON] AI automation initialized (${reminderCron}).`);

  // Phase 4 - Monthly business report PDFs (default: 1st of month, 10 AM IST)
  const monthlyCron = process.env.MONTHLY_REPORT_CRON || '0 10 1 * *';
  cron.schedule(monthlyCron, async () => {
    try {
      const monthlyReportService = require('../services/monthlyReportService');
      const res = await monthlyReportService.runMonthlyAutomation();
      if (res && res.skipped) return;
      logger.info(
        `[CRON] Monthly report automation ran: sent=${res?.sent ?? 0} month=${res?.month ?? ''}`
      );
    } catch (err) {
      logger.error(`[CRON ERROR] monthly report automation failed: ${err.message}`);
    }
  }, { timezone: 'Asia/Kolkata' });
  logger.info(`[CRON] Monthly report automation initialized (${monthlyCron}).`);
};

module.exports = { startCronJobs, runDailyJobs };
