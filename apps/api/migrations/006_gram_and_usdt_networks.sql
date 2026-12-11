-- TON's native coin has been renamed to Gram (GRAM); the network remains TON.
INSERT INTO networks(id, name, enabled, confirmations)
VALUES
  ('bsc', 'BNB Smart Chain (BEP20)', false, 15),
  ('ton', 'TON', false, 1),
  ('solana', 'Solana', false, 32)
ON CONFLICT(id) DO NOTHING;

UPDATE assets
SET symbol='GRAM', name='Gram'
WHERE id='TON:ton' AND symbol='TON';

INSERT INTO assets(id, symbol, name, decimals, network_id, contract_address, enabled)
VALUES
  ('USDT:bsc', 'USDT', 'USDT BEP20 (Binance-Peg)', 18, 'bsc', '0x55d398326f99059fF775485246999027B3197955', false),
  ('USDT:ton', 'USDT', 'USDT TON Jetton', 6, 'ton', 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', false),
  ('USDT:solana', 'USDT', 'USDT Solana', 6, 'solana', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', false)
ON CONFLICT(id) DO UPDATE SET
  name=EXCLUDED.name,
  decimals=EXCLUDED.decimals,
  contract_address=EXCLUDED.contract_address;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS source_network TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS crypto_network TEXT;

UPDATE quotes SET source_network=CASE source_asset
  WHEN 'USDT' THEN 'TRON'
  WHEN 'USDC' THEN 'Solana'
  WHEN 'SOL' THEN 'Solana'
  WHEN 'TON' THEN 'TON'
  WHEN 'GRAM' THEN 'TON'
  WHEN 'BNB' THEN 'BSC'
  WHEN 'TRX' THEN 'TRON'
  WHEN 'XRP' THEN 'Ripple'
  WHEN 'DOGE' THEN 'Dogecoin'
  ELSE 'TRON'
END
WHERE source_network IS NULL;

UPDATE orders SET crypto_network=CASE crypto_asset
  WHEN 'USDT' THEN 'TRON'
  WHEN 'USDC' THEN 'Solana'
  WHEN 'SOL' THEN 'Solana'
  WHEN 'TON' THEN 'TON'
  WHEN 'GRAM' THEN 'TON'
  WHEN 'BNB' THEN 'BSC'
  WHEN 'TRX' THEN 'TRON'
  WHEN 'XRP' THEN 'Ripple'
  WHEN 'DOGE' THEN 'Dogecoin'
  ELSE 'TRON'
END
WHERE crypto_network IS NULL;
