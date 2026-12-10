// SPDX-License-Identifier: Apache-2.0
// How Cognito's sign-in pages look: the product's colours, no logo and no image. The shape of this document is
// Cognito's own (the sample in the CreateManagedLoginBranding API reference); only colours and corner sizes differ
// from that sample. The words on the pages and their font are Cognito's and cannot be changed.
//
// The pages are shown in the light colours whatever the browser prefers. The dark colours below are filled in so
// that the document is complete, and are what would show if `colorSchemeMode` were changed.

/** Colours are eight hexadecimal digits: red, green, blue and opacity. */
const c = (hex: string) => `${hex.replace('#', '').toLowerCase()}ff`;

const LIGHT = { page: '#f5f7fd', surface: '#ffffff', soft: '#edf1fc', line: '#d9e0f2', lineStrong: '#b9c4e4', text: '#0b1538', muted: '#47547a', accent: '#2459f5', accentDeep: '#1a44c4', onAccent: '#ffffff', accentSoft: '#e8eeff', ok: '#17663a', okSoft: '#e2f5e9', warn: '#8a5a00', warnSoft: '#fff4d6', danger: '#a3262a', dangerSoft: '#fde7e7' };
const DARK = { page: '#050a1f', surface: '#0b1330', soft: '#111c44', line: '#202d5c', lineStrong: '#33437c', text: '#e8edff', muted: '#a3afd6', accent: '#7da7ff', accentDeep: '#a9c4ff', onAccent: '#050a1f', accentSoft: '#14224f', ok: '#7fe0a8', okSoft: '#10301f', warn: '#ffd27a', warnSoft: '#3a2c0c', danger: '#ff9a9d', dangerSoft: '#3d171a' };
type Palette = typeof LIGHT;

const both = <T>(of: (p: Palette) => T): { darkMode: T; lightMode: T } => ({ darkMode: of(DARK), lightMode: of(LIGHT) });

const outlineButton = (p: Palette) => ({
  active: { backgroundColor: c(p.accentSoft), borderColor: c(p.accentDeep), textColor: c(p.accentDeep) },
  defaults: { backgroundColor: c(p.surface), borderColor: c(p.accent), textColor: c(p.accent) },
  hover: { backgroundColor: c(p.soft), borderColor: c(p.accentDeep), textColor: c(p.accentDeep) },
});

/** The `Settings` of the branding style given to the console's app client. */
export const SIGN_IN_STYLE = {
  categories: {
    auth: {
      authMethodOrder: [[{ display: 'BUTTON', type: 'FEDERATED' }, { display: 'INPUT', type: 'USERNAME_PASSWORD' }]],
      federation: { interfaceStyle: 'BUTTON_LIST', order: [] },
    },
    form: {
      displayGraphics: false,
      instructions: { enabled: false },
      languageSelector: { enabled: false },
      location: { horizontal: 'CENTER', vertical: 'CENTER' },
      sessionTimerDisplay: 'NONE',
    },
    global: { colorSchemeMode: 'LIGHT', pageFooter: { enabled: false }, pageHeader: { enabled: false }, spacingDensity: 'REGULAR' },
    signUp: { acceptanceElements: [{ enforcement: 'NONE', textKey: 'en' }] },
  },
  componentClasses: {
    buttons: { borderRadius: 8 },
    divider: both((p) => ({ borderColor: c(p.line) })),
    dropDown: {
      borderRadius: 8,
      ...both((p) => ({
        defaults: { itemBackgroundColor: c(p.surface) },
        hover: { itemBackgroundColor: c(p.soft), itemBorderColor: c(p.lineStrong), itemTextColor: c(p.text) },
        match: { itemBackgroundColor: c(p.accentSoft), itemTextColor: c(p.accent) },
      })),
    },
    focusState: both((p) => ({ borderColor: c(p.accent) })),
    idpButtons: { icons: { enabled: true } },
    input: { borderRadius: 8, ...both((p) => ({ defaults: { backgroundColor: c(p.surface), borderColor: c(p.lineStrong) }, placeholderColor: c(p.muted) })) },
    inputDescription: both((p) => ({ textColor: c(p.muted) })),
    inputLabel: both((p) => ({ textColor: c(p.text) })),
    link: both((p) => ({ defaults: { textColor: c(p.accent) }, hover: { textColor: c(p.accentDeep) } })),
    optionControls: both((p) => ({ defaults: { backgroundColor: c(p.surface), borderColor: c(p.lineStrong) }, selected: { backgroundColor: c(p.accent), foregroundColor: c(p.onAccent) } })),
    statusIndicator: both((p) => ({
      error: { backgroundColor: c(p.dangerSoft), borderColor: c(p.danger), indicatorColor: c(p.danger) },
      pending: { indicatorColor: c(p.muted) },
      success: { backgroundColor: c(p.okSoft), borderColor: c(p.ok), indicatorColor: c(p.ok) },
      warning: { backgroundColor: c(p.warnSoft), borderColor: c(p.warn), indicatorColor: c(p.warn) },
    })),
  },
  components: {
    alert: { borderRadius: 10, ...both((p) => ({ error: { backgroundColor: c(p.dangerSoft), borderColor: c(p.danger) } })) },
    favicon: { enabledTypes: ['ICO', 'SVG'] },
    form: {
      backgroundImage: { enabled: false },
      borderRadius: 12,
      ...both((p) => ({ backgroundColor: c(p.surface), borderColor: c(p.line) })),
      logo: { enabled: false, formInclusion: 'IN', location: 'CENTER', position: 'TOP' },
    },
    idpButton: { custom: {}, standard: both(outlineButton) },
    pageBackground: { ...both((p) => ({ color: c(p.page) })), image: { enabled: false } },
    pageFooter: { backgroundImage: { enabled: false }, ...both((p) => ({ background: { color: c(p.page) }, borderColor: c(p.line) })), logo: { enabled: false, location: 'START' } },
    pageHeader: { backgroundImage: { enabled: false }, ...both((p) => ({ background: { color: c(p.page) }, borderColor: c(p.line) })), logo: { enabled: false, location: 'START' } },
    pageText: both((p) => ({ bodyColor: c(p.muted), descriptionColor: c(p.muted), headingColor: c(p.text) })),
    phoneNumberSelector: { displayType: 'TEXT' },
    primaryButton: both((p) => ({
      active: { backgroundColor: c(p.accentDeep), textColor: c(p.onAccent) },
      defaults: { backgroundColor: c(p.accent), textColor: c(p.onAccent) },
      disabled: { backgroundColor: c(p.soft), borderColor: c(p.soft) },
      hover: { backgroundColor: c(p.accentDeep), textColor: c(p.onAccent) },
    })),
    secondaryButton: both(outlineButton),
  },
} as const;
