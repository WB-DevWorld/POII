import { Injectable, UseInterceptors, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { longDatabaseWork } from '../db/long-work.js';

@Injectable()
class LongDatabaseWorkInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return new Observable(subscriber => longDatabaseWork(() => next.handle().subscribe(subscriber)));
  }
}

/**
 * A route whose own work may rightly take longer than the request limits of the database (POII_DB_*): it reads or
 * changes a whole workspace, or as much as one request can bring. It runs after the caller is known and only around the
 * handler, so looking up who asks keeps the limits.
 */
export const LongDatabaseWork = () => UseInterceptors(LongDatabaseWorkInterceptor);
