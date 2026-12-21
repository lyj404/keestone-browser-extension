export const hostName = 'com.keestone.browser';
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export interface SiteTarget {
  tabId: number;
  documentId: string;
  href: string;
  origin: string;
}

export interface Account {
  id: string;
  title: string;
  username: string;
  hasTotp: boolean;
}

export interface AccountOffer {
  id: string;
  accounts: Pick<Account, 'id' | 'title' | 'username'>[];
  truncated: boolean;
  expiresAt: number;
}

export interface LoginFields {
  password: HTMLInputElement;
  username?: HTMLInputElement;
}

export interface InlineAccountPicker {
  offer(href: string, fields: LoginFields, offer: AccountOffer): void;
  matches(href: string, fields: LoginFields, offerId: string): boolean;
}

export interface GeneratorOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  digits: boolean;
  symbols: boolean;
}

export interface SaveGroup {
  id: string;
  label: string;
}

export interface LoginDraft {
  id: string;
  username: string;
  groups?: SaveGroup[];
  error?: string;
}

export interface LoginSaveFields {
  session: string;
  groupId: string;
  title: string;
  username: string;
}

export interface PageSavePrompt {
  id: string;
  expiresAt: number;
  title: string;
  username: string;
}

export interface PageSaveGroups {
  session: string;
  groups: SaveGroup[];
}

export interface SaveSite {
  origin: string;
  blocked: boolean;
  needsHttpPermission: boolean;
}

export type PopupRequest =
  | {action: 'load'}
  | {action: 'launchDesktop'}
  | {action: 'pair'; code: string}
  | {action: 'generate'; options: GeneratorOptions}
  | {action: 'generateForSite'; options: GeneratorOptions; target: SiteTarget; session: string}
  | {action: 'setSavePrompts'; enabled: boolean}
  | {action: 'setSiteSaveBlocked'; origin: string; blocked: boolean}
  | ({action: 'saveLogin'; target: SiteTarget; draftId: string} & LoginSaveFields)
  | {action: 'discardLogin'; target: SiteTarget; draftId: string}
  | {action: 'setAutoFill'; enabled: boolean}
  | {action: 'fill' | 'totp'; target: SiteTarget; session: string; id: string};

export type Failure = {error: string};
export type LoadResult = {
  status: 'ready' | 'locked';
  target?: SiteTarget;
  siteError?: string;
  session?: string;
  accounts?: Account[];
  truncated?: boolean;
  draft?: LoginDraft;
  inlineSavePending?: boolean;
};

type Success = LoadResult | {ok: true} | {password: string} | {code: string; expiresAt: number};
export type AutoFillMode = 'off' | 'sites' | 'global';
export type PopupReply = (Success | Failure) & {autoFillMode?: AutoFillMode; savePrompts?: boolean; saveSite?: SaveSite};

export function webOrigin(href: string): string | null {
  try {
    const url = new URL(href);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) {
      return null;
    }
    return `${url.protocol}//${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return null;
  }
}

export function httpsOrigin(href: string): string | null {
  const origin = webOrigin(href);
  return origin?.startsWith('https://') ? origin : null;
}

export const autoFillPrefix = 'autofill-';
export const globalAutoFillId = `${autoFillPrefix}global`;
export const globalAutoFillMatch = 'https://*/*';
export const autoFillIntentKey = 'globalAutoFillPermissionExpiresAt';
export const savePromptsIntentKey = 'savePromptsPermissionExpiresAt';
export const savePromptsId = 'save-prompts';
export const httpSavePromptsId = 'save-prompts-http';
export const httpSavePromptsMatch = 'http://*/*';

// Recognize site grants created by earlier versions until global setup.
export function legacyAutoFillSite(href: string) {
  const origin = httpsOrigin(href);
  if (!origin) return null;
  const {hostname} = new URL(href);
  if (hostname.includes('*')) return null;
  const match = `https://${hostname}/*`;
  // Chrome's host grants cover all ports. The script ID ties consent to the
  // exact origin checked by KeeStone, including its effective port.
  const id = autoFillPrefix + btoa(origin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return {id, match};
}
