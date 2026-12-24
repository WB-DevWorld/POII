import { Module, RequestMethod, type INestApplication, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Settings } from './config.js';
import { createDb, type Db } from './db/client.js';
import { HealthController } from './health.controller.js';
import { LocalFsStorage } from './adapters/local-fs.storage.js';
import { LocalMiniLmEmbedding } from './adapters/local-minilm.embedding.js'; // ADR-0028
import { LocalOwnerIdentity } from './adapters/local-owner.identity.js';
import { OffAiExecution } from './adapters/off.ai-execution.js';
import { ContextInterceptor } from './common/context.interceptor.js';
import { ApiExceptionFilter } from './common/exception.filter.js';
import { requestIdMiddleware } from './common/request-id.middleware.js';
import { AI_EXECUTION_PORT, AI_TRANSCRIPTION_PORT, DB, EMBEDDING_PORT, IDENTITY_PORT, SETTINGS, STORAGE_PORT } from './common/tokens.js';
import { BackupController } from './modules/backup/backup.controller.js';
import { BackupService } from './modules/backup/backup.service.js';
import { BackupJobs } from './modules/backup/backup-jobs.js'; // ADR-0015 §8 backups at any size
import { ExportsController } from './modules/exports/exports.controller.js';
import { ExportsService } from './modules/exports/exports.service.js';
import { AgentInstructionsController } from './modules/exports/agent-instructions.controller.js'; // #19
import { AgentInstructionsService } from './modules/exports/agent-instructions.service.js'; // #19
import { KnownByController } from './modules/exports/known-by.controller.js'; // ADR-0015 §3, "Do your AI tools know?"
import { KnownByService } from './modules/exports/known-by.service.js';
import { FrameController } from './modules/frame/frame.controller.js'; // owner's page budget, 21 Dec 2026
import { HomeController } from './modules/home/home.controller.js'; // owner's page budget: Home in one call
import { FilesPageController } from './modules/organise/files-page.controller.js'; // owner's page budget: Files and folders in one call
import { ReaderController } from './modules/sources/reader.controller.js'; // owner's page budget: the Reader's context in one call
import { LabelPageController } from './modules/labels/label-page.controller.js'; // owner's page budget: a label's page in one call
import { ProjectPageController } from './modules/organise/project-page.controller.js'; // owner's page budget: a project's page in one call
import { RecordPageController } from './modules/records/record-page.controller.js'; // owner's page budget: a record's page in one call
import { PicturePageController } from './modules/views/picture-page.controller.js'; // owner's page budget: the current picture in one call
import { IdentityController } from './modules/identity/identity.controller.js';
import { IdentityService } from './modules/identity/identity.service.js';
import { RecordsController } from './modules/records/records.controller.js';
import { RecordsService } from './modules/records/records.service.js';
import { MeaningIndexer } from './modules/search/meaning-indexer.service.js'; // ADR-0028 search by meaning
import { MeaningService } from './modules/search/meaning.service.js';
import { SearchController } from './modules/search/search.controller.js';
import { SearchPageService } from './modules/search/search-page.service.js';
import { SearchService } from './modules/search/search.service.js';
import { SourcesController } from './modules/sources/sources.controller.js';
import { SourcesService } from './modules/sources/sources.service.js';
import { OriginalsService } from './modules/sources/originals.service.js'; // ADR-0023 §8
import { RevisionFromOriginalService } from './modules/sources/revision-from-original.service.js'; // ADR-0023 §8
import { FilesController } from './modules/sources/files.controller.js'; // ADR-0025 files that are not text
import { FilesService } from './modules/sources/files.service.js';
import { ReadAgainService } from './modules/sources/read-again.service.js'; // ADR-0025 §5 read again
import { PassageIndexer } from './modules/sources/passage-indexer.service.js';
import { RecognitionService } from './modules/sources/recognition.service.js';
import { LinksController } from './modules/sources/links.controller.js'; // ADR-0015 §6 level 7
import { LinksService } from './modules/sources/links.service.js';
import { ChangesController, QuestionsController, ViewsController } from './modules/views/views.controller.js';
import { ViewsService } from './modules/views/views.service.js';
import type { AiExecutionPort } from './ports/ai-execution.js';
import type { EmbeddingPort } from './ports/embedding.js';
import type { IdentityPort } from './ports/identity.js';
import type { StoragePort } from './ports/storage.js';
// #13 AI
import { createAiExecution } from './ai/factory.js';
import { AiController } from './modules/ai/ai.controller.js';
import { AiCapsService } from './modules/ai/ai-caps.service.js';
import { AiConsentService } from './modules/ai/ai-consent.service.js';
import { AiService } from './modules/ai/ai.service.js';
import { OrganiseRunService } from './modules/ai/organise-run.service.js';
import { AiResultExpiry } from './modules/ai/ai-result-expiry.service.js';
// end #13 AI
// #14 auth and tokens
import { AUTH_BASE_PATH, BetterAuthIdentity } from './adapters/better-auth.identity.js';
import { OwnerTokenIdentity } from './adapters/owner-token.identity.js';
import { TokensController } from './modules/tokens/tokens.controller.js';
import { TokensService } from './modules/tokens/tokens.service.js';

