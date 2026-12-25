export interface Environment {
  healthId: string;
  providerId: string;
}
export const PRODUCTION: Environment = { healthId: 'https://moph.id.th', providerId: 'https://provider.id.th' };
/** The test system of the ministry. It has its own client IDs. */
export const UAT: Environment = { healthId: 'https://uat-moph.id.th', providerId: 'https://uat-provider.id.th' };
/** npm run mock */
export const MOCK: Environment = { healthId: 'http://localhost:9600', providerId: 'http://localhost:9600' };

export interface Options {
  /** From Health ID, which handles the login. */
  healthId: { clientId: string; clientSecret: string };
  /** From Provider ID, which knows who works where. These are not the same as the ones above. */
  providerId: { clientId: string; secretKey: string };
  /** Must match the URI registered with Health ID character for character. */
  redirectUri: string;
  environment?: Environment;
  /** Extra data to ask for. You may need permission for it. */
  include?: { permissions?: boolean; positionType?: boolean; mophTokens?: boolean };
  timeoutMs?: number;
}

export interface Organization {
  /** The five digit code of the hospital or health office. */
  hcode: string;
  nameTh: string;
  nameEn: string;
  position: string;
  affiliation: string;
  expertise: string;
  licenseId: string;
  /** As sent by the ministry, null if there is none. */
  licenseExpires: string | null;
  businessId: string;
  taxId: string;
  province: string;
  district: string;
  subDistrict: string;
  zipCode: string;
  /** Only with include.positionType. */
  positionType: string;
  /** Only with include.permissions, otherwise false. */
  isHrAdmin: boolean;
  isDirector: boolean;
  /** Only with include.mophTokens. They open other ministry systems, so treat them like passwords. */
  mophTokens: { idp: string | null; fdh: string | null; pcu: string | null };
}

export interface Provider {
  accountId: string;
  providerId: string;
  /** The citizen ID, hashed by the ministry. */
  hashCid: string;
  titleTh: string;
  nameTh: string;
  nameEn: string;
  firstnameTh: string;
  lastnameTh: string;
  firstnameEn: string;
  lastnameEn: string;
  /** Someone can work at more than one place. */
  organizations: Organization[];
}

export type ErrorCode =
  | 'denied' // the user cancelled
  | 'state' // the callback does not belong to this login
  | 'code' // the code is wrong, used or expired: start again
  | 'not_provider' // logged in, but not registered as a health worker
  | 'config' // a client ID or secret is wrong
  | 'unavailable'; // no answer, or one that makes no sense

export class MophIDError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MophIDError';
    this.code = code;
  }
}

type Json = Record<string, unknown>;

export class MophID {
  #o: Options;
  #env: Environment;

  constructor(options: Options) {
    const { healthId, providerId, redirectUri } = options;
    for (const [name, value] of Object.entries({
      'healthId.clientId': healthId.clientId, 'healthId.clientSecret': healthId.clientSecret,
      'providerId.clientId': providerId.clientId, 'providerId.secretKey': providerId.secretKey, redirectUri,
    })) {
      // Checked here, because fetch() would repeat a malformed secret in its error message.
      if (!/^[\x21-\x7e]+$/.test(value ?? '')) throw new MophIDError('config', `${name} is missing, or has spaces or line breaks in it`);
    }
    this.#o = options;
    const env = options.environment ?? PRODUCTION;
    this.#env = { healthId: secure(env.healthId), providerId: secure(env.providerId) };
  }

