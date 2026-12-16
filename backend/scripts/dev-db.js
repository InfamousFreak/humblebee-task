// Local MongoDB for development, using the mongod binary the tests already download.
// Data persists in backend/.mongo-data/dev. Use a real MongoDB instead by setting MONGODB_URI.
const fs = require('fs');
const path = require('path');
process.env.MONGOMS_DOWNLOAD_DIR = process.env.MONGOMS_DOWNLOAD_DIR || path.join(__dirname, '..', '.mongo-cache');
const {MongoMemoryServer} = require('mongodb-memory-server');

(async () => {
  const dbPath = path.join(__dirname, '..', '.mongo-data', 'dev');
  fs.mkdirSync(dbPath, {recursive: true});
  const db = await MongoMemoryServer.create({instance: {port: 27017, dbPath, storageEngine: 'wiredTiger'}});
  console.log('MongoDB on', db.getUri());
  process.on('SIGINT', async () => { await db.stop({doCleanup: false}); process.exit(0); });
})().catch(e => { console.error(e.message); process.exit(1); });
