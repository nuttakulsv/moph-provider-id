#!/usr/bin/env node
// Health ID and Provider ID on your own machine, with made-up people. Any client ID and secret work, except the secret "wrong".
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

const place = (hcode: string, th: string, en: string, position: string, extra: object = {}) => ({
  business_id: `9990000000${hcode}`, position, affiliation: position, license_id: '00000', hcode, hname_th: th, hname_eng: en, tax_id: '0000000000000',
  license_expired_date: null, expertise: null, moph_station_ref_code: null,
  address: { address: null, moo: null, building: null, soi: null, street: null, province: 'จังหวัดตัวอย่าง', district: 'เมือง', sub_district: 'ในเมือง', zip_code: '00000' },
  ...extra,
});

/** The last one can log in with Health ID, but is not a health worker. */
export const PEOPLE = [
  { name: 'นพ. หมอทดสอบ สุขใจ', note: 'แพทย์ ทำงานสองแห่ง', profile: person('1', 'นายแพทย์', 'หมอทดสอบ', 'สุขใจ', 'Mothotsop', 'Sukjai', [
    place('00001', 'โรงพยาบาลตัวอย่าง', 'Example Hospital', 'แพทย์', { expertise: 'อายุรศาสตร์', is_hr_admin: false, is_director: true, position_type: 'แพทย์' }),
    place('00002', 'รพ.สต. ตัวอย่าง', 'Example Health Centre', 'แพทย์', { is_hr_admin: 'true', is_director: 'false', position_type: 'แพทย์' }),
  ]) },
  { name: 'พยาบาลทดสอบ ใจดี', note: 'พยาบาล', profile: person('2', 'นางสาว', 'พยาบาลทดสอบ', 'ใจดี', 'Phayaban', 'Jaidee', [
    place('00001', 'โรงพยาบาลตัวอย่าง', 'Example Hospital', 'พยาบาลวิชาชีพ', { is_hr_admin: false, is_director: false, position_type: 'พยาบาล' }),
  ]) },
  { name: 'ประชาชน ทั่วไป', note: 'มี Health ID แต่ไม่ใช่บุคลากรสาธารณสุข', profile: null },
];

function person(n: string, title: string, first: string, last: string, firstEn: string, lastEn: string, organization: object[]) {
  return {
    account_id: `mock-${n}`, hash_cid: n.repeat(64), provider_id: `000000000000${n}`, title_th: null, special_title_th: title, name_th: `${first} ${last}`, name_eng: `${firstEn} ${lastEn}`,
    created_at: '2024-01-01T00:00:00.000Z', title_en: null, special_title_en: null, firstname_th: first, lastname_th: last, firstname_en: firstEn, lastname_en: lastEn, organization,
  };
}

const OPTIONAL = { moph_idp_permission: ['is_hr_admin', 'is_director'], position_type: ['position_type'] };

