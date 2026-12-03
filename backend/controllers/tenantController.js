'use strict';

const { body, param } = require('express-validator');
const Tenant        = require('../models/Tenant');
const User          = require('../models/User');
const Room          = require('../models/Room');
const logger        = require('../config/logger');
const tenantService = require('../services/tenantService');
const logActivity   = require('../utils/activityLogger');
const emailService  = require('../services/emailService');
const billingServiceV2 = require('../services/billingServiceV2');
const paymentServiceV2 = require('../services/paymentServiceV2');
const MoveOutRequest = require('../models/MoveOutRequest');
const entitlementService = require('../services/entitlementService');

// ── Validation chains ──────────────────────────────────────────────────────
const addTenantValidation = [
  body('userId')
    .isMongoId().withMessage('Valid user ID required'),
  body('roomId')
    .isMongoId().withMessage('Valid room ID required'),
  body('propertyId')
    .isMongoId().withMessage('Valid property ID required'),
  body('joinDate')
    .isISO8601().withMessage('Valid join date required (YYYY-MM-DD)')
    .toDate(),
  body('moveInDate')
    .customSanitizer(value => value === '' ? undefined : value)
    .optional()
    .isISO8601().withMessage('Valid move-in date required (YYYY-MM-DD)')
    .toDate(),
  body('customBillingDay')
    .customSanitizer(value => value === '' ? undefined : value)
    .optional()
    .isInt({ min: 1, max: 31 }).withMessage('Custom billing day must be between 1 and 31'),
  body('isMigratedTenant')
    .customSanitizer(value => value === '' ? undefined : value)
    .optional()
    .isBoolean().withMessage('isMigratedTenant must be a boolean'),
  body('phone')
    .notEmpty().withMessage('Primary tenant phone number is required'),
  body('idProof')
    .optional().trim().escape(),
  body('advancePaid')
    .optional()
    .isFloat({ min: 0 }).withMessage('Advance paid must be non-negative'),
  body('securityDeposit')
    .optional()
    .isFloat({ min: 0 }).withMessage('Security deposit must be non-negative'),
  body('notes')
    .optional().trim().isLength({ max: 500 }).escape(),
  body('coOccupants')
    .optional().isArray().withMessage('coOccupants must be an array'),
  body('coOccupants.*.name')
    .notEmpty().withMessage('Co-occupant name is required'),
];

const moveOutValidation = [
  param('id')
    .isMongoId().withMessage('Valid tenant ID required'),
  body('exitDate')
    .isISO8601().withMessage('Valid exit date required (YYYY-MM-DD)')
    .toDate(),
  body('notes')
    .optional().trim().isLength({ max: 500 }).escape(),
];

