export type OrderKind = 'buy' | 'sell';

export type Asset = {
  symbol: string;
  name: string;
  glyph: string;
  priceXof: number;
  priceUsd?: number;
  change24h?: number;
  decimals: number;
  displayDecimals: number;
  network: string;
  badgeColor: string;
  iconName: string;
  coingeckoId: string;
  requiresMemo?: boolean;
};

export const EUR_TO_XOF_RATE = 655.957;
export const USDT_BUY_RATE_XOF = 660;
export const USDT_SELL_RATE_XOF = 587;

export const ASSETS: Asset[] = [
  { symbol: 'USDT', name: 'Tether TRC-20', glyph: '₮', priceXof: 625, decimals: 6, displayDecimals: 2, network: 'TRON', badgeColor: '#26A17B', iconName: 'cash-outline', coingeckoId: 'tether' },
  { symbol: 'USDT', name: 'USDT BEP20 (Binance-Peg)', glyph: '₮', priceXof: 625, decimals: 18, displayDecimals: 2, network: 'BEP20', badgeColor: '#26A17B', iconName: 'cash-outline', coingeckoId: 'tether' },
  { symbol: 'USDT', name: 'Tether TON', glyph: '₮', priceXof: 625, decimals: 6, displayDecimals: 2, network: 'TON', badgeColor: '#26A17B', iconName: 'cash-outline', coingeckoId: 'tether' },
  { symbol: 'USDT', name: 'Tether Solana', glyph: '₮', priceXof: 625, decimals: 6, displayDecimals: 2, network: 'Solana', badgeColor: '#26A17B', iconName: 'cash-outline', coingeckoId: 'tether' },
  { symbol: 'USDC', name: 'USD Coin', glyph: '$', priceXof: 625, decimals: 6, displayDecimals: 2, network: 'Solana', badgeColor: '#2775CA', iconName: 'logo-usd', coingeckoId: 'usd-coin' },
  { symbol: 'SOL', name: 'Solana', glyph: '◎', priceXof: 128_500, decimals: 9, displayDecimals: 4, network: 'Solana', badgeColor: '#9945FF', iconName: 'sunny-outline', coingeckoId: 'solana' },
  { symbol: 'GRAM', name: 'Gram', glyph: '◈', priceXof: 3_650, decimals: 9, displayDecimals: 4, network: 'TON', badgeColor: '#0088CC', iconName: 'diamond-outline', coingeckoId: 'the-open-network' },
  { symbol: 'BNB', name: 'BNB Smart Chain', glyph: '❖', priceXof: 410_000, decimals: 18, displayDecimals: 4, network: 'BSC', badgeColor: '#F3BA2F', iconName: 'cube-outline', coingeckoId: 'binancecoin' },
  { symbol: 'TRX', name: 'TRON', glyph: '♦', priceXof: 135, decimals: 6, displayDecimals: 2, network: 'TRON', badgeColor: '#FF0013', iconName: 'triangle-outline', coingeckoId: 'tron' },
  { symbol: 'XRP', name: 'Ripple', glyph: '✕', priceXof: 920, decimals: 6, displayDecimals: 2, network: 'Ripple', badgeColor: '#23292F', iconName: 'git-compare-outline', coingeckoId: 'ripple', requiresMemo: true },
  { symbol: 'DOGE', name: 'Dogecoin', glyph: 'Ð', priceXof: 160, decimals: 8, displayDecimals: 2, network: 'Dogecoin', badgeColor: '#C2A633', iconName: 'paw-outline', coingeckoId: 'dogecoin' },
];

export type PaymentMethodId = 'TMONEY' | 'FLOOZ' | 'MOMO' | 'WAVE' | 'CARD';
export type PaymentMethod = {
  id: PaymentMethodId;
  name: string;
  subname: string;
  operator: string;
  country: string;
  feePercent: number;
  badgeColor: string;
  ussdHint: string;
};

export const PAYMENT_METHODS: PaymentMethod[] = [
  { id: 'TMONEY', name: 'T-Money', subname: 'TogoCom', operator: 'Togo Telecom', country: 'TG', feePercent: 1.6, badgeColor: '#008542', ussdHint: '*145#' },
  { id: 'FLOOZ', name: 'Moov Flooz', subname: 'Moov Africa', operator: 'Moov Africa', country: 'TG', feePercent: 1.6, badgeColor: '#004B9B', ussdHint: '*155#' },
  { id: 'MOMO', name: 'MTN MoMo', subname: 'MTN Mobile Money', operator: 'MTN', country: 'UEMOA', feePercent: 1.6, badgeColor: '#FFCC00', ussdHint: '*133#' },
  { id: 'WAVE', name: 'Wave Mobile Money', subname: 'Région UEMOA', operator: 'Wave', country: 'UEMOA', feePercent: 1.6, badgeColor: '#1DC4FF', ussdHint: 'App Wave' },
  { id: 'CARD', name: 'Carte Bancaire', subname: 'Visa / Mastercard', operator: 'Banque', country: 'ALL', feePercent: 2.5, badgeColor: '#1A1F36', ussdHint: '3D Secure' },
];

