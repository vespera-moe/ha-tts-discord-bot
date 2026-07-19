import { resolveRole } from './shared/config.js';
import { logger } from './shared/logger.js';
import { bootstrap } from './composition.js';

async function main() {
  const role = resolveRole();
  logger.info(`starting with role=${role}`);

  const app = await bootstrap(role);

  const shutdown = async (sig: string) => {
    logger.info(`received ${sig}, shutting down`);
    await app.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.start();
}

main().catch((err) => {
  logger.error('fatal', err);
  process.exit(1);
});