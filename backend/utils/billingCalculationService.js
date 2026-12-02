'use strict';

/**
 * billingCalculationService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Strict mathematical boundary calculations and rule enforcements for the 
 * Calendar-Month billing system. Decouples financial math from DB orchestration.
 */

/**
 * Returns the exact number of days in the specified month (e.g. 28, 29, 30, 31).
 */
const getDaysInMonth = (year, monthIndex) => {
  return new Date(year, monthIndex + 1, 0).getDate();
};

// Business timezone: all billing day boundaries are evaluated in IST so results
// do not depend on the TZ of the server running the cron (Render is UTC).
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whole-day index (days since epoch) of the IST calendar day containing `date`.
 */
const istDayNumber = (date) => Math.floor((new Date(date).getTime() + IST_OFFSET_MS) / DAY_MS);

/**
 * Instant at which the next IST calendar day starts (i.e. the end of today in IST).
 */
const startOfNextISTDay = (now = new Date()) => new Date((istDayNumber(now) + 1) * DAY_MS - IST_OFFSET_MS);

/**
 * The current billing month ('YYYY-MM') in IST.
 */
const getCurrentBillingMonth = (now = new Date()) => {
  const ist = new Date(new Date(now).getTime() + IST_OFFSET_MS);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}`;
};

/**
 * IST calendar day as 'YYYY-MM-DD'.
 */
const getISTDateString = (now = new Date()) =>
  new Date(new Date(now).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/**
 * Calendar days (IST) that `now` is past `dueDate`.
 * Negative before the due day, 0 on the due day, positive afterwards.
 */
const daysPastDue = (dueDate, now = new Date()) => istDayNumber(now) - istDayNumber(dueDate);

/**
 * A bill is overdue only once the due day has fully passed (e.g. from the 6th
 * when the due date is the 5th). On the due day itself it is still payable.
 */
const isPastDueDate = (dueDate, now = new Date()) => !!dueDate && daysPastDue(dueDate, now) > 0;

/**
 * Calculate standard calendar Due Date (the 5th of the billing month).
 * Bills are generated on the 1st of the month for that same month, so the due
 * date is always 4 days after generation.
 * Stored as 12:00 IST so the IST calendar day is the due day on any server TZ.
 * @param {string} monthStr - 'YYYY-MM'
 * @returns {Date} 
 */
const calculateDueDate = (monthStr) => {
  const [year, monthNum] = monthStr.split('-').map(Number);
  const defaultDueDay = parseInt(process.env.GLOBAL_RENT_DUE_DAY || process.env.DEFAULT_RENT_DUE_DAY || '5', 10);

  // monthNum is 1-based from the YYYY-MM string, so monthIndex must be monthNum - 1.
  const monthIndex = Math.max(0, monthNum - 1);
  return new Date(Date.UTC(year, monthIndex, defaultDueDay, 12, 0, 0, 0) - IST_OFFSET_MS);
};

/**
 * Due date for a bill covering `monthStr` that is generated at `generatedAt`.
 * It is the due day (5th) of the billing month, but never earlier than the due day of the month
 * the bill was generated in. So a bill is never overdue the moment it is generated:
 *   - December bill generated on 1 Dec            -> 5 Dec
 *   - November bill generated on 1 Dec (postpaid) -> 5 Dec
 *   - November bill generated on 1 Nov            -> 5 Nov
 * @param {string} monthStr - 'YYYY-MM' the bill covers
 * @param {Date} [generatedAt]
 * @returns {Date}
 */
const calculateBillDueDate = (monthStr, generatedAt = new Date()) => {
  const base = calculateDueDate(monthStr);
  const generationDue = calculateDueDate(getCurrentBillingMonth(generatedAt));
  return generationDue > base ? generationDue : base;
};

/**
 * Calculate the exact inclusive occupied days within a target month.
 * @param {string} targetMonthStr - 'YYYY-MM'
 * @param {Date} joinDate 
 * @param {Date|null} exitDate 
 * @returns {{ occupiedDays: number, totalDays: number, isProrated: boolean }}
 */
const calculateOccupiedDays = (targetMonthStr, joinDate, exitDate = null) => {
  const [year, monthNum] = targetMonthStr.split('-').map(Number);
  const monthIndex = monthNum - 1;
  const totalDays = getDaysInMonth(year, monthIndex);
  
  const joinMonthStr = joinDate.toISOString().slice(0, 7);
  let isProrated = false;
  let occupiedDays = totalDays;

  // 1. First Month Join Proration (Inclusive: e.g. March 13 -> 31 is 19 days)
  if (targetMonthStr === joinMonthStr) {
    const joinDay = joinDate.getDate();
    if (joinDay > 1) {
      occupiedDays = totalDays - joinDay + 1;
      isProrated = true;
    }
  }

  // 2. Final Month Vacate Proration (Inclusive: e.g. exit on 15th is 15 days)
  if (exitDate) {
    const exitMonthStr = exitDate.toISOString().slice(0, 7);
    if (targetMonthStr === exitMonthStr) {
      const exitDay = exitDate.getDate();
      if (exitDay < totalDays) {
        // Handle edge case where tenant joins AND leaves in the exact same month
        if (targetMonthStr === joinMonthStr) {
          occupiedDays = Math.max(1, exitDay - joinDate.getDate() + 1);
        } else {
          occupiedDays = exitDay;
        }
        isProrated = true;
      }
    }
  }

  return { occupiedDays, totalDays, isProrated };
};

/**
 * Calculates the exact prorated rent using mathematical ceiling rounding.
 */
const calculateProratedRent = (monthlyRent, occupiedDays, totalDays) => {
  if (occupiedDays >= totalDays) return monthlyRent;
  if (occupiedDays <= 0) return 0;
  return Math.ceil((occupiedDays / totalDays) * monthlyRent);
};

/**
 * Final Settlement Reconciliation.
 * If a tenant moves out mid-month but already paid full rent, this safely
 * adjusts their totalRent and yields their overpayment as an advanceBalance.
 * @param {number} totalPaid - Amount the tenant has already paid towards this bill
 * @param {number} proratedRent - The newly calculated finalized rent
 * @returns {{ newTotalRent: number, advanceBalance: number, newStatus: string }}
 */
const calculateFinalSettlement = (totalPaid, proratedRent) => {
  if (totalPaid > proratedRent) {
    // Tenant has overpaid for the days they actually stayed
    return {
      newTotalRent: proratedRent,
      advanceBalance: totalPaid - proratedRent,
      newStatus: 'overpaid' // or 'paid' depending on standard
    };
  } else if (totalPaid === proratedRent) {
    return {
      newTotalRent: proratedRent,
      advanceBalance: 0,
      newStatus: 'paid'
    };
  } else {
    // totalPaid < proratedRent
    return {
      newTotalRent: proratedRent,
      advanceBalance: 0,
      newStatus: totalPaid > 0 ? 'partial' : 'pending' // Still owes money
    };
  }
};

module.exports = {
  getDaysInMonth,
  istDayNumber,
  startOfNextISTDay,
  getCurrentBillingMonth,
  getISTDateString,
  daysPastDue,
  isPastDueDate,
  calculateDueDate,
  calculateBillDueDate,
  calculateOccupiedDays,
  calculateProratedRent,
  calculateFinalSettlement
};