export type Quote = {
  kind: OrderKind;
  amountFiat: number;
  netFiatAmount: number;
  asset: string;
  inputAmount?: string;
  estimatedFiat?: number;
  indicativeRate: number;
  spreadPercent: number;
  feePercent: number;
  feeFiat: number;
  networkFeeUnits?: string;
  networkFeeAmount?: number;
  networkFeeAsset?: string;
  networkFeePercent?: number;
  estimatedAsset: number;
  estimatedAssetUnits: string;
  expiresAt: string;
  mode: 'demo' | 'live';
};

export function parseUnits(value: string, decimals: number): bigint | null {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(value.trim());
  if (!match || (match[2] || '').length > decimals) return null;
  return BigInt(match[1]) * (10n ** BigInt(decimals)) + BigInt(((match[2] || '').padEnd(decimals, '0')) || '0');
}

export function formatUnits(units: string | bigint, decimals: number, maxDecimals = 6): string {
  const n = BigInt(units);
  const scale = 10n ** BigInt(decimals);
  const whole = n / scale;
  const fraction = (n % scale).toString().padStart(decimals, '0').slice(0, maxDecimals).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export function formatXof(value: number): string {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(value));
}

export function formatCrypto(value: number, maxDecimals = 4): string {
  return new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  }).format(value);
}

export function createQuote(
  kind: OrderKind,
  amountFiat: number,
  asset: Asset,
  feePercent = 1.6,
  mode: 'demo' | 'live' = 'demo',
  livePriceXof?: number
): Quote {
  amountFiat = Math.trunc(Math.max(0, amountFiat));
  const safeFeePercent = Math.max(0, Math.min(10, Number(feePercent) || 1.6));
  const unitPrice = Math.max(1, Math.round(livePriceXof || asset.priceXof));
  const spreadPercent = asset.symbol === 'USDT' && kind === 'buy'
    ? Number((((USDT_BUY_RATE_XOF / unitPrice) - 1) * 100).toFixed(2))
    : 1.5;
  const spreadNumerator = kind === 'sell' ? 985n : 1015n;
  const rate = asset.symbol === 'USDT' && kind === 'buy'
    ? USDT_BUY_RATE_XOF
    : Number(BigInt(unitPrice) * spreadNumerator) / 1000;
  const feeBps = BigInt(Math.round(safeFeePercent * 100));
  const feeFiat = Number((BigInt(amountFiat) * feeBps) / 10000n);
  const netFiat = Math.max(0, amountFiat - feeFiat);
  const grossUnits = asset.symbol === 'USDT' && kind === 'buy'
    ? (BigInt(netFiat) * (10n ** BigInt(asset.decimals))) / BigInt(USDT_BUY_RATE_XOF)
    : (BigInt(netFiat) * (10n ** BigInt(asset.decimals)) * 1000n) / (BigInt(unitPrice) * spreadNumerator);
  // 0.05 USD on the reference purchase of 12.31776 USDT equals
  // 0.05 / 12.31776 = 625 / 153972 (about 0.4059%).
  const transferFeeNumerator = 625n;
  const transferFeeDenominator = 153_972n;
  const networkFeeUnits = kind === 'buy'
    ? (grossUnits * transferFeeNumerator + transferFeeDenominator - 1n) / transferFeeDenominator
    : 0n;
  const units = grossUnits > networkFeeUnits ? grossUnits - networkFeeUnits : 0n;
  return {
    kind,
    amountFiat,
    netFiatAmount: netFiat,
    asset: asset.symbol,
    indicativeRate: rate,
    spreadPercent,
    feePercent: safeFeePercent,
    feeFiat,
    ...(networkFeeUnits > 0n ? {
      networkFeeUnits: networkFeeUnits.toString(),
      networkFeeAmount: Number(networkFeeUnits) / (10 ** asset.decimals),
      networkFeeAsset: asset.symbol,
      networkFeePercent: Number(transferFeeNumerator * 1_000_000n / transferFeeDenominator) / 10_000,
    } : {}),
    estimatedAsset: Number(units) / (10 ** asset.decimals),
    estimatedAssetUnits: units.toString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    mode,
  };
}

