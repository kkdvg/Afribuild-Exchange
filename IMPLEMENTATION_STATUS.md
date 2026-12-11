# Suivi de mise en œuvre Afribuild-Exchange

Ce suivi est lié au cahier des charges V3. Aucune opération réelle avec fonds n’est autorisée tant que `REAL_OPERATIONS_ENABLED=false` et que les partenaires agréés ne sont pas intégrés.

## État des modules fonctionnels

| Référence | État | Détails & travail restant |
|---|---|---|
| M01 Comptes et authentification | Partiel | Inscription avec vérification OTP obligatoire, connexion mot de passe + TOTP MFA, sessions 15 min + refresh token et révocation globale présents ; fournisseur SMS/e-mail de production à brancher via `OTP_PROVIDER_URL`. |
| M02 Profil, KYC/KYB et conformité | Partiel | Parcours KYC manuel : informations légales, consentement, recto/verso/selfie chiffrés, revue et décisions auditées, blocage des ordres réels sans statut vérifié ; liveness automatisée, PEP/sanctions, politique de conservation et revue juridique à finaliser. |
| M03 Actifs et réseaux | Partiel | Catalogue : GRAM sur le réseau TON et USDT par réseau (TRON, BEP20, TON, Solana), avec validation d’adresse et réseau conservé sur devis/ordres ; connecteurs de surveillance et d’exécution on-chain à brancher avant opérations réelles. |
| M04 Adresses externes | Partiel | Validation syntaxique + sommes de contrôle Base58Check (TRON, XRP, DOGE), Ed25519 (Solana), CRC16 (TON) et champ Mémo/Tag XRP & TON présents ; whitelist et alertes de changement à faire. |
| M05 Prix, devis et liquidité | Partiel | Flux de prix marché en direct (CoinGecko/CryptoCompare -> XOF), devis serveur en `bigint` prenant en compte les frais réels par moyen de paiement (`feePercent`) et le spread transparent. |
| M06 Achat crypto | Partiel | Authentification obligatoire, devis vérifié, récapitulatif et suivi par étapes + instructions Mobile Money ; adaptateur de paiement Mobile Money à brancher. |
| M07 Vente crypto | Partiel | Validation et suivi ; adresses de dépôt réelles issues de la configuration serveur (`DEPOSIT_ADDRESS_*`), sans génération aléatoire factice. |
| M08 Swap crypto | Exclu | Les échanges crypto contre crypto (swap) sont exclus du périmètre produit. |
| M09 Paiements fiat | Partiel | Webhook HMAC avec contrôle d’horodatage (5 min) et gestion stricte des erreurs 409/404/500 ; connecteurs opérateurs à intégrer. |
| M10–M19 Autres modules | Partiel | Ledger double entrée, audit logs append-only, console admin sécurisée (MFA + `user_roles`, sans fallback fictif, tri DESC + pagination), tests unitaires et CI. |
