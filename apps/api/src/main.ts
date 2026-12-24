import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { config } from './config.js';
import { configureHttpApp, createApp, signInAdapter } from './app.module.js';
import { ErrorReporter, reportProcessErrors } from './error-tracking/reporter.js';
import { JobRunner } from './jobs/job-runner.js';
import { AiResultExpiry } from './modules/ai/ai-result-expiry.service.js';
import { CaptureSettler } from './modules/connector/capture-settler.js';
import { MeaningIndexer } from './modules/search/meaning-indexer.service.js';
import { ConnectorAppsService } from './modules/connector-apps/connector-apps.service.js';
import { PassageIndexer } from './modules/sources/passage-indexer.service.js';

// A wrong AccessLobby setting turns AccessLobby off instead of keeping POII from starting (config.ts, ConfigOptions).
const settings = config(process.env, { accessLobby: 'off-when-refused' });
const { module: AppModule, ports, shutdown } = createApp(settings);
// Body parsers are registered by configureHttpApp, after Better Auth's handler (local-signin).
const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'], bodyParser: false });
// ADR-0015 §8 error tracking: while POII_ERROR_TRACKING_DSN is set, an uncaught exception or unhandled rejection is
// reported (best effort, at most 2 s), then printed and the process exits with code 1, as Node does without a listener.
reportProcessErrors(app.get(ErrorReporter));
configureHttpApp(app, ports);
// local-signin: bootstrap the owner (or log why sign-in is not configured) at start, not on the first request.
await signInAdapter(ports)?.ensureReady();
app.enableShutdownHooks();
await app.listen(settings.port, '0.0.0.0');
// ADR-0017: the API process runs the background jobs. Command-line tools build the app without starting this.
app.get(JobRunner).start();
console.info(JSON.stringify({
  event: 'api.started', port: settings.port, version: settings.version, aiEnabled: settings.aiEnabled, errorTracking: settings.errorTracking !== null,
}));
// ADR-0015 §8: index revisions stored before passages existed, in the background; readiness never waits for it.
void app.get(PassageIndexer).start();
// ADR-0028: read sources and records for search by meaning, in the background; nothing unless POII_MEANING_SEARCH_ENABLED=true.
app.get(MeaningIndexer).start();
// ADR-0018 §6: stored AI results are removed 90 days after they were made; swept now, then once a day.
app.get(AiResultExpiry).start();
// ADR-0026 §2: saved chats' waiting messages go into their readable copy when due; swept now, then once a minute.
if (settings.capture) app.get(CaptureSettler).start();
// ADR-0027: background reading of work apps, for the connections that have it on; only while work apps are on.
if (settings.connectorApps) app.get(ConnectorAppsService).start();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => { await app.close(); await shutdown(); process.exit(0); });
}
