const { Expo } = require('expo-server-sdk');
const User = require('../models/User');
const Notification = require('../models/Notification');
const logger = require('../config/logger');
const { t, normalizeLanguage } = require('./i18n');

// Create a new Expo SDK client
// Pass access token if push security is enabled on expo.dev (set EXPO_ACCESS_TOKEN env var)
let expo = new Expo({
  accessToken: process.env.EXPO_ACCESS_TOKEN || undefined,
  useFcmV1: true, // Use FCM v1 API (required after June 2024 FCM legacy API deprecation)
});

/**
 * Save a notification to the database and optionally send an Expo push notification.
 * @param {Object} params
 * @param {string} params.userId - The ID of the user to notify
 * @param {string} params.title - Notification title
 * @param {string} params.body - Notification body content
 * @param {string} [params.type='general'] - Categorization type
 * @param {Object} [params.data={}] - Additional payload data
 * @param {string} [params.i18nKey] - Translation dictionary key for title
 * @param {string} [params.i18nBodyKey] - Translation dictionary key for body
 * @param {Object} [params.i18nVars] - Variables for i18n interpolation
 * @param {Object} [params.lang] - Explicit language override (else read from user)
 * @returns {Promise<Notification>}
 */
const sendPushNotification = async (params) => {
  const { notification } = await sendExpoPushMessages(params);
  return notification;
};

/**
 * Build + send Expo push messages for a user and return the raw ticket responses.
 * Returns `{ notification, tickets }` so callers (e.g. the test-push endpoint)
 * can surface exactly what Expo said about each device.
 */
const sendExpoPushMessages = async ({ userId, title, body, message, type = 'general', data = {}, i18nKey, i18nBodyKey, i18nVars = {}, lang }) => {
  try {
    // Resolve the user's preferred language so the notification is localized.
    let language = lang;
    if (!language) {
      const prefUser = await User.findById(userId).select('preferredLanguage');
      language = prefUser ? prefUser.preferredLanguage : 'en';
    }
    language = normalizeLanguage(language);

    const finalTitle = i18nKey ? t(i18nKey, i18nVars, language) : title;
    const finalMessage = i18nBodyKey ? t(i18nBodyKey, i18nVars, language) : (message || body || 'A new notification is available.');

    logger.info('[NOTIFICATION DEBUG]', {
      user: userId,
      type,
      title: finalTitle,
      message: finalMessage
    });

    // 1. Save to database history
    const notification = await Notification.create({
      userId,
      title: finalTitle,
      message: finalMessage,
      type,
      data,
      read: false
    });

    // 2. Fetch user to get push tokens
    const user = await User.findById(userId).select('expoPushTokens');
    if (!user || !user.expoPushTokens || user.expoPushTokens.length === 0) {
      logger.info(`[Notifications] Saved to DB but no push tokens for user ${userId}`);
      return { notification, tickets: [] };
    }

    // 3. Filter valid tokens
    const validTokens = user.expoPushTokens
      .filter(t => Expo.isExpoPushToken(t.token))
      .map(t => t.token);

    if (validTokens.length === 0) {
      logger.info(`[Notifications] Saved to DB but no valid push tokens for user ${userId}`);
      return { notification, tickets: [] };
    }

    // 4. Construct messages
    // Types that go to the high-priority 'alerts' Android channel (rent & payment alerts).
    // Must match the `type` values actually passed by callers.
    const urgentTypes = [
      'payment', 'overdue', 'payment_reminder', 'payment_received',
      'rent_reminder', 'rent_overdue', 'bill_generated',
      'payment_verified', 'payment_rejected', 'payment_proof_uploaded',
    ];
    const channelId = urgentTypes.includes(type) ? 'alerts' : 'default';

    const messages = validTokens.map(token => ({
      to: token,
      sound: 'default',
      title: finalTitle,
      body: finalMessage,
      channelId,
      priority: urgentTypes.includes(type) ? 'high' : 'normal',
      data: { notificationId: notification._id, type, ...data },
    }));

    // 5. Chunk and send via Expo
    const chunks = expo.chunkPushNotifications(messages);
    const tickets = [];

    for (let chunk of chunks) {
      try {
        const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
        tickets.push(...ticketChunk);
      } catch (error) {
        logger.error(`[Notifications] Error sending chunk: ${error.message}`);
      }
    }

    // 6. Log every ticket so delivery problems are visible in the server logs.
    tickets.forEach((ticket, i) => {
      const tokenPreview = validTokens[i] ? validTokens[i].slice(0, 24) : 'unknown';
      if (ticket.status === 'ok') {
        logger.info(`[Notifications] Expo push accepted for ${tokenPreview}... (ticket ${ticket.id})`);
      } else {
        logger.error(
          `[Notifications] Expo push REJECTED for ${tokenPreview}...: ` +
          `${ticket.message || ''} ${ticket.details ? JSON.stringify(ticket.details) : ''}`
        );
      }
    });

    // 7. Clean up unregistered tokens based on tickets
    const tokensToRemove = [];
    for (let i = 0; i < tickets.length; i++) {
      const ticket = tickets[i];
      if (ticket.status === 'error' && ticket.details && ticket.details.error === 'DeviceNotRegistered') {
        // validTokens maps 1:1 with the flattened tickets array
        tokensToRemove.push(validTokens[i]);
      }
    }

    if (tokensToRemove.length > 0) {
      await User.findByIdAndUpdate(userId, {
        $pull: { expoPushTokens: { token: { $in: tokensToRemove } } }
      });
      logger.info(`[Notifications] Cleaned up ${tokensToRemove.length} expired push tokens for user ${userId}`);
    }

    logger.info(`[Notifications] Sent ${tickets.length} push notifications to user ${userId}`);

    return { notification, tickets };
  } catch (err) {
    logger.error(`[Notifications] Failed to send push notification: ${err.message}`);
    throw err;
  }
};

/**
 * Broadcast a notification to all active tenants of a specific owner
 */
const broadcastToTenants = async ({ ownerId, title, body, type = 'broadcast', data = {} }) => {
  try {
    const Tenant = require('../models/Tenant');
    const tenants = await Tenant.find({ ownerId, status: 'active' }).populate('userId', 'expoPushTokens');

    let totalSent = 0;
    for (const tenant of tenants) {
      if (tenant.userId) {
        await sendPushNotification({
          userId: tenant.userId._id,
          title,
          body,
          type,
          data
        });
        totalSent++;
      }
    }
    logger.info(`[Notifications] Broadcasted to ${totalSent} tenants of owner ${ownerId}`);
  } catch (err) {
    logger.error(`[Notifications] Broadcast failed: ${err.message}`);
  }
};

module.exports = {
  sendPushNotification,
  sendExpoPushMessages,
  broadcastToTenants
};
