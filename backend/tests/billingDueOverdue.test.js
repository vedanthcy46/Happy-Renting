'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateDueDate,
  getCurrentBillingMonth,
  daysPastDue,
  isPastDueDate,
  startOfNextISTDay,
  calculateBillDueDate,
} = require('../utils/billingCalculationService');

// IST helper: build an instant from an IST wall-clock time.
const ist = (y, m, d, hh = 0, mm = 0) =>
  new Date(Date.UTC(y, m - 1, d, hh, mm) - 5.5 * 60 * 60 * 1000);

test('due date is the 5th of the billing month, on the 5th in IST', () => {
  const due = calculateDueDate('2026-12');
  assert.equal(daysPastDue(due, ist(2026, 12, 5, 0, 1)), 0);
  assert.equal(daysPastDue(due, ist(2026, 12, 5, 23, 59)), 0);
  assert.equal(daysPastDue(due, ist(2026, 12, 6, 0, 1)), 1);
});

test('bill is not overdue on the 1st through the 5th', () => {
  const due = calculateDueDate('2026-12');
  for (let day = 1; day <= 5; day++) {
    assert.equal(isPastDueDate(due, ist(2026, 12, day, 1, 0)), false, `day ${day}`);
    assert.equal(isPastDueDate(due, ist(2026, 12, day, 23, 59)), false, `day ${day} late`);
  }
});

test('bill is overdue from the 6th (including the 01:00 IST cron run)', () => {
  const due = calculateDueDate('2026-12');
  assert.equal(isPastDueDate(due, ist(2026, 12, 6, 1, 0)), true);
  assert.equal(isPastDueDate(due, ist(2026, 12, 20, 12, 0)), true);
});

test('year boundary: December bill is overdue on 6 Dec, January bill is not on 1 Jan', () => {
  assert.equal(isPastDueDate(calculateDueDate('2026-12'), ist(2027, 1, 1, 1, 0)), true);
  assert.equal(isPastDueDate(calculateDueDate('2027-01'), ist(2027, 1, 1, 1, 0)), false);
});

test('current billing month follows the IST calendar, not UTC', () => {
  // 01:00 IST on 1 Jan is still 31 Dec in UTC.
  assert.equal(getCurrentBillingMonth(ist(2027, 1, 1, 1, 0)), '2027-01');
  assert.equal(getCurrentBillingMonth(ist(2026, 12, 31, 23, 59)), '2026-12');
});

test('missing due date is never overdue', () => {
  assert.equal(isPastDueDate(null), false);
});

test('rent due today or earlier is included by the end-of-today IST cutoff, due tomorrow is not', () => {
  const now = ist(2026, 12, 5, 9, 0); // 09:00 IST on the 5th
  const cutoff = startOfNextISTDay(now);
  assert.ok(calculateDueDate('2026-12') < cutoff, 'due today is included');
  assert.ok(calculateDueDate('2026-11') < cutoff, 'overdue is included');
  assert.ok(!(ist(2026, 12, 6, 12, 0) < cutoff), 'due tomorrow is excluded');
  // 09:00 IST on the 4th: the 5th is still tomorrow and must be excluded
  assert.ok(!(calculateDueDate('2026-12') < startOfNextISTDay(ist(2026, 12, 4, 9, 0))));
});

test('a bill is never due before the due day of the month it was generated in', () => {
  const due = (month, gen) => daysPastDue(calculateBillDueDate(month, gen), ist(2026, 12, 5, 12, 0));
  // December bill generated on 1 Dec -> due 5 Dec
  assert.equal(due('2026-12', ist(2026, 12, 1, 1, 0)), 0);
  // November bill generated on 1 Dec (postpaid) -> due 5 Dec, not 5 Nov
  assert.equal(due('2026-11', ist(2026, 12, 1, 1, 0)), 0);
  // November bill generated on 1 Nov -> due 5 Nov (30 days before 5 Dec)
  assert.equal(due('2026-11', ist(2026, 11, 1, 1, 0)), 30);
  // Never earlier than the billing month's own due day (generated before the month)
  assert.equal(due('2026-12', ist(2026, 11, 20, 1, 0)), 0);
});

test('a bill generated 2 Dec for November is pending on 2 Dec and overdue from 6 Dec', () => {
  const d = calculateBillDueDate('2026-11', ist(2026, 12, 1, 1, 0));
  assert.equal(isPastDueDate(d, ist(2026, 12, 2, 10, 0)), false);
  assert.equal(isPastDueDate(d, ist(2026, 12, 5, 23, 0)), false);
  assert.equal(isPastDueDate(d, ist(2026, 12, 6, 1, 0)), true);
});
