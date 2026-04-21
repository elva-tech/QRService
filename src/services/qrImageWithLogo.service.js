const path = require('path');
const fs = require('fs/promises');
const { constants: fsConstants } = require('fs');
const QRCode = require('qrcode');
const sharp = require('sharp');

const QR_WIDTH = 500;
const LOGO_MAX_PX = 70;
const LOGO_PAD_PX = 8;

const LOGO_PATH = path.join(__dirname, '..', 'assets', 'ELVA_LOGO.png');

function enrichImageError(err) {
  if (!err || typeof err !== 'object') {
    return err;
  }
  if (err.code === 'ENOENT') {
    err.statusCode = 500;
    err.message = 'ELVA logo not found at expected path';
  }
  return err;
}

/**
 * Builds a PNG data URL for a QR encoding redirectUrl, with a centered logo on a white padded badge.
 * @param {string} redirectUrl
 * @returns {Promise<string>} data:image/png;base64,...
 */
async function buildQrDataUrl(redirectUrl) {
  try {
    await fs.access(LOGO_PATH, fsConstants.R_OK);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const missing = new Error('ELVA logo not found at expected path');
      missing.statusCode = 500;
      throw missing;
    }
    throw err;
  }

  let qrBuffer;
  try {
    qrBuffer = await QRCode.toBuffer(redirectUrl, {
      type: 'png',
      errorCorrectionLevel: 'H',
      margin: 2,
      width: QR_WIDTH
    });
  } catch (err) {
    const wrapped = new Error('Failed to generate QR code');
    wrapped.cause = err;
    wrapped.statusCode = 500;
    throw wrapped;
  }

  let logoBuffer;
  try {
    logoBuffer = await sharp(LOGO_PATH)
      .resize(LOGO_MAX_PX, LOGO_MAX_PX, {
        fit: 'inside',
        withoutEnlargement: true
      })
      .ensureAlpha()
      .png()
      .toBuffer();
  } catch (err) {
    throw enrichImageError(err);
  }

  let lw;
  let lh;
  try {
    const meta = await sharp(logoBuffer).metadata();
    lw = meta.width;
    lh = meta.height;
  } catch (err) {
    const wrapped = new Error('Unable to read resized logo metadata');
    wrapped.cause = err;
    wrapped.statusCode = 500;
    throw wrapped;
  }

  if (!lw || !lh) {
    const err = new Error('Invalid logo dimensions after resize');
    err.statusCode = 500;
    throw err;
  }

  const badgeW = lw + LOGO_PAD_PX * 2;
  const badgeH = lh + LOGO_PAD_PX * 2;

  let badgeBuffer;
  try {
    badgeBuffer = await sharp({
      create: {
        width: badgeW,
        height: badgeH,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 }
      }
    })
      .composite([
        {
          input: logoBuffer,
          left: Math.round((badgeW - lw) / 2),
          top: Math.round((badgeH - lh) / 2)
        }
      ])
      .png()
      .toBuffer();
  } catch (err) {
    const wrapped = new Error('Failed to compose logo on white badge');
    wrapped.cause = err;
    wrapped.statusCode = 500;
    throw wrapped;
  }

  let finalBuffer;
  try {
    finalBuffer = await sharp(qrBuffer)
      .composite([{ input: badgeBuffer, gravity: sharp.gravity.center }])
      .png()
      .toBuffer();
  } catch (err) {
    const wrapped = new Error('Failed to overlay logo badge on QR code');
    wrapped.cause = err;
    wrapped.statusCode = 500;
    throw wrapped;
  }

  return `data:image/png;base64,${finalBuffer.toString('base64')}`;
}

module.exports = {
  buildQrDataUrl,
  LOGO_PATH,
  QR_WIDTH,
  LOGO_MAX_PX
};
