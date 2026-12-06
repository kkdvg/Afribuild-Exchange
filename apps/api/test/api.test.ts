import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.TELEGRAM_BOT_TOKEN = '123456:test-telegram-bot-token';

let server: import('node:http').Server;
let baseUrl = '';
let testingRef: typeof import('../src/server')['__testing'];

test.before(async () => {
  const mod = await import('../src/server');
  testingRef = mod.__testing;
  await new Promise<void>(resolve => {
    server = mod.app.listen(0, () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.closeAllConnections?.();
    server.close(err => (err ? reject(err) : resolve()));
  });
});

test('removes demo-admin-bypass-token and hardcoded admin@afribuild.exchange backdoors', async () => {
  const bypassRes = await fetch(`${baseUrl}/v1/me`, {
    headers: { Authorization: 'Bearer demo-admin-bypass-token' },
  });
  assert.equal(bypassRes.status, 401);

  const hardcodedLogin = await fetch(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: 'admin@afribuild.exchange', password: 'admin123' }),
  });
  assert.equal(hardcodedLogin.status, 401);

  const hardcodedOtp = await fetch(`${baseUrl}/v1/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ destination: 'admin@afribuild.exchange', code: '123456' }),
  });
  assert.equal(hardcodedOtp.status, 400);
});

test('GET /v1/assets returns market catalog and swap is rejected', async () => {
  const assetsRes = await fetch(`${baseUrl}/v1/assets`);
  assert.equal(assetsRes.status, 200);
  const assetsBody = (await assetsRes.json()) as { items: { symbol: string; priceXof: number }[]; priceSource: string };
  assert.equal(assetsBody.items.length, 8);
  assert.ok(assetsBody.priceSource);

  const swapQuoteRes = await fetch(`${baseUrl}/v1/quotes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'swap', cryptoAmount: '10', asset: 'USDT', targetAsset: 'SOL' }),
  });
  assert.equal(swapQuoteRes.status, 400);
});

test('POST /v1/orders requires authentication', async () => {
  const res = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'unauth-order-1',
    },
    body: JSON.stringify({
      kind: 'buy',
      amount: 25000,
      asset: 'USDT',
      address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    }),
  });
  assert.equal(res.status, 401);
});

