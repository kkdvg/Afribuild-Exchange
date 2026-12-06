# Suivi de mise en œuvre Afribuild-Exchange

Ce suivi est lié au cahier des charges V3. Aucune opération réelle avec fonds n’est autorisée tant que `REAL_OPERATIONS_ENABLED=false` et que les partenaires agréés ne sont pas intégrés.

## État des modules fonctionnels

| Référence | État | Détails & travail restant |
|---|---|---|
| M01 Comptes et authentification | Partiel | Inscription avec vérification OTP obligatoire, connexion mot de passe + TOTP MFA, sessions 15 min + refresh token et révocation globale présents ; fournisseur SMS/e-mail de production à brancher via `OTP_PROVIDER_URL`. |
| M02 Profil, KYC/KYB et conformité | Partiel | Dossiers et décisions manuelles enregistrés ; prestataire documentaire/liveness et sanctions/PEP à connecter. |
| M03 Actifs et réseaux | Partiel | Catalogue aligné (USDT TRC-20, USDC Solana, SOL, TON, BNB, TRX, XRP, DOGE) et migrations `001`/`002` ; flux de prix temps réel à connecter. |
| M04 Adresses externes | Partiel | Validation syntaxique + sommes de contrôle Base58Check (TRON, XRP, DOGE), Ed25519 (Solana), CRC16 (TON) et champ Mémo/Tag XRP & TON présents ; whitelist et alertes de changement à faire. |
| M05 Prix, devis et liquidité | Partiel | Devis serveur en `bigint` prenant en compte les frais réels par moyen de paiement (`feePercent`) et le spread transparent ; sources de prix temps réel à brancher. |
| M06 Achat crypto | Partiel | Authentification obligatoire, devis vérifié, récapitulatif et suivi par étapes + instructions Mobile Money ; adaptateur de paiement Mobile Money à brancher. |
| M07 Vente crypto | Partiel | Validation et suivi ; adresses de dépôt réelles issues de la configuration serveur (`DEPOSIT_ADDRESS_*`), sans génération aléatoire factice. |
| M08 Swap crypto | Prototype | Interface et devis disponibles en mode simulation ; liquidité et exécution partenaire à intégrer avant activation réelle. |
| M09 Paiements fiat | Partiel | Webhook HMAC avec contrôle d’horodatage (5 min) et gestion stricte des erreurs 409/404/500 ; connecteurs opérateurs à intégrer. |
| M10–M19 Autres modules | Partiel | Ledger double entrée, audit logs append-only, console admin sécurisée (MFA + `user_roles`, sans fallback fictif, tri DESC + pagination), tests unitaires et CI. |
