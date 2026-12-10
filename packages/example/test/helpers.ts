// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';
import { loadDemoContent, type DemoContent } from '../src/index';

export const CONTENT_DIR = join(__dirname, '../../../config/example');
let cachedContent: DemoContent | undefined;
export const content = () => (cachedContent ??= loadDemoContent(CONTENT_DIR));
export const RELEASE = { version: '0.1.0-test', sourceCommit: 'a'.repeat(40) };
export const START = '2026-12-02T10:00:00Z';
