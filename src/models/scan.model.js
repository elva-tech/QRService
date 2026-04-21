const mongoose = require('mongoose');

const scanSchema = new mongoose.Schema(
  {
    qrId: {
      type: String,
      required: true,
      index: true
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true
    },
    ip: {
      type: String,
      default: ''
    },
    userAgent: {
      type: String,
      default: ''
    }
  },
  {
    versionKey: false
  }
);

scanSchema.index({ qrId: 1, timestamp: -1 });
scanSchema.index({ timestamp: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });

module.exports = mongoose.model('Scan', scanSchema);
