// SPDX-License-Identifier: Apache-2.0
// The project website's icon set (24px grid, stroked with currentColor), so docs diagrams use the same
// glyphs as the site. `tool`, `database` and `browser` are drawn here in the same style for the docs.
export const ICONS = {
  card: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10.8" r="2"/><path d="M5.6 15.8c.5-1.3 1.6-2 2.9-2s2.4.7 2.9 2"/><path d="M14.5 10h4M14.5 13.5h3"/>',
  key: '<circle cx="8" cy="15.5" r="4"/><path d="M11 12.5 19.5 4M16.5 7l2.5 2.5M14 9.5l2 2"/>',
  shield: '<path d="M12 3l7 2.7v5.5c0 4.3-2.8 7.9-7 9.8-4.2-1.9-7-5.5-7-9.8V5.7L12 3z"/><path d="M9 12l2.2 2.2L15.2 10"/>',
  gauge: '<path d="M4.6 17.5a8 8 0 1 1 14.8 0"/><path d="M12 14.5l3.6-4.7"/><circle cx="12" cy="14.5" r="1.3"/><path d="M4 21h16"/>',
  flask: '<path d="M9.5 3h5M10.5 3v5.5L5.3 17.6A2.2 2.2 0 0 0 7.2 21h9.6a2.2 2.2 0 0 0 1.9-3.4L13.5 8.5V3"/><path d="M7.8 14.5h8.4"/>',
  chart: '<path d="M3.5 20.5h17"/><rect x="5" y="13" width="3.5" height="7.5" rx="1"/><rect x="10.25" y="6.5" width="3.5" height="14" rx="1"/><rect x="15.5" y="10" width="3.5" height="10.5" rx="1"/>',
  bot: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 8V5.2"/><circle cx="12" cy="4" r="1.2"/><path d="M9.5 12.8v1.7M14.5 12.8v1.7M2.8 12.5v3M21.2 12.5v3"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19c.7-3 3-4.7 6-4.7s5.3 1.7 6 4.7"/><path d="M16 5.6a3.2 3.2 0 0 1 0 5.8M18 14.7c1.6.7 2.6 2.2 3 4.3"/>',
  approve: '<circle cx="9.5" cy="8" r="3.5"/><path d="M3.5 19.5c.8-3.2 3.1-5 6-5 1.2 0 2.3.3 3.2.9"/><path d="M15 17.5l2 2 3.5-4"/>',
  trend: '<path d="M3.5 17 9 11.5l4 4L20.5 8"/><path d="M15 8h5.5v5.5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  code: '<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.5 5l-3 14"/>',
  cloud: '<path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6 9.5a4.5 4.5 0 0 0 1 9z"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3"/><rect x="4" y="8" width="16" height="11" rx="2.5"/><path d="M16 13.5h.01"/>',
  list: '<path d="M8.5 7h11M8.5 12h11M8.5 17h7"/><path d="M4.5 7h.01M4.5 12h.01M4.5 17h.01"/>',
  permit: '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v1.6a2 2 0 0 0 0 3.8v1.6a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 15.5v-1.6a2 2 0 0 0 0-3.8V8.5z"/><path d="M9.3 12.2l1.9 1.9 3.6-3.9"/>',
  log: '<path d="M7.5 3.5h6.2L18 7.8V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.5 3.5V8H18"/><path d="M9 12h6M9 15.5h4"/>',
  breaker: '<path d="M12 3.5v8"/><path d="M7.3 6.8a7.3 7.3 0 1 0 9.4 0"/>',
  check: '<path d="M5 12.5 9.5 17 19 7.5"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  play: '<path d="M8 5.2v13.6a.6.6 0 0 0 .9.5l11-6.8a.6.6 0 0 0 0-1L8.9 4.7a.6.6 0 0 0-.9.5z" fill="currentColor" stroke="none"/>',
  tool: '<path d="M14.7 6.3a4.2 4.2 0 0 0-5.4 5.4L4.6 16.4a1.9 1.9 0 0 0 2.7 2.7l4.7-4.7a4.2 4.2 0 0 0 5.4-5.4l-2.7 2.7-2.3-.4-.4-2.3 2.7-2.7z"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6"/><path d="M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>',
  browser: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9h18"/><path d="M6.5 6.8h.01M9 6.8h.01"/>',
} as const;
export type IconName = keyof typeof ICONS;
