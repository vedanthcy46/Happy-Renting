'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// In-memory stand-in for the CronRunLog model (unique jobName+runDate).
const docs = [];
const FakeModel = {
  async create(doc) {
    if (docs.find(d => d.jobName === doc.jobName && d.runDate === doc.runDate)) {
      const err = new Error('dup'); err.code = 11000; throw err;
    }
    const d = { _id: String(docs.length + 1), ...doc };
    docs.push(d);
    return d;
  },
  async findOneAndUpdate(filter, update) {
    const d = docs.find(x => x.jobName === filter.jobName && x.runDate === filter.runDate &&
      filter.$or.some(c => c.status === x.status && (!c.startedAt || x.startedAt < c.startedAt.$lt)));
    if (!d) return null;
    Object.assign(d, update.$set);
    return d;
  },
  findOne(filter) {
    const matches = docs.filter(x => Object.entries(filter).every(([k, v]) => x[k] === v));
    const result = matches[matches.length - 1] || null;
    const p = Promise.resolve(result);
    p.lean = () => Promise.resolve(result);
    p.sort = () => ({ lean: () => Promise.resolve(docs[docs.length - 1] || null) });
    return p;
  },
  async updateOne(filter, update) {
    Object.assign(docs.find(x => x._id === filter._id), update.$set);
  },
};
const modelPath = require.resolve('../models/CronRunLog');
require.cache[modelPath] = { id: modelPath, filename: modelPath, loaded: true, exports: FakeModel };

const svc = require(path.join('..', 'services', 'dailyCronRunService'));

test('first trigger of the day is claimed, second is blocked', async () => {
  docs.length = 0;
  const a = await svc.claimDailyRun({ source: 'manual' });
  assert.equal(a.claimed, true);
  const b = await svc.claimDailyRun({ source: 'scheduled' });
  assert.equal(b.claimed, false);
  assert.equal(b.run.status, 'running');
  let st = await svc.getDailyRunStatus();
  assert.equal(st.running, true);
  assert.equal(st.canTrigger, false);

  await svc.finishDailyRun(a.run, {});
  st = await svc.getDailyRunStatus();
  assert.equal(st.alreadyDone, true);
  assert.equal(st.canTrigger, false);
  assert.equal((await svc.claimDailyRun({ source: 'manual' })).claimed, false);
});

test('a failed run can be retried', async () => {
  docs.length = 0;
  const a = await svc.claimDailyRun({ source: 'scheduled' });
  await svc.finishDailyRun(a.run, { failedSteps: ['generateMonthlyBills'] });
  let st = await svc.getDailyRunStatus();
  assert.equal(st.alreadyDone, false);
  assert.equal(st.canTrigger, true);

  const retry = await svc.claimDailyRun({ source: 'manual' });
  assert.equal(retry.claimed, true);
  assert.equal(retry.run.status, 'running');
  await svc.finishDailyRun(retry.run, {});
  st = await svc.getDailyRunStatus();
  assert.equal(st.alreadyDone, true);
});

test('a stale running run (crashed process) can be taken over', async () => {
  docs.length = 0;
  const a = await svc.claimDailyRun({ source: 'scheduled' });
  a.run.startedAt = new Date(Date.now() - 31 * 60 * 1000);
  const st = await svc.getDailyRunStatus();
  assert.equal(st.canTrigger, true);
  assert.equal((await svc.claimDailyRun({ source: 'manual' })).claimed, true);
});
