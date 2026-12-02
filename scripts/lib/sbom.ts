// SPDX-License-Identifier: Apache-2.0
// Minimal CycloneDX 1.5 SBOM generator from pnpm's production licence inventory.
// Dependency-free so the candidate build does not download an SBOM tool at build time.
import { createHash } from 'node:crypto';

export interface SbomComponent {
  name: string;
  version: string;
  license: string;
}

/** Parses `pnpm licenses list --prod --json` output into components. */
export function componentsFromPnpmLicences(json: string): SbomComponent[] {
  const parsed = JSON.parse(json) as Record<string, Array<{ name: string; versions: string[] }>>;
  const out: SbomComponent[] = [];
  for (const [license, pkgs] of Object.entries(parsed)) {
    for (const p of pkgs) for (const v of p.versions) out.push({ name: p.name, version: v, license });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export const purl = (name: string, version: string) =>
  `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`;

/** Deterministic RFC 4122-shaped UUID derived from a seed (for the BOM serial number). */
function seededUuid(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

const SPDX_ID = /^[A-Za-z0-9.+-]+$/;

export function buildCycloneDx(input: { version: string; commit: string; timestamp: string; components: SbomComponent[] }): Record<string, unknown> {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${seededUuid(`${input.commit}:${input.version}`)}`,
    version: 1,
    metadata: {
      timestamp: input.timestamp,
      component: {
        type: 'application',
        'bom-ref': 'agent-control-plane',
        name: 'agent-control-plane',
        version: input.version,
        licenses: [{ license: { id: 'Apache-2.0' } }],
        properties: [{ name: 'acp:sourceCommit', value: input.commit }],
      },
      tools: { components: [{ type: 'application', name: 'acp-release-sbom', version: '1' }] },
    },
    components: input.components.map((c) => ({
      type: 'library',
      'bom-ref': purl(c.name, c.version),
      name: c.name,
      version: c.version,
      purl: purl(c.name, c.version),
      licenses: SPDX_ID.test(c.license) ? [{ license: { id: c.license } }] : [{ expression: c.license }],
    })),
  };
}
