import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import React from 'react';

export type Language = 'fr' | 'en';

export const translations = {
  fr: {
    brand: 'Afribuild-Exchange',
    brandShort: 'Afribuild',
    marketTogo: 'AFRIQUE · XOF',
    secureMode: 'Mode sécurisé',
    navHome: 'Accueil',
    navTrade: 'Échanger',
    navBuy: 'Acheter',
    navSell: 'Vendre',
    navSwap: 'Swap',
    navActivity: 'Activité',
    navSettings: 'Paramètres',
    navSupport: 'Aide',
    navAccount: 'Compte',
    navAdmin: 'Console d’équipe',
    menu: 'MENU',
    secureSpace: 'LIVRAISON DIRECTE',
    secureSpaceDesc: 'Vos achats sont envoyés directement vers votre wallet externe. Vérifiez toujours l’adresse et le réseau.',

    greetingTitle: 'Bonjour, bienvenue.',
    greetingSub: 'Achetez, vendez et échangez vos cryptos en toute clarté.',
    heroBadge: 'COMPTOIR CRYPTO AFRIQUE',
    heroTitle: 'La crypto en Afrique,\nen toute confiance.',
    heroSub: 'Achetez avec Wave, Moov, MTN MoMo ou Orange Money, et vendez vos cryptos directement vers votre compte mobile.',
    btnStart: 'Commencer',
    todayMarket: 'Le marché aujourd’hui',
    marketSubDemo: 'Cours du marché en direct (ordres en simulation)',
    marketSubLive: 'Cours du marché en direct',
    modeTagDemo: 'SIMULATION',
    modeTagLive: 'EN DIRECT',

    btnCreateOrder: 'Créer un ordre',
    btnConfirmOrder: 'Confirmer la transaction',
    btnSignIn: 'Se connecter',
    disclaimerDemo: 'Mode simulation : aucune exécution réelle ni débit de fonds n’est effectué.',
    disclaimerLive: 'Opération réelle soumise à vérification de paiement et confirmation blockchain.',
    verifyAddressNotice: 'Vérifiez scrupuleusement l’adresse et le réseau. Les transactions blockchain sont irréversibles.',
    depositAddressNotice: 'L’adresse de dépôt sera communiquée uniquement après activation des opérations réelles.',

    activityTitle: 'Vos opérations',
    activityEmptyTitle: 'Aucune transaction pour le moment',
    activityEmptyDesc: 'Vos ordres d’achat et de vente apparaîtront ici avec leur suivi étape par étape.',
    orderId: 'Ordre',
    orderStatus: 'Statut',
    orderType: 'Type',
    orderReceipt: 'Suivi & Reçu',

    supportCategory: 'Catégorie de la demande',
    supportCategoryGeneral: 'Question générale',
    supportCategoryPayment: 'Problème de paiement Mobile Money',
    supportCategoryBlockchain: 'Confirmation blockchain en attente',
    supportCategoryKyc: 'Vérification d’identité (KYC)',
    supportMessagePlaceholder: 'Décrivez votre problème en indiquant vos références d’ordre le cas échéant…',
    btnCreateTicket: 'Envoyer ma demande',
    ticketCreatedNotice: 'Ticket d’assistance créé avec succès :',

    btnRequestKyc: 'Soumettre une vérification KYC',
    btnSetupMfa: 'Activer la double authentification (TOTP)',
    mfaInputCode: 'Code à 6 chiffres généré',
    btnConfirmMfa: 'Valider la 2FA',
    teamPortalLink: 'Console d’équipe (Opérations)',

    adminTitle: 'Console d’opérations Afribuild-Exchange',
    adminWarning: 'Accès restreint. Double authentification (2FA) et justification écrite obligatoires pour chaque décision.',

    authLoginTitle: 'Connexion rapide',
    authPhoneOrEmail: 'Connectez-vous avec votre téléphone ou email',
    btnSendOtp: 'Recevoir le code OTP',
    btnVerifyOtp: 'Vérifier et entrer',
    authCodePlaceholder: 'Code OTP à 6 chiffres',
    authTotpPlaceholder: 'Code de sécurité 2FA (6 chiffres)',
    authSwitchMode: 'Modifier l’identifiant',
    otpSentNotice: 'Code de vérification envoyé. Saisissez les 6 chiffres reçus.',

    language: 'Langue',
    inviteFriendsTitle: 'Inviter des amis',
    inviteFriendsDesc: 'Partagez votre lien et gagnez des points AFEX',
    referralBadge: 'AFEX',
    referralTitle: 'Inviter des amis & AFEX',
    referralBalanceLabel: 'Solde AFEX gagné',
    referralValueUnavailable: 'Valeur : ...... (indisponible pour l’instant)',
    referralLinkLabel: 'Votre lien de parrainage',
    referralCodeLabel: 'Votre code de parrainage',
    referralCopyLink: 'Copier le lien',
    referralCopied: 'Lien copié !',
    referralShare: 'Partager',
    referralRulesTitle: 'Comment gagner des AFEX ?',
    referralRuleSignup: '+30 AFEX à chaque fois qu’un ami utilise votre code ou lien',
    referralRuleOperation: '+50 AFEX lorsqu’un filleul réalise une opération d’au moins 10 $',
    referralHistoryTitle: 'Vos parrainages',
    referralEmpty: 'Aucun filleul pour le moment. Partagez votre lien pour commencer à cumuler des AFEX.',
  },
  en: {
    brand: 'Afribuild-Exchange',
    brandShort: 'Afribuild',
    marketTogo: 'AFRICA · XOF',
    secureMode: 'Secure mode',
    navHome: 'Home',
    navTrade: 'Trade',
    navBuy: 'Buy',
    navSell: 'Sell',
    navSwap: 'Swap',
    navActivity: 'Activity',
    navSettings: 'Settings',
    navSupport: 'Support',
    navAccount: 'Account',
    navAdmin: 'Team Console',
    menu: 'MENU',
    secureSpace: 'DIRECT WALLET DELIVERY',
    secureSpaceDesc: 'Purchased crypto is sent directly to your external wallet. Always double-check your address and network.',

    greetingTitle: 'Welcome back.',
    greetingSub: 'Buy, sell and swap crypto with full fee transparency.',
    heroBadge: 'AFRICA CRYPTO DESK',
    heroTitle: 'Crypto in Africa,\nsimple & transparent.',
    heroSub: 'Buy with Wave, Moov, MTN MoMo or Orange Money, and sell your crypto straight to mobile money.',
    btnStart: 'Get started',
    todayMarket: 'Today’s market',
    marketSubDemo: 'Live market rates (simulation orders)',
    marketSubLive: 'Live market rates',
    modeTagDemo: 'SIMULATION',
    modeTagLive: 'LIVE',

    btnCreateOrder: 'Create order',
    btnConfirmOrder: 'Confirm transaction',
    btnSignIn: 'Sign in',
    disclaimerDemo: 'Simulation mode: no real funds or blockchain transfers are executed.',
    disclaimerLive: 'Live operation subject to payment verification and on-chain confirmation.',
    verifyAddressNotice: 'Double-check your wallet address and network. Blockchain transactions are irreversible.',
    depositAddressNotice: 'Deposit addresses are issued only when live operations are enabled.',

    activityTitle: 'Your activity',
    activityEmptyTitle: 'No transactions yet',
    activityEmptyDesc: 'Your buy and sell orders will appear here with step-by-step tracking.',
    orderId: 'Order ID',
    orderStatus: 'Status',
    orderType: 'Type',
    orderReceipt: 'Tracking & Receipt',

    supportCategory: 'Request category',
    supportCategoryGeneral: 'General question',
    supportCategoryPayment: 'Mobile Money payment issue',
    supportCategoryBlockchain: 'Pending blockchain confirmation',
    supportCategoryKyc: 'Identity verification (KYC)',
    supportMessagePlaceholder: 'Describe your issue and include your order reference if applicable…',
    btnCreateTicket: 'Submit request',
    ticketCreatedNotice: 'Support ticket created successfully:',

    btnRequestKyc: 'Submit KYC verification',
    btnSetupMfa: 'Enable 2FA / TOTP authentication',
    mfaInputCode: '6-digit generated code',
    btnConfirmMfa: 'Confirm 2FA',
    teamPortalLink: 'Team Console (Operations)',

    adminTitle: 'Afribuild-Exchange Operations Console',
    adminWarning: 'Restricted area. Two-factor authentication (2FA) and written justification required for all actions.',

    authLoginTitle: 'Quick Sign In',
    authPhoneOrEmail: 'Sign in with your phone number or email',
    btnSendOtp: 'Send OTP code',
    btnVerifyOtp: 'Verify and continue',
    authCodePlaceholder: '6-digit OTP code',
    authTotpPlaceholder: '2FA security code (6 digits)',
    authSwitchMode: 'Change phone / email',
    otpSentNotice: 'Verification code dispatched. Enter the 6 digits received.',

    language: 'Language',
    inviteFriendsTitle: 'Invite friends',
    inviteFriendsDesc: 'Share your link and earn AFEX points',
    referralBadge: 'AFEX',
    referralTitle: 'Invite friends & AFEX',
    referralBalanceLabel: 'Earned AFEX balance',
    referralValueUnavailable: 'Value: ...... (unavailable for now)',
    referralLinkLabel: 'Your referral link',
    referralCodeLabel: 'Your referral code',
    referralCopyLink: 'Copy link',
    referralCopied: 'Link copied!',
    referralShare: 'Share',
    referralRulesTitle: 'How to earn AFEX',
    referralRuleSignup: '+30 AFEX each time your referral code or link is used',
    referralRuleOperation: '+50 AFEX when a referred user completes an operation worth at least $10',
    referralHistoryTitle: 'Your referrals',
    referralEmpty: 'No referrals yet. Share your link to start earning AFEX.',
  },
};

type I18nContextType = {
  lang: Language;
  setLang: (lang: Language) => void;
  t: typeof translations.fr;
};

const I18nContext = createContext<I18nContextType>({
  lang: 'fr',
  setLang: () => {},
  t: translations.fr,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Language>('fr');

  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const saved = window.localStorage.getItem('afribuild_lang') as Language;
        if (saved === 'fr' || saved === 'en') setLang(saved);
      }
    } catch {}
  }, []);

  function handleSetLang(newLang: Language) {
    setLang(newLang);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem('afribuild_lang', newLang);
      }
    } catch {}
  }

  return React.createElement(
    I18nContext.Provider,
    { value: { lang, setLang: handleSetLang, t: translations[lang] } },
    children
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
