import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Link, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { API } from '../src/AuthPanel';
import { C } from '../src/styles';
import { useI18n } from '../src/i18n';

type Section = 'Vue' | 'Ordres' | 'Conformité' | 'Risques' | 'Support' | 'Partenaires' | 'Trésorerie' | 'Grand livre' | 'Campagnes' | 'Configuration' | 'Audit';
const sections: Section[] = ['Vue', 'Ordres', 'Conformité', 'Risques', 'Support', 'Partenaires', 'Trésorerie', 'Grand livre', 'Campagnes', 'Configuration', 'Audit'];

const endpoints: Record<Section, string> = {
  Vue: '/v1/admin/reports/summary',
  Ordres: '/v1/admin/orders',
  Conformité: '/v1/admin/kyc',
  Risques: '/v1/admin/risk-alerts',
  Support: '/v1/admin/tickets',
  Partenaires: '/v1/admin/partners',
  Trésorerie: '/v1/admin/reconciliations',
  'Grand livre': '/v1/admin/ledger/transactions',
  Campagnes: '/v1/admin/campaigns',
  Configuration: '/v1/admin/config-changes',
  Audit: '/v1/admin/audit',
};

const PAGE_SIZE = 25;
const adminInput = { minHeight: 44, borderWidth: 1, borderColor: '#D6E3DD', borderRadius: 9, paddingHorizontal: 11, marginTop: 8, color: '#142A21', fontSize: 12 } as const;
const adminLabel = { color: '#64756D', fontSize: 11, fontWeight: '800' as const, marginTop: 8 };
type KycDocument = { id: string; documentType: string; mimeType: string; base64: string };
type KycChecks = { documentReadable: boolean; identityMatches: boolean; selfieMatches: boolean; screeningCompleted: boolean };
const emptyKycChecks: KycChecks = { documentReadable: false, identityMatches: false, selfieMatches: false, screeningCompleted: false };
function formatCryptoUnits(value: unknown, symbol: unknown, network: unknown) {
  if (value == null) return '—';
  const decimals: Record<string, number> = { USDT: String(network).toLowerCase() === 'bep20' ? 18 : 6, USDC: 6, SOL: 9, GRAM: 9, BNB: 18, TRX: 6, XRP: 6, DOGE: 8 };
  const precision = decimals[String(symbol)] ?? 6;
  try {
    const units = BigInt(String(value));
    const scale = 10n ** BigInt(precision);
    const whole = units / scale;
    const fraction = (units % scale).toString().padStart(precision, '0').replace(/0+$/, '');
    return `${whole}${fraction ? `.${fraction}` : ''}`;
  } catch {
    return String(value);
  }
}
const formatFiat = (value: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(value);

export default function AdminPage() {
  const { lang, setLang, t } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(true);
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [section, setSection] = useState<Section>('Vue');
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState<{ path: string; payload: Record<string, string | KycChecks> } | null>(null);
  const [reason, setReason] = useState('');
  const [externalReference, setExternalReference] = useState('');
  const [kycDocuments, setKycDocuments] = useState<Record<string, KycDocument[]>>({});
  const [kycDocumentsLoading, setKycDocumentsLoading] = useState<string | null>(null);
  const [paymentProofs, setPaymentProofs] = useState<Record<string, { mimeType: string; base64: string }>>({});
  const [paymentProofLoading, setPaymentProofLoading] = useState<string | null>(null);
  const [kycChecks, setKycChecks] = useState<Record<string, KycChecks>>({});
  const [notice, setNotice] = useState('');
  const [ticketMessages, setTicketMessages] = useState<Record<string, Record<string, unknown>[]>>({});
  const [ticketDrafts, setTicketDrafts] = useState<Record<string, { message: string; internal: boolean }>>({});
  const [reconciliationForm, setReconciliationForm] = useState({ source: '', periodStart: '', periodEnd: '', expected: '', actual: '', orderId: '' });
  const [campaignForm, setCampaignForm] = useState({ name: '', country: 'TG', startsAt: '', endsAt: '', budget: '0' });
  const [configForm, setConfigForm] = useState({ key: '', value: '', reason: '' });
  const [partnerForm, setPartnerForm] = useState({ name: '', country: 'TG', services: '', assets: '' });
  const [ledgerAccounts, setLedgerAccounts] = useState<Record<string, unknown>[]>([]);
  const [ledgerForm, setLedgerForm] = useState({ currency: 'XOF', debitAccount: 'CASH_XOF', debit: '', creditAccount: 'PAYABLE_XOF', credit: '', reason: '', orderId: '' });

  const renewAdminSession = useCallback(async (): Promise<string | null> => {
    if (!refreshToken) return null;
    const response = await fetch(`${API}/v1/auth/refresh`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }),
    });
    if (!response.ok) { setToken(null); setRefreshToken(null); return null; }
    const data = await response.json();
    setToken(data.accessToken || null);
    setRefreshToken(data.refreshToken || null);
    return data.accessToken || null;
  }, [refreshToken]);

  const adminApi = useCallback(async (path: string, init: RequestInit = {}) => {
    if (!token) throw new Error('Session interne requise');
    const run = (authToken: string) => fetch(`${API}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init.headers, Authorization: `Bearer ${authToken}` },
    });
    let response = await run(token);
    if (response.status === 401) {
      const renewed = await renewAdminSession();
      if (renewed) {
        setToken(renewed);
        response = await run(renewed);
      }
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Action refusée');
    return data as Record<string, any>;
  }, [token, renewAdminSession]);

  async function loginBackoffice() {
    setLoginBusy(true);
    setError('');
    try {
      const response = await fetch(`${API}/v1/admin/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUsername, password: loginPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Connexion au backoffice impossible');
      setToken(data.accessToken);
      setRefreshToken(data.refreshToken);
      setLoginPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Connexion au backoffice impossible');
    } finally {
      setLoginBusy(false);
    }
  }

  useEffect(() => {
    setOffset(0);
  }, [section]);

  useEffect(() => {
    if (!token) return;
    let cancel = false;
    setLoading(true);
    setError('');

    const run = async (tkn: string): Promise<void> => {
      const qs = section === 'Vue' ? '' : `?limit=${PAGE_SIZE}&offset=${offset}`;
      const r = await fetch(`${API}${endpoints[section]}${qs}`, {
        headers: { Authorization: `Bearer ${tkn}` },
      });
      if (r.status === 401) {
        const nextToken = await renewAdminSession();
        if (nextToken && !cancel) {
          setToken(nextToken);
          return run(nextToken);
        }
      }
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Accès restreint au personnel habilité (MFA requise)');
      if (!cancel) {
        const rows = section === 'Vue'
          ? Object.entries(d).filter(([, value]) => Array.isArray(value)).flatMap(([group, values]) =>
              (values as Record<string, unknown>[]).map(row => ({ ...row, dashboardGroup: group }))
            )
          : d.items || d.orders || [];
        setItems(Array.isArray(rows) ? rows : []);
      }
    };

    void run(token)
      .catch(e => {
        if (!cancel) {
          setItems([]);
          setError(e instanceof Error ? e.message : 'Chargement impossible');
        }
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });

    return () => {
      cancel = true;
    };
  }, [token, section, offset, refresh, renewAdminSession]);

  useEffect(() => {
    if (!token || section !== 'Grand livre') return;
    let cancelled = false;
    void adminApi('/v1/admin/ledger/accounts')
      .then(data => { if (!cancelled) setLedgerAccounts(Array.isArray(data.items) ? data.items : []); })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : 'Chargement des comptes impossible'); });
    return () => { cancelled = true; };
  }, [token, section, refresh, adminApi]);

  function decide(path: string, payload: Record<string, string | KycChecks>) {
    setPending({ path, payload });
    setReason('');
    setExternalReference('');
  }

  async function loadKycDocuments(id: string) {
    if (!token) return;
    setKycDocumentsLoading(id);
    setError('');
    try {
      let response = await fetch(`${API}/v1/admin/kyc/${id}/documents`, { headers: { Authorization: `Bearer ${token}` } });
      if (response.status === 401) {
        const nextToken = await renewAdminSession();
        if (nextToken) {
          setToken(nextToken);
          response = await fetch(`${API}/v1/admin/kyc/${id}/documents`, { headers: { Authorization: `Bearer ${nextToken}` } });
        }
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Chargement des justificatifs refusé');
      setKycDocuments(current => ({ ...current, [id]: data.items || [] }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chargement des justificatifs impossible');
    } finally {
      setKycDocumentsLoading(null);
    }
  }

  async function confirmDecision() {
    if (!token || !pending || !reason.trim()) return;
    try {
      await adminApi(pending.path, {
        method: 'POST',
        body: JSON.stringify({ ...pending.payload, reason: reason.trim(), ...(['fiat_paid', 'crypto_sent'].includes(String(pending.payload.action || '')) ? { externalReference: externalReference.trim() } : {}) }),
      });
      setPending(null);
      setNotice(String(pending.payload.action || '') === 'payment_received'
        ? 'Paiement vérifié et enregistré. Vous pouvez procéder à l’envoi crypto.'
        : String(pending.payload.action || '') === 'crypto_sent'
          ? 'Hash d’envoi crypto enregistré et journalisé.'
        : String(pending.payload.action || '') === 'crypto_received'
        ? 'Réception crypto confirmée et journalisée.'
        : String(pending.payload.action || '') === 'fiat_paid'
          ? 'Paiement fiat enregistré avec sa référence.'
          : String(pending.payload.action || '') === 'finalize'
            ? 'Vente clôturée après rapprochement.'
            : 'Décision enregistrée et journalisée.');
      setRefresh(v => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erreur de communication avec l’API');
    }
  }

  async function loadPaymentProof(id: string) {
    setPaymentProofLoading(id);
    setError('');
    try {
      const data = await adminApi(`/v1/admin/orders/${id}/payment-proof`);
      setPaymentProofs(current => ({ ...current, [id]: { mimeType: data.mimeType, base64: data.base64 } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chargement de la capture impossible');
    } finally {
      setPaymentProofLoading(null);
    }
  }

  async function submitAdminForm(path: string, payload: Record<string, unknown>, success: string) {
    setError('');
    setNotice('');
    try {
      await adminApi(path, { method: 'POST', body: JSON.stringify(payload) });
      setNotice(success);
      setRefresh(v => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action impossible');
    }
  }

  async function loadTicketMessages(id: string) {
    setError('');
    try {
      const data = await adminApi(`/v1/admin/tickets/${id}/messages`);
      setTicketMessages(current => ({ ...current, [id]: Array.isArray(data.items) ? data.items : [] }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chargement des messages impossible');
    }
  }

  async function sendTicketMessage(id: string) {
    const draft = ticketDrafts[id];
    if (!draft?.message.trim()) return;
    setError('');
    try {
      await adminApi(`/v1/admin/tickets/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message: draft.message.trim(), internal: draft.internal }),
      });
      setTicketDrafts(current => ({ ...current, [id]: { message: '', internal: draft.internal } }));
      setNotice(draft.internal ? 'Note interne enregistrée.' : 'Réponse enregistrée.');
      await loadTicketMessages(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Envoi du message impossible');
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Afribuild-Exchange · Console d’opérations', headerShown: true }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: C.pale }}
        contentContainerStyle={{ padding: 24, maxWidth: 1100, width: '100%', alignSelf: 'center', paddingBottom: 60 }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 20,
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <View>
            <Text style={{ fontSize: 11, fontWeight: '800', letterSpacing: 1.4, color: C.green }}>
              ESPACE INTERNE · GOUVERNANCE
            </Text>
            <Text style={{ fontSize: 24, fontWeight: '900', color: C.ink, marginTop: 4 }}>{t.adminTitle}</Text>
          </View>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View
              style={{
                flexDirection: 'row',
                backgroundColor: '#FFFFFF',
                borderWidth: 1,
                borderColor: C.line,
                borderRadius: 20,
                padding: 3,
              }}
            >
              <Pressable
                onPress={() => setLang('fr')}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 16,
                  backgroundColor: lang === 'fr' ? C.green : 'transparent',
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: lang === 'fr' ? '#FFF' : C.muted }}>FR</Text>
              </Pressable>
              <Pressable
                onPress={() => setLang('en')}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 16,
                  backgroundColor: lang === 'en' ? C.green : 'transparent',
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: lang === 'en' ? '#FFF' : C.muted }}>EN</Text>
              </Pressable>
            </View>

            <Link href="/" asChild>
              <Pressable
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  backgroundColor: '#FFFFFF',
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: C.line,
                  minHeight: 44,
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: '800', color: C.green }}>← Application Client</Text>
              </Pressable>
            </Link>
          </View>
        </View>

        <View
          style={{
            padding: 14,
            backgroundColor: '#FEF3C7',
            borderRadius: 14,
            marginBottom: 18,
            flexDirection: 'row',
            gap: 10,
            alignItems: 'center',
            borderWidth: 1,
            borderColor: '#FDE68A',
          }}
        >
          <Ionicons name="shield-half-outline" size={20} color="#B45309" />
          <Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: '#92400E', fontWeight: '600' }}>
            {t.adminWarning}
          </Text>
        </View>

        {!authReady ? (
          <ActivityIndicator color={C.green} style={{ margin: 40 }} />
        ) : !token ? (
          <View style={{ maxWidth: 460, width: '100%', alignSelf: 'center', marginTop: 10 }}>
            <View style={{ padding: 22, borderRadius: 16, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: C.line }}>
              <Text style={{ color: C.ink, fontSize: 20, fontWeight: '900' }}>Connexion au backoffice</Text>
              <Text style={{ color: C.muted, fontSize: 12, lineHeight: 18, marginTop: 6 }}>Utilisez les identifiants configurés dans les variables d’environnement Render.</Text>
              <TextInput value={loginUsername} onChangeText={setLoginUsername} autoCapitalize="none" autoCorrect={false} placeholder="Nom d’utilisateur" placeholderTextColor={C.muted} style={adminInput} />
              <TextInput value={loginPassword} onChangeText={setLoginPassword} secureTextEntry placeholder="Mot de passe" placeholderTextColor={C.muted} style={adminInput} />
              {!!error && <Text style={{ color: C.danger, fontSize: 12, fontWeight: '700', marginTop: 10 }}>{error}</Text>}
              <Action text={loginBusy ? 'Connexion…' : 'Se connecter'} disabled={loginBusy || !loginUsername.trim() || !loginPassword} onPress={() => void loginBackoffice()} />
            </View>
          </View>
        ) : (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ maxHeight: 54, marginBottom: 16 }}
              contentContainerStyle={{ gap: 8 }}
            >
              {sections.map(name => (
                <Pressable
                  key={name}
                  onPress={() => setSection(name)}
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    minHeight: 44,
                    justifyContent: 'center',
                    borderRadius: 12,
                    backgroundColor: section === name ? C.green : '#FFFFFF',
                    borderWidth: 1,
                    borderColor: section === name ? C.green : C.line,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: section === name ? '#FFFFFF' : C.muted }}>
                    {name}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <Pressable
              onPress={() => {
                const currentToken = token;
                setToken(null);
                setRefreshToken(null);
                if (currentToken) void fetch(`${API}/v1/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${currentToken}` } });
              }}
              style={{ alignSelf: 'flex-end', paddingVertical: 8, paddingHorizontal: 12, marginBottom: 10 }}
            >
              <Text style={{ color: C.green, fontWeight: '800', fontSize: 12 }}>Se déconnecter</Text>
            </Pressable>

            {!!pending && (
              <View
                style={{
                  padding: 18,
                  backgroundColor: '#FFFFFF',
                  borderWidth: 1,
                  borderColor: C.line,
                  borderRadius: 16,
                  marginBottom: 16,
                }}
              >
                <Text style={{ fontSize: 14, fontWeight: '800', color: C.ink }}>
                  {String(pending.payload.action || '') === 'crypto_received' ? 'Confirmer la réception des cryptos'
                    : String(pending.payload.action || '') === 'fiat_paid' ? 'Enregistrer le paiement Mobile Money'
                      : String(pending.payload.action || '') === 'finalize' ? 'Clôturer la vente'
                        : 'Confirmer la décision de l’opérateur'}
                </Text>
                <Text style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                  Vérifiez les informations de la transaction. Chaque action est enregistrée dans le journal d’audit.
                </Text>
                {['fiat_paid', 'crypto_sent'].includes(String(pending.payload.action || '')) && (
                  <>
                  <Text style={adminLabel}>{String(pending.payload.action || '') === 'crypto_sent' ? 'HASH DE TRANSACTION ON-CHAIN' : 'RÉFÉRENCE DU PAIEMENT MOBILE MONEY'}</Text>
                  <TextInput
                    value={externalReference}
                    onChangeText={setExternalReference}
                    autoCapitalize="none"
                    placeholder="Référence du transfert Mobile Money"
                    placeholderTextColor={C.muted}
                    style={{ height: 46, borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 14, marginTop: 10, fontSize: 13, color: C.ink }}
                  />
                  </>
                )}
                <TextInput
                  value={reason}
                  onChangeText={setReason}
                  placeholder="Motif officiel obligatoire (ex: Pièce d’identité vérifiée...)"
                  placeholderTextColor={C.muted}
                  style={{
                    height: 46,
                    borderWidth: 1,
                    borderColor: C.line,
                    borderRadius: 10,
                    paddingHorizontal: 14,
                    marginTop: 10,
                    fontSize: 13,
                    color: C.ink,
                  }}
                />
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                  <Pressable
                    onPress={() => setPending(null)}
                    style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 10 }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: C.muted }}>Annuler</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void confirmDecision()}
                    disabled={!reason.trim() || (['fiat_paid', 'crypto_sent'].includes(String(pending.payload.action || '')) && !externalReference.trim())}
                    style={{
                      backgroundColor: C.green,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderRadius: 10,
                      opacity: reason.trim() && (!['fiat_paid', 'crypto_sent'].includes(String(pending.payload.action || '')) || externalReference.trim()) ? 1 : 0.55,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }}>Confirmer et consigner</Text>
                  </Pressable>
                </View>
              </View>
            )}

            {loading && <ActivityIndicator color={C.green} style={{ margin: 30 }} />}
            {!!error && (
              <View
                style={{
                  padding: 14,
                  backgroundColor: '#FEF2F2',
                  borderRadius: 12,
                  marginBottom: 14,
                  borderWidth: 1,
                  borderColor: '#FECACA',
                }}
              >
                <Text style={{ fontSize: 13, color: '#B91C1C', fontWeight: '600' }}>{error}</Text>
              </View>
            )}
            {!!notice && (
              <View style={{ padding: 12, backgroundColor: '#ECFDF5', borderRadius: 12, marginBottom: 14, borderWidth: 1, borderColor: '#A7F3D0' }}>
                <Text style={{ fontSize: 13, color: C.green, fontWeight: '700' }}>{notice}</Text>
              </View>
            )}

            {section === 'Vue' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`${String(row.dashboardGroup || 'Synthèse')} · ${String(row.status || row.kind || 'Total')}`}
                  subtitle={Object.entries(row).filter(([key]) => key !== 'dashboardGroup').map(([key, value]) => `${key}: ${String(value)}`).join(' · ')}
                >
                </Card>
              ))}

            {section === 'Ordres' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`${String(row.kind || 'ORDRE').toUpperCase()} · ${String(row.crypto_asset || '')} ${
                    row.target_asset ? `→ ${row.target_asset}` : ''
                  }`}
                  subtitle={`Créé le ${String(row.created_at || '—').slice(0, 16)} · Réf. ${String(row.id).slice(0, 14)}`}
                >
                  {row.kind === 'buy' && (
                    <View style={{ backgroundColor: '#F8FAF9', borderWidth: 1, borderColor: '#E2EAE6', borderRadius: 12, padding: 12, marginTop: 8 }}>
                      <Text style={{ color: C.muted, fontSize: 10, fontWeight: '900', marginTop: 8 }}>MONTANT NET DE CRYPTO À ENVOYER AU CLIENT</Text>
                      <Text style={{ color: C.greenDark, fontSize: 20, fontWeight: '900', marginTop: 3 }}>{formatCryptoUnits(row.crypto_amount, row.crypto_asset, row.crypto_network)} {String(row.crypto_asset || '')}</Text>
                      <Text style={{ color: C.muted, fontSize: 11, marginTop: 6 }}>Paiement reçu : {formatFiat(Number(row.fiat_amount || 0))} XOF · Frais Mobile Money : {formatFiat(Number(row.fee_fiat || 0))} XOF</Text>
                      {!!row.network_fee_units && String(row.network_fee_units) !== '0' && <Text style={{ color: C.muted, fontSize: 11, marginTop: 3 }}>Frais réseau prélevés : {formatCryptoUnits(row.network_fee_units, row.network_fee_asset || row.crypto_asset, row.crypto_network)} {String(row.network_fee_asset || row.crypto_asset || '')}</Text>}
                      <Text style={{ color: C.muted, fontSize: 11, marginTop: 5 }}>Réseau {String(row.crypto_network || '—')} · Client {String(row.customer_email || row.customer_phone || '—')}</Text>
                      <Text selectable style={{ color: C.greenDark, fontSize: 11, marginTop: 6 }}>Adresse de réception : {String(row.receive_address || 'absente')}</Text>
                      <Text style={{ color: C.muted, fontSize: 11, marginTop: 6 }}>Paiement : {row.fiat_settled ? 'vérifié' : row.payment_proof_submitted ? 'capture soumise · à vérifier' : 'capture manquante'} · Crypto : {row.crypto_delivered ? 'envoi consigné' : 'non envoyée'}</Text>
                      {!!row.payment_proof_submitted && (
                        <>
                          <Action text={paymentProofLoading === String(row.id) ? 'Chargement…' : 'Afficher la capture de paiement'} onPress={() => void loadPaymentProof(String(row.id))} />
                          {!!paymentProofs[String(row.id)] && <Image source={{ uri: `data:${paymentProofs[String(row.id)].mimeType};base64,${paymentProofs[String(row.id)].base64}` }} resizeMode="contain" style={{ width: '100%', height: 260, marginTop: 8, backgroundColor: '#FFFFFF', borderRadius: 8 }} />}
                        </>
                      )}
                      {!!row.payment_proof_submitted && !row.fiat_settled && <Action text="Confirmer le paiement reçu" onPress={() => decide(`/v1/admin/orders/${row.id}/buy-action`, { action: 'payment_received' })} />}
                      {!!row.fiat_settled && !row.crypto_delivered && <Action text="Confirmer l’envoi crypto" onPress={() => decide(`/v1/admin/orders/${row.id}/buy-action`, { action: 'crypto_sent' })} />}
                    </View>
                  )}
                  {row.kind === 'sell' && (
                    <View style={{ backgroundColor: '#F8FAF9', borderWidth: 1, borderColor: '#E2EAE6', borderRadius: 12, padding: 12, marginTop: 8 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                        {[['Statut', row.status], ['Réseau', row.crypto_network], ['Mode', row.mode], ['Pays', row.country]].map(([label, value]) => (
                          <View key={String(label)} style={{ paddingHorizontal: 9, paddingVertical: 6, borderRadius: 99, backgroundColor: '#EAF4EF' }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: C.green }}>{String(label)} · {String(value || '—')}</Text>
                          </View>
                        ))}
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 18 }}>
                        <View style={{ minWidth: 120, flexGrow: 1 }}>
                          <Text style={{ color: C.muted, fontSize: 10, fontWeight: '700' }}>CRYPTOS À RECEVOIR</Text>
                          <Text style={{ color: C.ink, fontSize: 15, fontWeight: '900', marginTop: 3 }}>
                            {formatCryptoUnits(row.source_crypto_amount, row.crypto_asset, row.crypto_network)} {String(row.crypto_asset || '')}
                          </Text>
                        </View>
                        <View style={{ minWidth: 120, flexGrow: 1 }}>
                          <Text style={{ color: C.muted, fontSize: 10, fontWeight: '700' }}>MONTANT À PAYER</Text>
                          <Text style={{ color: C.ink, fontSize: 15, fontWeight: '900', marginTop: 3 }}>{formatFiat(Number(row.fiat_amount || 0))} XOF</Text>
                        </View>
                      </View>
                      <Text style={{ color: C.muted, fontSize: 11, marginTop: 10 }}>
                        Client : {String(row.customer_phone || row.customer_email || '—')} · Paiement vers : {String(row.payout_phone || '—')}
                        {row.payout_name ? ` · ${String(row.payout_name)}` : ''}
                      </Text>
                      <Text style={{ color: C.muted, fontSize: 11, marginTop: 5 }}>
                        Crypto : {row.crypto_received ? 'réception confirmée' : row.tx_hash ? 'hash soumis, à vérifier' : 'en attente du hash'} · Fiat : {row.fiat_paid ? 'paiement enregistré' : 'non payé'} · Rapprochement : {row.has_matched_reconciliation ? 'validé' : 'en attente'}
                      </Text>
                      {row.tx_hash ? (
                        <View style={{ marginTop: 10, padding: 10, backgroundColor: '#FFFFFF', borderRadius: 9, borderWidth: 1, borderColor: '#DCE7E1' }}>
                          <Text style={{ color: C.muted, fontSize: 10, fontWeight: '800', marginBottom: 4 }}>HASH DE TRANSACTION · {String(row.blockchain_status || 'SUBMITTED')}</Text>
                          <Text selectable style={{ color: C.greenDark, fontSize: 11, fontFamily: 'monospace' }}>{String(row.tx_hash)}</Text>
                        </View>
                      ) : (
                        <Text style={{ color: C.muted, fontSize: 11, marginTop: 10 }}>Aucun hash de transaction soumis.</Text>
                      )}
                      {!!row.deposit_address && <Text selectable style={{ color: C.muted, fontSize: 10, marginTop: 8 }}>Adresse de dépôt : {String(row.deposit_address)}</Text>}
                    </View>
                  )}
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                    <Action
                      text="Valider l’ordre"
                      onPress={() => void decide(`/v1/admin/orders/${row.id}/review`, { decision: 'approve' })}
                    />
                    <Action
                      text="Rejeter l’ordre"
                      danger
                      onPress={() => void decide(`/v1/admin/orders/${row.id}/review`, { decision: 'reject' })}
                    />
                  </View>
                  {row.kind === 'sell' && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                      {!!row.tx_hash && !row.crypto_received && (
                        <Action text="Confirmer crypto reçue" onPress={() => decide(`/v1/admin/orders/${row.id}/sale-action`, { action: 'crypto_received' })} />
                      )}
                      {!!row.crypto_received && !row.fiat_paid && (
                        <Action text="Marquer fiat payé" onPress={() => decide(`/v1/admin/orders/${row.id}/sale-action`, { action: 'fiat_paid' })} />
                      )}
                      {!!row.crypto_received && !!row.fiat_paid && !!row.has_matched_reconciliation && row.status !== 'COMPLETED' && (
                        <Action text="Clôturer la vente" onPress={() => decide(`/v1/admin/orders/${row.id}/sale-action`, { action: 'finalize' })} />
                      )}
                      {!!row.crypto_received && !!row.fiat_paid && !row.has_matched_reconciliation && row.status !== 'COMPLETED' && (
                        <Text style={{ color: '#9A6700', fontSize: 11, lineHeight: 16, marginTop: 4 }}>
                          Preuves reçues. Créez et validez le rapprochement financier avant de clôturer.
                        </Text>
                      )}
                    </View>
                  )}
                </Card>
              ))}

            {section === 'Conformité' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`Dossier KYC: ${String(row.id).slice(0, 14)}`}
                  subtitle={`${String(row.legal_name || 'Nom non renseigné')} · Né(e) le ${String(row.date_of_birth || '—')} · ${String(row.document_type || 'Pièce —')} · ${String(row.country)} · Pièces: ${String(row.documents_count || 0)}/${row.document_type === 'PASSPORT' ? 2 : 3} · ${String(row.status)}`}
                >
                  <Pressable onPress={() => void loadKycDocuments(String(row.id))} style={{ alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 9, backgroundColor: C.blueLight, marginTop: 10 }}>
                    <Text style={{ color: C.blue, fontSize: 12, fontWeight: '800' }}>{kycDocumentsLoading === String(row.id) ? 'Chargement…' : 'Afficher les pièces chiffrées'}</Text>
                  </Pressable>
                  {!!kycDocuments[String(row.id)]?.length && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                      {kycDocuments[String(row.id)].map(doc => (
                        <View key={doc.id} style={{ width: 150, padding: 7, borderRadius: 12, backgroundColor: C.pale, borderWidth: 1, borderColor: C.line }}>
                          <Image source={{ uri: `data:${doc.mimeType};base64,${doc.base64}` }} resizeMode="contain" style={{ width: 134, height: 120, backgroundColor: '#FFFFFF', borderRadius: 8 }} />
                          <Text style={{ fontSize: 10, fontWeight: '800', color: C.ink, marginTop: 5 }}>{doc.documentType}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                  <View style={{ gap: 7, marginTop: 12 }}>
                    {([
                      ['documentReadable', 'Pièce lisible et complète'],
                      ['identityMatches', 'Nom et date comparés à la pièce'],
                      ['selfieMatches', 'Selfie comparé à la photo du document'],
                      ['screeningCompleted', 'Contrôle PEP/sanctions effectué manuellement'],
                    ] as const).map(([key, label]) => {
                      const checks = kycChecks[String(row.id)] || emptyKycChecks;
                      return (
                        <Pressable
                          key={key}
                          onPress={() => setKycChecks(current => ({
                            ...current,
                            [String(row.id)]: { ...(current[String(row.id)] || emptyKycChecks), [key]: !checks[key] },
                          }))}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: checks[key] }}
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
                        >
                          <Ionicons name={checks[key] ? 'checkbox' : 'square-outline'} size={19} color={checks[key] ? C.green : C.muted} />
                          <Text style={{ color: C.ink, fontSize: 12 }}>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                    <Action
                      text="Mettre en revue"
                      onPress={() => void decide(`/v1/admin/kyc/${row.id}/decision`, { decision: 'IN_REVIEW' })}
                    />
                    <Action
                      text="Valider KYC"
                      disabled={!Object.values(kycChecks[String(row.id)] || emptyKycChecks).every(Boolean)}
                      onPress={() => void decide(`/v1/admin/kyc/${row.id}/decision`, { decision: 'VERIFIED', checks: kycChecks[String(row.id)] || emptyKycChecks })}
                    />
                    <Action
                      text="Rejeter KYC"
                      danger
                      onPress={() => void decide(`/v1/admin/kyc/${row.id}/decision`, { decision: 'REJECTED' })}
                    />
                  </View>
                </Card>
              ))}

            {section === 'Risques' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`Alerte: ${String(row.alert_type)} · Score de risque: ${String(row.score)}`}
                  subtitle={`${String(row.reason)} · Ordre: ${String(row.order_id || 'Aucun')}`}
                >
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                    <Action
                      text="Classer sans suite"
                      onPress={() => void decide(`/v1/admin/risk-alerts/${row.id}/decision`, { decision: 'CLEARED' })}
                    />
                    <Action
                      text="Escalader / Bloquer"
                      danger
                      onPress={() => void decide(`/v1/admin/risk-alerts/${row.id}/decision`, { decision: 'ESCALATED' })}
                    />
                  </View>
                </Card>
              ))}

            {section === 'Support' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`Ticket Support · Catégorie: ${String(row.category)} (${String(row.priority)})`}
                  subtitle={`Ticket ID: ${String(row.id).slice(0, 14)} · Pays: ${String(row.country || '—')} · Ordre: ${String(row.order_id || '—')} · Échéance SLA: ${String(row.sla_due_at || 'Standard')} · Assigné: ${String(row.assigned_to || 'Personne')} · Statut: ${String(row.status)}`}
                >
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <Action text="M’assigner et prendre" onPress={() => void submitAdminForm(`/v1/admin/tickets/${row.id}/assign`, { assignedTo: 'me', status: 'IN_PROGRESS' }, 'Ticket assigné à votre compte.')} />
                    <Action text="Résoudre" onPress={() => void submitAdminForm(`/v1/admin/tickets/${row.id}/assign`, { assignedTo: 'me', status: 'RESOLVED' }, 'Ticket marqué comme résolu.')} />
                    <Action text="Afficher les messages" onPress={() => void loadTicketMessages(String(row.id))} />
                  </View>
                  {!!ticketMessages[String(row.id)] && (
                    <View style={{ gap: 8, marginTop: 12 }}>
                      {ticketMessages[String(row.id)].length === 0 ? <Text style={{ color: C.muted, fontSize: 12 }}>Aucun message.</Text> : ticketMessages[String(row.id)].map(message => (
                        <View key={String(message.id)} style={{ backgroundColor: message.internal_note ? '#FEF3C7' : C.pale, borderRadius: 9, padding: 10 }}>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: C.muted }}>{String(message.author_name || 'Compte fermé')} · {String(message.created_at)}{message.internal_note ? ' · NOTE INTERNE' : ''}</Text>
                          <Text selectable style={{ fontSize: 12, color: C.ink, marginTop: 4 }}>{String(message.body)}</Text>
                        </View>
                      ))}
                    </View>
                  )}
                  <TextInput
                    value={ticketDrafts[String(row.id)]?.message || ''}
                    onChangeText={message => setTicketDrafts(current => ({ ...current, [String(row.id)]: { message, internal: current[String(row.id)]?.internal || false } }))}
                    multiline
                    placeholder="Réponse au client ou note interne"
                    placeholderTextColor={C.muted}
                    style={{ minHeight: 72, borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 10, marginTop: 10, color: C.ink }}
                  />
                  <Pressable
                    onPress={() => setTicketDrafts(current => ({ ...current, [String(row.id)]: { message: current[String(row.id)]?.message || '', internal: !(current[String(row.id)]?.internal || false) } }))}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: ticketDrafts[String(row.id)]?.internal || false }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 8 }}
                  >
                    <Ionicons name={ticketDrafts[String(row.id)]?.internal ? 'checkbox' : 'square-outline'} size={18} color={C.green} />
                    <Text style={{ fontSize: 12, color: C.muted }}>Note interne, non visible par le client</Text>
                  </Pressable>
                  <Action text="Envoyer le message" disabled={!ticketDrafts[String(row.id)]?.message.trim()} onPress={() => void sendTicketMessage(String(row.id))} />
                </Card>
              ))}

            {section === 'Trésorerie' && (
              <Card title="Créer un rapprochement" subtitle="Saisissez les montants en unités entières de la devise. Un écart crée un rapprochement ouvert.">
                <TextInput value={reconciliationForm.source} onChangeText={source => setReconciliationForm(v => ({ ...v, source }))} placeholder="Source (banque, Mobile Money…)" placeholderTextColor={C.muted} style={adminInput} />
                <TextInput value={reconciliationForm.periodStart} onChangeText={periodStart => setReconciliationForm(v => ({ ...v, periodStart }))} placeholder="Début période (AAAA-MM-JJ)" placeholderTextColor={C.muted} style={adminInput} />
                <TextInput value={reconciliationForm.periodEnd} onChangeText={periodEnd => setReconciliationForm(v => ({ ...v, periodEnd }))} placeholder="Fin période (AAAA-MM-JJ)" placeholderTextColor={C.muted} style={adminInput} />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TextInput value={reconciliationForm.expected} onChangeText={expected => setReconciliationForm(v => ({ ...v, expected }))} keyboardType="numeric" placeholder="Montant attendu" placeholderTextColor={C.muted} style={[adminInput, { flex: 1 }]} />
                  <TextInput value={reconciliationForm.actual} onChangeText={actual => setReconciliationForm(v => ({ ...v, actual }))} keyboardType="numeric" placeholder="Montant constaté" placeholderTextColor={C.muted} style={[adminInput, { flex: 1 }]} />
                </View>
                <TextInput value={reconciliationForm.orderId} onChangeText={orderId => setReconciliationForm(v => ({ ...v, orderId }))} placeholder="UUID ordre associé (facultatif)" placeholderTextColor={C.muted} style={adminInput} />
                <Action text="Enregistrer le rapprochement" onPress={() => void submitAdminForm('/v1/admin/reconciliations', reconciliationForm, 'Rapprochement enregistré et journalisé.')} />
              </Card>
            )}

            {section === 'Grand livre' && (
              <>
                <Card title="Comptes comptables actifs" subtitle="Utilisez les codes ci-dessous pour créer une écriture équilibrée.">
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
                    {ledgerAccounts.map(account => (
                      <Pressable key={String(account.code)} onPress={() => setLedgerForm(v => ({ ...v, debitAccount: String(account.code) }))} style={{ backgroundColor: C.pale, padding: 8, borderRadius: 8 }}>
                        <Text style={{ color: C.green, fontSize: 11, fontWeight: '800' }}>{String(account.code)} · {String(account.currency)}</Text>
                        <Text style={{ color: C.muted, fontSize: 10 }}>{String(account.name)}</Text>
                      </Pressable>
                    ))}
                  </View>
                </Card>
                <Card title="Nouvelle écriture" subtitle="Chaque écriture doit être équilibrée; les montants sont des entiers sans séparateur.">
                  <TextInput value={ledgerForm.currency} onChangeText={currency => setLedgerForm(v => ({ ...v, currency: currency.toUpperCase() }))} placeholder="Devise" placeholderTextColor={C.muted} style={adminInput} />
                  <Text style={adminLabel}>Débit</Text>
                  <TextInput value={ledgerForm.debitAccount} onChangeText={debitAccount => setLedgerForm(v => ({ ...v, debitAccount }))} placeholder="Code compte débit" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={ledgerForm.debit} onChangeText={debit => setLedgerForm(v => ({ ...v, debit }))} keyboardType="numeric" placeholder="Montant débit" placeholderTextColor={C.muted} style={adminInput} />
                  <Text style={adminLabel}>Crédit</Text>
                  <TextInput value={ledgerForm.creditAccount} onChangeText={creditAccount => setLedgerForm(v => ({ ...v, creditAccount }))} placeholder="Code compte crédit" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={ledgerForm.credit} onChangeText={credit => setLedgerForm(v => ({ ...v, credit }))} keyboardType="numeric" placeholder="Montant crédit" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={ledgerForm.orderId} onChangeText={orderId => setLedgerForm(v => ({ ...v, orderId }))} placeholder="UUID ordre associé (facultatif)" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={ledgerForm.reason} onChangeText={reason => setLedgerForm(v => ({ ...v, reason }))} placeholder="Référence et motif" placeholderTextColor={C.muted} style={adminInput} />
                  <Action text="Comptabiliser" onPress={() => void submitAdminForm('/v1/admin/ledger/transactions', {
                    currency: ledgerForm.currency,
                    reason: ledgerForm.reason,
                    orderId: ledgerForm.orderId || undefined,
                    entries: [
                      { accountCode: ledgerForm.debitAccount, debit: ledgerForm.debit || '0', credit: '0' },
                      { accountCode: ledgerForm.creditAccount, debit: '0', credit: ledgerForm.credit || '0' },
                    ],
                  }, 'Écriture comptabilisée et journalisée.')} />
                </Card>
                {items.map((row, i) => <Card key={i} title={`Écriture ${String(row.transaction_id).slice(0, 14)} · ${String(row.currency)}`} subtitle={`Débit ${String(row.total_debit)} · Crédit ${String(row.total_credit)} · ${String(row.created_at)} · ${String(row.reference)}`}>
                  {Array.isArray(row.entries) && row.entries.map((entry: any, j: number) => <Text key={j} style={{ color: C.muted, fontSize: 11, marginTop: 3 }}>{String(entry.accountCode)} · D {String(entry.debit)} / C {String(entry.credit)}</Text>)}
                </Card>)}
              </>
            )}

            {section === 'Campagnes' && (
              <>
                <Card title="Créer une campagne" subtitle="La campagne reste en brouillon jusqu’à l’approbation d’un autre membre habilité.">
                  <TextInput value={campaignForm.name} onChangeText={name => setCampaignForm(v => ({ ...v, name }))} placeholder="Nom de campagne" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={campaignForm.country} onChangeText={country => setCampaignForm(v => ({ ...v, country: country.toUpperCase().slice(0, 2) }))} placeholder="Pays ISO à 2 lettres" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={campaignForm.startsAt} onChangeText={startsAt => setCampaignForm(v => ({ ...v, startsAt }))} placeholder="Début (AAAA-MM-JJTHH:MM:SSZ)" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={campaignForm.endsAt} onChangeText={endsAt => setCampaignForm(v => ({ ...v, endsAt }))} placeholder="Fin (AAAA-MM-JJTHH:MM:SSZ)" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={campaignForm.budget} onChangeText={budget => setCampaignForm(v => ({ ...v, budget }))} keyboardType="numeric" placeholder="Budget en XOF" placeholderTextColor={C.muted} style={adminInput} />
                  <Action text="Créer le brouillon" onPress={() => void submitAdminForm('/v1/admin/campaigns', { ...campaignForm, rules: {} }, 'Brouillon de campagne créé.')} />
                </Card>
                {items.map((row, i) => <Card key={i} title={`${String(row.name)} · ${String(row.status)}`} subtitle={`${String(row.country)} · Budget ${String(row.budget)} XOF · ${String(row.starts_at)} → ${String(row.ends_at)} · Créée par ${String(row.creator_name || row.created_by)}`}>
                  {row.status === 'DRAFT' && <Action text="Soumettre à approbation" onPress={() => void decide(`/v1/admin/campaigns/${row.id}/approve`, {})} />}
                </Card>)}
              </>
            )}

            {section === 'Configuration' && (
              <>
                <Card title="Proposer un changement" subtitle="Les changements approuvés ne modifient pas automatiquement l’environnement de production; appliquez-les dans le système cible après revue.">
                  <TextInput value={configForm.key} onChangeText={key => setConfigForm(v => ({ ...v, key }))} placeholder="Clé de configuration" placeholderTextColor={C.muted} style={adminInput} />
                  <TextInput value={configForm.value} onChangeText={value => setConfigForm(v => ({ ...v, value }))} multiline placeholder="Valeur JSON" placeholderTextColor={C.muted} style={[adminInput, { minHeight: 70 }]} />
                  <TextInput value={configForm.reason} onChangeText={reason => setConfigForm(v => ({ ...v, reason }))} placeholder="Motif obligatoire" placeholderTextColor={C.muted} style={adminInput} />
                  <Action text="Soumettre pour approbation" onPress={() => {
                    try {
                      const value = JSON.parse(configForm.value);
                      void submitAdminForm('/v1/admin/config-changes', { key: configForm.key, value, reason: configForm.reason }, 'Proposition enregistrée. Un autre superviseur doit l’approuver.');
                    } catch {
                      setError('La valeur doit être un JSON valide.');
                    }
                  }} />
                </Card>
                {items.map((row, i) => <Card key={i} title={`${String(row.config_key)} · ${String(row.status)}`} subtitle={`Proposée par ${String(row.proposer_name || row.proposed_by)} · Motif: ${String(row.reason)} · Valeur: ${JSON.stringify(row.proposed_value)}`}>
                  {row.status === 'PENDING' && <Action text="Approuver (double contrôle)" onPress={() => void decide(`/v1/admin/config-changes/${row.id}/approve`, {})} />}
                </Card>)}
              </>
            )}

            {section === 'Partenaires' && (
              <Card title="Enregistrer un partenaire" subtitle="Le registre crée uniquement une fiche désactivée. Il ne connecte aucun service et n’autorise pas d’opérations réelles.">
                <TextInput value={partnerForm.name} onChangeText={name => setPartnerForm(v => ({ ...v, name }))} placeholder="Nom du partenaire" placeholderTextColor={C.muted} style={adminInput} />
                <TextInput value={partnerForm.country} onChangeText={country => setPartnerForm(v => ({ ...v, country: country.toUpperCase().slice(0, 2) }))} placeholder="Pays ISO à 2 lettres" placeholderTextColor={C.muted} style={adminInput} />
                <TextInput value={partnerForm.services} onChangeText={services => setPartnerForm(v => ({ ...v, services }))} placeholder="Services séparés par des virgules" placeholderTextColor={C.muted} style={adminInput} />
                <TextInput value={partnerForm.assets} onChangeText={assets => setPartnerForm(v => ({ ...v, assets }))} placeholder="Actifs séparés par des virgules" placeholderTextColor={C.muted} style={adminInput} />
                <Action text="Ajouter au registre (désactivé)" onPress={() => void submitAdminForm('/v1/admin/partners', {
                  name: partnerForm.name,
                  country: partnerForm.country,
                  services: partnerForm.services.split(',').map(v => v.trim()).filter(Boolean),
                  assets: partnerForm.assets.split(',').map(v => v.trim()).filter(Boolean),
                }, 'Partenaire ajouté au registre en état désactivé.')} />
              </Card>
            )}
            {section === 'Partenaires' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={String(row.name)}
                  subtitle={`Pays: ${String(row.country)} · Statut: ${String(row.status)} · Licence vérifiée: ${String(
                    row.licensed
                  )}`}
                />
              ))}

            {section === 'Trésorerie' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`Rapprochement: ${String(row.source)} · Statut: ${String(row.status)}`}
                  subtitle={`Écart constaté: ${String(row.difference)} · Période: ${String(row.period_start)} → ${String(
                    row.period_end
                  )}`}
                >
                  {row.status === 'OPEN' && (
                    <Action text="Clôturer le rapprochement" onPress={() => decide(`/v1/admin/reconciliations/${row.id}/resolve`, {})} />
                  )}
                </Card>
              ))}

            {section === 'Audit' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`Action: ${String(row.action)}`}
                  subtitle={`Cible: ${String(row.resource_type)} ${String(row.resource_id)} · Horodatage: ${String(
                    row.created_at
                  )} · Motif: ${String(row.reason || 'N/A')}`}
                />
              ))}

            {!loading && !error && !items.length && (
              <View
                style={{
                  padding: 36,
                  backgroundColor: '#FFFFFF',
                  borderRadius: 16,
                  alignItems: 'center',
                  borderWidth: 1,
                  borderColor: C.line,
                }}
              >
                <Ionicons name="file-tray-outline" size={32} color={C.muted} style={{ marginBottom: 10 }} />
                <Text style={{ fontSize: 15, fontWeight: '800', color: C.ink }}>Aucun élément en attente</Text>
                <Text style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                  Tous les flux sont à jour pour cette section.
                </Text>
              </View>
            )}

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 }}>
              <Pressable onPress={() => setRefresh(v => v + 1)} style={{ paddingVertical: 10, minHeight: 44 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: C.green }}>⟳ Actualiser la vue</Text>
              </Pressable>

              {section !== 'Vue' && (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable
                    disabled={offset === 0}
                    onPress={() => setOffset(o => Math.max(0, o - PAGE_SIZE))}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: C.line,
                      backgroundColor: '#FFFFFF',
                      opacity: offset === 0 ? 0.45 : 1,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: C.ink }}>← Précédent</Text>
                  </Pressable>
                  <Pressable
                    disabled={items.length < PAGE_SIZE}
                    onPress={() => setOffset(o => o + PAGE_SIZE)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: C.line,
                      backgroundColor: '#FFFFFF',
                      opacity: items.length < PAGE_SIZE ? 0.45 : 1,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: C.ink }}>Suivant →</Text>
                  </Pressable>
                </View>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <View
      style={{
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: C.line,
        borderRadius: 14,
        padding: 16,
        marginBottom: 10,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: '800', color: C.ink }}>{title}</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: C.muted, marginTop: 4, marginBottom: children ? 10 : 0 }}>
        {subtitle}
      </Text>
      {children}
    </View>
  );
}

function Action({ text, onPress, danger, disabled }: { text: string; onPress: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={{
        backgroundColor: danger ? '#FEF2F2' : '#F0F9F5',
        paddingHorizontal: 14,
        paddingVertical: 10,
        minHeight: 40,
        justifyContent: 'center',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: danger ? '#FECACA' : '#C2E7D7',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: '800', color: danger ? '#DC2626' : C.green }}>{text}</Text>
    </Pressable>
  );
}
