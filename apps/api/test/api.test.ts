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

test('AFEX referral program awards 30 AFEX on code use and 50 AFEX on >= $10 completed operation', async () => {
  async function loginViaMemoryOtp(phone: string, displayName: string) {
    const id = crypto.randomUUID();
    testingRef.memoryUsers.set(phone, {
      id,
      phone,
      displayName,
      country: 'TG',
      status: 'ACTIVE',
    });
    testingRef.memoryUsers.set(id, testingRef.memoryUsers.get(phone)!);
    testingRef.memoryOtp.set(phone, {
      code: '654321',
      expires: Date.now() + 60_000,
      purpose: 'login',
      attempts: 0,
    });
    const res = await fetch(`${baseUrl}/v1/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ destination: phone, code: '654321', country: 'TG' }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { accessToken: string; user: { id: string } };
  }

  // 1. Sponsor logs in and gets referral code + unavailable value metadata
  const sponsorAuth = await loginViaMemoryOtp('+22890112233', 'Koffi Sponsor');

  const initialRefRes = await fetch(`${baseUrl}/v1/referrals`, {
    headers: { Authorization: `Bearer ${sponsorAuth.accessToken}` },
  });
  assert.equal(initialRefRes.status, 200);
  const initialRef = (await initialRefRes.json()) as {
    unit: string;
    code: string;
    totalAfex: number;
    valueDisplay: string | null;
    valueStatus: string;
    minOrderUsd: number;
    minOrderXof: number;
  };
  assert.equal(initialRef.unit, 'AFEX');
  assert.ok(initialRef.code.startsWith('AB'));
  assert.equal(initialRef.totalAfex, 0);
  assert.equal(initialRef.valueDisplay, null);
  assert.equal(initialRef.valueStatus, 'UNAVAILABLE');
  assert.equal(initialRef.minOrderUsd, 10);

  // Self-referral must fail
  const selfClaimRes = await fetch(`${baseUrl}/v1/referrals/claim`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sponsorAuth.accessToken}`,
    },
    body: JSON.stringify({ code: initialRef.code }),
  });
  assert.equal(selfClaimRes.status, 400);

  // 2. Friend signs in and claims sponsor's code -> +30 AFEX awarded to sponsor
  const friendAuth = await loginViaMemoryOtp('+22890445566', 'Afi Filleule');

  const claimRes = await fetch(`${baseUrl}/v1/referrals/claim`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${friendAuth.accessToken}`,
    },
    body: JSON.stringify({ code: initialRef.code }),
  });
  assert.equal(claimRes.status, 201);
  const claimBody = (await claimRes.json()) as { signupAfex: number; unit: string };
  assert.equal(claimBody.signupAfex, 30);
  assert.equal(claimBody.unit, 'AFEX');

  // 3. Operation below $10 equivalent does NOT award +50 AFEX
  const underMinAwarded = await testingRef.creditReferralOperationBonus(
    friendAuth.user.id,
    'order-under-min',
    initialRef.minOrderXof - 1
  );
  assert.equal(underMinAwarded, false);

  // 4. Completed operation >= $10 equivalent awards +50 AFEX once (total = 80 AFEX)
  const qualifiedAwarded = await testingRef.creditReferralOperationBonus(
    friendAuth.user.id,
    'order-qualified-1',
    initialRef.minOrderXof
  );
  assert.equal(qualifiedAwarded, true);

  // Idempotent: second qualifying operation by same friend does not award another +50 AFEX
  const secondOpAwarded = await testingRef.creditReferralOperationBonus(
    friendAuth.user.id,
    'order-qualified-2',
    initialRef.minOrderXof * 2
  );
  assert.equal(secondOpAwarded, false);

  // 5. Signup-activation flow via creditReferralSignupBonus (friend2 linked pending -> activated)
  const friend2Auth = await loginViaMemoryOtp('+22890778899', 'Koku Filleul');
  testingRef.memoryReferrals.set(friend2Auth.user.id, {
    id: crypto.randomUUID(),
    code: initialRef.code,
    ownerId: sponsorAuth.user.id,
    referredUserId: friend2Auth.user.id,
    status: 'PENDING',
    signupReward: 0,
    operationReward: 0,
    reward: 0,
    country: 'TG',
    createdAt: new Date().toISOString(),
  });
  await testingRef.creditReferralSignupBonus(friend2Auth.user.id);
  // Second call is idempotent
  await testingRef.creditReferralSignupBonus(friend2Auth.user.id);

  // Verify sponsor totals: 30 + 50 (friend1) + 30 (friend2) = 110 AFEX
  const finalRefRes = await fetch(`${baseUrl}/v1/referrals`, {
    headers: { Authorization: `Bearer ${sponsorAuth.accessToken}` },
  });
  assert.equal(finalRefRes.status, 200);
  const finalRef = (await finalRefRes.json()) as {
    totalAfex: number;
    signupAfex: number;
    operationAfex: number;
    referrals: { status: string; reward: number }[];
  };
  assert.equal(finalRef.signupAfex, 60);
  assert.equal(finalRef.operationAfex, 50);
  assert.equal(finalRef.totalAfex, 110);
  assert.equal(finalRef.referrals.length, 2);
  assert.equal(finalRef.referrals.find(r => r.reward === 80)?.status, 'QUALIFIED');
  assert.equal(finalRef.referrals.find(r => r.reward === 30)?.status, 'SIGNED_UP');
});
