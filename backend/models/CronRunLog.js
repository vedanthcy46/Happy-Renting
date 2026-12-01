'use strict';

const mongoose = require('mongoose');

/**
 * CronRunLog
 * One document per job per IST calendar day. The unique (jobName, runDate)
 * index makes "claim today's run" atomic, so the scheduled 01:00 IST run, a
 * manual trigger from the admin portal and an external cron ping can never
 * all execute the same day's job.
 */
const cronRunLogSchema = new mongoose.Schema({
  jobName: { type: String, required: true },
  // IST calendar day, 'YYYY-MM-DD'
  runDate: { type: String, required: true },
  status: { type: String, enum: ['running', 'completed', 'failed'], default: 'running' },
  // 'scheduled' | 'manual' | 'secret'
  source: { type: String, default: 'scheduled' },
  triggeredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  startedAt: { type: Date, default: Date.now },
  finishedAt: { type: Date, default: null },
  failedSteps: { type: [String], default: [] },
  error: { type: String, default: null },
}, { timestamps: true });

cronRunLogSchema.index({ jobName: 1, runDate: 1 }, { unique: true });

module.exports = mongoose.model('CronRunLog', cronRunLogSchema);
