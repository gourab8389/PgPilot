import { existsSync } from 'node:fs';
import { createGateway } from './app';
import { loadEnv } from './env';

async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = loadEnv();
  const gateway = await createGateway(env);
  await gateway.app.listen({ port: env.GATEWAY_PORT, host: env.GATEWAY_HOST });

  // Graceful shutdown: stop accepting, close sockets, then exit.
  let closing = false;
  const stop = (signal: string) => {
    if (closing) return;
    closing = true;
    gateway.app.log.info(`${signal} received, shutting down`);
    void gateway
      .close()
      .catch(() => undefined)
      .finally(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
