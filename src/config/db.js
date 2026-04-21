const mongoose = require('mongoose');

/**
 * @returns {Promise<typeof mongoose>}
 */
async function connectDB() {
  try {
    const uri = process.env.MONGO_URI;
    if (!uri) {
      throw new Error('MONGO_URI is not set');
    }

    mongoose.set('strictQuery', true);

    await mongoose.connect(uri, {
      autoIndex: process.env.NODE_ENV !== 'production'
    });

    console.log("MongoDB Connected");

    return mongoose;
  } catch (err) {
    console.error("MongoDB connection error:", err?.message ?? err);
    process.exit(1);
  }
}

module.exports = connectDB;
