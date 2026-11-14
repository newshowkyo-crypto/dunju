const mongoose = require('mongoose');

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGO_URI, {
      // Mongoose 8 默认即可
    });
    console.log(`[MongoDB] 已连接: ${conn.connection.host}/${conn.connection.name}`);
  } catch (err) {
    console.error('[MongoDB] 连接失败:', err.message);
    process.exit(1);
  }
};

module.exports = connectDB;
