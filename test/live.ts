// Asks the real servers with made-up credentials. A proper refusal proves that the addresses and the answers are still as expected.
import { MophID, MophIDError, PRODUCTION, UAT } from '../src/index.ts';
import { startMock } from '../src/mock.ts';

const fake = { healthId: { clientId: 'not-real', clientSecret: 'not-real' }, providerId: { clientId: 'not-real', secretKey: 'not-real' }, redirectUri: 'https://example.com/callback' };
const attempt = (moph: MophID, code: string) =>
  moph.callback(`/callback?code=${code}&state=s`, 's').then(() => 'success', (e) => (e instanceof MophIDError ? `${e.code} (${e.message})` : String(e)));

const mock = await startMock(0);
for (const [name, env] of Object.entries({ production: PRODUCTION, uat: UAT })) {
  const health = await attempt(new MophID({ ...fake, environment: env }), 'x');
  // Health ID has to say yes before Provider ID is asked, so the mock plays that part.
  const half = new MophID({ ...fake, environment: { healthId: mock.url, providerId: env.providerId } });
  const res = await fetch(`${half.login().url}&mock_person=0`, { redirect: 'manual' });
  const provider = await attempt(half, new URL(res.headers.get('location')!).searchParams.get('code')!);
  console.log(`${name}\n  Health ID: ${health}\n  Provider ID: ${provider}`);
  if (!health.startsWith('code') || !provider.startsWith('config')) process.exitCode = 1;
}
mock.server.close();
