import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { MophID, MophIDError, PRODUCTION, type Options } from '../src/index.ts';
import { startMock } from '../src/mock.ts';

const REDIRECT = 'https://example.com/callback';
const servers: Server[] = [];
let mock = '';
before(async () => {
  const m = await startMock(0);
  mock = m.url;
  servers.push(m.server);
});
after(() => servers.forEach((s) => s.close()));

const client = (o: Partial<Options> = {}, url = mock) =>
  new MophID({ healthId: { clientId: 'h', clientSecret: 's' }, providerId: { clientId: 'p', secretKey: 'k' }, redirectUri: REDIRECT, environment: { healthId: url, providerId: url }, ...o });
const code = (want: string) => (e: unknown) => e instanceof MophIDError && e.code === want;

/** Picks someone on the mock's page and returns the callback URL. */
async function visit(url: string, person: string): Promise<string> {
  const res = await fetch(`${url}&mock_person=${person}`, { redirect: 'manual' });
  return res.headers.get('location')!;
}
async function login(moph: MophID, person: string) {
  const { url, state } = moph.login();
  return moph.callback(await visit(url, person), state);
}

test('a doctor with two workplaces', async () => {
  const p = await login(client(), '0');
  assert.equal(p.providerId, '0000000000001');
  assert.equal(p.titleTh, 'นายแพทย์');
  assert.equal(p.nameTh, 'หมอทดสอบ สุขใจ');
  assert.deepEqual(p.organizations.map((o) => o.hcode), ['00001', '00002']);
  assert.equal(p.organizations[0]!.licenseExpires, null);
  assert.equal(p.organizations[0]!.isDirector, false, 'not asked for');
  assert.equal(p.organizations[0]!.mophTokens.idp, null);
});

test('extra data, with booleans that arrive as text', async () => {
  const p = await login(client({ include: { permissions: true, positionType: true, mophTokens: true } }), '0');
  assert.deepEqual(p.organizations.map((o) => [o.isHrAdmin, o.isDirector]), [[false, true], [true, false]]);
  assert.equal(p.organizations[0]!.positionType, 'แพทย์');
  assert.equal(p.organizations[0]!.mophTokens.idp, 'mock-idp-token');
});

test('refusals', async () => {
  const moph = client();
  await assert.rejects(login(moph, '2'), code('not_provider'));
  await assert.rejects(login(moph, 'deny'), code('denied'));
  await assert.rejects(login(client({ healthId: { clientId: 'h', clientSecret: 'wrong' } }), '0'), code('code'));
  await assert.rejects(login(client({ providerId: { clientId: 'p', secretKey: 'wrong' } }), '0'), code('config'));

  const { url, state } = moph.login();
  const back = await visit(url, '0');
  await assert.rejects(moph.callback(back, 'other'), code('state'));
  await assert.rejects(moph.callback(back, undefined), code('state'));
  await assert.rejects(moph.callback('/callback?code=x&state=', ''), code('state')); // an empty session must not match an empty state
  await assert.rejects(moph.callback(`/callback?state=${state}`, state), code('code'));
  await moph.callback(back, state);
  await assert.rejects(moph.callback(back, state), code('code')); // used twice
  await assert.rejects(client({ redirectUri: 'https://example.com/other' }).callback(await visit(url, '0'), state), code('config'));
});

test('strange answers', async () => {
  let body = '';
  let status = 200;
  const s = createServer((_, res) => void res.writeHead(status).end(body)).listen(0, '127.0.0.1');
  servers.push(s);
  await new Promise((r) => s.once('listening', r));
  const moph = client({}, `http://127.0.0.1:${(s.address() as AddressInfo).port}`);
  for (const [st, b] of [[200, '<html>'], [200, '{"data":{}}'], [200, 'null'], [500, 'oops'], [200, '{"data":{"access_token":"t"}}']] as const) {
    [status, body] = [st, b];
    await assert.rejects(moph.callback('/callback?code=c&state=s', 's'), code('unavailable'), b);
  }
  await assert.rejects(client({}, 'http://127.0.0.1:1').callback('/callback?code=c&state=s', 's'), code('unavailable'));
});

test('settings', () => {
  assert.throws(() => client({}, 'http://example.com'), code('config'));
  assert.throws(() => client({ providerId: { clientId: 'p', secretKey: 'top\nsecret' } }), (e: Error) => !String(e).includes('secret\n') && !String(e).includes('top'));
  const { url } = client({ environment: PRODUCTION }).login();
  assert.match(url, /^https:\/\/moph\.id\.th\/oauth\/redirect\?client_id=h&redirect_uri=https%3A%2F%2Fexample\.com%2Fcallback&response_type=code&state=[\w-]{43}$/);
});