/** The configured identity adapter, with owner tokens (Authorization: Bearer) resolved in front of it. */
export function identityFor(settings: Settings, db: Db): IdentityPort {
  const inner = settings.identityAdapter === 'local-signin' ? new BetterAuthIdentity(db, settings) : new LocalOwnerIdentity(db, settings);
  return new OwnerTokenIdentity(db, inner, settings.teamAdmin);
}

/** Better Auth behind the identity port, when local-signin is configured. */
export function signInAdapter(ports: Ports): BetterAuthIdentity | undefined {
  const identity = ports.identity;
  const inner = identity instanceof OwnerTokenIdentity ? identity.inner : identity;
  return inner instanceof BetterAuthIdentity ? inner : undefined;
}
const AUTH_CONTROLLERS = [TokensController];
const AUTH_PROVIDERS = [TokensService];
// end #14 auth and tokens
import { ImportsController } from './modules/imports/imports.controller.js'; // #20
import { ImportsService } from './modules/imports/imports.service.js'; // #20
// ADR-0017 jobs and resumable uploads
import { JobRunner } from './jobs/job-runner.js';
import { JobsController } from './modules/jobs/jobs.controller.js';
import { JobsService } from './modules/jobs/jobs.service.js';
import { UploadsController } from './modules/uploads/uploads.controller.js';
import { UploadsService } from './modules/uploads/uploads.service.js';
// ADR-0015 §4 import library
import { ImportLibraryController } from './modules/import-library/import-library.controller.js';
import { ImportLibraryService } from './modules/import-library/import-library.service.js';
import { RawExportBackfillController } from './modules/import-library/raw-export-backfill.controller.js'; // ADR-0023 §8
import { RawExportBackfillService } from './modules/import-library/raw-export-backfill.service.js';
// ADR-0015 §5 files and folders
import { FilingController, FoldersController, ProjectsController } from './modules/organise/organise.controller.js';
import { OrganiseService } from './modules/organise/organise.service.js';
// ADR-0015 §6 labels, assignments, rules
import { AssignmentsController, LabelsController, RulesController, SuggestionsController } from './modules/labels/labels.controller.js';
import { LabelsService } from './modules/labels/labels.service.js';
import { RulesService } from './modules/labels/rules.service.js';
import { SuggestionsService } from './modules/labels/suggestions.service.js';
// ADR-0015 §8 monitoring
import { ApiMetrics, RouteTemplateInterceptor } from './metrics/metrics.js';
import { MetricsController } from './metrics/metrics.controller.js';
import { PageTimingController } from './metrics/page-timing.controller.js'; // ADR-0015 Targets: real-user page timing
import { WebErrorsController } from './metrics/web-errors.controller.js'; // ADR-0015 Targets: error counts from the web app
import { ErrorReporter } from './error-tracking/reporter.js'; // ADR-0015 §8 error tracking
import { InvitationsController, PeopleController } from './modules/people/people.controller.js'; // ADR-0016 slice 1
import { PeopleService } from './modules/people/people.service.js';
import { AiAllowanceService } from './modules/people/ai-allowance.service.js'; // ADR-0022
import { SharedController, ShareLinksController } from './modules/sharing/share-links.controller.js'; // ADR-0016 slice 2
import { ShareLinksService } from './modules/sharing/share-links.service.js';
// ADR-0015 §13 connector: only while POII_CONNECTOR_ENABLED=true; otherwise none of its routes exists (404).
import { ConnectorController, ConnectorMcpController, ConnectorWellKnownController } from './modules/connector/connector.controller.js';
import { ConnectorService } from './modules/connector/connector.service.js';
// ADR-0026 saving chats from connected tools: only while POII_CAPTURE_ENABLED=true; otherwise none of its routes exists (404).
import { CAPTURE_MESSAGES_PATH, captureBodyLimit } from './modules/connector/capture-body.js';
import { CaptureController } from './modules/connector/capture.controller.js';
import { CaptureService } from './modules/connector/capture.service.js';
import { CaptureSettler } from './modules/connector/capture-settler.js';
// ADR-0027 work apps: only while POII_WORK_APPS_ENABLED=true and its key is right; otherwise none of its routes exists (404).
import { createConnectorApps, type ConnectorApps } from './adapters/connector-apps.js';
import { ConnectorAppsController } from './modules/connector-apps/connector-apps.controller.js';
import { CONNECTOR_APPS, ConnectorAppsService } from './modules/connector-apps/connector-apps.service.js';
import { ChatsController } from './modules/chats/chats.controller.js'; // ADR-0020 Ask POII
import { ChatsService } from './modules/chats/chats.service.js';
// ADR-0016 §4 audit log: only while POII_AUDIT_LOG_ENABLED=true; otherwise its routes do not exist (404).
import { AuditController } from './modules/identity/audit-log.controller.js';
import { AuditService } from './modules/identity/audit-log.service.js';
// ADR-0016 Amendment 1, part B: only while POII_TEAM_ADMIN_ENABLED=true; otherwise its routes do not exist (404).
import { MemberRolesController, TeamController } from './modules/people/team-admin.controller.js';
import { TeamAdminService } from './modules/people/team-admin.service.js';

