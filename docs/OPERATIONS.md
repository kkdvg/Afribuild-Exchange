# Configuration opérationnelle (développement)

## Accès au backoffice

Configurez `BACKOFFICE_USERNAME` et `BACKOFFICE_PASSWORD` dans les variables d’environnement du service API Render. Ces identifiants ouvrent une session dédiée au backoffice, qui n’est pas conservée dans le navigateur après sa fermeture. L’API associe cette session au premier compte utilisateur actif ayant le rôle `admin` afin de conserver l’attribution des actions dans l’audit. Un administrateur doit donc déjà exister dans `user_roles`. Gardez le mot de passe long, unique et secret.

## Créer le premier compte interne

Inscris d’abord un compte depuis l’application en mode développement, puis retrouve son UUID par son e-mail ou téléphone. Attribue uniquement le rôle nécessaire via une connexion PostgreSQL protégée :

```sql
INSERT INTO user_roles(user_id, role)
SELECT id, 'supervisor' FROM users WHERE email = 'operateur@exemple.test'
ON CONFLICT (user_id, role) DO NOTHING;
```

L’attribution de rôles est volontairement absente de l’API publique. Les accès internes doivent être octroyés hors bande par un administrateur de base de données, journalisés et revus régulièrement.

## Accès partenaires

Les tables de partenaires et de fournisseurs sont des registres, pas des connecteurs. Un prestataire ne peut être utilisé qu’après développement et revue de son adaptateur, vérification de sa signature, gestion des doublons et contrat/licence vérifiés. La réception de webhook de paiement requiert un secret `PAYMENT_WEBHOOK_SECRET_<NOM>` et n’entraîne pas à elle seule l’envoi de crypto ni un paiement sortant.

## Limites de l’état actuel

### Revue manuelle KYC

Le parcours KYC collecte le nom légal, la date de naissance, le pays du compte, le type de pièce, le recto, le verso et un selfie. L’envoi exige le consentement de l’utilisateur. Les photos sont chiffrées avec AES-256-GCM dans PostgreSQL ; configurez `KYC_DOCUMENT_ENCRYPTION_KEY` avec une clé hexadécimale dédiée de 32 octets, distincte des autres secrets. Sans cette clé, l’API de production refuse la création d’un dossier.

Les rôles `compliance`, `supervisor` et `admin` peuvent consulter les pièces dans le back-office. Chaque consultation et chaque décision exige un motif et est inscrite dans l’audit. Une validation est refusée si le recto, le verso ou le selfie manque. Tant que les opérations réelles sont activées, une commande réelle exige un dossier `VERIFIED` non expiré.

Ce parcours est une revue manuelle : le selfie n’est pas une preuve de liveness automatisée, et aucun filtrage PEP/sanctions n’est connecté. Avant toute donnée client réelle, définissez et validez les procédures de revue, la politique de conservation/suppression, la réponse aux incidents, les sauvegardes chiffrées et le cadre légal applicable. Les migrations doivent être appliquées avec `npm run migrate`.

Les codes OTP sont émis dans le terminal en développement. Un fournisseur de délivrabilité, les procédures d’incident, la politique de rétention, l’anonymisation et la revue juridique restent à finaliser avant un pilote réel.

### Réseaux crypto

Le catalogue distingue USDT sur TRON, BEP20, TON et Solana ; les devis et ordres conservent le réseau choisi. La pièce BEP20 cataloguée est le jeton Binance-Peg BSC-USD (18 décimales). Pour les ventes, les adresses de dépôt sont configurées par réseau (`DEPOSIT_ADDRESS_USDT_TRON`, `DEPOSIT_ADDRESS_USDT_BEP20`, `DEPOSIT_ADDRESS_USDT_TON`, `DEPOSIT_ADDRESS_USDT_SOLANA`). Le nom du jeton natif est GRAM ; TON reste le nom du réseau. Les intégrations de surveillance et d’exécution on-chain restent à configurer avant d’activer des flux réels.