export async function startMock(port = 9600): Promise<{ url: string; server: Server }> {
  const codes = new Map<string, { who: number; client: string; redirect: string }>();
  const healthTokens = new Map<string, number>();
  const providerTokens = new Map<string, number>();
  const keep = <T>(map: Map<string, T>, value: T) => {
    const key = randomBytes(24).toString('hex');
    map.set(key, value);
    return key;
  };

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const { pathname, searchParams: q } = new URL('/' + (req.url ?? '').replace(/^\/+/, ''), 'http://localhost');
    const json = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    const healthError = (status: number, message: string) => json(status, { status: 'fail', data: null, message, status_code: status });
    const providerError = (status: number, message: string, message_th: string) => json(status, { status, message, message_th });
    const notAllowed = () => providerError(401, 'Authentication is required to access this resource', 'Client Id หรือ Secret Key ไม่ตรงตามที่ได้ลงทะเบียนไว้');

    if (req.method === 'GET' && pathname === '/oauth/redirect') {
      const redirect = q.get('redirect_uri') ?? '';
      if (q.get('response_type') !== 'code' || !q.get('client_id') || !URL.canParse(redirect)) return healthError(400, 'client_id, redirect_uri and response_type are required');
      const choice = q.get('mock_person');
      if (choice === null) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(q));
      const to = new URL(redirect);
      if (PEOPLE[Number(choice)]) to.searchParams.set('code', keep(codes, { who: Number(choice), client: q.get('client_id')!, redirect }));
      else to.searchParams.set('error', 'access_denied');
      if (q.has('state')) to.searchParams.set('state', q.get('state')!);
      return res.writeHead(302, { location: to.href }).end();
    }

    if (req.method === 'GET' && pathname === '/api/v1/services/profile') {
      if (!req.headers['client-id'] || !req.headers['secret-key'] || req.headers['secret-key'] === 'wrong') return notAllowed();
      const who = providerTokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      const profile = who === undefined ? undefined : PEOPLE[who]?.profile;
      if (!profile) return providerError(401, 'access_token is invalid', 'access_token ไม่ถูกต้อง');
      const hidden = Object.entries(OPTIONAL).flatMap(([param, keys]) => (q.get(param) === '1' ? [] : keys));
      const organization = profile.organization.map((o) => ({
        ...Object.fromEntries(Object.entries(o).filter(([k]) => !hidden.includes(k))),
        ...(q.get('moph_center_token') === '1' ? { moph_access_token_idp: 'mock-idp-token', moph_access_token_idp_fdh: null, moph_access_token_idp_pcu: null } : {}),
      }));
      return json(200, { status: 200, message: 'OK', data: { ...profile, organization } });
    }

    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 100_000) return res.writeHead(413).end();
    }
    if (req.method === 'POST' && pathname === '/api/v1/token') {
      const form = new URLSearchParams(raw);
      if (!form.get('client_id') || !form.get('client_secret') || !form.get('code')) return healthError(401, 'Credential is required');
      if (form.get('client_secret') === 'wrong') return healthError(422, 'Access grant has denied');
      const code = codes.get(form.get('code')!);
      codes.delete(form.get('code')!); // one use only
      if (!code) return healthError(422, 'Code is invalid');
      if (code.redirect !== form.get('redirect_uri')) return healthError(422, 'Redirect uri is invalid');
      if (code.client !== form.get('client_id')) return healthError(422, 'Code and Client ID not match.');
      return json(200, { status: 'success', data: { access_token: keep(healthTokens, code.who), token_type: 'Bearer', expires_in: 31535998, account_id: `mock-${code.who + 1}` }, message: 'You logged in successfully' });
    }
    if (req.method === 'POST' && pathname === '/api/v1/services/token') {
      let body: Record<string, unknown>;
      try {
        body = Object(JSON.parse(raw));
      } catch {
        return providerError(400, 'The requested parameter can not used.', 'ไม่ได้ระบุ token_by , token');
      }
      if (!body.client_id || !body.secret_key || body.secret_key === 'wrong' || body.token_by !== 'Health ID') return notAllowed();
      const who = healthTokens.get(String(body.token));
      if (who === undefined) return providerError(400, 'The requested parameter can not used.', 'ไม่ได้ระบุ token_by , token');
      if (!PEOPLE[who]?.profile) return providerError(400, 'This user has not provider id', 'ไม่พบข้อมูล provider id');
      return json(200, { status: 200, message: 'OK', data: { token_type: 'Bearer', expires_in: 86400, access_token: keep(providerTokens, who), result: 'Success', login_by: 'access_token_health_id' } });
    }
    return providerError(404, 'The requested resource was not found', 'ไม่พบหน้านี้');
  }

  const server = createServer((req, res) => {
    answer(req, res).catch(() => res.destroy()); // a broken request must not stop the mock
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const address = server.address();
  return { url: `http://localhost:${typeof address === 'object' && address ? address.port : port}`, server };
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(q: URLSearchParams): string {
  const link = (who: string) => {
    const next = new URLSearchParams(q);
    next.set('mock_person', who);
    return escape(`?${next}`);
  };
  return `<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>เซิร์ฟเวอร์จำลองสำหรับนักพัฒนา</title>
<style>body{font:1.05rem/1.6 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1.25rem;color:#1c1c1c;background:#fff}
.note{border:2px dashed #8a5a00;background:#fff7e0;padding:.75rem 1rem}a{display:block;padding:.8rem 1rem;margin:.6rem 0;border:1px solid #767676;color:inherit}
a:hover{background:#f2f2f2}a:focus-visible{outline:3px solid #0b57d0;outline-offset:2px}</style>
<main><h1>เลือกคนที่จะเข้าสู่ระบบ</h1>
<p class="note"><strong>หน้านี้เป็นตัวจำลอง ไม่ใช่ Health ID จริง</strong><br>รันอยู่ในเครื่องของคุณ ทุกคนในนี้เป็นชื่อสมมติ</p>
${PEOPLE.map((p, i) => `<a href="${link(String(i))}">${p.name}<br><small>${p.note}</small></a>`).join('\n')}
<a href="${link('deny')}">ยกเลิก</a></main></html>`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await startMock(Number(process.env.PORT || 9600));
  console.log(`Health ID และ Provider ID (จำลอง) ที่ ${url}\nclient ID และ secret ใส่อะไรก็ได้`);
}
