import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { config } from './config.js';
import { configureHttpApp, createApp, signInAdapter } from './app.module.js';
import { JobRunner } from './jobs/job-runner.js';
import { PassageIndexer } from './modules/sources/passage-indexer.service.js';

const settings = config();
const { module: AppModule, ports, shutdown } = createApp(settings);
// Body parsers are registered by configureHttpApp, after Better Auth's handler (local-signin).
const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'], bodyParser: false });
configureHttpApp(app, ports);
// local-signin: bootstrap the owner (or log why sign-in is not configured) at start, not on the first request.
await signInAdapter(ports)?.ensureReady();
app.enableShutdownHooks();
await app.listen(settings.port, '0.0.0.0');
// ADR-0017: the API process runs the background jobs. Command-line tools build the app without starting this.
app.get(JobRunner).start();
console.info(JSON.stringify({ event: 'api.started', port: settings.port, version: settings.version, aiEnabled: settings.aiEnabled }));
// ADR-0015 §8: index revisions stored before passages existed, in the background; readiness never waits for it.
void app.get(PassageIndexer).start();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => { await app.close(); await shutdown(); process.exit(0); });
}
