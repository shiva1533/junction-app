import mongoose from 'mongoose';
import { config, log } from './config.js';
import { createApp } from './app.js';
import { seedCities } from './cities.js';
import { models } from './models.js';
import { pruneProfileImages } from './profile-images.js';

mongoose.set('bufferCommands', false);
try {
  await mongoose.connect(config.MONGODB_URI, { maxPoolSize: 12, serverSelectionTimeoutMS: 5000 });
  await Promise.all(models.map(model => model.init()));
  await seedCities();
  const { server, io, retention } = createApp();
  await retention.sweep();
  const cleanup = setInterval(() => { void retention.sweep().catch(() => log.warn('Chat retention sweep failed')); }, 30_000);
  cleanup.unref();
  const cleanMedia = () => { void pruneProfileImages().catch(() => log.warn('Profile image cleanup failed')); };
  cleanMedia();
  const mediaCleanup = setInterval(cleanMedia, 3_600_000);
  mediaCleanup.unref();
  server.listen(config.PORT, () => log.info({ port: config.PORT }, 'Junction API listening'));
  async function stop() {
    clearInterval(cleanup);
    clearInterval(mediaCleanup);
    await io.close();
    await retention.flush();
    await mongoose.disconnect();
  }
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
} catch {
  log.fatal('API startup failed. Check database connectivity and configuration.');
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
}
