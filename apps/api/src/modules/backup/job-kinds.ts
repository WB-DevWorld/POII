// The kinds of the backup module's jobs (backup-jobs.ts). A file of its own, importing nothing, so that modules/jobs can
// name the restore job (JobsService.get) without importing the backup module, which imports modules/jobs.
export const CREATE_BACKUP = 'backup.create';
export const RESTORE_BACKUP = 'backup.restore';
