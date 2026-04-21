const { nanoid } = require('nanoid');
const Qr = require('../models/qr.model');
const Scan = require('../models/scan.model');
const { buildQrDataUrl } = require('../services/qrImageWithLogo.service');

const ID_LENGTH = 6;
const MAX_ID_ATTEMPTS = 8;
const SCAN_DEBOUNCE_MS = 3000;
const scanDebounceCache = new Map();

function getBaseUrl() {
  const base = process.env.BASE_URL;
  if (!base) {
    throw Object.assign(new Error('BASE_URL is not set'), { statusCode: 500 });
  }
  return base.replace(/\/+$/, '');
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return false;
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  return url.protocol === 'http:' || url.protocol === 'https:';
}

async function generateUniqueId() {
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const id = nanoid(ID_LENGTH);
    const exists = await Qr.exists({ id });
    if (!exists) {
      return id;
    }
  }
  const err = new Error('Could not allocate a unique id');
  err.statusCode = 503;
  throw err;
}

function isQrExpired(expiresAt) {
  if (!expiresAt) {
    return false;
  }
  return new Date(expiresAt).getTime() < Date.now();
}

async function findQrById(id, selectFields) {
  return Qr.findOne({ id }).select(selectFields).lean();
}

function toControlResponse(qr) {
  return {
    id: qr.id,
    isActive: qr.isActive,
    expiresAt: qr.expiresAt || null
  };
}

function normalizeClientIp(value) {
  if (typeof value !== 'string') {
    return '';
  }

  let ip = value.trim();
  if (!ip) {
    return '';
  }

  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1' || ip === '127.0.0.1') {
    return '127.0.0.1';
  }

  if (ip.startsWith('[')) {
    const bracketEnd = ip.indexOf(']');
    if (bracketEnd > 0) {
      return ip.slice(1, bracketEnd).trim();
    }
  }

  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/;
  const match = ip.match(ipv4WithPort);
  if (match) {
    return match[1];
  }

  return ip;
}

function getClientIp(req) {
  const forwardedFor = req.headers['x-forwarded-for'];
  const forwardedIp =
    typeof forwardedFor === 'string' ? forwardedFor.split(',')[0] : '';
  return normalizeClientIp(forwardedIp || req.ip || '');
}

function logScanAsync({ qrId, ip, userAgent }) {
  (async () => {
    try {
      if (ip) {
        const cacheKey = `${qrId}_${ip}`;
        const now = Date.now();
        const lastLoggedAt = scanDebounceCache.get(cacheKey);
        if (lastLoggedAt && now - lastLoggedAt < SCAN_DEBOUNCE_MS) {
          return;
        }
        scanDebounceCache.set(cacheKey, now);

        // Opportunistic cleanup to avoid unbounded growth.
        if (scanDebounceCache.size > 5000) {
          for (const [key, timestamp] of scanDebounceCache.entries()) {
            if (now - timestamp > SCAN_DEBOUNCE_MS * 10) {
              scanDebounceCache.delete(key);
            }
          }
        }
      }

      await Scan.create({
        qrId,
        timestamp: new Date(),
        ip,
        userAgent
      });
    } catch (_err) {
      // Silent failure by design to keep redirects fast/reliable.
    }
  })();
}

/**
 * POST /create
 */
