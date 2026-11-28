import mongoose from 'mongoose';
import { config, log } from './config.js';
import { createApp } from './app.js';
import { seedCities } from './cities.js';
import { models } from './models.js';

mongoose.set('bufferCommands', false);
try {
  await mongoose.connect(config.MONGODB_URI, { maxPoolSize: 12, serverSelectionTimeoutMS: 5000 });
  await Promise.all(models.map(model => model.init()));
  await seedCities();
  const { server, io } = createApp();
  server.listen(config.PORT, () => log.info({ port: config.PORT }, 'Junction API listening'));
  async function stop() {
    await io.close();
    await mongoose.disconnect();
  }
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
} catch {
  log.fatal('API startup failed. Check database connectivity and configuration.');
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
}
