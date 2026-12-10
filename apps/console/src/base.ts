// SPDX-License-Identifier: Apache-2.0
// The console can be served under a path prefix (for example the public demo at /demo/).
// index.html carries `<base href="/" />`; a hosting stack may rewrite it to `<base href="/demo/" />`.
// Every absolute console URL (router, config, local probes, redirects) is built from this base.

/** Normalises a base URI's pathname to '' (root) or '/prefix' (no trailing slash). */
export function basePathFrom(baseURI: string): string {
  let path: string;
  try {
    path = new URL(baseURI).pathname;
  } catch {
    return '';
  }
  // A base that points at a document (no trailing slash) uses its directory.
  if (!path.endsWith('/')) path = path.slice(0, path.lastIndexOf('/') + 1);
  return path.replace(/\/+$/, '');
}

/** Base path of this console ('' when served at the origin root). */
export const BASE_PATH: string = typeof document === 'undefined' ? '' : basePathFrom(document.baseURI);

/** Absolute in-console URL path for `path` (which must start with '/'). */
export const withBase = (path: string): string => `${BASE_PATH}${path}`;

/** The project's own website: where a demo hosted on its own domain sends people back to. */
export const PROJECT_WEBSITE = 'https://agentcontrolplane.app/';

/**
 * Where the demo's logo leads. The hosting stack names the website (`homeUrl` in config.json); without it,
 * a demo served under a path prefix belongs to the site at the root of the same origin.
 */
export function websiteUrl(homeUrl: string | undefined, basePath: string = BASE_PATH): string {
  if (homeUrl && (/^https:\/\/[^/]/.test(homeUrl) || /^\/(?!\/)/.test(homeUrl))) return homeUrl;
  return basePath ? '/' : PROJECT_WEBSITE;
}