// Checking records again (owner request 2026-12-23): only while POII_REVIEWS_ENABLED=true; otherwise its routes do not exist (404).
import { ReviewsController } from './modules/reviews/reviews.controller.js';
import { ReviewsService } from './modules/reviews/reviews.service.js';
// Group proposals and votes (owner request 2026-12-23): only while POII_VOTES_ENABLED=true.
import { VotesController } from './modules/votes/votes.controller.js';
import { VotesService } from './modules/votes/votes.service.js';
// How records relate (owner request 2026-12-23): only while POII_RELATED_RECORDS_ENABLED=true; otherwise its route does not exist (404).
import { RelatedController } from './modules/related/related.controller.js';
import { RelatedService } from './modules/related/related.service.js';
// ADR-0029 meetings: only while POII_MEETINGS_ENABLED=true; otherwise none of its routes exists (404).
import { createTranscription } from './ai/transcription.js';
import { MeetingsController } from './modules/meetings/meetings.controller.js';
import { MeetingsService } from './modules/meetings/meetings.service.js';
import { PastChatsController } from './modules/past-chats/past-chats.controller.js'; // ADR-0029, only while POII_PAST_CHATS_ENABLED=true
import { PastChatsService } from './modules/past-chats/past-chats.service.js';
import type { TranscriptionPort } from './ports/ai-transcription.js';

export { DB, SETTINGS };

/** Largest accepted JSON body: a 20 MB source plus envelope, or a restore document with base64 originals. */
export const JSON_BODY_LIMIT = '100mb';
/** ADR-0017: the largest upload part (POII_UPLOAD_CHUNK_BYTES allows up to 32 MiB). */
export const UPLOAD_PART_BODY_LIMIT = '33mb';

export interface Ports {
  identity: IdentityPort;
  storage: StoragePort;
  ai: AiExecutionPort;
  /** ADR-0028 search by meaning: null while it is off. */
  embedding: EmbeddingPort | null;
  /** ADR-0029: absent or null while no transcription provider is set. */
  transcription?: TranscriptionPort | null;
  /** ADR-0027: the work-app adapters; the real ones when left out. */
  connectorApps?: ConnectorApps;
}