// ── GET /api/tenants ───────────────────────────────────────────────────────
const getTenants = async (req, res, next) => {
  try {
    const filter = {};

    // ownerId isolation
    if (req.user.role === 'owner') {
      filter.ownerId = req.user._id;
    } else if (req.user.role === 'superadmin' && req.query.ownerId) {
      filter.ownerId = req.query.ownerId;
    }

    // Optional query filters (whitelist approach — never trust raw query)
    const { status, propertyId, roomId } = req.query;
    if (status && ['active', 'vacated'].includes(status)) {
      filter.status = status;
    }
    if (propertyId && /^[a-f\d]{24}$/i.test(propertyId)) {
      filter.propertyId = propertyId;
    }
    if (roomId && /^[a-f\d]{24}$/i.test(roomId)) {
      filter.roomId = roomId;
    }

    const tenants = await Tenant.find(filter)
      .populate('userId',     'name email')
      .populate('roomId',     'roomNumber floor monthlyRent currentOccupancy capacity securityDeposit type beds')
      .populate('propertyId', 'name address')
      .populate('coOccupants')
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, count: tenants.length, tenants });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/tenants/my  (Tenant self-view) ────────────────────────────────
const getMyTenancy = async (req, res, next) => {
  try {
    const tenant = await Tenant.findOne({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .populate('userId',     'name email')
      .populate('roomId',     'roomNumber floor monthlyRent currentOccupancy capacity securityDeposit type beds')
      .populate('propertyId', 'name address')
      .populate('ownerId',    'name qrCodeImage phone upiId upiNumber bankDetails')
      .populate('coOccupants');

    res.status(200).json({ success: true, tenant: tenant || null });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/tenants/:id ───────────────────────────────────────────────────
const getTenant = async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id)
      .populate('userId',     'name email role')
      .populate('roomId',     'roomNumber floor monthlyRent currentOccupancy capacity securityDeposit type beds')
      .populate('propertyId', 'name address')
      .populate('coOccupants');

    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant record not found.' });
    }

    // ownerId isolation by role
    if (req.user.role === 'tenant' && String(tenant.userId._id) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }
    if (req.user.role === 'owner' && String(tenant.ownerId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    res.status(200).json({ success: true, tenant });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/tenants  (Move-In) ───────────────────────────────────────────
const addTenant = async (req, res, next) => {
  try {
    // ── Restriction: Free plan active-tenant limit (owners only) ─────────────
    if (req.user.role === 'owner') {
      const guard = await entitlementService.getCreationGuard(req.user, 'activeTenants');
      if (!guard.ok) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_LIMIT_REACHED',
          message: guard.message,
          entitlement: { plan: guard.plan, used: guard.used, limit: guard.limit },
        });
      }
    }

    const { 
      userId, roomId, propertyId, joinDate, moveInDate, advancePaid, securityDeposit, 
      notes, phone, idProof, coOccupants, customBillingDay, isMigratedTenant, bedId 
    } = req.body;

    // Resolve ownerId — always from authenticated session, never from body
    const ownerId = req.user.role === 'owner'
      ? req.user._id
      : req.body.ownerId;   // superadmin can specify ownerId

    let govDocument = undefined;
    if (req.file) {
      govDocument = {
        secureUrl: req.file.path,
        publicId: req.file.filename,
      };
    }

    const tenant = await tenantService.moveIn(
      { 
        userId, roomId, propertyId, ownerId, joinDate, moveInDate,
        advancePaid, securityDeposit, notes, phone, idProof, coOccupants,
        customBillingDay, isMigratedTenant, bedId, govDocument,
          tempPassword: req.body.tempPassword || req.body.password 
        },
      req.user._id
    );

    res.status(201).json({
      success: true,
      message: 'Tenant moved in successfully.',
      tenant,
    });
  } catch (err) {
    // Service throws errors with .statusCode for HTTP mapping
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// ── PATCH /api/tenants/:id ────────────────────────────────────────────────
const updateTenant = async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant not found.' });
    }

    // ownerId isolation
    if (req.user.role === 'owner' && String(tenant.ownerId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const { 
      advancePaid, securityDeposit, joinDate, moveInDate, notes, status, rentDueDay,
      name, email, phone, idProof, customBillingDay, isMigratedTenant 
    } = req.body;

    const oldStatus = tenant.status;

    // 1) Update Tenant-specific fields
    if (advancePaid    !== undefined) tenant.advancePaid = advancePaid;
    if (securityDeposit !== undefined) tenant.securityDeposit = securityDeposit;
    if (joinDate       !== undefined) tenant.joinDate    = joinDate;
    if (moveInDate     !== undefined) tenant.moveInDate  = moveInDate;
    if (notes          !== undefined) tenant.notes       = notes;
    if (status         !== undefined) tenant.status      = status;
    if (rentDueDay     !== undefined) tenant.rentDueDay  = rentDueDay;
    if (phone          !== undefined) tenant.phone        = phone;
    if (idProof        !== undefined) tenant.idProof      = idProof;
    if (req.file) {
      tenant.govDocument = {
        secureUrl: req.file.path,
        publicId: req.file.filename,
      };
    }
    if (customBillingDay !== undefined) tenant.customBillingDay = customBillingDay;
    if (isMigratedTenant !== undefined) tenant.isMigratedTenant = isMigratedTenant;

    // Handle status change transition from active to vacated
    if (oldStatus === 'active' && tenant.status === 'vacated') {
      const CoOccupant = require('../models/CoOccupant');
      
      const coOccupantCount = await CoOccupant.countDocuments({ tenantId: tenant._id });
      const totalOccupantsToRemove = 1 + coOccupantCount;
      
      const room = await Room.findById(tenant.roomId);
      if (room) {
        room.currentOccupancy = Math.max(0, room.currentOccupancy - totalOccupantsToRemove);
        room.isFull = room.currentOccupancy >= room.capacity;
        await room.save();
      }
      
      // Mark co-occupants as inactive instead of deleting
      await CoOccupant.updateMany({ tenantId: tenant._id }, { $set: { status: 'inactive' } });
      
      // Auto-set exitDate
      if (!tenant.exitDate) {
        tenant.exitDate = new Date();
      }
    }

    // ── Financial Validation ──
    if (Number(tenant.advancePaid) > Number(tenant.securityDeposit)) {
      return res.status(400).json({ 
        success: false, 
        message: 'Initial advance or advance paid should be less than or equal to the security deposit.' 
      });
    }

    // 2) Update linked User fields if provided
    if (name || email || phone) {
      const user = await User.findById(tenant.userId);
      if (user) {
        if (name)  user.name  = name;
        if (email) user.email = email;
        if (phone) user.phone = phone;
        await user.save({ validateBeforeSave: false });
      }
    }

    await tenant.save();

    // Feature: Security deposit sync — keep the tenant's room in sync
    if (securityDeposit !== undefined) {
      try {
        const roomToUpdate = await Room.findById(tenant.roomId);
        if (roomToUpdate) {
          roomToUpdate.securityDeposit = Number(securityDeposit);
          await roomToUpdate.save({ validateBeforeSave: false });
        }
      } catch (syncErr) {
        logger.error(`Room security deposit sync failed: ${syncErr.message}`);
      }
    }

    // rentDueDay sync is removed because due dates are globally hardcoded to the 5th now.

    res.status(200).json({ success: true, message: 'Tenant updated.', tenant });
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/tenants/:id/reverse-moveout ───────────────────────────────
const reverseMoveOut = async (req, res, next) => {
  try {
    const tenant = await tenantService.reverseMoveOut(
      req.params.id,
      req.user.role,
      req.user._id
    );
    res.status(200).json({
      success: true,
      message: 'Move-out reversed. Tenant is active again.',
      tenant,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// ── PATCH /api/tenants/:id/moveout ────────────────────────────────────────
const moveOutTenant = async (req, res, next) => {
  try {
    const { exitDate, notes } = req.body;

    const tenant = await tenantService.moveOut(
      req.params.id,
      { exitDate, notes },
      req.user.role,
      req.user._id
    );

    // Fetch full references for email
    const populatedTenant = await Tenant.findById(tenant._id)
      .populate('userId')
      .populate('ownerId')
      .populate('propertyId')
      .populate('roomId');

    if (populatedTenant.userId) {
      await emailService.sendMoveOutInitiatedEmail(
        populatedTenant.userId, 
        exitDate, 
        populatedTenant.propertyId, 
        populatedTenant.roomId
      ).catch(() => null);
    }
    if (populatedTenant.ownerId) {
      await emailService.sendMoveOutInitiatedEmail(
        populatedTenant.ownerId, 
        exitDate, 
        populatedTenant.propertyId, 
        populatedTenant.roomId
      ).catch(() => null);
    }
    
    // Auto-generate the final DRAFT bill immediately for the exit month so the owner can settle it
    if (exitDate) {
      try {
        const exitMonthStr = new Date(exitDate).toISOString().slice(0, 7);
        await billingServiceV2.ensureMonthlyBillDraft(populatedTenant, exitMonthStr);
      } catch (err) {
        console.error(`[MOVE OUT] Failed to auto-generate exit month draft: ${err.message}`);
      }
    }

    res.status(200).json({
      success: true,
      message: 'Tenant moved out successfully.',
      tenant,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// ── POST /api/tenants/:id/co-occupants ───────────────────────────────────
const addCoOccupants = async (req, res, next) => {
  try {
    const { coOccupants } = req.body;
    if (!coOccupants || !Array.isArray(coOccupants)) {
      return res.status(400).json({ success: false, message: 'Invalid co-occupants data.' });
    }

    const result = await tenantService.addCoOccupants(
      req.params.id,
      coOccupants,
      req.user._id,
      req.user.role
    );
    res.status(200).json({
      success: true,
      message: 'Co-occupants added successfully.',
      coOccupants: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// ── PATCH /api/tenants/:id/co-occupants/:coId ────────────────────────────
const updateCoOccupant = async (req, res, next) => {
  try {
    const { id, coId } = req.params;
    const { name, phone, idProof } = req.body;

    const CoOccupant = require('../models/CoOccupant');
    const co = await CoOccupant.findOne({ _id: coId, tenantId: id });
    
    if (!co) {
      return res.status(404).json({ success: false, message: 'Co-occupant not found.' });
    }

    // Authorization
    if (req.user.role === 'owner' && String(co.ownerId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    if (name)    co.name = name;
    if (phone)   co.phone = phone;
    if (idProof) co.idProof = idProof;

    await co.save();
    res.status(200).json({ success: true, message: 'Co-occupant updated.', coOccupant: co });
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/tenants/:id/co-occupants/:coId ───────────────────────────
const deleteCoOccupant = async (req, res, next) => {
  try {
    const { id, coId } = req.params;

    const CoOccupant = require('../models/CoOccupant');
    const co = await CoOccupant.findOne({ _id: coId, tenantId: id });

    if (!co) {
      return res.status(404).json({ success: false, message: 'Co-occupant not found.' });
    }

    // Authorization
    if (req.user.role === 'owner' && String(co.ownerId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const tenantService = require('../services/tenantService');
    await tenantService.deleteCoOccupant(id, coId, req.user._id, req.user.role);

    res.status(200).json({ success: true, message: 'Co-occupant deleted.' });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// ── PATCH /api/tenants/:id/mark-refund-settled ────────────────────────────────
const markRefundSettled = async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant not found.' });
    }

    // Authorization
    if (req.user.role === 'owner' && String(tenant.ownerId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const {
      deductions, originalDeposit, refundAmount, refundMethod, refundReference, refundDate, note,
    } = req.body;

    // Normalize deductions (never trust client-side totals)
    const normalizedDeductions = Array.isArray(deductions)
      ? deductions.map(d => ({
          category: String(d?.category || '').trim(),
          description: String(d?.description || '').trim(),
          amount: Math.max(0, Number(d?.amount) || 0),
        })).filter(d => d.amount > 0 || d.category || d.description)
      : [];
    const totalDeductions = normalizedDeductions.reduce((sum, d) => sum + d.amount, 0);

    // Base deposit — prefer the explicitly recorded deposit, fall back to what was paid
    const baseDeposit = Number(originalDeposit ?? tenant.advancePaid ?? tenant.securityDeposit ?? 0);

    // Server-side calculation of the final refundable amount
    const computedRefund = Math.max(0, baseDeposit - totalDeductions);

    if (refundAmount !== undefined && refundAmount !== null && refundAmount !== '') {
      if (Math.abs(Number(refundAmount) - computedRefund) > 1) {
        return res.status(400).json({
          success: false,
          message: 'Refund amount does not match the security deposit minus recorded deductions.',
        });
      }
    }

    const settledAt = new Date();

    tenant.refundSettled = true;
    tenant.refundSettledAt = settledAt;
    tenant.refundNote = note || '';
    tenant.refundOriginalDeposit = baseDeposit;
    tenant.refundDeductions = normalizedDeductions;
    tenant.refundTotalDeductions = totalDeductions;
    tenant.refundAmount = computedRefund;
    tenant.advanceRefundAmount = computedRefund; // keep legacy field in sync
    tenant.refundMethod = String(refundMethod || '').trim();
    tenant.refundReference = String(refundReference || '').trim();
    tenant.refundDate = refundDate ? new Date(refundDate) : settledAt;

    await tenant.save();

    await logActivity(req.user._id, 'REFUND_SETTLED', tenant._id, 'Tenant', `Marked refund settled for tenant ${tenant._id} (₹${computedRefund} after ₹${totalDeductions} deductions)`, req.ip);

    // Notify the tenant with the full settlement breakdown
    try {
      const [tenantUser, property, room] = await Promise.all([
        User.findById(tenant.userId).select('name email preferredLanguage'),
        tenant.propertyId ? require('../models/Property').findById(tenant.propertyId) : null,
        Room.findById(tenant.roomId).select('roomNumber'),
      ]);

      if (tenantUser) {
        await emailService.sendRefundSettledEmail(
          tenantUser,
          property,
          room,
          {
            originalDeposit: baseDeposit,
            deductions: normalizedDeductions,
            totalDeductions,
            refundAmount: computedRefund,
            refundMethod: tenant.refundMethod,
            refundReference: tenant.refundReference,
            refundDate: tenant.refundDate,
            note: tenant.refundNote,
          }
        ).catch((emailErr) => {
          logger.error(`[REFUND SETTLED] Failed to send settlement email to tenant ${tenant.userId}: ${emailErr.message}`);
        });
      }
    } catch (notifyErr) {
      logger.error(`[REFUND SETTLED] Post-settlement notification failed: ${notifyErr.message}`);
    }

    // The deposit refund does not include overpaid rent credit. Surface it so it is not forgotten.
    const unappliedRentCredit = await paymentServiceV2.getUnappliedRentCredit(tenant._id)
      .catch(() => ({ amount: 0, months: [] }));
    let message = 'Refund marked as settled.';
    if (unappliedRentCredit.amount > 0) {
      message += ` Note: ₹${unappliedRentCredit.amount} of overpaid rent credit (${unappliedRentCredit.months.map(m => m.month).join(', ')}) has not been refunded or adjusted.`;
      logger.warn(`[REFUND SETTLED] tenant=${tenant._id} still has ₹${unappliedRentCredit.amount} unapplied rent credit`);
    }

    res.status(200).json({ success: true, message, tenant, unappliedRentCredit });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/tenants/:id/moveout-request ────────────────────────────────────
const submitMoveOutRequest = async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant not found.' });
    }

    // Security check
    if (req.user.role === 'tenant' && String(tenant.userId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const { requestedDate, reason } = req.body;
    if (!requestedDate) {
      return res.status(400).json({ success: false, message: 'Requested vacate date is required.' });
    }

    // Create a new moveout request
    const request = await MoveOutRequest.create({
      tenantId: tenant._id,
      userId: req.user._id,
      requestedDate: new Date(requestedDate),
      reason: reason || '',
      status: 'pending',
    });

    await logActivity(req.user._id, 'MOVEOUT_REQUESTED', tenant._id, 'Tenant', `Requested moveout on ${requestedDate}`, req.ip);

    res.status(201).json({ success: true, message: 'Move-out request submitted successfully.', request });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/tenants/:id/moveout-request ─────────────────────────────────────
const getMoveOutRequest = async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) {
      return res.status(404).json({ success: false, message: 'Tenant not found.' });
    }

    // Security check
    if (req.user.role === 'tenant' && String(tenant.userId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const request = await MoveOutRequest.findOne({ tenantId: tenant._id }).sort({ createdAt: -1 });

    res.status(200).json({ success: true, request });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getTenants,
  getTenant,
  addTenant,
  updateTenant,
  moveOutTenant,
  reverseMoveOut,
  addCoOccupants,
  updateCoOccupant,
  deleteCoOccupant,
  getMyTenancy,
  addTenantValidation,
  moveOutValidation,
  markRefundSettled,
  submitMoveOutRequest,
  getMoveOutRequest,
};
