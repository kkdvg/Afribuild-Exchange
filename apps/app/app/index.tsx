import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import {
  ASSETS,
  PAYMENT_METHODS,
  createQuote,
  createSellQuote,
  createSwapQuote,
  formatCrypto,
  formatXof,
  validateCryptoAddress,
  type Asset,
  type OrderKind,
  type PaymentMethod,
} from '@skalet/core';
import { C, styles as s } from '../src/styles';
import { useTelegram } from '../src/telegram';
import { API, AuthPanel, loadToken, refreshSessionToken, saveSessionTokens } from '../src/AuthPanel';
import { useI18n } from '../src/i18n';

type Tab = 'home' | 'trade' | 'activity' | 'settings';

function AssetVectorIcon({ asset, size = 18 }: { asset: Asset; size?: number }) {
  return (
    <Ionicons
      name={(asset.iconName as keyof typeof Ionicons.glyphMap) || 'ellipse-outline'}
      size={size}
      color={asset.badgeColor}
    />
  );
}

function getStatusBadgeStyle(status: string): { bg: string; fg: string; label: string } {
  switch (status) {
    case 'COMPLETED':
      return { bg: C.greenLight, fg: C.green, label: 'Terminé' };
    case 'PAYMENT_DETECTED':
    case 'CRYPTO_DETECTED':
    case 'EXECUTING':
      return { bg: C.blueLight, fg: C.blue, label: status === 'EXECUTING' ? 'Exécution' : 'Fonds détectés' };
    case 'FAILED':
    case 'CANCELLED':
    case 'EXPIRED':
    case 'REFUNDED':
      return { bg: C.dangerLight, fg: C.danger, label: status };
    case 'AWAITING_PAYMENT':
      return { bg: C.goldLight, fg: C.gold, label: 'Attente paiement' };
    case 'AWAITING_CRYPTO':
      return { bg: C.goldLight, fg: C.gold, label: 'Attente dépôt' };
    case 'UNDER_REVIEW':
      return { bg: C.purpleLight, fg: C.purple, label: 'Vérification' };
    default:
      return { bg: C.goldLight, fg: C.gold, label: status || 'DRAFT' };
  }
}

function getStepIndex(status: string): number {
  if (status === 'COMPLETED') return 4;
  if (status === 'EXECUTING' || status === 'UNDER_REVIEW') return 3;
  if (status === 'PAYMENT_DETECTED' || status === 'CRYPTO_DETECTED') return 2;
  return 1;
}