  /** Redirect the visitor to `url`, and keep `state` in their session until the callback. */
  login(): { url: string; state: string } {
    const state = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    const q = new URLSearchParams({ client_id: this.#o.healthId.clientId, redirect_uri: this.#o.redirectUri, response_type: 'code', state });
    return { url: `${this.#env.healthId}/oauth/redirect?${q}`, state };
  }

  /** Pass the callback URL (`/callback?code=...`) or its URLSearchParams, and the state from login(). */
  async callback(url: string | URL | URLSearchParams, state: string | null | undefined): Promise<Provider> {
    const q = url instanceof URLSearchParams ? url : new URL(url, this.#o.redirectUri).searchParams;
    if (!state || q.get('state') !== state) throw new MophIDError('state', 'the login is missing or does not match this callback');
    if (q.get('error')) throw new MophIDError('denied', q.get('error_description') ?? q.get('error')!);
    const code = q.get('code');
    if (!code) throw new MophIDError('code', 'the callback has no code');

    const { healthId, providerId, redirectUri, include = {} } = this.#o;
    const health = await this.#call(`${this.#env.healthId}/api/v1/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: healthId.clientId, client_secret: healthId.clientSecret }),
    });
    const provider = await this.#call(`${this.#env.providerId}/api/v1/services/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: providerId.clientId, secret_key: providerId.secretKey, token_by: 'Health ID', token: token(health) }),
    });
    const extra = new URLSearchParams();
    if (include.mophTokens) extra.set('moph_center_token', '1');
    if (include.permissions) extra.set('moph_idp_permission', '1');
    if (include.positionType) extra.set('position_type', '1');
    const profile = await this.#call(`${this.#env.providerId}/api/v1/services/profile?${extra}`, {
      headers: { authorization: `Bearer ${token(provider)}`, 'client-id': providerId.clientId, 'secret-key': providerId.secretKey },
    });
    return toProvider(profile);
  }

  async #call(url: string, init: RequestInit): Promise<Json> {
    let res: Response;
    let raw: string;
    try {
      res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.#o.timeoutMs ?? 15_000) });
      raw = await res.text();
    } catch (cause) {
      throw new MophIDError('unavailable', `could not reach ${new URL(url).host}`, { cause });
    }
    let answer: Json = {};
    try {
      answer = object(JSON.parse(raw));
    } catch {
      if (res.ok) throw new MophIDError('unavailable', `${new URL(url).host} sent a page instead of data`);
    }
    if (res.ok && answer.data && typeof answer.data === 'object') return answer.data as Json;
    const message = [answer.message, answer.message_th].filter(Boolean).join(' / ') || `HTTP ${res.status}`;
    throw new MophIDError(errorCode(res.status, message), message);
  }
}

function errorCode(status: number, message: string): ErrorCode {
  if (/(no|not) provider id/i.test(message)) return 'not_provider';
  if (status === 401) return 'config';
  if (status === 422) return /redirect uri|client id not match/i.test(message) ? 'config' : 'code';
  return 'unavailable';
}

const object = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const text = (v: unknown) => (v == null ? '' : String(v).trim());
// The guide says these are strings, and its example shows booleans.
const yes = (v: unknown) => ['true', '1'].includes(text(v).toLowerCase());

function secure(url: string): string {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(hostname)) throw new MophIDError('config', 'the environment must use https');
  return url.replace(/\/+$/, '');
}

function token(data: Json): string {
  if (typeof data.access_token !== 'string' || !data.access_token) throw new MophIDError('unavailable', 'the answer has no access token');
  return data.access_token;
}

function toProvider(p: Json): Provider {
  if (!text(p.provider_id) || !text(p.account_id)) throw new MophIDError('unavailable', 'the profile has no provider ID');
  return {
    accountId: text(p.account_id),
    providerId: text(p.provider_id),
    hashCid: text(p.hash_cid),
    titleTh: text(p.special_title_th) || text(p.title_th),
    nameTh: text(p.name_th),
    nameEn: text(p.name_eng),
    firstnameTh: text(p.firstname_th),
    lastnameTh: text(p.lastname_th),
    firstnameEn: text(p.firstname_en),
    lastnameEn: text(p.lastname_en),
    organizations: (Array.isArray(p.organization) ? p.organization : []).map((item) => {
      const o = object(item);
      const a = object(o.address);
      return {
        hcode: text(o.hcode),
        nameTh: text(o.hname_th),
        nameEn: text(o.hname_eng),
        position: text(o.position),
        affiliation: text(o.affiliation),
        expertise: text(o.expertise),
        licenseId: text(o.license_id),
        licenseExpires: text(o.license_expired_date) || null,
        businessId: text(o.business_id),
        taxId: text(o.tax_id),
        province: text(a.province),
        district: text(a.district),
        subDistrict: text(a.sub_district),
        zipCode: text(a.zip_code),
        positionType: text(o.position_type),
        isHrAdmin: yes(o.is_hr_admin),
        isDirector: yes(o.is_director),
        mophTokens: {
          idp: text(o.moph_access_token_idp) || null,
          fdh: text(o.moph_access_token_idp_fdh) || null,
          pcu: text(o.moph_access_token_idp_pcu) || null,
        },
      };
    }),
  };
}