export function createPorts(settings: Settings, db: Db): Ports {
  return {
    identity: identityFor(settings, db), // #14 auth and tokens
    storage: new LocalFsStorage(settings.storageLocalDir),
    ai: settings.aiEnabled ? createAiExecution(settings, db) : new OffAiExecution(), // #13 AI
    embedding: settings.meaningSearch ? new LocalMiniLmEmbedding(settings.storageLocalDir) : null, // ADR-0028
    transcription: createTranscription(settings), // ADR-0029
  };
}

export function createApp(settings: Settings, db: Db = createDb(settings.databaseUrl), ports: Ports = createPorts(settings, db)) {
  const connector = settings.connector !== null; // ADR-0015 §13
  const capture = settings.capture !== null; // ADR-0026
  const reviews = settings.reviewsEnabled;
  const votes = settings.votesEnabled;
  const related = settings.relatedRecordsEnabled;
  const connectorApps = settings.connectorApps !== null; // ADR-0027
  @Module({
    controllers: [
      HealthController, IdentityController, SourcesController, RecordsController, ViewsController, QuestionsController, ChangesController, SearchController,
      ExportsController, BackupController,
      AiController, // #13 AI
      AgentInstructionsController, // #19
      KnownByController, // ADR-0015 §3
      ...AUTH_CONTROLLERS, // #14 auth and tokens
      ImportsController, // #20
      JobsController, UploadsController, // ADR-0017
      ImportLibraryController, // ADR-0015 §4
      RawExportBackfillController, // ADR-0023 §8
      ProjectsController, FoldersController, FilingController, // ADR-0015 §5
      LabelsController, AssignmentsController, RulesController, // ADR-0015 §6
      SuggestionsController, // ADR-0021 organising suggestions
      LinksController, // ADR-0015 §6 level 7
      FilesController, // ADR-0025 files that are not text
      MetricsController, // ADR-0015 §8 monitoring
      PageTimingController, // ADR-0015 Targets: page speed from people's browsers, into /metrics only
      WebErrorsController, // ADR-0015 Targets: the web app's own errors and its browsers', into /metrics only
      PeopleController, InvitationsController, // ADR-0016 slice 1
      ShareLinksController, SharedController, // ADR-0016 slice 2
      ChatsController, // ADR-0020 Ask POII
      FrameController, HomeController, FilesPageController, ReaderController, LabelPageController, ProjectPageController, RecordPageController, PicturePageController, // the frame, Home, Files and folders, the Reader, a label's, a project's and a record's page and the picture in one call each
      ...(connector ? [ConnectorController, ConnectorMcpController, ConnectorWellKnownController] : []), // ADR-0015 §13
      ...(capture ? [CaptureController] : []), // ADR-0026
      ...(reviews ? [ReviewsController] : []), // checking records again
      ...(votes ? [VotesController] : []), // group proposals and votes
      ...(related ? [RelatedController] : []), // how records relate
      ...(settings.auditLog ? [AuditController] : []), // ADR-0016 §4
      ...(settings.teamAdmin ? [TeamController, MemberRolesController] : []), // ADR-0016 Amendment 1, part B
      ...(settings.meetingsEnabled ? [MeetingsController] : []), // ADR-0029
      ...(settings.pastChatsEnabled ? [PastChatsController] : []),
      ...(connectorApps ? [ConnectorAppsController] : []), // ADR-0027
    ],
    providers: [
      { provide: SETTINGS, useValue: settings },
      { provide: DB, useValue: db },
      { provide: IDENTITY_PORT, useValue: ports.identity },
      { provide: STORAGE_PORT, useValue: ports.storage },
      { provide: AI_EXECUTION_PORT, useValue: ports.ai },
      { provide: EMBEDDING_PORT, useValue: ports.embedding },
      { provide: APP_FILTER, useClass: ApiExceptionFilter },
      // ADR-0015 §8: first, so the route template is known even when the context interceptor refuses the request.
      { provide: APP_INTERCEPTOR, useClass: RouteTemplateInterceptor },
      { provide: APP_INTERCEPTOR, useClass: ContextInterceptor },
      IdentityService, SourcesService, OriginalsService, RecordsService, ViewsService, SearchService, SearchPageService, MeaningService, MeaningIndexer, ExportsService, BackupService,
      RecognitionService, PassageIndexer, // ADR-0015 §6 and §8
      LinksService, // ADR-0015 §6 level 7
      FilesService, // ADR-0025 files that are not text
      ReadAgainService, // ADR-0025 §5 read again
      AiService, AiCapsService, AiConsentService, // #13 AI; ADR-0015 §11 caps; ADR-0019 consents
      OrganiseRunService, // ADR-0021 §9 organising runs
      AiResultExpiry, // ADR-0018 §6 stored results expire
      AgentInstructionsService, // #19
      KnownByService,
      ...AUTH_PROVIDERS, // #14 auth and tokens
      ImportsService, // #20
      JobRunner, JobsService, UploadsService, // ADR-0017
      ImportLibraryService, // ADR-0015 §4
      RawExportBackfillService, // ADR-0023 §8
      RevisionFromOriginalService, // ADR-0023 §8: a new readable copy when a person asks
      OrganiseService, // ADR-0015 §5
      LabelsService, RulesService, // ADR-0015 §6
      SuggestionsService, // ADR-0021 organising suggestions
      BackupJobs, // ADR-0015 §8 backups at any size
      ApiMetrics, // ADR-0015 §8 monitoring
      PeopleService, // ADR-0016 slice 1
      AiAllowanceService, // ADR-0022 the approver's own AI allowance
      ShareLinksService, // ADR-0016 slice 2
      ChatsService, // ADR-0020 Ask POII
      ...(connector ? [ConnectorService] : []), // ADR-0015 §13
      ...(capture ? [CaptureService, CaptureSettler] : []), // ADR-0026
      ...(reviews ? [ReviewsService] : []), // checking records again
      ...(votes ? [VotesService] : []), // group proposals and votes
      ...(related ? [RelatedService] : []), // how records relate
      ...(settings.auditLog ? [AuditService] : []), // ADR-0016 §4
      ...(settings.teamAdmin ? [TeamAdminService] : []), // ADR-0016 Amendment 1, part B
      { provide: AI_TRANSCRIPTION_PORT, useValue: ports.transcription ?? null }, ...(settings.meetingsEnabled ? [MeetingsService] : []), // ADR-0029
      ...(settings.pastChatsEnabled ? [PastChatsService] : []),
      ...(connectorApps ? [ConnectorAppsService, { provide: CONNECTOR_APPS, useValue: ports.connectorApps ?? createConnectorApps() }] : []), // ADR-0027
      // ADR-0015 §8 error tracking: off (sends nothing) while POII_ERROR_TRACKING_DSN is unset.
      { provide: ErrorReporter, useFactory: (s: Settings) => new ErrorReporter(s.errorTracking, s.version), inject: [SETTINGS] },
    ],
  })
  class AppModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(requestIdMiddleware).forRoutes({ path: '/{*path}', method: RequestMethod.ALL });
    }
  }
  return { module: AppModule, db, ports, shutdown: () => db.close() };
}