async function createQr(req, res, next) {
  try {
    const { targetUrl } = req.body || {};

    if (!isValidHttpUrl(targetUrl)) {
      return res.status(400).json({
        error: 'targetUrl must be a non-empty http(s) URL string'
      });
    }

    const normalizedUrl = targetUrl.trim();
    const id = await generateUniqueId();
    const baseUrl = getBaseUrl();
    const redirectUrl = `${baseUrl}/qr/${id}`;

    const qrImage = await buildQrDataUrl(redirectUrl);

    await Qr.create({
      id,
      targetUrl: normalizedUrl,
      scanCount: 0,
      isActive: true
    });

    return res.status(201).json({
      id,
      qrImage,
      redirectUrl
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Id collision, try again' });
    }
    return next(err);
  }
}

/**
 * PUT /qr/:id
 */
async function updateQr(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const { targetUrl: rawTargetUrl } = req.body || {};

    if (rawTargetUrl === undefined || rawTargetUrl === null) {
      return res.status(400).json({ error: 'targetUrl is required' });
    }
    if (typeof rawTargetUrl !== 'string') {
      return res.status(400).json({ error: 'targetUrl must be a string' });
    }

    const normalizedUrl = rawTargetUrl.trim();
    if (!normalizedUrl) {
      return res.status(400).json({ error: 'targetUrl is required' });
    }
    if (!isValidHttpUrl(normalizedUrl)) {
      return res.status(400).json({
        error: 'targetUrl must be a non-empty http(s) URL string'
      });
    }

    const existing = await Qr.findOne({ id }).select('id targetUrl').lean();
    if (!existing) {
      return res.status(404).json({ error: 'QR not found' });
    }

    if (existing.targetUrl === normalizedUrl) {
      return res.status(200).json({
        message: 'QR updated successfully',
        id: existing.id,
        targetUrl: existing.targetUrl
      });
    }

    const updated = await Qr.findOneAndUpdate(
      { id },
      { $set: { targetUrl: normalizedUrl } },
      { new: true, runValidators: true }
    )
      .select('id targetUrl')
      .lean();

    if (!updated) {
      return res.status(404).json({ error: 'QR not found' });
    }

    return res.status(200).json({
      message: 'QR updated successfully',
      id: updated.id,
      targetUrl: updated.targetUrl
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /qr/:id/stats
 */
async function getQrStats(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const qrExists = await Qr.exists({ id });
    if (!qrExists) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const [totalScans, scans] = await Promise.all([
      Scan.countDocuments({ qrId: id }),
      Scan.find({ qrId: id })
        .select('timestamp ip userAgent -_id')
        .sort({ timestamp: -1 })
        .limit(10)
        .lean()
    ]);

    return res.status(200).json({
      totalScans,
      scans,
      lastScanAt: scans.length > 0 ? scans[0].timestamp : null
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /qr/:id/summary
 */
async function getQrSummary(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const qrExists = await Qr.exists({ id });
    if (!qrExists) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [summary] = await Scan.aggregate([
      { $match: { qrId: id } },
      {
        $group: {
          _id: null,
          totalScans: { $sum: 1 },
          scansToday: {
            $sum: {
              $cond: [{ $gte: ['$timestamp', startOfToday] }, 1, 0]
            }
          },
          scansLast7Days: {
            $sum: {
              $cond: [{ $gte: ['$timestamp', sevenDaysAgo] }, 1, 0]
            }
          }
        }
      },
      {
        $project: {
          _id: 0,
          totalScans: 1,
          scansToday: 1,
          scansLast7Days: 1
        }
      }
    ]);

    return res.status(200).json(
      summary || {
        totalScans: 0,
        scansToday: 0,
        scansLast7Days: 0
      }
    );
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /qr/:id/disable
 */
async function disableQr(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const updated = await Qr.findOneAndUpdate(
      { id },
      { $set: { isActive: false } },
      { new: true, runValidators: true }
    )
      .select('id isActive expiresAt')
      .lean();

    if (!updated) {
      return res.status(404).json({ error: 'QR not found' });
    }

    return res.status(200).json(toControlResponse(updated));
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /qr/:id/enable
 */
async function enableQr(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const updated = await Qr.findOneAndUpdate(
      { id },
      { $set: { isActive: true } },
      { new: true, runValidators: true }
    )
      .select('id isActive expiresAt')
      .lean();

    if (!updated) {
      return res.status(404).json({ error: 'QR not found' });
    }

    return res.status(200).json(toControlResponse(updated));
  } catch (err) {
    return next(err);
  }
}

/**
 * PUT /qr/:id/expiry
 */
async function setQrExpiry(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const { expiresAt } = req.body || {};
    if (expiresAt !== null && (typeof expiresAt !== 'string' || !expiresAt.trim())) {
      return res.status(400).json({
        error: 'expiresAt must be a valid ISO date string or null'
      });
    }

    let normalizedExpiry = null;
    if (typeof expiresAt === 'string') {
      const parsedDate = new Date(expiresAt.trim());
      if (Number.isNaN(parsedDate.getTime())) {
        return res.status(400).json({
          error: 'expiresAt must be a valid ISO date string or null'
        });
      }
      if (parsedDate.getTime() <= Date.now()) {
        return res.status(400).json({ error: 'expiresAt must be in the future' });
      }
      normalizedExpiry = parsedDate;
    }

    const updated = await Qr.findOneAndUpdate(
      { id },
      { $set: { expiresAt: normalizedExpiry } },
      { new: true, runValidators: true }
    )
      .select('id isActive expiresAt')
      .lean();

    if (!updated) {
      return res.status(404).json({ error: 'QR not found' });
    }

    return res.status(200).json(toControlResponse(updated));
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /qr/:id/status
 */
async function getQrStatus(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'QR not found' });
    }

    const qr = await findQrById(id, 'id isActive expiresAt');
    if (!qr) {
      return res.status(404).json({ error: 'QR not found' });
    }

    return res.status(200).json(toControlResponse(qr));
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /qr/:id
 */
async function redirectById(req, res, next) {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string' || id.length > 32) {
      return res.status(404).json({ error: 'Not found' });
    }

    const doc = await findQrById(id, 'id targetUrl isActive expiresAt');

    if (!doc) {
      return res.status(404).json({ error: 'Not found' });
    }
    if (isQrExpired(doc.expiresAt)) {
      return res.status(410).json({ error: 'QR has expired' });
    }
    if (!doc.isActive) {
      return res.status(410).json({ error: 'QR is inactive' });
    }

    await Qr.updateOne({ id }, { $inc: { scanCount: 1 } });

    const ip = getClientIp(req);
    const userAgent = req.headers['user-agent'] || '';

    logScanAsync({
      qrId: id,
      ip,
      userAgent
    });

    return res.redirect(302, doc.targetUrl);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  createQr,
  updateQr,
  getQrStats,
  getQrSummary,
  disableQr,
  enableQr,
  setQrExpiry,
  getQrStatus,
  redirectById
};