export default function Home() {
  const router = useRouter();
  const { lang, setLang, t } = useI18n();
  const [tab, setTab] = useState<Tab>('home');
  const [kind, setKind] = useState<OrderKind>('buy');

  // Server capability & permissions
  const [realOperations, setRealOperations] = useState(false);
  const [isInternal, setIsInternal] = useState(false);
  const [userDisplayName, setUserDisplayName] = useState<string | null>(null);

  // Selected Assets & Providers
  const [selectedAsset, setSelectedAsset] = useState<Asset>(ASSETS[0]);
  const [targetAsset, setTargetAsset] = useState<Asset>(ASSETS[1]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(PAYMENT_METHODS[0]);
  const [assetPickerTarget, setAssetPickerTarget] = useState<'source' | 'target' | null>(null);

  // Form inputs
  const [amountFiat, setAmountFiat] = useState('25000');
  const [cryptoAmount, setCryptoAmount] = useState('50');
  const [swapSourceAmount, setSwapSourceAmount] = useState('50');
  const [receiveAddress, setReceiveAddress] = useState('');
  const [receiveMemo, setReceiveMemo] = useState('');
  const [payoutPhone, setPayoutPhone] = useState('+228 ');
  const [payoutName, setPayoutName] = useState('');

  // States & Statuses
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [orders, setOrders] = useState<Record<string, any>[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<Record<string, any> | null>(null);
  const [activityFilter, setActivityFilter] = useState<'all' | 'buy' | 'sell' | 'swap'>('all');

  // Settings Accordion State
  const [expandedSetting, setExpandedSetting] = useState<'kyc' | 'mfa' | 'support' | 'auth' | null>(null);

  // Support
  const [ticketCategory, setTicketCategory] = useState('GENERAL');
  const [ticketMessage, setTicketMessage] = useState('');
  const [ticketNotice, setTicketNotice] = useState('');
  const [ticketBusy, setTicketBusy] = useState(false);

  // Account & Security
  const [kycStatus, setKycStatus] = useState('NOT_SUBMITTED');
  const [kycBusy, setKycBusy] = useState(false);
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaSecret, setMfaSecret] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaNotice, setMfaNotice] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);

  const idempotencyKey = useRef<string | null>(null);
  const quoteAttempt = useRef<{ id?: string; expiresAt?: string } | null>(null);
  const { width } = useWindowDimensions();
  const isWide = width >= 900;
  const isCompactMobile = width < 430;
  const telegram = useTelegram();

  const navItems: {
    tab: Tab;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
  }[] = useMemo(
    () => [
      { tab: 'home', label: t.navHome, icon: 'home-outline', activeIcon: 'home' },
      { tab: 'trade', label: t.navTrade, icon: 'swap-horizontal-outline', activeIcon: 'swap-horizontal' },
      { tab: 'activity', label: t.navActivity, icon: 'receipt-outline', activeIcon: 'receipt' },
      { tab: 'settings', label: t.navSettings, icon: 'settings-outline', activeIcon: 'settings' },
    ],
    [t]
  );

  const authFetch = useCallback(
    async (path: string, init: RequestInit = {}): Promise<Response> => {
      const currentToken = token || (await loadToken());
      const headers: Record<string, string> = {
        ...(init.headers as Record<string, string>),
      };
      if (currentToken) headers.Authorization = `Bearer ${currentToken}`;

      let res = await fetch(`${API}${path}`, { ...init, headers });
      if (res.status === 401 && currentToken) {
        const refreshed = await refreshSessionToken();
        if (refreshed) {
          setToken(refreshed);
          headers.Authorization = `Bearer ${refreshed}`;
          res = await fetch(`${API}${path}`, { ...init, headers });
        } else {
          setToken(null);
          setIsInternal(false);
        }
      }
      return res;
    },
    [token]
  );

  const amountNumber = useMemo(
    () => Math.max(0, Number(amountFiat.replace(/\s+/g, '').replace(',', '.')) || 0),
    [amountFiat]
  );

  const activeMode: 'demo' | 'live' = realOperations ? 'live' : 'demo';

  // Live quote computation with selected payment method fee
  const liveQuote = useMemo(() => {
    try {
      if (kind === 'buy') {
        return amountNumber >= 1000
          ? createQuote('buy', amountNumber, selectedAsset, paymentMethod.feePercent, activeMode)
          : null;
      } else if (kind === 'sell') {
        return createSellQuote(cryptoAmount, selectedAsset, paymentMethod.feePercent, activeMode);
      } else {
        return createSwapQuote(swapSourceAmount, selectedAsset, targetAsset, activeMode);
      }
    } catch {
      return null;
    }
  }, [kind, amountNumber, cryptoAmount, swapSourceAmount, selectedAsset, targetAsset, paymentMethod.feePercent, activeMode]);

  const destinationAsset = kind === 'swap' ? targetAsset : selectedAsset;

  const addressValidation = useMemo(() => {
    if (kind === 'buy' || kind === 'swap') {
      return receiveAddress.trim() ? validateCryptoAddress(receiveAddress, destinationAsset.network) : null;
    }
    return null;
  }, [kind, receiveAddress, destinationAsset.network]);

  // Helper explaining why CTA is disabled
  const disabledReason = useMemo(() => {
    if (!liveQuote) {
      return kind === 'buy'
        ? 'Indiquez un montant minimum de 1 000 XOF.'
        : 'Indiquez un montant crypto valide supérieur à 0.';
    }
    if (kind === 'buy' || kind === 'swap') {
      if (!receiveAddress.trim()) {
        return `Saisissez votre adresse de réception ${destinationAsset.symbol} (${destinationAsset.network}).`;
      }
      if (addressValidation && !addressValidation.valid) {
        return addressValidation.error || 'Adresse de réception invalide.';
      }
    }
    if (kind === 'sell') {
      const cleanPhone = payoutPhone.replace(/\s+/g, '');
      if (cleanPhone.length < 8) {
        return 'Renseignez un numéro Mobile Money valide (+228...).';
      }
    }
    return null;
  }, [liveQuote, kind, receiveAddress, destinationAsset, addressValidation, payoutPhone]);

  useEffect(() => {
    quoteAttempt.current = null;
    idempotencyKey.current = null;
    setNotice(null);
    if (kind === 'swap' && selectedAsset.symbol === targetAsset.symbol) {
      setTargetAsset(ASSETS.find(a => a.symbol !== selectedAsset.symbol) || ASSETS[1]);
    }
  }, [kind, selectedAsset, targetAsset]);

  // Load saved token & server health capability
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await loadToken();
        if (saved && !cancelled) setToken(saved);
      } catch {}
      try {
        const r = await fetch(`${API}/health`);
        if (r.ok && !cancelled) {
          const d = await r.json();
          setRealOperations(!!d.realOperations);
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Telegram Mini App auto-auth
  useEffect(() => {
    if (!telegram.initData) return;
    void fetch(`${API}/v1/telegram/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: telegram.initData }),
    })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(async d => {
        await saveSessionTokens(d.accessToken, d.refreshToken || null);
        setToken(d.accessToken);
      })
      .catch(() => setNotice({ text: 'Authentification Telegram indisponible', type: 'error' }));
  }, [telegram.initData]);

  // Fetch /v1/me profile & internal role check whenever token changes
  useEffect(() => {
    if (!token) {
      setIsInternal(false);
      setUserDisplayName(null);
      setMfaEnabled(false);
      return;
    }
    let cancelled = false;
    void authFetch('/v1/me')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!d || cancelled) return;
        setMfaEnabled(!!d.mfaEnabled);
        setIsInternal(!!d.isInternal);
        setUserDisplayName(d.user?.display_name || d.user?.phone || d.user?.email || null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, authFetch]);

  // Load orders when viewing Activity
  useEffect(() => {
    if (tab !== 'activity' || !token) return;
    void authFetch('/v1/orders')
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setOrders(d.items || []))
      .catch(() => setOrders([]));
  }, [tab, token, authFetch]);

  // Load KYC status when viewing Settings
  useEffect(() => {
    if (tab !== 'settings' || !token) return;
    void authFetch('/v1/kyc')
      .then(async k => {
        if (k.ok) {
          const d = await k.json();
          setKycStatus(d.cases?.[0]?.status || d.status || 'NOT_SUBMITTED');
        }
      })
      .catch(() => setKycStatus('NOT_CONFIGURED'));
  }, [tab, token, authFetch]);

  const handleOpenConfirm = useCallback(() => {
    setNotice(null);
    if (disabledReason) {
      setNotice({ text: disabledReason, type: 'error' });
      return;
    }
    setConfirmOpen(true);
  }, [disabledReason]);

  // Telegram native MainButton integration on Trade tab
  useEffect(() => {
    const mb = telegram.webApp?.MainButton;
    if (!telegram.inside || !mb) return;
    if (tab === 'trade' && !confirmOpen && !assetPickerTarget) {
      const label =
        kind === 'buy'
          ? `Acheter (${formatXof(amountNumber)} XOF)`
          : kind === 'sell'
          ? `Vendre ${selectedAsset.symbol}`
          : `Swapper ${selectedAsset.symbol} → ${targetAsset.symbol}`;
      mb.setText(label);
      if (disabledReason || busy) mb.disable();
      else mb.enable();
      mb.show();
      mb.onClick(handleOpenConfirm);
      return () => {
        mb.offClick(handleOpenConfirm);
        mb.hide();
      };
    } else {
      mb.hide();
    }
  }, [telegram, tab, confirmOpen, assetPickerTarget, kind, amountNumber, selectedAsset.symbol, targetAsset.symbol, disabledReason, busy, handleOpenConfirm]);

  async function submitOrder() {
    setConfirmOpen(false);
    setBusy(true);
    setNotice(null);

    if (disabledReason) {
      setNotice({ text: disabledReason, type: 'error' });
      setBusy(false);
      return;
    }

    if (!token) {
      setAuthRequired(true);
      setNotice({ text: 'Connectez-vous ou créez un compte pour confirmer votre ordre.', type: 'info' });
      setBusy(false);
      return;
    }

    try {
      const sameAttempt = quoteAttempt.current && Date.now() < Date.parse(quoteAttempt.current.expiresAt || '');
      let q = quoteAttempt.current;
      if (!sameAttempt) {
        const qres = await authFetch('/v1/quotes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind,
            amount: kind === 'buy' ? amountNumber : undefined,
            cryptoAmount: kind === 'sell' ? cryptoAmount : kind === 'swap' ? swapSourceAmount : undefined,
            asset: selectedAsset.symbol,
            targetAsset: kind === 'swap' ? targetAsset.symbol : undefined,
            paymentMethod: paymentMethod.id,
            country: 'TG',
          }),
        });
        q = await qres.json();
        if (!qres.ok) throw new Error((q as { error?: string }).error || 'Devis indisponible');
        quoteAttempt.current = q;
      }

      idempotencyKey.current ??= `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      const response = await authFetch('/v1/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey.current,
        },
        body: JSON.stringify({
          kind,
          amount: kind === 'buy' ? amountNumber : 0,
          cryptoAmount: kind === 'sell' ? cryptoAmount : kind === 'swap' ? swapSourceAmount : undefined,
          asset: selectedAsset.symbol,
          targetAsset: kind === 'swap' ? targetAsset.symbol : undefined,
          paymentMethod: paymentMethod.id,
          payoutPhone: kind === 'sell' ? payoutPhone : undefined,
          payoutName: kind === 'sell' ? payoutName : undefined,
          address: kind === 'buy' || kind === 'swap' ? receiveAddress.trim() : undefined,
          receiveMemo: (kind === 'buy' || kind === 'swap') && receiveMemo.trim() ? receiveMemo.trim() : undefined,
          mode: activeMode,
          quoteId: q?.id,
          channel: telegram.inside ? 'telegram' : Platform.OS === 'web' ? 'web' : 'android',
        }),
      });

      const data = await response.json();
      if (response.status === 401) {
        setAuthRequired(true);
        throw new Error('Connectez-vous pour enregistrer cet ordre.');
      }
      if (!response.ok) throw new Error(data.error || 'Ordre impossible à créer');

      setOrders(current => [data, ...current]);
      idempotencyKey.current = null;
      quoteAttempt.current = null;
      setSelectedOrder(data);

      setNotice({
        text: `Ordre ${String(data.id || '').slice(0, 8)} créé avec succès.`,
        type: 'success',
      });
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : 'Erreur de connexion', type: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const filteredOrders = useMemo(() => {
    if (activityFilter === 'all') return orders;
    return orders.filter(o => o.kind === activityFilter);
  }, [orders, activityFilter]);

  const formattedEstimate = useMemo(() => {
    if (!liveQuote) return '0';
    if (kind === 'sell') return formatXof(liveQuote.estimatedFiat || 0);
    const dec = kind === 'swap' ? targetAsset.displayDecimals : selectedAsset.displayDecimals;
    return formatCrypto(liveQuote.estimatedAsset, dec);
  }, [liveQuote, kind, targetAsset.displayDecimals, selectedAsset.displayDecimals]);

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={s.root}>
        {/* Topbar */}
        {!telegram.inside && (
          <View style={s.topbar}>
            <View style={s.brand}>
              <View style={s.logo}>
                <Text style={s.logoText}>A</Text>
              </View>
              <Text style={s.brandText} numberOfLines={1}>
                {isCompactMobile ? t.brandShort : t.brand}
              </Text>
            </View>

            <View style={s.topRight}>
              {!isCompactMobile && <Text style={s.market}>{t.marketTogo}</Text>}

              <View style={s.langSwitch}>
                <Pressable
                  onPress={() => setLang('fr')}
                  accessibilityRole="button"
                  accessibilityLabel="Passer en français"
                  style={[s.langButton, lang === 'fr' && s.langButtonActive]}
                >
                  <Text style={[s.langText, lang === 'fr' && s.langTextActive]}>FR</Text>
                </Pressable>
                <Pressable
                  onPress={() => setLang('en')}
                  accessibilityRole="button"
                  accessibilityLabel="Switch to English"
                  style={[s.langButton, lang === 'en' && s.langButtonActive]}
                >
                  <Text style={[s.langText, lang === 'en' && s.langTextActive]}>EN</Text>
                </Pressable>
              </View>

              <Pressable
                onPress={() => setTab('settings')}
                accessibilityRole="button"
                accessibilityLabel="Paramètres et profil"
                style={s.avatar}
              >
                <Text style={s.avatarText}>{token ? '✓' : 'A'}</Text>
              </Pressable>
            </View>
          </View>
        )}

        <View style={[s.shell, isWide && s.shellWide]}>
          {/* Desktop Sidebar */}
          {isWide && (
            <View style={s.sidebar}>
              <Text style={s.sideCaption}>{t.menu}</Text>
              {navItems.map(item => (
                <Pressable
                  key={item.tab}
                  onPress={() => setTab(item.tab)}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  style={[s.sideLink, tab === item.tab && s.sideLinkActive]}
                >
                  <Ionicons
                    name={tab === item.tab ? item.activeIcon : item.icon}
                    size={20}
                    color={tab === item.tab ? C.green : C.muted}
                  />
                  <Text style={[s.sideText, tab === item.tab && s.sideTextActive]}>{item.label}</Text>
                </Pressable>
              ))}

              <View style={s.sideBottom}>
                <Text style={s.sideCaption}>{t.secureSpace}</Text>
                <Text style={s.sideNote}>{t.secureSpaceDesc}</Text>
              </View>
            </View>
          )}

          {/* Main Scroll Content */}
          <ScrollView
            style={s.content}
            contentContainerStyle={[s.contentInner, isWide && s.contentWide]}
            showsVerticalScrollIndicator={false}
          >
            <View style={s.greeting}>
              <View>
                <Text style={s.eyebrow}>
                  {t.brand} · {t.marketTogo}
                </Text>
                <Text style={s.title}>
                  {tab === 'home'
                    ? t.greetingTitle
                    : tab === 'trade'
                    ? t.navTrade
                    : tab === 'activity'
                    ? t.activityTitle
                    : t.navSettings}
                </Text>
                <Text style={s.subtitle}>
                  {tab === 'home'
                    ? t.greetingSub
                    : tab === 'trade'
                    ? 'Consultez votre taux et vos frais avant de confirmer.'
                    : tab === 'activity'
                    ? 'Historique et suivi de vos opérations'
                    : 'Profil, sécurité, assistance & préférences'}
                </Text>
              </View>
            </View>

            {/* TAB: ACCUEIL */}
            {tab === 'home' && (
              <>
                <View style={s.hero}>
                  <View style={s.heroCopy}>
                    <View style={s.livePill}>
                      <View style={s.liveDot} />
                      <Text style={s.liveText}>{t.heroBadge}</Text>
                    </View>
                    <Text style={s.heroTitle}>{t.heroTitle}</Text>
                    <Text style={s.heroSub}>{t.heroSub}</Text>
                    <Pressable
                      style={s.primaryButton}
                      accessibilityRole="button"
                      accessibilityLabel={t.btnStart}
                      onPress={() => {
                        setKind('buy');
                        setTab('trade');
                      }}
                    >
                      <Text style={s.primaryButtonText}>{t.btnStart}</Text>
                      <Ionicons name="arrow-forward" size={18} color={C.limeDark} />
                    </Pressable>
                  </View>
                  <View style={s.heroArt}>
                    <View style={s.coinOuter}>
                      <View style={s.coinInner}>
                        <Text style={s.coinB}>₮</Text>
                      </View>
                    </View>
                  </View>
                </View>

                {/* Quick Actions */}
                <View style={s.quickActions}>
                  <Pressable
                    style={s.quickActionBtn}
                    accessibilityRole="button"
                    accessibilityLabel={t.navBuy}
                    onPress={() => {
                      setKind('buy');
                      setTab('trade');
                    }}
                  >
                    <View style={[s.quickActionIcon, { backgroundColor: C.greenLight }]}>
                      <Ionicons name="flash" size={19} color={C.green} />
                    </View>
                    <Text style={s.quickActionLabel}>{t.navBuy}</Text>
                  </Pressable>

                  <Pressable
                    style={s.quickActionBtn}
                    accessibilityRole="button"
                    accessibilityLabel={t.navSell}
                    onPress={() => {
                      setKind('sell');
                      setTab('trade');
                    }}
                  >
                    <View style={[s.quickActionIcon, { backgroundColor: C.goldLight }]}>
                      <Ionicons name="arrow-up-circle" size={19} color={C.gold} />
                    </View>
                    <Text style={s.quickActionLabel}>{t.navSell}</Text>
                  </Pressable>

                  <Pressable
                    style={s.quickActionBtn}
                    accessibilityRole="button"
                    accessibilityLabel={t.navSwap}
                    onPress={() => {
                      setKind('swap');
                      setTab('trade');
                    }}
                  >
                    <View style={[s.quickActionIcon, { backgroundColor: C.purpleLight }]}>
                      <Ionicons name="swap-horizontal" size={19} color={C.purple} />
                    </View>
                    <Text style={s.quickActionLabel}>{t.navSwap}</Text>
                  </Pressable>
                </View>

                {/* Market Assets Grid */}
                <View style={s.sectionHeader}>
                  <View>
                    <Text style={s.sectionTitle}>{t.todayMarket}</Text>
                    <Text style={s.sectionSub}>{realOperations ? t.marketSubLive : t.marketSubDemo}</Text>
                  </View>
                  <Text style={realOperations ? s.liveTagBadge : s.demoTag}>
                    {realOperations ? t.modeTagLive : t.modeTagDemo}
                  </Text>
                </View>

                <View style={s.marketGrid}>
                  {ASSETS.map(asset => (
                    <Pressable
                      key={asset.symbol}
                      style={s.assetCard}
                      accessibilityRole="button"
                      accessibilityLabel={`${asset.name}, ${formatXof(asset.priceXof)} FCFA`}
                      onPress={() => {
                        setSelectedAsset(asset);
                        setKind('buy');
                        setTab('trade');
                      }}
                    >
                      <View style={s.assetTop}>
                        <View style={[s.assetIcon, { backgroundColor: `${asset.badgeColor}18` }]}>
                          <AssetVectorIcon asset={asset} size={20} />
                        </View>
                        <View style={s.assetNetworkPill}>
                          <Text style={s.assetNetworkText}>{asset.network}</Text>
                        </View>
                      </View>
                      <Text style={s.assetName}>{asset.name}</Text>
                      <Text style={s.assetPrice}>
                        {formatXof(asset.priceXof)} <Text style={s.currency}>FCFA</Text>
                      </Text>
                      <Text style={s.assetSymbol}>{asset.symbol}</Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}

            {/* TAB: ÉCHANGER */}
            {tab === 'trade' && (
              <View style={isWide ? s.desktopTwoCol : undefined}>
                <View style={[s.tradeContainer, isWide && { flex: 1.25, maxWidth: 580 }]}>
                  {/* Segmented Controller */}
                  <View style={s.tradeSegment}>
                    <Pressable
                      onPress={() => setKind('buy')}
                      accessibilityRole="button"
                      style={[s.tradeSegmentBtn, kind === 'buy' && s.tradeSegmentBtnActive]}
                    >
                      <Ionicons name="flash" size={15} color={kind === 'buy' ? C.greenDark : C.muted} />
                      <Text style={[s.tradeSegmentText, kind === 'buy' && s.tradeSegmentTextActive]}>{t.navBuy}</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setKind('sell')}
                      accessibilityRole="button"
                      style={[s.tradeSegmentBtn, kind === 'sell' && s.tradeSegmentBtnActive]}
                    >
                      <Ionicons name="arrow-up-circle" size={15} color={kind === 'sell' ? C.greenDark : C.muted} />
                      <Text style={[s.tradeSegmentText, kind === 'sell' && s.tradeSegmentTextActive]}>{t.navSell}</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => setKind('swap')}
                      accessibilityRole="button"
                      style={[s.tradeSegmentBtn, kind === 'swap' && s.tradeSegmentBtnActive]}
                    >
                      <Ionicons name="swap-horizontal" size={15} color={kind === 'swap' ? C.greenDark : C.muted} />
                      <Text style={[s.tradeSegmentText, kind === 'swap' && s.tradeSegmentTextActive]}>{t.navSwap}</Text>
                    </Pressable>
                  </View>

                  {/* Exchange Card */}
                  <View style={s.tradeCard}>
                    {/* 1. PAY / SEND */}
                    <View style={s.swapBox}>
                      <View style={s.swapBoxHeader}>
                        <Text style={s.swapBoxLabel}>
                          {kind === 'buy' ? 'Vous payez' : kind === 'sell' ? 'Vous vendez' : 'Vous échangez'}
                        </Text>
                        <Text style={s.swapBoxBalance}>
                          {kind === 'buy' ? paymentMethod.name : `Réseau ${selectedAsset.network}`}
                        </Text>
                      </View>

                      <View style={s.swapBoxRow}>
                        {kind === 'buy' ? (
                          <TextInput
                            value={amountFiat}
                            onChangeText={v => {
                              setAmountFiat(v);
                              quoteAttempt.current = null;
                              idempotencyKey.current = null;
                            }}
                            keyboardType="number-pad"
                            style={s.swapAmountInput}
                            placeholder="25 000"
                            placeholderTextColor={C.mutedLight}
                            accessibilityLabel="Montant à payer en FCFA"
                          />
                        ) : kind === 'sell' ? (
                          <TextInput
                            value={cryptoAmount}
                            onChangeText={v => {
                              setCryptoAmount(v);
                              quoteAttempt.current = null;
                              idempotencyKey.current = null;
                            }}
                            keyboardType="decimal-pad"
                            style={s.swapAmountInput}
                            placeholder="50"
                            placeholderTextColor={C.mutedLight}
                            accessibilityLabel="Montant crypto à vendre"
                          />
                        ) : (
                          <TextInput
                            value={swapSourceAmount}
                            onChangeText={v => {
                              setSwapSourceAmount(v);
                              quoteAttempt.current = null;
                              idempotencyKey.current = null;
                            }}
                            keyboardType="decimal-pad"
                            style={s.swapAmountInput}
                            placeholder="50"
                            placeholderTextColor={C.mutedLight}
                            accessibilityLabel="Montant crypto à échanger"
                          />
                        )}

                        <Pressable
                          onPress={() => setAssetPickerTarget('source')}
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                          accessibilityRole="button"
                          accessibilityLabel="Choisir la monnaie source"
                          style={s.swapAssetPill}
                        >
                          {kind === 'buy' ? (
                            <>
                              <View style={[s.assetIconSmall, { backgroundColor: C.greenLight }]}>
                                <Text style={[s.swapAssetGlyph, { color: C.green, fontSize: 13 }]}>₣</Text>
                              </View>
                              <Text style={s.swapAssetSymbol}>XOF</Text>
                              <Ionicons name="chevron-down" size={14} color={C.muted} />
                            </>
                          ) : (
                            <>
                              <AssetVectorIcon asset={selectedAsset} size={16} />
                              <Text style={s.swapAssetSymbol}>{selectedAsset.symbol}</Text>
                              <Ionicons name="chevron-down" size={14} color={C.muted} />
                            </>
                          )}
                        </Pressable>
                      </View>

                      {kind === 'buy' && (
                        <View style={s.quickAmounts}>
                          {[10000, 25000, 50000, 100000].map(v => (
                            <Pressable
                              key={v}
                              onPress={() => {
                                setAmountFiat(String(v));
                                quoteAttempt.current = null;
                                idempotencyKey.current = null;
                              }}
                              style={[s.quickChip, amountNumber === v && s.quickChipSelected]}
                            >
                              <Text style={[s.quickText, amountNumber === v && s.quickTextSelected]}>
                                {formatXof(v)}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      )}
                    </View>

                    {/* Floating Swap Direction Button */}
                    <View style={s.swapDivider}>
                      <Pressable
                        onPress={() => {
                          if (kind === 'swap') {
                            const temp = selectedAsset;
                            setSelectedAsset(targetAsset);
                            setTargetAsset(temp);
                          } else if (kind === 'buy') {
                            setKind('sell');
                          } else {
                            setKind('buy');
                          }
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Inverser le sens de l’échange"
                        style={s.swapCircleBtn}
                      >
                        <Ionicons name="swap-vertical" size={18} color={C.green} />
                      </Pressable>
                    </View>

                    {/* 2. RECEIVE */}
                    <View style={s.swapBox}>
                      <View style={s.swapBoxHeader}>
                        <Text style={s.swapBoxLabel}>
                          {kind === 'sell' ? 'Vous recevez (net)' : 'Vous recevez (estimé)'}
                        </Text>
                        <Text style={s.swapBoxBalance}>
                          {kind === 'sell' ? paymentMethod.name : `Réseau ${destinationAsset.network}`}
                        </Text>
                      </View>

                      <View style={s.swapBoxRow}>
                        <Text style={s.swapAmountInput} numberOfLines={1}>
                          {formattedEstimate}
                        </Text>

                        <Pressable
                          onPress={() => setAssetPickerTarget('target')}
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                          accessibilityRole="button"
                          accessibilityLabel="Choisir la monnaie de réception"
                          style={s.swapAssetPill}
                        >
                          {kind === 'sell' ? (
                            <>
                              <View style={[s.assetIconSmall, { backgroundColor: C.greenLight }]}>
                                <Text style={[s.swapAssetGlyph, { color: C.green, fontSize: 13 }]}>₣</Text>
                              </View>
                              <Text style={s.swapAssetSymbol}>XOF</Text>
                              <Ionicons name="chevron-down" size={14} color={C.muted} />
                            </>
                          ) : (
                            <>
                              <AssetVectorIcon asset={destinationAsset} size={16} />
                              <Text style={s.swapAssetSymbol}>{destinationAsset.symbol}</Text>
                              <Ionicons name="chevron-down" size={14} color={C.muted} />
                            </>
                          )}
                        </Pressable>
                      </View>
                    </View>

                    {/* 3. PAYMENT & RECIPIENT DETAILS */}
                    <View style={{ marginTop: 14 }}>
                      {(kind === 'buy' || kind === 'sell') && (
                        <View style={{ marginBottom: 10 }}>
                          <Text style={s.selectorLabel}>
                            {kind === 'buy' ? 'Moyen de paiement' : 'Réception Mobile Money'}
                          </Text>
                          <View style={s.chipGroup}>
                            {PAYMENT_METHODS.map(method => (
                              <Pressable
                                key={method.id}
                                onPress={() => setPaymentMethod(method)}
                                style={[s.chip, paymentMethod.id === method.id && s.chipSelected]}
                              >
                                <View style={[s.chipBadge, { backgroundColor: method.badgeColor }]} />
                                <Text style={[s.chipText, paymentMethod.id === method.id && s.chipTextSelected]}>
                                  {method.name} ({method.feePercent}%)
                                </Text>
                              </Pressable>
                            ))}
                          </View>
                        </View>
                      )}

                      {(kind === 'buy' || kind === 'swap') && (
                        <View>
                          <Text style={s.selectorLabel}>
                            Adresse de réception ({destinationAsset.symbol} · {destinationAsset.network})
                          </Text>
                          <TextInput
                            value={receiveAddress}
                            onChangeText={v => {
                              setReceiveAddress(v);
                              quoteAttempt.current = null;
                              idempotencyKey.current = null;
                            }}
                            autoCapitalize="none"
                            placeholder={`Collez votre adresse ${destinationAsset.symbol}`}
                            placeholderTextColor={C.mutedLight}
                            accessibilityLabel="Adresse crypto de réception"
                            style={s.addressInput}
                          />
                          {addressValidation && (
                            <Text
                              style={{
                                fontSize: 12,
                                color: addressValidation.valid ? C.green : C.danger,
                                marginTop: 5,
                                fontWeight: '700',
                              }}
                            >
                              {addressValidation.valid
                                ? '✓ Adresse et somme de contrôle valides'
                                : addressValidation.error}
                            </Text>
                          )}

                          {destinationAsset.requiresMemo && (
                            <View style={{ marginTop: 8 }}>
                              <Text style={s.selectorLabel}>
                                Mémo / Destination Tag ({destinationAsset.symbol} — si requis par votre wallet)
                              </Text>
                              <TextInput
                                value={receiveMemo}
                                onChangeText={setReceiveMemo}
                                autoCapitalize="none"
                                placeholder="Ex: 12345678 (laisser vide pour wallet personnel)"
                                placeholderTextColor={C.mutedLight}
                                accessibilityLabel="Mémo ou Tag de destination"
                                style={s.addressInput}
                              />
                            </View>
                          )}
                        </View>
                      )}

                      {kind === 'sell' && (
                        <View style={{ gap: 8 }}>
                          <View>
                            <Text style={s.selectorLabel}>Numéro Mobile Money (+228...)</Text>
                            <TextInput
                              value={payoutPhone}
                              onChangeText={setPayoutPhone}
                              keyboardType="phone-pad"
                              placeholder="+228 90 00 00 00"
                              placeholderTextColor={C.mutedLight}
                              accessibilityLabel="Numéro Mobile Money de réception"
                              style={s.addressInput}
                            />
                          </View>
                          <View>
                            <Text style={s.selectorLabel}>Nom du titulaire du compte</Text>
                            <TextInput
                              value={payoutName}
                              onChangeText={setPayoutName}
                              placeholder="Ex: Koffi Mensah"
                              placeholderTextColor={C.mutedLight}
                              accessibilityLabel="Nom du titulaire du compte"
                              style={s.addressInput}
                            />
                          </View>
                        </View>
                      )}
                    </View>

                    {/* 4. TRANSPARENT SUMMARY */}
                    <View style={s.tradeSummaryCard}>
                      <View style={s.tradeSummaryRow}>
                        <Text style={s.tradeSummaryLabel}>Taux appliqué (spread {liveQuote?.spreadPercent ?? 1.5}%)</Text>
                        <Text style={s.tradeSummaryValue}>
                          {kind === 'swap'
                            ? `1 ${selectedAsset.symbol} ≈ ${
                                liveQuote?.indicativeRate ? formatCrypto(liveQuote.indicativeRate, 4) : '?'
                              } ${targetAsset.symbol}`
                            : `1 ${selectedAsset.symbol} = ${formatXof(liveQuote?.indicativeRate || selectedAsset.priceXof)} XOF`}
                        </Text>
                      </View>

                      <View style={s.tradeSummaryRow}>
                        <Text style={s.tradeSummaryLabel}>
                          {kind === 'swap'
                            ? 'Frais de conversion (1%)'
                            : `Frais ${paymentMethod.name} (${paymentMethod.feePercent}%)`}
                        </Text>
                        <Text style={s.tradeSummaryHighlight}>
                          {liveQuote ? `${formatXof(liveQuote.feeFiat)} XOF` : '—'}
                        </Text>
                      </View>

                      <View style={s.tradeSummaryRow}>
                        <Text style={s.tradeSummaryLabel}>Délai estimé</Text>
                        <Text style={s.tradeSummaryValue}>~ 2 à 5 minutes</Text>
                      </View>
                    </View>

                    {/* Desktop / Inline CTA (Hidden on mobile when sticky bottom CTA is visible) */}
                    {isWide && (
                      <Pressable
                        onPress={handleOpenConfirm}
                        disabled={busy || !!disabledReason}
                        accessibilityRole="button"
                        accessibilityLabel="Vérifier et confirmer l’ordre"
                        style={[s.primaryButton, s.quoteButton, (busy || !!disabledReason) && { opacity: 0.55 }]}
                      >
                        {busy ? (
                          <ActivityIndicator color={C.limeDark} />
                        ) : (
                          <>
                            <Text style={s.primaryButtonText}>
                              {kind === 'buy'
                                ? 'Acheter maintenant'
                                : kind === 'sell'
                                ? 'Vendre maintenant'
                                : 'Confirmer le swap'}
                            </Text>
                            <Ionicons name="arrow-forward" size={18} color={C.limeDark} />
                          </>
                        )}
                      </Pressable>
                    )}

                    {!!disabledReason && (
                      <Text style={{ fontSize: 12, color: C.muted, textAlign: 'center', marginTop: 10, fontWeight: '600' }}>
                        {disabledReason}
                      </Text>
                    )}

                    <Text style={s.disclaimer}>{realOperations ? t.disclaimerLive : t.disclaimerDemo}</Text>

                    {!!notice && (
                      <Text
                        style={[
                          s.notice,
                          notice.type === 'error' && { color: C.danger },
                          notice.type === 'info' && { color: C.blue },
                        ]}
                      >
                        {notice.text}
                      </Text>
                    )}

                    {authRequired && !token && (
                      <View style={{ marginTop: 12 }}>
                        <AuthPanel
                          onAuthenticated={tkn => {
                            setToken(tkn);
                            setAuthRequired(false);
                          }}
                        />
                      </View>
                    )}
                  </View>
                </View>

                {/* Desktop Right Column: Quick Market Reference */}
                {isWide && (
                  <View style={{ flex: 0.75, gap: 14 }}>
                    <View style={s.tradeCard}>
                      <View style={s.sectionHeader}>
                        <Text style={s.sectionTitle}>Actifs supportés</Text>
                        <Text style={realOperations ? s.liveTagBadge : s.demoTag}>
                          {realOperations ? t.modeTagLive : t.modeTagDemo}
                        </Text>
                      </View>
                      {ASSETS.map((a, idx) => (
                        <Pressable
                          key={a.symbol}
                          onPress={() => setSelectedAsset(a)}
                          style={[
                            s.settingsRow,
                            { paddingHorizontal: 4, paddingVertical: 10, minHeight: 48 },
                            idx === ASSETS.length - 1 && s.settingsRowLast,
                          ]}
                        >
                          <View style={[s.settingsIconBox, { backgroundColor: `${a.badgeColor}18`, width: 32, height: 32 }]}>
                            <AssetVectorIcon asset={a} size={16} />
                          </View>
                          <View style={s.settingsRowContent}>
                            <Text style={{ fontSize: 13, fontWeight: '800', color: C.ink }}>{a.symbol}</Text>
                            <Text style={{ fontSize: 11, color: C.muted }}>{a.network}</Text>
                          </View>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: C.ink }}>
                            {formatXof(a.priceXof)} XOF
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                )}
              </View>
            )}

            {/* TAB: ACTIVITÉ */}
            {tab === 'activity' && (
              <>
                <View style={s.filterRow}>
                  {(['all', 'buy', 'sell', 'swap'] as const).map(f => (
                    <Pressable
                      key={f}
                      onPress={() => setActivityFilter(f)}
                      style={[s.filterChip, activityFilter === f && s.filterChipActive]}
                    >
                      <Text style={[s.filterText, activityFilter === f && s.filterTextActive]}>
                        {f === 'all' ? 'Toutes' : f.toUpperCase()}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {filteredOrders.length > 0 ? (
                  filteredOrders.map((o, idx) => {
                    const st = getStatusBadgeStyle(String(o.status || 'DRAFT'));
                    return (
                      <Pressable key={String(o.id || idx)} onPress={() => setSelectedOrder(o)} style={s.orderCard}>
                        <View style={s.orderTop}>
                          <Text style={s.orderIdText}>ID: {String(o.id || '').slice(0, 14)}</Text>
                          <View style={[s.statusBadge, { backgroundColor: st.bg }]}>
                            <Text style={[s.statusText, { color: st.fg }]}>{st.label}</Text>
                          </View>
                        </View>
                        <View style={s.orderBody}>
                          <View>
                            <Text style={s.orderAsset}>
                              {String(o.kind || 'Ordre').toUpperCase()} · {String(o.crypto_asset || o.asset || 'USDT')}
                              {o.target_asset ? ` → ${o.target_asset}` : ''}
                            </Text>
                            <Text style={s.orderAmount}>
                              {o.crypto_amount ? `${o.crypto_amount} unités` : 'Suivi détaillé disponible'}
                            </Text>
                          </View>
                          <View>
                            <Text style={s.orderFiat}>
                              {o.fiat_amount ? `${formatXof(Number(o.fiat_amount))} XOF` : '—'}
                            </Text>
                            <Text style={s.orderDate}>
                              {String(o.created_at || o.createdAt || 'Récent').slice(0, 16)}
                            </Text>
                          </View>
                        </View>
                      </Pressable>
                    );
                  })
                ) : (
                  <View style={s.emptyCard}>
                    <View style={s.emptyIcon}>
                      <Ionicons name="receipt-outline" size={28} color={C.green} />
                    </View>
                    <Text style={s.emptyTitle}>{t.activityEmptyTitle}</Text>
                    <Text style={s.emptyDesc}>{t.activityEmptyDesc}</Text>
                    <Pressable
                      onPress={() => {
                        setKind('buy');
                        setTab('trade');
                      }}
                      style={s.secondaryButton}
                    >
                      <Text style={s.secondaryButtonText}>{t.btnCreateOrder}</Text>
                    </Pressable>
                  </View>
                )}
              </>
            )}

            {/* TAB: PARAMÈTRES */}
            {tab === 'settings' && (
              <View style={{ maxWidth: 540, width: '100%', alignSelf: 'center' }}>
                <View style={s.settingsProfileCard}>
                  <View style={s.settingsAvatar}>
                    <Text style={s.settingsAvatarText}>{token ? '✓' : 'A'}</Text>
                  </View>
                  <View style={s.settingsProfileInfo}>
                    <Text style={s.settingsProfileName}>{userDisplayName || (token ? 'Compte Afribuild' : 'Visiteur')}</Text>
                    <Text style={s.settingsProfileSub}>
                      {token ? 'Session active' : 'Connectez-vous pour passer des ordres'}
                    </Text>
                  </View>
                  {token ? (
                    <Pressable
                      onPress={async () => {
                        try {
                          await authFetch('/v1/auth/logout', { method: 'POST' });
                        } finally {
                          await saveSessionTokens(null, null);
                          setToken(null);
                          setIsInternal(false);
                        }
                      }}
                      style={[s.settingsProfileBadge, { backgroundColor: C.dangerLight }]}
                    >
                      <Text style={[s.settingsProfileBadgeText, { color: C.danger }]}>Déconnexion</Text>
                    </Pressable>
                  ) : (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Pressable
                        onPress={() => router.push('/login')}
                        style={[s.settingsProfileBadge, { backgroundColor: C.greenLight }]}
                      >
                        <Text style={[s.settingsProfileBadgeText, { color: C.green }]}>Connexion</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => router.push('/register')}
                        style={[s.settingsProfileBadge, { backgroundColor: C.pale, borderWidth: 1, borderColor: C.line }]}
                      >
                        <Text style={[s.settingsProfileBadgeText, { color: C.ink }]}>S'inscrire</Text>
                      </Pressable>
                    </View>
                  )}
                </View>

                {/* Security Group */}
                <View style={s.settingsSection}>
                  <Text style={s.settingsSectionTitle}>Sécurité & Conformité</Text>
                  <View style={s.settingsCard}>
                    <Pressable
                      onPress={() => setExpandedSetting(expandedSetting === 'kyc' ? null : 'kyc')}
                      style={s.settingsRow}
                    >
                      <View style={[s.settingsIconBox, { backgroundColor: C.goldLight }]}>
                        <Ionicons name="card-outline" size={18} color={C.gold} />
                      </View>
                      <View style={s.settingsRowContent}>
                        <Text style={s.settingsRowTitle}>Vérification d’identité (KYC)</Text>
                        <Text style={s.settingsRowDesc}>Niveau 1 standard · Plafond 5 000 000 XOF</Text>
                      </View>
                      <View style={s.settingsRowRight}>
                        <View
                          style={[
                            s.settingsTagPill,
                            {
                              backgroundColor:
                                kycStatus === 'VERIFIED'
                                  ? C.greenLight
                                  : kycStatus === 'PENDING'
                                  ? C.goldLight
                                  : C.pale,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              s.settingsTagText,
                              {
                                color:
                                  kycStatus === 'VERIFIED'
                                    ? C.green
                                    : kycStatus === 'PENDING'
                                    ? C.gold
                                    : C.muted,
                              },
                            ]}
                          >
                            {kycStatus === 'VERIFIED' ? 'Vérifié' : kycStatus === 'PENDING' ? 'En attente' : 'Standard'}
                          </Text>
                        </View>
                        <Ionicons
                          name={expandedSetting === 'kyc' ? 'chevron-up' : 'chevron-forward'}
                          size={16}
                          color={C.mutedLight}
                        />
                      </View>
                    </Pressable>

                    {expandedSetting === 'kyc' && (
                      <View style={s.settingsDrawer}>
                        <Text style={s.settingsDrawerTitle}>Statut de conformité réglementaire</Text>
                        <Text style={s.settingsDrawerText}>
                          La vérification Niveau 1 permet d'effectuer des opérations jusqu'à 5 000 000 XOF/jour dans la zone UEMOA.
                        </Text>
                        {token ? (
                          <Pressable
                            disabled={kycBusy}
                            onPress={async () => {
                              setKycBusy(true);
                              try {
                                const r = await authFetch('/v1/kyc', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ country: 'TG' }),
                                });
                                const d = await r.json();
                                setKycStatus(d.status || d.error || 'PENDING');
                              } catch {
                                setKycStatus('Erreur');
                              } finally {
                                setKycBusy(false);
                              }
                            }}
                            style={[s.primaryButton, { alignSelf: 'flex-start', minHeight: 44, marginTop: 4 }]}
                          >
                            {kycBusy ? (
                              <ActivityIndicator size="small" color={C.limeDark} />
                            ) : (
                              <Text style={s.primaryButtonText}>{t.btnRequestKyc}</Text>
                            )}
                          </Pressable>
                        ) : (
                          <Pressable
                            onPress={() => router.push('/login')}
                            style={[s.secondaryButton, { alignSelf: 'flex-start', marginTop: 4 }]}
                          >
                            <Text style={s.secondaryButtonText}>Se connecter pour vérifier</Text>
                          </Pressable>
                        )}
                      </View>
                    )}

                    <Pressable
                      onPress={() => setExpandedSetting(expandedSetting === 'mfa' ? null : 'mfa')}
                      style={[s.settingsRow, !token && s.settingsRowLast]}
                    >
                      <View style={[s.settingsIconBox, { backgroundColor: C.greenLight }]}>
                        <Ionicons name="lock-closed-outline" size={18} color={C.green} />
                      </View>
                      <View style={s.settingsRowContent}>
                        <Text style={s.settingsRowTitle}>Authentification 2FA (TOTP)</Text>
                        <Text style={s.settingsRowDesc}>Protection Google Authenticator</Text>
                      </View>
                      <View style={s.settingsRowRight}>
                        <View style={[s.settingsTagPill, { backgroundColor: mfaEnabled ? C.greenLight : C.pale }]}>
                          <Text style={[s.settingsTagText, { color: mfaEnabled ? C.green : C.muted }]}>
                            {mfaEnabled ? 'Activée' : 'Désactivée'}
                          </Text>
                        </View>
                        <Ionicons
                          name={expandedSetting === 'mfa' ? 'chevron-up' : 'chevron-forward'}
                          size={16}
                          color={C.mutedLight}
                        />
                      </View>
                    </Pressable>

                    {expandedSetting === 'mfa' && (
                      <View style={s.settingsDrawer}>
                        {mfaEnabled ? (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Ionicons name="checkmark-circle" size={20} color={C.green} />
                            <Text style={{ fontSize: 13, fontWeight: '700', color: C.green }}>
                              Double authentification active et sécurisée
                            </Text>
                          </View>
                        ) : token ? (
                          <View>
                            <Text style={s.settingsDrawerText}>
                              Protégez votre compte avec un code généré par Google Authenticator ou Authy.
                            </Text>
                            {!mfaSecret ? (
                              <Pressable
                                disabled={mfaBusy}
                                onPress={async () => {
                                  setMfaBusy(true);
                                  setMfaNotice('');
                                  try {
                                    const r = await authFetch('/v1/me/mfa/enroll', { method: 'POST' });
                                    const d = await r.json();
                                    if (!r.ok) throw new Error(d.error);
                                    setMfaSecret(d.secret);
                                  } catch (e) {
                                    setMfaNotice(e instanceof Error ? e.message : 'Enrôlement impossible');
                                  } finally {
                                    setMfaBusy(false);
                                  }
                                }}
                                style={[s.primaryButton, { alignSelf: 'flex-start', minHeight: 44, marginTop: 4 }]}
                              >
                                {mfaBusy ? (
                                  <ActivityIndicator size="small" color={C.limeDark} />
                                ) : (
                                  <Text style={s.primaryButtonText}>{t.btnSetupMfa}</Text>
                                )}
                              </Pressable>
                            ) : (
                              <View style={{ marginTop: 6 }}>
                                <Text style={{ fontSize: 12, fontWeight: '700', color: C.ink }}>
                                  Secret Google Authenticator :
                                </Text>
                                <Text selectable style={s.mfaSecret}>
                                  {mfaSecret}
                                </Text>
                                <TextInput
                                  value={mfaCode}
                                  onChangeText={v => setMfaCode(v.replace(/\D/g, '').slice(0, 6))}
                                  keyboardType="number-pad"
                                  placeholder={t.mfaInputCode}
                                  placeholderTextColor={C.muted}
                                  style={s.authInput}
                                />
                                <Pressable
                                  disabled={mfaBusy || mfaCode.length < 6}
                                  onPress={async () => {
                                    setMfaBusy(true);
                                    setMfaNotice('');
                                    try {
                                      const r = await authFetch('/v1/me/mfa/confirm', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ code: mfaCode }),
                                      });
                                      const d = await r.json();
                                      if (!r.ok) throw new Error(d.error);
                                      setMfaEnabled(true);
                                      setMfaSecret('');
                                      setExpandedSetting(null);
                                    } catch (e) {
                                      setMfaNotice(e instanceof Error ? e.message : 'Code incorrect');
                                    } finally {
                                      setMfaBusy(false);
                                    }
                                  }}
                                  style={[s.primaryButton, { alignSelf: 'flex-start', minHeight: 44, marginTop: 8 }]}
                                >
                                  <Text style={s.primaryButtonText}>{t.btnConfirmMfa}</Text>
                                </Pressable>
                              </View>
                            )}
                            {!!mfaNotice && <Text style={s.notice}>{mfaNotice}</Text>}
                          </View>
                        ) : (
                          <Pressable
                            onPress={() => router.push('/login')}
                            style={[s.secondaryButton, { alignSelf: 'flex-start', marginTop: 4 }]}
                          >
                            <Text style={s.secondaryButtonText}>Se connecter pour configurer</Text>
                          </Pressable>
                        )}
                      </View>
                    )}

                    {token && (
                      <Pressable
                        onPress={async () => {
                          try {
                            await authFetch('/v1/auth/logout-all', { method: 'POST' });
                          } finally {
                            await saveSessionTokens(null, null);
                            setToken(null);
                            setIsInternal(false);
                          }
                        }}
                        style={[s.settingsRow, s.settingsRowLast]}
                      >
                        <View style={[s.settingsIconBox, { backgroundColor: C.dangerLight }]}>
                          <Ionicons name="log-out-outline" size={18} color={C.danger} />
                        </View>
                        <View style={s.settingsRowContent}>
                          <Text style={[s.settingsRowTitle, { color: C.danger }]}>Déconnecter tous les appareils</Text>
                          <Text style={s.settingsRowDesc}>Révoquer l’ensemble des sessions actives</Text>
                        </View>
                      </Pressable>
                    )}
                  </View>
                </View>

                {/* Preferences */}
                <View style={s.settingsSection}>
                  <Text style={s.settingsSectionTitle}>Préférences & Région</Text>
                  <View style={s.settingsCard}>
                    <View style={s.settingsRow}>
                      <View style={[s.settingsIconBox, { backgroundColor: C.purpleLight }]}>
                        <Ionicons name="language-outline" size={18} color={C.purple} />
                      </View>
                      <View style={s.settingsRowContent}>
                        <Text style={s.settingsRowTitle}>{t.language}</Text>
                        <Text style={s.settingsRowDesc}>Langue de l'interface utilisateur</Text>
                      </View>
                      <View style={s.langSwitch}>
                        <Pressable
                          onPress={() => setLang('fr')}
                          style={[s.langButton, lang === 'fr' && s.langButtonActive]}
                        >
                          <Text style={[s.langText, lang === 'fr' && s.langTextActive]}>FR</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => setLang('en')}
                          style={[s.langButton, lang === 'en' && s.langButtonActive]}
                        >
                          <Text style={[s.langText, lang === 'en' && s.langTextActive]}>EN</Text>
                        </Pressable>
                      </View>
                    </View>

                    <View style={[s.settingsRow, s.settingsRowLast]}>
                      <View style={[s.settingsIconBox, { backgroundColor: C.blueLight }]}>
                        <Ionicons name="globe-outline" size={18} color={C.blue} />
                      </View>
                      <View style={s.settingsRowContent}>
                        <Text style={s.settingsRowTitle}>Zone Monétaire & Marché</Text>
                        <Text style={s.settingsRowDesc}>UEMOA · Franc CFA (XOF)</Text>
                      </View>
                      <Text style={s.settingsRowValue}>Togo (TG)</Text>
                    </View>
                  </View>
                </View>

                {/* Support & Internal Admin (Admin row strictly hidden unless authenticated internal user) */}
                <View style={s.settingsSection}>
                  <Text style={s.settingsSectionTitle}>Assistance</Text>
                  <View style={s.settingsCard}>
                    <Pressable
                      onPress={() => setExpandedSetting(expandedSetting === 'support' ? null : 'support')}
                      style={[s.settingsRow, !isInternal && s.settingsRowLast]}
                    >
                      <View style={[s.settingsIconBox, { backgroundColor: C.tealLight }]}>
                        <Ionicons name="chatbubbles-outline" size={18} color={C.teal} />
                      </View>
                      <View style={s.settingsRowContent}>
                        <Text style={s.settingsRowTitle}>Centre d’assistance</Text>
                        <Text style={s.settingsRowDesc}>Posez une question ou signalez un litige</Text>
                      </View>
                      <View style={s.settingsRowRight}>
                        <Text style={[s.settingsRowValue, { color: C.teal }]}>Ouvrir</Text>
                        <Ionicons
                          name={expandedSetting === 'support' ? 'chevron-up' : 'chevron-forward'}
                          size={16}
                          color={C.mutedLight}
                        />
                      </View>
                    </Pressable>

                    {expandedSetting === 'support' && (
                      <View style={s.settingsDrawer}>
                        <Text style={s.settingsDrawerTitle}>{t.supportCategory}</Text>
                        <View style={s.chipGroup}>
                          {[
                            { id: 'GENERAL', label: t.supportCategoryGeneral },
                            { id: 'PAYMENT', label: t.supportCategoryPayment },
                            { id: 'BLOCKCHAIN', label: t.supportCategoryBlockchain },
                            { id: 'KYC', label: t.supportCategoryKyc },
                          ].map(cat => (
                            <Pressable
                              key={cat.id}
                              onPress={() => setTicketCategory(cat.id)}
                              style={[s.chip, ticketCategory === cat.id && s.chipSelected]}
                            >
                              <Text style={[s.chipText, ticketCategory === cat.id && s.chipTextSelected]}>
                                {cat.label}
                              </Text>
                            </Pressable>
                          ))}
                        </View>

                        <TextInput
                          value={ticketMessage}
                          onChangeText={setTicketMessage}
                          multiline
                          placeholder={t.supportMessagePlaceholder}
                          placeholderTextColor={C.muted}
                          style={s.supportInput}
                        />

                        <Pressable
                          disabled={ticketBusy || !ticketMessage.trim()}
                          onPress={async () => {
                            if (!token) {
                              setTicketNotice('Connectez-vous pour envoyer votre demande au support.');
                              return;
                            }
                            setTicketBusy(true);
                            setTicketNotice('');
                            try {
                              const r = await authFetch('/v1/support/tickets', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ category: ticketCategory, message: ticketMessage }),
                              });
                              const d = await r.json();
                              if (!r.ok) throw new Error(d.error);
                              setTicketMessage('');
                              setTicketNotice(`${t.ticketCreatedNotice} ${d.id}`);
                            } catch (e) {
                              setTicketNotice(e instanceof Error ? e.message : 'Erreur d’envoi');
                            } finally {
                              setTicketBusy(false);
                            }
                          }}
                          style={[s.primaryButton, { alignSelf: 'flex-start', minHeight: 44, marginTop: 8 }]}
                        >
                          {ticketBusy ? (
                            <ActivityIndicator size="small" color={C.limeDark} />
                          ) : (
                            <>
                              <Text style={s.primaryButtonText}>{t.btnCreateTicket}</Text>
                              <Ionicons name="arrow-forward" size={16} color={C.limeDark} />
                            </>
                          )}
                        </Pressable>

                        {!!ticketNotice && <Text style={s.notice}>{ticketNotice}</Text>}
                      </View>
                    )}

                    {isInternal && (
                      <Pressable onPress={() => router.push('/admin')} style={[s.settingsRow, s.settingsRowLast]}>
                        <View style={[s.settingsIconBox, { backgroundColor: C.greenLight }]}>
                          <Ionicons name="shield-checkmark-outline" size={18} color={C.green} />
                        </View>
                        <View style={s.settingsRowContent}>
                          <Text style={s.settingsRowTitle}>{t.teamPortalLink}</Text>
                          <Text style={s.settingsRowDesc}>Supervision, réconciliation, ordres & audit</Text>
                        </View>
                        <View style={s.settingsRowRight}>
                          <View style={[s.settingsTagPill, { backgroundColor: C.greenLight }]}>
                            <Text style={[s.settingsTagText, { color: C.green }]}>Interne</Text>
                          </View>
                          <Ionicons name="chevron-forward" size={16} color={C.mutedLight} />
                        </View>
                      </Pressable>
                    )}
                  </View>
                </View>
              </View>
            )}

            {/* Footer */}
            <View style={s.footer}>
              <Text style={s.footerText}>Afribuild-Exchange · {realOperations ? 'En direct' : 'Simulation'}</Text>

              <View style={s.footerLinks}>
                <Pressable onPress={() => setTab('settings')}>
                  <Text style={s.footerLink}>{t.navSettings}</Text>
                </Pressable>
                {isInternal && (
                  <Pressable onPress={() => router.push('/admin')}>
                    <Text style={s.footerLink}>{t.navAdmin}</Text>
                  </Pressable>
                )}
              </View>
            </View>
          </ScrollView>
        </View>

        {/* Sticky Mobile CTA Bar right above Bottom Nav when on Trade tab */}
        {!isWide && !telegram.inside && tab === 'trade' && (
          <View style={s.stickyCtaBar}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: C.muted }}>
                {kind === 'buy' ? 'Total à payer' : kind === 'sell' ? 'Net à recevoir' : 'Vous recevez'}
              </Text>
              <Text style={{ fontSize: 15, fontWeight: '900', color: C.ink }} numberOfLines={1}>
                {kind === 'buy'
                  ? `${formatXof(amountNumber)} XOF`
                  : kind === 'sell'
                  ? `${formattedEstimate} XOF`
                  : `${formattedEstimate} ${targetAsset.symbol}`}
              </Text>
            </View>
            <Pressable
              onPress={handleOpenConfirm}
              disabled={busy || !!disabledReason}
              accessibilityRole="button"
              accessibilityLabel="Confirmer l’opération"
              style={[
                s.primaryButton,
                { marginTop: 0, paddingHorizontal: 18, opacity: busy || !!disabledReason ? 0.55 : 1 },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={C.limeDark} />
              ) : (
                <>
                  <Text style={s.primaryButtonText}>
                    {kind === 'buy' ? 'Acheter' : kind === 'sell' ? 'Vendre' : 'Swapper'}
                  </Text>
                  <Ionicons name="arrow-forward" size={16} color={C.limeDark} />
                </>
              )}
            </Pressable>
          </View>
        )}

        {/* Fixed Mobile Bottom Navigation Dock */}
        {!isWide && (
          <View style={[s.bottomNav, telegram.inside && s.tgBottomNav]}>
            {navItems.map(item => (
              <Pressable
                key={item.tab}
                onPress={() => setTab(item.tab)}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                style={[s.navItem, tab === item.tab && s.navItemActive]}
              >
                <Ionicons
                  name={tab === item.tab ? item.activeIcon : item.icon}
                  size={20}
                  color={tab === item.tab ? C.green : C.muted}
                />
                <Text style={[s.navLabel, tab === item.tab && s.navLabelActive]}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* MODAL: ASSET / CURRENCY PICKER */}
        {!!assetPickerTarget && (
          <Modal
            transparent
            animationType="fade"
            visible={!!assetPickerTarget}
            onRequestClose={() => setAssetPickerTarget(null)}
          >
            <Pressable style={s.modalOverlay} onPress={() => setAssetPickerTarget(null)}>
              <Pressable style={s.modalSheet} onPress={e => e.stopPropagation()}>
                <View style={s.modalHeader}>
                  <Text style={s.modalTitle}>
                    {assetPickerTarget === 'source' ? 'Monnaie à envoyer / payer' : 'Monnaie à recevoir'}
                  </Text>
                  <Pressable onPress={() => setAssetPickerTarget(null)} hitSlop={10}>
                    <Ionicons name="close-circle-outline" size={26} color={C.muted} />
                  </Pressable>
                </View>

                <ScrollView showsVerticalScrollIndicator={false}>
                  {(() => {
                    const isCurrent = assetPickerTarget === 'source' ? kind === 'buy' : kind === 'sell';
                    return (
                      <Pressable
                        onPress={() => {
                          if (assetPickerTarget === 'source') setKind('buy');
                          else setKind('sell');
                          setAssetPickerTarget(null);
                          quoteAttempt.current = null;
                          idempotencyKey.current = null;
                        }}
                        style={[
                          s.settingsRow,
                          {
                            paddingVertical: 12,
                            backgroundColor: isCurrent ? C.greenLight : '#FFFFFF',
                            borderRadius: 12,
                            marginBottom: 8,
                            borderBottomWidth: 0,
                            borderWidth: 1,
                            borderColor: isCurrent ? C.green : C.line,
                          },
                        ]}
                      >
                        <View style={[s.settingsIconBox, { backgroundColor: C.greenLight }]}>
                          <Text style={[s.swapAssetGlyph, { color: C.green, fontSize: 16 }]}>₣</Text>
                        </View>
                        <View style={s.settingsRowContent}>
                          <Text style={s.settingsRowTitle}>Franc CFA (XOF)</Text>
                          <Text style={s.settingsRowDesc}>Mobile Money · T-Money / Flooz / MoMo / Wave</Text>
                        </View>
                        <Text style={{ fontSize: 12, fontWeight: '800', color: C.green }}>Fiat</Text>
                      </Pressable>
                    );
                  })()}

                  <View style={{ flexDirection: 'row', alignItems: 'center', marginVertical: 8 }}>
                    <View style={{ flex: 1, height: 1, backgroundColor: C.line }} />
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '800',
                        color: C.muted,
                        marginHorizontal: 8,
                        textTransform: 'uppercase',
                      }}
                    >
                      Crypto-Monnaies
                    </Text>
                    <View style={{ flex: 1, height: 1, backgroundColor: C.line }} />
                  </View>

                  {ASSETS.map(asset => {
                    const isCurrent =
                      assetPickerTarget === 'source'
                        ? kind !== 'buy' && selectedAsset.symbol === asset.symbol
                        : kind === 'buy'
                        ? selectedAsset.symbol === asset.symbol
                        : kind === 'swap' && targetAsset.symbol === asset.symbol;

                    return (
                      <Pressable
                        key={asset.symbol}
                        onPress={() => {
                          if (assetPickerTarget === 'source') {
                            setSelectedAsset(asset);
                            if (kind === 'buy') {
                              setKind('swap');
                              if (targetAsset.symbol === asset.symbol) {
                                setTargetAsset(ASSETS.find(a => a.symbol !== asset.symbol) || ASSETS[1]);
                              }
                            } else if (kind === 'swap' && targetAsset.symbol === asset.symbol) {
                              setTargetAsset(ASSETS.find(a => a.symbol !== asset.symbol) || ASSETS[1]);
                            }
                          } else {
                            if (kind === 'buy') {
                              setSelectedAsset(asset);
                            } else if (kind === 'sell') {
                              setKind('swap');
                              setTargetAsset(asset);
                              if (selectedAsset.symbol === asset.symbol) {
                                setSelectedAsset(ASSETS.find(a => a.symbol !== asset.symbol) || ASSETS[0]);
                              }
                            } else {
                              setTargetAsset(asset);
                              if (selectedAsset.symbol === asset.symbol) {
                                setSelectedAsset(ASSETS.find(a => a.symbol !== asset.symbol) || ASSETS[0]);
                              }
                            }
                          }
                          setAssetPickerTarget(null);
                          quoteAttempt.current = null;
                          idempotencyKey.current = null;
                        }}
                        style={[
                          s.settingsRow,
                          {
                            paddingVertical: 12,
                            backgroundColor: isCurrent ? C.greenLight : '#FFFFFF',
                            borderRadius: 12,
                            marginBottom: 6,
                            borderBottomWidth: 0,
                            borderWidth: 1,
                            borderColor: isCurrent ? C.green : C.lineLight,
                          },
                        ]}
                      >
                        <View style={[s.settingsIconBox, { backgroundColor: `${asset.badgeColor}18` }]}>
                          <AssetVectorIcon asset={asset} size={20} />
                        </View>
                        <View style={s.settingsRowContent}>
                          <Text style={s.settingsRowTitle}>{asset.name}</Text>
                          <Text style={s.settingsRowDesc}>
                            {asset.symbol} · Réseau {asset.network}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: C.ink }}>
                          {formatXof(asset.priceXof)} XOF
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </Pressable>
            </Pressable>
          </Modal>
        )}

        {/* MODAL: ORDER CONFIRMATION SUMMARY BEFORE SUBMITTING */}
        {confirmOpen && liveQuote && (
          <Modal transparent animationType="fade" visible={confirmOpen} onRequestClose={() => setConfirmOpen(false)}>
            <View style={s.modalOverlay}>
              <View style={s.modalSheet}>
                <View style={s.modalHeader}>
                  <Text style={s.modalTitle}>Vérifier votre transaction</Text>
                  <Pressable onPress={() => setConfirmOpen(false)} hitSlop={10}>
                    <Ionicons name="close-circle-outline" size={26} color={C.muted} />
                  </Pressable>
                </View>

                <View style={s.tradeSummaryCard}>
                  <View style={s.quoteRow}>
                    <Text style={s.quoteLabel}>Opération</Text>
                    <Text style={s.quoteValue}>
                      {kind === 'buy'
                        ? `Achat ${selectedAsset.symbol}`
                        : kind === 'sell'
                        ? `Vente ${selectedAsset.symbol}`
                        : `Swap ${selectedAsset.symbol} → ${targetAsset.symbol}`}
                    </Text>
                  </View>
                  <View style={s.quoteRow}>
                    <Text style={s.quoteLabel}>Montant envoyé</Text>
                    <Text style={s.quoteValue}>
                      {kind === 'buy'
                        ? `${formatXof(amountNumber)} XOF`
                        : `${kind === 'sell' ? cryptoAmount : swapSourceAmount} ${selectedAsset.symbol}`}
                    </Text>
                  </View>
                  <View style={s.quoteRow}>
                    <Text style={s.quoteLabel}>Frais estimés</Text>
                    <Text style={s.quoteValue}>{formatXof(liveQuote.feeFiat)} XOF</Text>
                  </View>
                  <View style={s.quoteRow}>
                    <Text style={s.quoteLabel}>Montant estimé reçu</Text>
                    <Text style={[s.quoteValue, { color: C.green, fontWeight: '900' }]}>
                      {formattedEstimate} {kind === 'sell' ? 'XOF' : destinationAsset.symbol}
                    </Text>
                  </View>
                  {(kind === 'buy' || kind === 'swap') && (
                    <View style={s.quoteRow}>
                      <Text style={s.quoteLabel}>Wallet ({destinationAsset.network})</Text>
                      <Text style={[s.quoteValue, { maxWidth: 220 }]} numberOfLines={2}>
                        {receiveAddress.trim()}
                        {receiveMemo.trim() ? ` (Mémo: ${receiveMemo.trim()})` : ''}
                      </Text>
                    </View>
                  )}
                  {kind === 'sell' && (
                    <View style={s.quoteRow}>
                      <Text style={s.quoteLabel}>Mobile Money ({paymentMethod.name})</Text>
                      <Text style={s.quoteValue}>{payoutPhone}</Text>
                    </View>
                  )}
                </View>

                <Text style={s.disclaimer}>{realOperations ? t.disclaimerLive : t.disclaimerDemo}</Text>

                <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                  <Pressable
                    onPress={() => setConfirmOpen(false)}
                    style={[s.secondaryButton, { flex: 1, marginTop: 0, alignItems: 'center' }]}
                  >
                    <Text style={s.secondaryButtonText}>Modifier</Text>
                  </Pressable>
                  <Pressable
                    onPress={submitOrder}
                    style={[s.primaryButton, { flex: 1.4, marginTop: 0 }]}
                  >
                    <Text style={s.primaryButtonText}>{t.btnConfirmOrder}</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </Modal>
        )}

        {/* MODAL: ORDER TRACKING & RECEIPT */}
        {selectedOrder && (
          <Modal transparent animationType="fade" visible={!!selectedOrder} onRequestClose={() => setSelectedOrder(null)}>
            <View style={s.modalOverlay}>
              <View style={s.modalSheet}>
                <View style={s.modalHeader}>
                  <Text style={s.modalTitle}>{t.orderReceipt}</Text>
                  <Pressable onPress={() => setSelectedOrder(null)} hitSlop={10}>
                    <Ionicons name="close-circle-outline" size={26} color={C.muted} />
                  </Pressable>
                </View>

                {/* Step-by-step progress */}
                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    backgroundColor: C.pale,
                    padding: 12,
                    borderRadius: 12,
                    marginBottom: 14,
                  }}
                >
                  {['Créé', 'Paiement', 'Confirmation', 'Livré'].map((stepLabel, idx) => {
                    const active = getStepIndex(String(selectedOrder.status || 'DRAFT')) >= idx + 1;
                    return (
                      <View key={stepLabel} style={{ alignItems: 'center', flex: 1 }}>
                        <View
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 12,
                            backgroundColor: active ? C.green : C.line,
                            alignItems: 'center',
                            justifyContent: 'center',
                            marginBottom: 4,
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '900', color: active ? '#FFFFFF' : C.muted }}>
                            {idx + 1}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11, fontWeight: active ? '800' : '600', color: active ? C.green : C.muted }}>
                          {stepLabel}
                        </Text>
                      </View>
                    );
                  })}
                </View>

                <View style={s.quoteRow}>
                  <Text style={s.quoteLabel}>{t.orderId}</Text>
                  <Text style={s.quoteValue}>{String(selectedOrder.id)}</Text>
                </View>
                <View style={s.quoteRow}>
                  <Text style={s.quoteLabel}>{t.orderType}</Text>
                  <Text style={s.quoteValue}>{String(selectedOrder.kind).toUpperCase()}</Text>
                </View>
                <View style={s.quoteRow}>
                  <Text style={s.quoteLabel}>{t.orderStatus}</Text>
                  <Text style={[s.quoteValue, { color: C.green, fontWeight: '900' }]}>
                    {getStatusBadgeStyle(String(selectedOrder.status || 'DRAFT')).label}
                  </Text>
                </View>

                {!!selectedOrder.fiat_amount && (
                  <View style={s.quoteRow}>
                    <Text style={s.quoteLabel}>Montant Fiat</Text>
                    <Text style={s.quoteValue}>{formatXof(Number(selectedOrder.fiat_amount))} XOF</Text>
                  </View>
                )}

                {!!selectedOrder.crypto_asset && (
                  <View style={s.quoteRow}>
                    <Text style={s.quoteLabel}>Actif Crypto</Text>
                    <Text style={s.quoteValue}>
                      {String(selectedOrder.crypto_asset)}
                      {selectedOrder.target_asset ? ` → ${String(selectedOrder.target_asset)}` : ''}
                    </Text>
                  </View>
                )}

                {/* Mobile Money Instructions for Buy */}
                {selectedOrder.payment_instructions && (
                  <View style={s.depositCard}>
                    <Text style={s.depositTitle}>
                      Instructions de paiement · {String(selectedOrder.payment_instructions.provider || '')}
                    </Text>
                    <Text style={{ fontSize: 12, color: C.ink, marginTop: 2 }}>
                      Référence : <Text style={{ fontWeight: '900' }}>{String(selectedOrder.payment_instructions.reference)}</Text>
                    </Text>
                    <Text style={{ fontSize: 12, color: C.muted, marginTop: 4, lineHeight: 17 }}>
                      {String(selectedOrder.payment_instructions.note)}
                    </Text>
                  </View>
                )}

                {/* Deposit Address (Only when real configured address exists, otherwise clear simulation message) */}
                {(selectedOrder.kind === 'sell' || selectedOrder.kind === 'swap') && (
                  <View style={s.depositCard}>
                    <Text style={s.depositTitle}>Dépôt crypto :</Text>
                    {selectedOrder.deposit_address ? (
                      <Text selectable style={s.depositAddress}>
                        {String(selectedOrder.deposit_address)}
                      </Text>
                    ) : (
                      <Text style={{ fontSize: 12, color: C.muted, marginTop: 4, lineHeight: 17 }}>
                        {t.depositAddressNotice}
                      </Text>
                    )}
                  </View>
                )}

                {!!selectedOrder.receive_address && (
                  <View style={[s.quoteRow, { marginTop: 10 }]}>
                    <Text style={s.quoteLabel}>Adresse de réception</Text>
                    <Text selectable style={[s.quoteValue, { maxWidth: 220 }]}>
                      {String(selectedOrder.receive_address)}
                      {selectedOrder.receive_memo ? ` · Mémo: ${String(selectedOrder.receive_memo)}` : ''}
                    </Text>
                  </View>
                )}

                <Pressable onPress={() => setSelectedOrder(null)} style={[s.primaryButton, s.quoteButton]}>
                  <Text style={s.primaryButtonText}>Fermer</Text>
                </Pressable>
              </View>
            </View>
          </Modal>
        )}
      </View>
    </>
  );
}
