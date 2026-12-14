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

export interface GeneratorOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  digits: boolean;
  symbols: boolean;
}

export type PopupRequest =
  | {action: 'load'}
  | {action: 'pair'; code: string}
  | {action: 'generate'; options: GeneratorOptions}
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
};

type Success = LoadResult | {ok: true} | {password: string} | {code: string; expiresAt: number};
export type AutoFillMode = 'off' | 'sites' | 'global';
export type PopupReply = (Success | Failure) & {autoFillMode?: AutoFillMode};

export function httpsOrigin(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) {
      return null;
    }
    return `https://${url.hostname}:${url.port || '443'}`;
  } catch {
    return null;
  }
}

export const autoFillPrefix = 'autofill-';
export const globalAutoFillId = `${autoFillPrefix}global`;
export const globalAutoFillMatch = 'https://*/*';
export const autoFillIntentKey = 'globalAutoFillPermissionExpiresAt';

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
