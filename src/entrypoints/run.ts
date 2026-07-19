import { logger } from '../shared/logger.js';
import { bootstrap } from '../composition.js';
import type { Role } from '../shared/config.js';

export async function run(role: Role): Promise<void> {
  logger.info(`starting with role=${role}`);
  const app = await bootstrap(role);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`received ${signal}, shutting down`);
    await app.stop();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.start();
}

export function handleFatal(error: unknown): never {
  logger.error('fatal', error);
  process.exit(1);
}
