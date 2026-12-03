// Identity port (ADR-0004, ADR-0009): resolves every request to an actor and its workspace. No module reads
// sessions or tokens itself. Signing in and out, revoking sessions and changing the password are Better
// Auth's own HTTP endpoints under /v1/auth (local-signin), not members of this port.
import type { MemberRole } from '../authorization/authorization.js';
import type { ActorRow, WorkspaceRow } from '../db/types.js';

export interface IdentityRequest {
  headers: Record<string, string | string[] | undefined>;
  /** HTTP method; adapters use it for CSRF checks on cookie-authenticated mutations. */
  method?: string;
}

export interface ResolvedIdentity {
  /** For a person, `role` is the role of their active membership in `workspace` (ADR-0016), set by the port's outer layer. */
  actor: ActorRow & { role?: MemberRole | null };
  workspace: WorkspaceRow;
  /** How the request was authenticated. */
  via?: 'local-owner' | 'session' | 'token';
}

export interface IdentityPort {
  readonly name: string;
  resolve(request: IdentityRequest): Promise<ResolvedIdentity>;
  /** Drops any cached resolution (after a restore replaced the workspace). */
  invalidate(): void;
  /** True when requests need a credential (sign-in session or token); absent or false for local-owner. */
  readonly requiresSignIn?: boolean;
  /**
   * ADR-0015 §11: whether `password` is the current password of the person who signs in as `actorId`, for an action
   * that needs the password entered again (changing AI caps). Creates, extends and ends no session and writes nothing.
   * Absent when the adapter has no passwords (local-owner): such an action is then refused.
   */
  readonly verifyPassword?: (actorId: string, password: string) => Promise<boolean>;
}
