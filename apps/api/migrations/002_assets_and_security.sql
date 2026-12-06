ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS refresh_token_hash TEXT UNIQUE;

INSERT INTO networks(id, name, enabled, confirmations) VALUES
  ('tron', 'TRON', false, 20),
  ('solana', 'Solana', false, 32),
  ('ton', 'TON', false, 1),
  ('bsc', 'BNB Smart Chain', false, 15),
  ('ripple', 'Ripple', false, 1),
  ('dogecoin', 'Dogecoin', false, 6)
ON CONFLICT(id) DO NOTHING;

UPDATE assets SET enabled = false WHERE symbol IN ('BTC', 'ETH');

INSERT INTO assets(id, symbol, name, decimals, network_id, enabled) VALUES
  ('USDT:tron', 'USDT', 'Tether TRC-20', 6, 'tron', false),
  ('USDC:solana', 'USDC', 'USD Coin', 6, 'solana', false),
  ('SOL:solana', 'SOL', 'Solana', 9, 'solana', false),
  ('TON:ton', 'TON', 'Toncoin', 9, 'ton', false),
  ('BNB:bsc', 'BNB', 'BNB Smart Chain', 18, 'bsc', false),
  ('TRX:tron', 'TRX', 'TRON', 6, 'tron', false),
  ('XRP:ripple', 'XRP', 'Ripple', 6, 'ripple', false),
  ('DOGE:dogecoin', 'DOGE', 'Dogecoin', 8, 'dogecoin', false)
ON CONFLICT(id) DO NOTHING;
