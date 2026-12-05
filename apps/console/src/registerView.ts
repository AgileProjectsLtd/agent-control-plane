// SPDX-License-Identifier: Apache-2.0
// How the register is shown: a grid of use-case cards, or a list. Cards unless this browser chose the list; the
// choice is remembered in this browser only.
export type RegisterView = 'cards' | 'list';

export const REGISTER_VIEW_KEY = 'acp.register.view';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const browserStorage = (): Storage | undefined => {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

/** The remembered choice. Anything missing, unreadable or unknown means cards. */
export function readRegisterView(storage: Storage | undefined = browserStorage()): RegisterView {
  try {
    return storage?.getItem(REGISTER_VIEW_KEY) === 'list' ? 'list' : 'cards';
  } catch {
    return 'cards';
  }
}

export function writeRegisterView(view: RegisterView, storage: Storage | undefined = browserStorage()): void {
  try {
    storage?.setItem(REGISTER_VIEW_KEY, view);
  } catch {
    // The choice lasts for this page only.
  }
}
