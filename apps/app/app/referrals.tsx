import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Share,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { C, styles as s } from '../src/styles';
import { API, loadToken, refreshSessionToken, saveSessionTokens } from '../src/AuthPanel';
import { useI18n } from '../src/i18n';

type ReferralItem = {
  id: string;
  status: string;
  reward: number;
  signupReward?: number;
  operationReward?: number;
  eligible_at?: string | null;
  qualified_at?: string | null;
  created_at: string;
  country?: string;
  displayName?: string | null;
};

type ReferralsPayload = {
  unit: string;
  code: string;
  totalAfex: number;
  signupAfex: number;
  operationAfex: number;
  signupBonusAfex: number;
  operationBonusAfex: number;
  minOrderUsd: number;
  minOrderXof: number;
  valueDisplay: string | null;
  valueStatus: string;
  claimedCode?: string | null;
  referrals: ReferralItem[];
};

export default function ReferralsScreen() {
  const router = useRouter();
  const { t, lang } = useI18n();

  const [token, setToken] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ReferralsPayload | null>(null);
  const [error, setError] = useState('');

  const [copiedType, setCopiedType] = useState<'link' | 'code' | null>(null);
  const [shareFeedback, setShareFeedback] = useState('');

  const [claimInput, setClaimInput] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimFeedback, setClaimFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  const authFetch = useCallback(
    async (path: string, init: RequestInit = {}, explicitToken?: string): Promise<Response> => {
      const currentToken = explicitToken || token || (await loadToken());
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
          await saveSessionTokens(null, null);
          setToken(null);
        }
      }
      return res;
    },
    [token]
  );

  const loadReferrals = useCallback(
    async (activeToken: string) => {
      setLoading(true);
      setError('');
      try {
        const res = await authFetch('/v1/referrals', {}, activeToken);
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Impossible de charger vos AFEX.');
        setData(payload as ReferralsPayload);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Impossible de charger vos parrainages.');
      } finally {
        setLoading(false);
      }
    },
    [authFetch]
  );

  useEffect(() => {
    let cancelled = false;
    void loadToken().then(loaded => {
      if (cancelled) return;
      setToken(loaded);
      setAuthChecked(true);
      if (loaded) {
        void loadReferrals(loaded);
      } else {
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadReferrals]);

  const referralCode = data?.code || '';
  const originBase =
    (process.env.EXPO_PUBLIC_APP_URL || '').replace(/\/+$/, '') ||
    (Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : '');
  const referralLink = referralCode
    ? originBase
      ? `${originBase}/register?ref=${encodeURIComponent(referralCode)}`
      : `/register?ref=${encodeURIComponent(referralCode)}`
    : '';

  async function handleCopy(text: string, type: 'link' | 'code') {
    if (!text) return;
    setShareFeedback('');
    try {
      await Clipboard.setStringAsync(text);
      setCopiedType(type);
      setTimeout(() => setCopiedType(current => (current === type ? null : current)), 2200);
    } catch {
      setShareFeedback('Impossible de copier automatiquement. Copiez le texte manuellement.');
    }
  }

  async function handleShare() {
    if (!referralLink) return;
    setShareFeedback('');
    const shareMessage =
      lang === 'en'
        ? `Join Afribuild-Exchange with my referral code ${referralCode}: ${referralLink}`
        : `Rejoins Afribuild-Exchange avec mon code de parrainage ${referralCode} : ${referralLink}`;

    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: 'Afribuild-Exchange · AFEX',
          text: shareMessage,
          url: referralLink,
        });
        return;
      }
      if (Platform.OS !== 'web') {
        await Share.share({ message: shareMessage, url: referralLink });
        return;
      }
      await Clipboard.setStringAsync(referralLink);
      setCopiedType('link');
      setShareFeedback('Lien copié pour le partager avec vos amis.');
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return;
      try {
        await Clipboard.setStringAsync(referralLink);
        setCopiedType('link');
        setShareFeedback('Lien copié pour le partager.');
      } catch {
        setShareFeedback('Partage indisponible. Utilisez le bouton Copier le lien.');
      }
    }
  }

  async function handleClaimCode() {
    const clean = claimInput.trim().toUpperCase();
    if (!clean) return;
    setClaimBusy(true);
    setClaimFeedback(null);
    try {
      const res = await authFetch('/v1/referrals/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: clean }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Code de parrainage invalide');
      setClaimInput('');
      setClaimFeedback({ text: 'Code appliqué avec succès.', ok: true });
      if (token) void loadReferrals(token);
    } catch (e) {
      setClaimFeedback({
        text: e instanceof Error ? e.message : 'Impossible d’appliquer ce code.',
        ok: false,
      });
    } finally {
      setClaimBusy(false);
    }
  }

  function renderReferralStatus(item: ReferralItem) {
    if (item.status === 'QUALIFIED' || (item.operationReward || 0) > 0) {
      return {
        label: lang === 'en' ? 'Qualified (≥ $10)' : 'Opération ≥ 10 $ validée',
        bg: C.greenLight,
        color: C.green,
      };
    }
    if (item.status === 'SIGNED_UP' || (item.signupReward || 0) > 0) {
      return {
        label: lang === 'en' ? 'Code used' : 'Code utilisé',
        bg: C.blueLight,
        color: C.blue,
      };
    }
    return {
      label: lang === 'en' ? 'Pending verification' : 'En attente de confirmation',
      bg: C.goldLight,
      color: C.gold,
    };
  }

  return (
    <>
      <Stack.Screen options={{ title: `${t.inviteFriendsTitle} · Afribuild`, headerShown: false }} />
      <View style={s.root}>
        <View style={s.topbar}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            accessibilityRole="button"
            accessibilityLabel="Retour"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 }}
          >
            <Ionicons name="arrow-back" size={20} color={C.green} />
            <Text style={{ fontSize: 13, fontWeight: '700', color: C.green }}>Retour</Text>
          </Pressable>
          <Text style={{ fontSize: 15, fontWeight: '900', color: C.ink }}>{t.inviteFriendsTitle}</Text>
          <View style={{ width: 56 }} />
        </View>

        <ScrollView
          style={s.content}
          contentContainerStyle={[s.contentInner, { maxWidth: 560, paddingTop: 20, paddingBottom: 36 }]}
          showsVerticalScrollIndicator={false}
        >
          {/* AFEX Balance Card */}
          <View
            style={{
              backgroundColor: C.greenDark,
              borderRadius: 20,
              padding: 20,
              marginBottom: 16,
              borderWidth: 1,
              borderColor: 'rgba(197, 248, 42, 0.18)',
            }}
          >
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 10,
                    backgroundColor: 'rgba(197, 248, 42, 0.16)',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons name="sparkles" size={16} color={C.lime} />
                </View>
                <Text style={{ fontSize: 12, fontWeight: '700', color: 'rgba(255,255,255,0.78)' }}>
                  {t.referralBalanceLabel}
                </Text>
              </View>
              <View
                style={{
                  backgroundColor: 'rgba(197, 248, 42, 0.16)',
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 999,
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '900', color: C.lime }}>AFEX</Text>
              </View>
            </View>

            <Text style={{ fontSize: 34, fontWeight: '900', color: '#FFFFFF', letterSpacing: -0.6 }}>
              {loading ? '...' : `${Intl.NumberFormat('fr-FR').format(data?.totalAfex ?? 0)} AFEX`}
            </Text>

            <Text style={{ fontSize: 13, fontWeight: '600', color: 'rgba(255,255,255,0.78)', marginTop: 4 }}>
              {t.referralValueUnavailable}
            </Text>

            {data && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                <View
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.1)',
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 10,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>
                    Codes utilisés : {Intl.NumberFormat('fr-FR').format(data.signupAfex)} AFEX
                  </Text>
                </View>
                <View
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.1)',
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 10,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>
                    Opérations ≥ 10 $ : {Intl.NumberFormat('fr-FR').format(data.operationAfex)} AFEX
                  </Text>
                </View>
              </View>
            )}
          </View>

          {!authChecked || loading ? (
            <View style={[s.tradeCard, { padding: 28, alignItems: 'center' }]}>
              <ActivityIndicator size="large" color={C.green} />
              <Text style={{ fontSize: 13, color: C.muted, marginTop: 10 }}>
                Chargement de votre espace parrainage…
              </Text>
            </View>
          ) : !token ? (
            <View style={[s.tradeCard, { padding: 22 }]}>
              <Text style={{ fontSize: 16, fontWeight: '900', color: C.ink, marginBottom: 6 }}>
                Connectez-vous pour obtenir votre lien
              </Text>
              <Text style={{ fontSize: 13, color: C.muted, lineHeight: 19, marginBottom: 16 }}>
                Gagnez +30 AFEX à chaque utilisation de votre code ou lien, et +50 AFEX dès qu’un filleul réalise une opération équivalente à 10 $.
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable
                  onPress={() => router.push('/login')}
                  style={[s.primaryButton, { flex: 1, minHeight: 46 }]}
                >
                  <Text style={s.primaryButtonText}>{t.btnSignIn}</Text>
                </Pressable>
                <Pressable
                  onPress={() => router.push('/register')}
                  style={[s.secondaryButton, { flex: 1, minHeight: 46, justifyContent: 'center' }]}
                >
                  <Text style={s.secondaryButtonText}>Créer un compte</Text>
                </Pressable>
              </View>
            </View>
          ) : error ? (
            <View style={[s.tradeCard, { padding: 20 }]}>
              <Text style={{ fontSize: 13, color: C.danger, fontWeight: '700', marginBottom: 12 }}>{error}</Text>
              <Pressable
                onPress={() => token && loadReferrals(token)}
                style={[s.secondaryButton, { alignSelf: 'flex-start' }]}
              >
                <Text style={s.secondaryButtonText}>Réessayer</Text>
              </Pressable>
            </View>
          ) : (
            <>
              {/* Referral Link & Share Card */}
              <View style={[s.tradeCard, { padding: 20, marginBottom: 14 }]}>
                <Text style={s.selectorLabel}>{t.referralLinkLabel}</Text>
                <View
                  style={{
                    backgroundColor: C.pale,
                    borderWidth: 1,
                    borderColor: C.line,
                    borderRadius: 12,
                    paddingHorizontal: 12,
                    paddingVertical: 11,
                    marginBottom: 12,
                  }}
                >
                  <Text selectable numberOfLines={2} style={{ fontSize: 13, fontWeight: '700', color: C.ink }}>
                    {referralLink}
                  </Text>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                  <View>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: C.muted }}>{t.referralCodeLabel}</Text>
                    <Text selectable style={{ fontSize: 18, fontWeight: '900', color: C.green, letterSpacing: 1 }}>
                      {referralCode}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => handleCopy(referralCode, 'code')}
                    accessibilityRole="button"
                    accessibilityLabel="Copier le code de parrainage"
                    style={[s.secondaryButton, { minHeight: 38, paddingHorizontal: 12 }]}
                  >
                    <Ionicons
                      name={copiedType === 'code' ? 'checkmark-circle' : 'copy-outline'}
                      size={15}
                      color={C.green}
                    />
                    <Text style={[s.secondaryButtonText, { fontSize: 12 }]}>
                      {copiedType === 'code' ? 'Copié' : 'Copier le code'}
                    </Text>
                  </Pressable>
                </View>

                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <Pressable
                    onPress={() => handleCopy(referralLink, 'link')}
                    accessibilityRole="button"
                    accessibilityLabel={t.referralCopyLink}
                    style={[s.primaryButton, { flex: 1, minHeight: 46 }]}
                  >
                    <Ionicons
                      name={copiedType === 'link' ? 'checkmark-circle' : 'link-outline'}
                      size={18}
                      color={C.limeDark}
                    />
                    <Text style={s.primaryButtonText}>
                      {copiedType === 'link' ? t.referralCopied : t.referralCopyLink}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={handleShare}
                    accessibilityRole="button"
                    accessibilityLabel={t.referralShare}
                    style={[s.secondaryButton, { flex: 1, minHeight: 46, justifyContent: 'center' }]}
                  >
                    <Ionicons name="share-social-outline" size={18} color={C.green} />
                    <Text style={s.secondaryButtonText}>{t.referralShare}</Text>
                  </Pressable>
                </View>

                {!!shareFeedback && (
                  <Text style={{ fontSize: 12, color: C.green, fontWeight: '700', marginTop: 10 }}>
                    {shareFeedback}
                  </Text>
                )}
              </View>

              {/* Rules Breakdown Card */}
              <View style={[s.tradeCard, { padding: 18, marginBottom: 14 }]}>
                <Text style={{ fontSize: 14, fontWeight: '900', color: C.ink, marginBottom: 12 }}>
                  {t.referralRulesTitle}
                </Text>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                  <View
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: C.blueLight,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '900', color: C.blue }}>+30</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: C.ink }}>Code ou lien utilisé</Text>
                    <Text style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{t.referralRuleSignup}</Text>
                  </View>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <View
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: C.goldLight,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '900', color: C.gold }}>+50</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: C.ink }}>Opération qualifiée (≥ 10 $)</Text>
                    <Text style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>
                      {t.referralRuleOperation} (~{Intl.NumberFormat('fr-FR').format(data?.minOrderXof ?? 6070)} XOF).
                    </Text>
                  </View>
                </View>
              </View>

              {/* Claim a friend's referral code (if user does not already have a sponsor) */}
              {!data?.claimedCode && (
                <View style={[s.tradeCard, { padding: 18, marginBottom: 14 }]}>
                  <Text style={s.selectorLabel}>Vous avez un code de parrainage ?</Text>
                  <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                    <TextInput
                      value={claimInput}
                      onChangeText={v => setClaimInput(v.toUpperCase())}
                      autoCapitalize="characters"
                      placeholder="Ex: AB12CD34"
                      placeholderTextColor={C.muted}
                      accessibilityLabel="Saisir un code de parrainage"
                      style={[s.addressInput, { flex: 1 }]}
                    />
                    <Pressable
                      onPress={handleClaimCode}
                      disabled={claimBusy || !claimInput.trim()}
                      style={[s.secondaryButton, { minHeight: 44, paddingHorizontal: 14 }]}
                    >
                      {claimBusy ? (
                        <ActivityIndicator size="small" color={C.green} />
                      ) : (
                        <Text style={s.secondaryButtonText}>Valider</Text>
                      )}
                    </Pressable>
                  </View>
                  {!!claimFeedback && (
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: '700',
                        marginTop: 8,
                        color: claimFeedback.ok ? C.green : C.danger,
                      }}
                    >
                      {claimFeedback.text}
                    </Text>
                  )}
                </View>
              )}

              {/* Referrals History */}
              <View style={[s.tradeCard, { padding: 18 }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <Text style={{ fontSize: 14, fontWeight: '900', color: C.ink }}>{t.referralHistoryTitle}</Text>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: C.muted }}>
                    {data?.referrals.length ?? 0} filleul{(data?.referrals.length ?? 0) > 1 ? 's' : ''}
                  </Text>
                </View>

                {!data?.referrals.length ? (
                  <Text style={{ fontSize: 13, color: C.muted, lineHeight: 19 }}>{t.referralEmpty}</Text>
                ) : (
                  data.referrals.map((item, idx) => {
                    const badge = renderReferralStatus(item);
                    const isLast = idx === data.referrals.length - 1;
                    return (
                      <View
                        key={item.id || `${item.created_at}-${idx}`}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          paddingVertical: 11,
                          borderBottomWidth: isLast ? 0 : 1,
                          borderBottomColor: C.lineLight,
                        }}
                      >
                        <View style={{ flex: 1, paddingRight: 10 }}>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: C.ink }}>
                            {item.displayName || `Filleul (${item.country || 'TG'})`}
                          </Text>
                          <View
                            style={{
                              alignSelf: 'flex-start',
                              marginTop: 4,
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: 999,
                              backgroundColor: badge.bg,
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '700', color: badge.color }}>{badge.label}</Text>
                          </View>
                        </View>
                        <Text style={{ fontSize: 14, fontWeight: '900', color: C.green }}>
                          +{Intl.NumberFormat('fr-FR').format(item.reward)} AFEX
                        </Text>
                      </View>
                    );
                  })
                )}
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </>
  );
}
