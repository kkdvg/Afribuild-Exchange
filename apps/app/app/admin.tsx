import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Link, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AuthPanel, API, loadToken, refreshSessionToken } from '../src/AuthPanel';
import { C } from '../src/styles';
import { useI18n } from '../src/i18n';

type Section = 'Vue' | 'Ordres' | 'Conformité' | 'Risques' | 'Support' | 'Partenaires' | 'Trésorerie' | 'Audit';
const sections: Section[] = ['Vue', 'Ordres', 'Conformité', 'Risques', 'Support', 'Partenaires', 'Trésorerie', 'Audit'];

const endpoints: Record<Section, string> = {
  Vue: '/v1/admin/reports/summary',
  Ordres: '/v1/admin/orders',
  Conformité: '/v1/admin/kyc',
  Risques: '/v1/admin/risk-alerts',
  Support: '/v1/admin/tickets',
  Partenaires: '/v1/admin/partners',
  Trésorerie: '/v1/admin/reconciliations',
  Audit: '/v1/admin/audit',
};

const PAGE_SIZE = 25;
type KycDocument = { id: string; documentType: string; mimeType: string; base64: string };
type KycChecks = { documentReadable: boolean; identityMatches: boolean; selfieMatches: boolean; screeningCompleted: boolean };
const emptyKycChecks: KycChecks = { documentReadable: false, identityMatches: false, selfieMatches: false, screeningCompleted: false };

export default function AdminPage() {
  const { lang, setLang, t } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [section, setSection] = useState<Section>('Vue');
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState<{ path: string; payload: Record<string, string | KycChecks> } | null>(null);
  const [reason, setReason] = useState('');
  const [kycDocuments, setKycDocuments] = useState<Record<string, KycDocument[]>>({});
  const [kycDocumentsLoading, setKycDocumentsLoading] = useState<string | null>(null);
  const [kycChecks, setKycChecks] = useState<Record<string, KycChecks>>({});

  useEffect(() => {
    void loadToken()
      .then(tkn => setToken(tkn))
      .finally(() => setAuthReady(true));
  }, []);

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
        const nextToken = await refreshSessionToken();
        if (nextToken && !cancel) {
          setToken(nextToken);
          return run(nextToken);
        }
      }
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Accès restreint au personnel habilité (MFA requise)');
      if (!cancel) {
        const rows = d.items || d.orders || [];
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
  }, [token, section, offset, refresh]);

  function decide(path: string, payload: Record<string, string | KycChecks>) {
    setPending({ path, payload });
    setReason('');
  }

  async function loadKycDocuments(id: string) {
    if (!token) return;
    setKycDocumentsLoading(id);
    setError('');
    try {
      let response = await fetch(`${API}/v1/admin/kyc/${id}/documents`, { headers: { Authorization: `Bearer ${token}` } });
      if (response.status === 401) {
        const nextToken = await refreshSessionToken();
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
      const response = await fetch(`${API}${pending.path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...pending.payload, reason: reason.trim() }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || 'Action refusée');
        return;
      }
      setPending(null);
      setRefresh(v => v + 1);
    } catch {
      setError('Erreur de communication avec l’API');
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
            <AuthPanel onAuthenticated={tkn => setToken(tkn)} />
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
                <Text style={{ fontSize: 14, fontWeight: '800', color: C.ink }}>Confirmer la décision de l'opérateur</Text>
                <Text style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                  Un motif détaillé est exigé par la politique d'audit interne.
                </Text>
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
                    disabled={!reason.trim()}
                    style={{
                      backgroundColor: C.green,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderRadius: 10,
                      opacity: reason.trim() ? 1 : 0.55,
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

            {section === 'Vue' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={String(row.status || row.kind || 'Statistique Synthétique')}
                  subtitle={JSON.stringify(row, null, 2)}
                />
              ))}

            {section === 'Ordres' &&
              items.map((row, i) => (
                <Card
                  key={i}
                  title={`${String(row.kind || 'ORDRE').toUpperCase()} · ${String(row.crypto_asset || '')} ${
                    row.target_asset ? `→ ${row.target_asset}` : ''
                  }`}
                  subtitle={`${String(row.fiat_amount || '')} ${String(row.fiat_currency || 'XOF')} · Statut: ${String(
                    row.status
                  )} · Réf: ${String(row.id).slice(0, 14)}`}
                >
                  <View style={{ gap: 7, marginTop: 10 }}>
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
                      text="Valider l’ordre"
                      onPress={() => void decide(`/v1/admin/orders/${row.id}/review`, { decision: 'approve' })}
                    />
                    <Action
                      text="Rejeter l’ordre"
                      danger
                      onPress={() => void decide(`/v1/admin/orders/${row.id}/review`, { decision: 'reject' })}
                    />
                  </View>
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
                  subtitle={`Ticket ID: ${String(row.id).slice(0, 14)} · Échéance SLA: ${String(
                    row.sla_due_at || 'Standard'
                  )} · Statut: ${String(row.status)}`}
                />
              ))}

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
                />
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