export function createSellQuote(
  cryptoAmount: string,
  asset: Asset,
  feePercent = 1.6,
  mode: 'demo' | 'live' = 'demo',
  livePriceXof?: number
): Quote | null {
  const input = parseUnits(cryptoAmount, asset.decimals);
  if (input === null || input <= 0n) return null;
  const safeFeePercent = Math.max(0, Math.min(10, Number(feePercent) || 1.6));
  const unitPrice = Math.max(1, Math.round(livePriceXof || asset.priceXof));
  const sellUsdtAtFixedRate = asset.symbol === 'USDT';
  const spreadPercent = sellUsdtAtFixedRate
    ? Number(((1 - USDT_SELL_RATE_XOF / unitPrice) * 100).toFixed(2))
    : 1.5;
  const gross = sellUsdtAtFixedRate
    ? (input * BigInt(USDT_SELL_RATE_XOF)) / (10n ** BigInt(asset.decimals))
    : (input * BigInt(unitPrice)) / (10n ** BigInt(asset.decimals));
  const afterSpread = sellUsdtAtFixedRate ? gross : (gross * 985n) / 1000n;
  const feeBps = BigInt(Math.round(safeFeePercent * 100));
  const payoutFee = (afterSpread * feeBps) / 10000n;
  const net = afterSpread - payoutFee;
  const feeFiat = Number(gross - net);
  return {
    kind: 'sell',
    amountFiat: Number(net),
    netFiatAmount: Number(net),
    asset: asset.symbol,
    inputAmount: input.toString(),
    estimatedFiat: Number(net),
    indicativeRate: sellUsdtAtFixedRate ? USDT_SELL_RATE_XOF : unitPrice * 0.985,
    spreadPercent,
    feePercent: safeFeePercent,
    feeFiat,
    estimatedAsset: Number(input) / (10 ** asset.decimals),
    estimatedAssetUnits: input.toString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    mode,
  };
}

export const orderStatuses = [
  'DRAFT',
  'QUOTED',
  'AWAITING_PAYMENT',
  'PAYMENT_DETECTED',
  'AWAITING_CRYPTO',
  'CRYPTO_DETECTED',
  'UNDER_REVIEW',
  'EXECUTING',
  'COMPLETED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
  'REFUND_PENDING',
  'REFUNDED',
] as const;

export type OrderStatus = typeof orderStatuses[number];

