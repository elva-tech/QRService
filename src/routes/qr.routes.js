const express = require('express');
const {
  createQr,
  updateQr,
  getQrStats,
  getQrSummary,
  disableQr,
  enableQr,
  setQrExpiry,
  getQrStatus,
  redirectById
} = require('../controllers/qr.controller');

const router = express.Router();

router.post('/create', createQr);
router.put('/qr/:id', updateQr);
router.post('/qr/:id/disable', disableQr);
router.post('/qr/:id/enable', enableQr);
router.put('/qr/:id/expiry', setQrExpiry);
router.get('/qr/:id/status', getQrStatus);
router.get('/qr/:id/stats', getQrStats);
router.get('/qr/:id/summary', getQrSummary);
router.get('/qr/:id', redirectById);

module.exports = router;
