const mongoose = require('mongoose');

/**
 * 连接数据库（L03）：返回连接供启动流程等待，不再自行 process.exit。
 * 就绪判断以实际 ping 为准，供 /api/ready 使用。
 */
async function connectDB(uri = process.env.MONGO_URI) {
  if (!uri) throw new Error('MONGO_URI 未配置');
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  const conn = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
  });
  console.log(`[MongoDB] 已连接: ${conn.connection.host}/${conn.connection.name}`);
  return conn;
}

async function disconnectDB() {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
}

async function checkDbReady() {
  if (mongoose.connection.readyState !== 1) return false;
  try {
    await mongoose.connection.db.admin().ping();
    return true;
  } catch {
    return false;
  }
}

module.exports = { connectDB, disconnectDB, checkDbReady };