const orderTransitions: Record<string, readonly string[]> = {
  DRAFT: ['QUOTED', 'AWAITING_PAYMENT', 'AWAITING_CRYPTO', 'UNDER_REVIEW', 'CANCELLED', 'EXPIRED'],
  QUOTED: ['AWAITING_PAYMENT', 'AWAITING_CRYPTO', 'CANCELLED', 'EXPIRED'],
  AWAITING_PAYMENT: ['PAYMENT_DETECTED', 'UNDER_REVIEW', 'CANCELLED', 'EXPIRED'],
  PAYMENT_DETECTED: ['UNDER_REVIEW', 'EXECUTING', 'FAILED', 'REFUND_PENDING'],
  AWAITING_CRYPTO: ['CRYPTO_DETECTED', 'UNDER_REVIEW', 'CANCELLED', 'EXPIRED'],
  CRYPTO_DETECTED: ['UNDER_REVIEW', 'EXECUTING', 'FAILED', 'REFUND_PENDING'],
  UNDER_REVIEW: ['EXECUTING', 'FAILED', 'REFUND_PENDING'],
  EXECUTING: ['COMPLETED', 'FAILED', 'REFUND_PENDING'],
  FAILED: ['REFUND_PENDING'],
  REFUND_PENDING: ['REFUNDED'],
  COMPLETED: [],
  EXPIRED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export function canTransitionOrder(from: string, to: string): boolean {
  return (orderTransitions[from] || []).includes(to);
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function sha256Bytes(data: Uint8Array): Uint8Array {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 4, bitLen >>> 0, false);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < padLen; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
    for (let j = 16; j < 64; j++) {
      const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
      const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let j = 0; j < 64; j++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

function decodeBase58(str: string, alphabet = BASE58_ALPHABET): Uint8Array | null {
  if (!str) return null;
  let num = 0n;
  for (const ch of str) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) return null;
    num = num * 58n + BigInt(idx);
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  bytes.reverse();
  let leadingZeros = 0;
  for (const ch of str) {
    if (ch === alphabet[0]) leadingZeros++;
    else break;
  }
  const res = new Uint8Array(leadingZeros + bytes.length);
  res.set(bytes, leadingZeros);
  return res;
}

function verifyBase58Check(str: string, expectedVersion?: number, alphabet = BASE58_ALPHABET): boolean {
  const decoded = decodeBase58(str, alphabet);
  if (!decoded || decoded.length < 5) return false;
  if (expectedVersion !== undefined && decoded[0] !== expectedVersion) return false;
  const payload = decoded.slice(0, -4);
  const checksum = decoded.slice(-4);
  const digest = sha256Bytes(sha256Bytes(payload));
  return checksum[0] === digest[0] && checksum[1] === digest[1] && checksum[2] === digest[2] && checksum[3] === digest[3];
}

function verifyTonFriendlyAddress(str: string): boolean {
  if (!/^(EQ|UQ|kQ|0Q)[A-Za-z0-9_-]{46}$/.test(str)) return false;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const bin = typeof Buffer !== 'undefined'
      ? Uint8Array.from(Buffer.from(b64, 'base64'))
      : Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    if (bin.length !== 36) return false;
    let crc = 0;
    for (let i = 0; i < 34; i++) {
      crc ^= bin[i] << 8;
      for (let b = 0; b < 8; b++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    const expectedHi = (crc >> 8) & 0xff;
    const expectedLo = crc & 0xff;
    return bin[34] === expectedHi && bin[35] === expectedLo;
  } catch {
    return false;
  }
}

const XRP_ALPHABET = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';

export function validateCryptoAddress(address: string, network: string): { valid: boolean; error?: string } {
  const clean = address.trim();
  const net = network.toLowerCase();

  if (!clean) {
    return { valid: false, error: 'Adresse requise' };
  }
  if (net.includes('tron') || net === 'trx') {
    const ok = /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(clean) && verifyBase58Check(clean, 0x41);
    return ok
      ? { valid: true }
      : { valid: false, error: 'Adresse TRON invalide (format T... + somme de contrôle Base58Check)' };
  }
  if (net.includes('ethereum') || net.includes('erc20') || net.includes('polygon') || net.includes('bsc') || net.includes('bep20')) {
    const ok = /^0x[0-9a-fA-F]{40}$/.test(clean);
    return ok
      ? { valid: true }
      : { valid: false, error: 'Adresse EVM / BSC invalide (0x suivi de 40 caractères hexadécimaux)' };
  }
  if (net.includes('solana') || net === 'sol') {
    const decoded = decodeBase58(clean);
    const ok = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean) && decoded !== null && decoded.length === 32;
    return ok
      ? { valid: true }
      : { valid: false, error: 'Adresse Solana invalide (clé publique Ed25519 32 octets Base58)' };
  }
  if (net.includes('ton')) {
    const ok = verifyTonFriendlyAddress(clean) || /^-?\d:[0-9a-fA-F]{64}$/.test(clean);
    return ok
      ? { valid: true }
      : { valid: false, error: 'Adresse TON invalide (EQ.../UQ... avec CRC16 valide ou format brut)' };
  }
  if (net.includes('ripple') || net.includes('xrp')) {
    const ok = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(clean) && verifyBase58Check(clean, 0x00, XRP_ALPHABET);
    return ok
      ? { valid: true }
      : { valid: false, error: 'Adresse Ripple (XRP) invalide (somme de contrôle Base58Check)' };
  }
  if (net.includes('doge')) {
    const ok = /^D[5-9A-HJ-NP-U][1-9A-HJ-NP-Za-km-z]{32}$/.test(clean) && verifyBase58Check(clean, 0x1e);
    return ok
      ? { valid: true }
      : { valid: false, error: 'Adresse Dogecoin invalide (somme de contrôle Base58Check)' };
  }
  return { valid: false, error: 'Réseau non supporté' };
}

export function validateOrder(input: { kind: unknown; amount?: unknown; asset: unknown }) {
  if (!['buy', 'sell'].includes(String(input.kind))) {
    throw new Error('Type d’opération invalide (seuls Achat et Vente sont autorisés)');
  }
  if (
    input.kind === 'buy' &&
    (typeof input.amount !== 'number' || !Number.isSafeInteger(input.amount) || input.amount < 500 || input.amount > 5_000_000)
  ) {
    throw new Error('Montant invalide (500–5 000 000 XOF)');
  }
  if (!ASSETS.some(a => a.symbol === input.asset)) {
    throw new Error('Actif source indisponible');
  }
  return true;
}