test('register requires >=8 char password, OTP verification, login, refresh, idempotent orders, and logout-all', async () => {
  const weak = await fetch(`${baseUrl}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nom: 'Mensah',
      prenom: 'Koffi',
      phone: '+22890112233',
      country: 'TG',
      password: 'short',
    }),
  });
  assert.equal(weak.status, 400);

  const reg = await fetch(`${baseUrl}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nom: 'Mensah',
      prenom: 'Koffi',
      phone: '+22890112233',
      country: 'TG',
      password: 'StrongPassword2026!',
    }),
  });
  assert.equal(reg.status, 202);
  const regBody = (await reg.json()) as { verificationRequired: boolean; devCode: string; accessToken?: string };
  assert.equal(regBody.verificationRequired, true);
  assert.equal(regBody.accessToken, undefined);
  assert.match(regBody.devCode, /^\d{6}$/);

  const preVerifyLogin = await fetch(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+22890112233', password: 'StrongPassword2026!' }),
  });
  assert.equal(preVerifyLogin.status, 403);

  const ver = await fetch(`${baseUrl}/v1/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ destination: '+22890112233', code: regBody.devCode, country: 'TG' }),
  });
  assert.equal(ver.status, 200);
  const verBody = (await ver.json()) as { accessToken: string; refreshToken: string; expiresIn: number };
  assert.equal(verBody.expiresIn, 900);
  assert.ok(verBody.accessToken);
  assert.ok(verBody.refreshToken);

  const ref = await fetch(`${baseUrl}/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: verBody.refreshToken }),
  });
  assert.equal(ref.status, 200);
  const refBody = (await ref.json()) as { accessToken: string; refreshToken: string };
  assert.ok(refBody.accessToken && refBody.refreshToken);
  assert.notEqual(refBody.refreshToken, verBody.refreshToken);

  const adminDeny = await fetch(`${baseUrl}/v1/admin/orders`, {
    headers: { Authorization: `Bearer ${refBody.accessToken}` },
  });
  assert.equal(adminDeny.status, 403);

  const orderPayload = {
    kind: 'buy',
    amount: 25000,
    asset: 'USDT',
    paymentMethod: 'WAVE',
    address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    mode: 'demo',
  };
  const ord1 = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${refBody.accessToken}`,
      'Idempotency-Key': 'idem-test-1',
    },
    body: JSON.stringify(orderPayload),
  });
  assert.equal(ord1.status, 201);
  const ord1Body = (await ord1.json()) as { id: string; status: string; deposit_address: string | null };
  assert.equal(ord1Body.status, 'AWAITING_PAYMENT');
  assert.equal(ord1Body.deposit_address, null);

  const ordReplay = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${refBody.accessToken}`,
      'Idempotency-Key': 'idem-test-1',
    },
    body: JSON.stringify(orderPayload),
  });
  assert.equal(ordReplay.status, 200);

  const ordConflict = await fetch(`${baseUrl}/v1/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${refBody.accessToken}`,
      'Idempotency-Key': 'idem-test-1',
    },
    body: JSON.stringify({ ...orderPayload, amount: 50000 }),
  });
  assert.equal(ordConflict.status, 409);

  const logoutAll = await fetch(`${baseUrl}/v1/auth/logout-all`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${refBody.accessToken}` },
  });
  assert.equal(logoutAll.status, 204);

  const meAfterLogout = await fetch(`${baseUrl}/v1/me`, {
    headers: { Authorization: `Bearer ${refBody.accessToken}` },
  });
  assert.equal(meAfterLogout.status, 401);
});

test('POST /v1/telegram/auth validates official WebAppData HMAC key order', async () => {
  const authDate = Math.floor(Date.now() / 1000);
  const userJson = JSON.stringify({ id: 987654321, first_name: 'Kodjo' });
  const pairs = [
    ['auth_date', String(authDate)],
    ['user', userJson],
  ].sort(([a], [b]) => a.localeCompare(b));
  const checkString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secret = createHmac('sha256', 'WebAppData').update('123456:test-telegram-bot-token').digest();
  const hash = createHmac('sha256', secret).update(checkString).digest('hex');
  const initData = new URLSearchParams([...pairs, ['hash', hash]]).toString();

  const okRes = await fetch(`${baseUrl}/v1/telegram/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData }),
  });
  assert.equal(okRes.status, 200);
  const body = (await okRes.json()) as { accessToken: string; user: { telegram: boolean } };
  assert.ok(body.accessToken);
  assert.equal(body.user.telegram, true);

  const badInitData = new URLSearchParams([...pairs, ['hash', '0'.repeat(64)]]).toString();
  const badRes = await fetch(`${baseUrl}/v1/telegram/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: badInitData }),
  });
  assert.equal(badRes.status, 401);
});

test('POST /v1/auth/login enforces TOTP MFA when enabled', async () => {
  const reg = await fetch(`${baseUrl}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nom: 'Amavi',
      prenom: 'Sena',
      phone: '+22891223344',
      country: 'TG',
      password: 'MfaPassword2026!',
    }),
  });
  const regBody = (await reg.json()) as { devCode: string };
  await fetch(`${baseUrl}/v1/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ destination: '+22891223344', code: regBody.devCode }),
  });
  const user = testingRef.memoryUsers.get('+22891223344')!;
  user.mfaEnabled = true;
  user.mfaSecretCiphertext = 'invalid-or-required';

  const noMfa = await fetch(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+22891223344', password: 'MfaPassword2026!' }),
  });
  assert.equal(noMfa.status, 401);
  const noMfaBody = (await noMfa.json()) as { mfaRequired: boolean };
  assert.equal(noMfaBody.mfaRequired, true);
});
