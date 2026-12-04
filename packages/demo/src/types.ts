// SPDX-License-Identifier: Apache-2.0
import type { BlobStore, Logger, TableStore } from '@acp/core';

/** Transport-neutral request for the demo entry point (Lambda adapter or local server). */
export interface DemoHttpRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  /** Lower-case header names. `cookie`, `origin`, the CSRF header and the workspace header are used; identity headers are ignored. */
  headers: Record<string, string | undefined>;
  rawBody?: string;
  requestId?: string;
}

export interface DemoHttpResponse {
  status: number;
  headers: Record<string, string>;
  /** Set-Cookie values (kept separate because several may be returned). */
  cookies: string[];
  body: string;
}

export interface DemoAppOptions {
  /** Shared storage. Each visitor's data lives in its own scope inside it. */
  store: TableStore;
  blobs: BlobStore;
  log: Logger;
  release: { version: string; sourceCommit: string | null };
  /** Exact allowed browser origins for mutations (CSRF defence in depth). Empty = every browser mutation is refused (fail closed). */
  allowedOrigins: string[];
  /** Mark cookies Secure (true in AWS; false only for http://localhost development). */
  secureCookies: boolean;
  /** Cookie path for path-prefix hosting, e.g. "/demo" (default "/"). Must match ^/[A-Za-z0-9/_-]*$. */
  cookiePath?: string;
  /** Operator kill switch: when true, no new sessions and no requests beyond reading the session. */
  killSwitch?: () => Promise<boolean> | boolean;
  limits?: Partial<typeof import('@acp/contracts').DEMO_LIMITS>;
  /** The clock (sessions, expiry, rate limits and the visitor's workspace). Defaults to the real time. */
  now?: () => Date;
}
