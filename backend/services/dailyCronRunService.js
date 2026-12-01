'use strict';

const CronRunLog = require('../models/CronRunLog');
const { getISTDateString } = require('../utils/billingCalculationService');

const JOB_NAME = 'daily-jobs';
// A run stuck in 'running' longer than this (e.g. the process crashed) may be taken over.
const STALE_RUN_MS = 30 * 60 * 1000;

const describe = (run) => (run ? {
  status: run.status,
  source: run.source,
  runDate: run.runDate,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  failedSteps: run.failedSteps,
} : null);

/**
 * Atomically claim today's (IST) run of the daily job.
 * Returns { claimed: true, run } or { claimed: false, run } where run is the
 * existing run for today (completed or still running).
 * A failed or stale run can be claimed again so a retry is always possible.
 */
const claimDailyRun = async ({ source = 'scheduled', triggeredBy = null } = {}) => {
  const runDate = getISTDateString();
  const fresh = {
    status: 'running', source, triggeredBy, startedAt: new Date(),
    finishedAt: null, failedSteps: [], error: null,
  };

  try {
    const run = await CronRunLog.create({ jobName: JOB_NAME, runDate, ...fresh });
    return { claimed: true, run };
  } catch (err) {
    if (err.code !== 11000) throw err;
  }

  // Today's run already exists: only take it over if it failed or is stale.
  const retaken = await CronRunLog.findOneAndUpdate(
    {
      jobName: JOB_NAME,
      runDate,
      $or: [
        { status: 'failed' },
        { status: 'running', startedAt: { $lt: new Date(Date.now() - STALE_RUN_MS) } },
      ],
    },
    { $set: fresh },
    { returnDocument: 'after' }
  );
  if (retaken) return { claimed: true, run: retaken };

  return { claimed: false, run: await CronRunLog.findOne({ jobName: JOB_NAME, runDate }) };
};

const finishDailyRun = async (run, { failedSteps = [], error = null } = {}) => {
  const failed = failedSteps.length > 0 || !!error;
  await CronRunLog.updateOne(
    { _id: run._id },
    { $set: {
      status: failed ? 'failed' : 'completed',
      finishedAt: new Date(),
      failedSteps,
      error: error ? String(error).slice(0, 500) : null,
    } }
  );
};

/** Status of today's run (IST) plus the most recent run, for the admin portal. */
const getDailyRunStatus = async () => {
  const runDate = getISTDateString();
  const [today, last] = await Promise.all([
    CronRunLog.findOne({ jobName: JOB_NAME, runDate }).lean(),
    CronRunLog.findOne({ jobName: JOB_NAME }).sort({ startedAt: -1 }).lean(),
  ]);
  const stale = !!today && today.status === 'running' &&
    new Date(today.startedAt).getTime() < Date.now() - STALE_RUN_MS;
  return {
    today: runDate,
    // Blocked while today's run is completed or in progress; a failed run can be retried.
    alreadyDone: !!today && today.status === 'completed',
    running: !!today && today.status === 'running' && !stale,
    canTrigger: !today || today.status === 'failed' || stale,
    todayRun: describe(today),
    lastRun: describe(last),
  };
};

module.exports = { JOB_NAME, claimDailyRun, finishDailyRun, getDailyRunStatus };