/**
 * HTTP-level setup that must run before the app initializes (call before listen/init), on an app created with
 * `{ bodyParser: false }`. Order matters: Better Auth's handler (local-signin) is mounted at /v1/auth first so it
 * reads the raw request body itself; Nest's JSON and urlencoded parsers come after it.
 */
export function configureHttpApp(app: INestApplication, ports: Ports): void {
  const http = app as NestExpressApplication;
  // ADR-0015 §8: counts and times every request for GET /metrics, so it goes first; only while POII_METRICS_TOKEN is set.
  const metrics = app.get(ApiMetrics);
  if (metrics.enabled) http.use(metrics.middleware());
  // #14 auth and tokens
  const signin = signInAdapter(ports);
  if (signin) http.use(AUTH_BASE_PATH, ...signin.httpHandlers());
  // ADR-0026 §9: the capture route reads at most 2 MB, refused before parsing (413 capture_request_too_large).
  http.use(CAPTURE_MESSAGES_PATH, captureBodyLimit());
  http.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  // ADR-0017: upload parts arrive as raw bytes (at most POII_UPLOAD_CHUNK_BYTES, 32 MiB at the very most).
  http.useBodyParser('raw', { type: 'application/octet-stream', limit: UPLOAD_PART_BODY_LIMIT });
  http.useBodyParser('urlencoded', { extended: true });
}
