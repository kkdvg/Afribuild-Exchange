# Afribuild-Exchange

Plateforme d’échange de crypto-actifs pour l’Afrique de l’Ouest (XOF) avec livraison directe vers wallet externe :
- **Achat de cryptos** via Wave, Moov, MTN MoMo et Orange Money.
- **Vente de cryptos** vers Mobile Money.
- **Prix du marché en direct** (cours CoinGecko / CryptoCompare convertis en XOF au taux fixe EUR/XOF BCEAO).

Interfaces partagées : **Site Web (Netlify)**, **Telegram Mini App (Vercel)** et **Application Mobile (Expo Android/iOS)** connectées à l’**API Express + PostgreSQL (Render)**.

---

## 1. Structure du projet

- `apps/app` — Application Expo Router multiplateforme (Web, Android, iOS, Telegram Mini App), bilingue FR/EN.
- `apps/api` — API Backend Express : authentification mot de passe + OTP + TOTP MFA, sessions courtes (15 min) avec refresh token, idempotence, webhooks HMAC horodatés, audit logs et double-entrée comptable.
- `apps/api/migrations` — Schéma relationnel PostgreSQL (utilisateurs, rôles internes, ordres, devis, ledger, rapprochements).
- `packages/core` — Logique métier commune : calculs en `bigint`, frais par méthode de paiement, validation des adresses et réseaux (USDT/TRON, BEP20, TON et Solana ; GRAM/TON ; USDC/SOL, SOL, BNB, TRX, XRP, DOGE).

---

## 2. Déploiement en production

### A. Backend & Base de données sur Render
1. Configurez une base **PostgreSQL** (sur Supabase, utilisez impérativement l’URL du **Connection Pooler IPv4** `pooler.supabase.com` car l’hôte direct `db.*.supabase.co` est IPv6-only et retourne `ENETUNREACH` sur Render).
2. Créez un **Web Service** Node.js :
   - **Build Command** : `npm ci && npm run typecheck && npm test`
   - **Start Command** : `npm run api:start`
3. Variables obligatoires (`NODE_ENV=production`) :
   - `NODE_ENV=production`
   - `DATABASE_URL` (URL IPv4 avec SSL activé ; laissez `DATABASE_SSL_REJECT_UNAUTHORIZED=true`)
   - `CORS_ORIGIN` : origines exactes séparées par des virgules (ex: `https://votre-site.netlify.app,https://votre-miniapp.vercel.app`)
   - `JWT_SECRET`, `OTP_SECRET`, `IP_HASH_SECRET` (chacun >= 32 caractères aléatoires)
   - `MFA_ENCRYPTION_KEY` (64 caractères hexadécimaux = 32 octets)
   - `KYC_DOCUMENT_ENCRYPTION_KEY` (64 caractères hexadécimaux = clé dédiée aux justificatifs d’identité)
   - `BACKOFFICE_USERNAME` et `BACKOFFICE_PASSWORD` (identifiants de la page d’administration)
   - `PAYMENT_RECEIVER_WAVE`, `PAYMENT_RECEIVER_MOOV`, `PAYMENT_RECEIVER_MOMO`, `PAYMENT_RECEIVER_ORANGE` et leurs variantes `PAYMENT_RECEIVER_NAME_*` (destinataires des achats Mobile Money ; requis avant achat réel)
   - `OTP_PROVIDER_URL` et `OTP_PROVIDER_TOKEN` (obligatoires en production pour envoyer les codes OTP de connexion)
   - `TELEGRAM_BOT_TOKEN` (pour la Mini App Telegram)
   - `SUPABASE_URL` et `SUPABASE_ANON_KEY` (pour valider les liens de confirmation e-mail sur l’API Render)
   - `REAL_OPERATIONS_ENABLED=false` (laisser `false` tant que les partenaires liquidité/Mobile Money ne sont pas branchés)
4. Migrations SQL :
   ```bash
   npm run migrate
   ```
5. Inscrivez au moins un compte utilisateur et activez-le. L’accès au back-office est contrôlé par `BACKOFFICE_USERNAME` et `BACKOFFICE_PASSWORD` dans Render ; aucun rôle `admin` n’est requis. Voir `docs/OPERATIONS.md`.

### B. Site Web sur Netlify (`netlify.toml`)
- **Base directory** : `/` (racine du dépôt)
- **Build command** : `npm run build:web`
- **Publish directory** : `dist` (synchronisé automatiquement depuis `apps/app/dist` via `copy-dist.js`)
- **Environment variable** : `EXPO_PUBLIC_API_URL=https://afribuild-exchange.onrender.com`

### C. Telegram Mini App sur Vercel (`vercel.json`)
- **Build command** : `npm run build:web`
- **Output directory** : `apps/app/dist`
- **Environment variable** : `EXPO_PUBLIC_API_URL=https://afribuild-exchange.onrender.com`
- Liez l’URL Vercel dans `@BotFather` (`/newapp`).

### D. Confirmation d’e-mail Supabase sur Render
- Configurez `SUPABASE_URL` (par exemple `https://<project-ref>.supabase.co`) et `SUPABASE_ANON_KEY` dans les variables d’environnement du service API Render. N’utilisez pas la clé `service_role`.
- Dans le modèle « Confirm signup » de Supabase Auth, faites pointer le lien vers l’API Render :
  ```html
  <a href="https://afribuild-exchange.onrender.com/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email">Confirmer mon adresse e-mail</a>
  ```
- La route `/auth/confirm` de l’API valide le jeton auprès de Supabase Auth et affiche le résultat. Ce parcours Supabase est distinct de la vérification par code e-mail Afribuild.

---

À l’inscription, l’API demande à Supabase Auth d’envoyer un lien de confirmation. Le compte reste en attente et aucune session n’est délivrée avant la confirmation de l’adresse. Le clic sur le lien active le compte Afribuild. Pour que l’e-mail parte, activez la confirmation d’e-mail du fournisseur **Email** dans Supabase, configurez un SMTP de production et autorisez `https://afribuild-exchange.onrender.com/auth/confirm` dans les URL de redirection. Définissez aussi `SUPABASE_EMAIL_REDIRECT_URL` sur cette adresse dans Render.

## 3. Commandes locales & Tests

```bash
npm run typecheck
npm test
npm run build:web
```
