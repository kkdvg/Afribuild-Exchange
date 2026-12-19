import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { C, styles as s } from './styles';

type DocumentKind = 'ID_FRONT' | 'ID_BACK' | 'SELFIE';
type SelectedDocument = { base64: string; mimeType: string; uri: string; fileSize?: number };
export type KycCase = { status: string; decision_reason?: string | null };

const documents: { kind: DocumentKind; label: string; hint: string }[] = [
  { kind: 'ID_FRONT', label: 'Recto de la pièce', hint: 'Photo nette, document entier et lisible' },
  { kind: 'ID_BACK', label: 'Verso de la pièce', hint: 'Ajoutez le verso même si les informations semblent répétées' },
  { kind: 'SELFIE', label: 'Selfie de vérification', hint: 'Visage visible, sans lunettes de soleil ni filtre' },
];

export function KycPanel({
  request,
  latestCase,
  onStatusChange,
  initialLegalName,
}: {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  latestCase: KycCase | null;
  onStatusChange: (status: string) => void;
  initialLegalName?: string | null;
}) {
  const [legalName, setLegalName] = useState(initialLegalName || '');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [calendarVisible, setCalendarVisible] = useState(false);
  const [yearPickerVisible, setYearPickerVisible] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [documentType, setDocumentType] = useState<'NATIONAL_ID' | 'PASSPORT' | 'DRIVER_LICENSE'>('NATIONAL_ID');
  const [consent, setConsent] = useState(false);
  const [selected, setSelected] = useState<Partial<Record<DocumentKind, SelectedDocument>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [webCameraKind, setWebCameraKind] = useState<DocumentKind | null>(null);
  const cameraHostRef = useRef<View>(null);
  const currentYear = new Date().getFullYear();
  const monthStart = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), 1);
  const monthDays = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0).getDate();
  const firstWeekday = (monthStart.getDay() + 6) % 7;
  const selectedDate = dateOfBirth ? new Date(`${dateOfBirth}T00:00:00`) : null;
  const monthLabel = visibleMonth.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

  useEffect(() => {
    setLegalName(current => current || initialLegalName || '');
  }, [initialLegalName]);

  useEffect(() => {
    if (!webCameraKind || Platform.OS !== 'web') return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    let video: HTMLVideoElement | null = null;
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Caméra indisponible. Ouvrez cette page en HTTPS sur un appareil compatible.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: webCameraKind === 'SELFIE' ? 'user' : 'environment' }, audio: false });
        if (cancelled) { stream.getTracks().forEach(track => track.stop()); return; }
        const host = cameraHostRef.current as unknown as HTMLElement | null;
        if (!host) return;
        video = document.createElement('video');
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        if (webCameraKind === 'SELFIE') video.style.transform = 'scaleX(-1)';
        video.srcObject = stream;
        host.replaceChildren(video);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Impossible d’ouvrir la caméra selfie.');
        setWebCameraKind(null);
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach(track => track.stop());
      video?.remove();
    };
  }, [webCameraKind]);

  function captureWebDocument() {
    const host = cameraHostRef.current as unknown as HTMLElement | null;
    const video = host?.querySelector('video');
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      setError('Attendez que la caméra soit prête, puis reprenez le selfie.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    const uri = canvas.toDataURL('image/jpeg', 0.85);
    const base64 = uri.split(',')[1];
    if (!base64 || base64.length > 5_600_000) {
      setError('La photo dépasse 4 Mo. Reprenez-la à une résolution plus faible.');
      return;
    }
    if (!webCameraKind) return;
    setSelected(current => ({ ...current, [webCameraKind]: { base64, mimeType: 'image/jpeg', uri } }));
    setWebCameraKind(null);
    setError('');
  }

  async function pickDocument(kind: DocumentKind, source: 'camera' | 'library') {
    setError('');
    try {
      if (source === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          setError('Autorisez l’accès à la caméra pour photographier ce justificatif.');
          return;
        }
      }
      const result = source === 'camera'
        ? await ImagePicker.launchCameraAsync({
            mediaTypes: ['images'],
            cameraType: kind === 'SELFIE' ? ImagePicker.CameraType.front : ImagePicker.CameraType.back,
            allowsEditing: false,
            base64: true,
            quality: 0.8,
          })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, base64: true, quality: 0.8 });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (!asset.base64) {
        setError('Impossible de lire cette image. Reprenez la photo ou choisissez un autre fichier.');
        return;
      }
      if (asset.fileSize && asset.fileSize > 4 * 1024 * 1024) {
        setError('Chaque image doit faire 4 Mo maximum.');
        return;
      }
      const mimeType = asset.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
      setSelected(current => ({ ...current, [kind]: { base64: asset.base64!, mimeType, uri: asset.uri, fileSize: asset.fileSize } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Accès à la caméra ou aux photos refusé');
    }
  }

  async function submit() {
    setError('');
    setNotice('');
    if (!legalName.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
      setError('Renseignez votre nom légal complet et votre date de naissance.');
      return;
    }
    const requiredKinds: DocumentKind[] = documentType === 'PASSPORT' ? ['ID_FRONT', 'SELFIE'] : ['ID_FRONT', 'ID_BACK', 'SELFIE'];
    if (!requiredKinds.every(kind => selected[kind])) {
      setError(documentType === 'PASSPORT' ? 'Ajoutez la page d’identité du passeport et le selfie.' : 'Ajoutez le recto, le verso et le selfie pour continuer.');
      return;
    }
    if (!consent) {
      setError('Votre consentement au traitement de ces pièces est nécessaire.');
      return;
    }

    setBusy(true);
    try {
      const draftResponse = await request('/v1/kyc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ legalName: legalName.trim(), dateOfBirth, documentType, consent }),
      });
      const draft = await draftResponse.json();
      if (!draftResponse.ok) throw new Error(draft.error || 'Impossible de créer le dossier KYC');

      for (const kind of requiredKinds) {
        const image = selected[kind]!;
        const upload = await request(`/v1/kyc/${draft.id}/documents/${kind}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/vnd.afribuild.kyc' },
          body: JSON.stringify({ mimeType: image.mimeType, base64: image.base64 }),
        });
        const result = await upload.json();
        if (!upload.ok) throw new Error(result.error || `Échec de l’envoi : ${kind}`);
      }

      const submitted = await request(`/v1/kyc/${draft.id}/submit`, { method: 'POST' });
      const result = await submitted.json();
      if (!submitted.ok) throw new Error(result.error || 'Impossible de transmettre le dossier');
      onStatusChange(result.status || 'PENDING');
      setNotice('Dossier transmis. Notre équipe examinera les pièces et actualisera ce statut.');
      setSelected({});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Transmission du dossier impossible');
    } finally {
      setBusy(false);
    }
  }

  if (latestCase?.status === 'VERIFIED') {
    return <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><Text style={{ fontSize: 13, color: C.green, fontWeight: '800' }}>Identité vérifiée</Text></View>;
  }
  if (latestCase?.status === 'PENDING' || latestCase?.status === 'IN_REVIEW') {
    return <Text style={s.settingsDrawerText}>Votre dossier est {latestCase.status === 'PENDING' ? 'en attente de revue' : 'en cours de revue'}. Les justificatifs ont été transmis de manière chiffrée.</Text>;
  }

  return (
    <View>
      {latestCase?.status === 'REJECTED' && !!latestCase.decision_reason && (
        <Text style={{ color: C.danger, fontSize: 12, lineHeight: 17, fontWeight: '700', marginBottom: 10 }}>
          Dossier précédent rejeté : {latestCase.decision_reason}. Vous pouvez transmettre de nouvelles pièces.
        </Text>
      )}
      <Text style={s.settingsDrawerText}>Saisissez les informations telles qu’elles apparaissent sur votre pièce officielle. Les photos sont chiffrées pendant leur stockage et accessibles uniquement à l’équipe conformité.</Text>
      <Text style={s.selectorLabel}>Nom légal complet</Text>
      <Text style={{ color: C.mutedLight, fontSize: 12, lineHeight: 18, marginBottom: 8 }}>
        Vérifiez le nom prérempli et corrigez-le si nécessaire : il doit correspondre à celui indiqué sur votre pièce d’identité.
      </Text>
      <TextInput value={legalName} onChangeText={setLegalName} autoCapitalize="words" placeholder="Nom et prénoms inscrits sur la pièce" placeholderTextColor={C.mutedLight} accessibilityLabel="Nom légal figurant sur la pièce d’identité" style={s.addressInput} />
      <Text style={s.selectorLabel}>Date de naissance</Text>
      <Pressable onPress={() => { setCalendarVisible(true); setYearPickerVisible(false); }} accessibilityRole="button" accessibilityLabel="Choisir la date de naissance dans le calendrier" style={[s.addressInput, { justifyContent: 'center' }]}>
        <Text style={{ color: dateOfBirth ? C.ink : C.mutedLight, fontSize: 14 }}>{dateOfBirth ? new Date(`${dateOfBirth}T00:00:00`).toLocaleDateString('fr-FR') : 'Choisir une date'}</Text>
      </Pressable>
      <Modal visible={calendarVisible} transparent animationType="fade" onRequestClose={() => setCalendarVisible(false)}>
        <Pressable onPress={() => setCalendarVisible(false)} style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 20 }}>
          <Pressable onPress={event => event.stopPropagation()} style={{ backgroundColor: '#FFFFFF', borderRadius: 18, padding: 18, maxWidth: 420, width: '100%', alignSelf: 'center' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <Pressable onPress={() => setYearPickerVisible(value => !value)} style={{ paddingVertical: 8, paddingHorizontal: 4 }}>
                <Text style={{ fontSize: 17, fontWeight: '900', color: C.ink, textTransform: 'capitalize' }}>{monthLabel}⌄</Text>
              </Pressable>
              {!yearPickerVisible && <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable accessibilityLabel="Mois précédent" onPress={() => setVisibleMonth(date => new Date(date.getFullYear(), date.getMonth() - 1, 1))} style={{ padding: 9, backgroundColor: C.pale, borderRadius: 9 }}><Text style={{ color: C.green, fontWeight: '900' }}>‹</Text></Pressable>
                <Pressable accessibilityLabel="Mois suivant" disabled={visibleMonth.getFullYear() === currentYear && visibleMonth.getMonth() >= new Date().getMonth()} onPress={() => setVisibleMonth(date => new Date(date.getFullYear(), date.getMonth() + 1, 1))} style={{ padding: 9, backgroundColor: C.pale, borderRadius: 9, opacity: visibleMonth.getFullYear() === currentYear && visibleMonth.getMonth() >= new Date().getMonth() ? 0.4 : 1 }}><Text style={{ color: C.green, fontWeight: '900' }}>›</Text></Pressable>
              </View>}
            </View>
            {yearPickerVisible ? (
              <ScrollView style={{ maxHeight: 300 }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {Array.from({ length: currentYear - 1899 }, (_, index) => currentYear - index).map(year => (
                  <Pressable key={year} onPress={() => { setVisibleMonth(date => new Date(year, date.getMonth(), 1)); setYearPickerVisible(false); }} style={{ width: '22%', paddingVertical: 10, alignItems: 'center', borderRadius: 9, backgroundColor: year === visibleMonth.getFullYear() ? C.green : C.pale }}>
                    <Text style={{ color: year === visibleMonth.getFullYear() ? '#FFFFFF' : C.ink, fontWeight: '800' }}>{year}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : (
              <>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((day, index) => <Text key={`${day}${index}`} style={{ width: '14.285%', textAlign: 'center', color: C.muted, fontSize: 12, fontWeight: '800', paddingVertical: 8 }}>{day}</Text>)}
                  {Array.from({ length: firstWeekday }, (_, index) => <View key={`empty-${index}`} style={{ width: '14.285%', height: 42 }} />)}
                  {Array.from({ length: monthDays }, (_, index) => {
                    const day = index + 1;
                    const isSelected = selectedDate?.getFullYear() === visibleMonth.getFullYear() && selectedDate.getMonth() === visibleMonth.getMonth() && selectedDate.getDate() === day;
                    const isFuture = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), day) > new Date(currentYear, new Date().getMonth(), new Date().getDate());
                    return <Pressable key={day} disabled={isFuture} onPress={() => { setDateOfBirth(`${visibleMonth.getFullYear()}-${String(visibleMonth.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`); setCalendarVisible(false); }} style={{ width: '14.285%', height: 42, alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ color: isSelected ? '#FFFFFF' : isFuture ? C.mutedLight : C.ink, backgroundColor: isSelected ? C.green : 'transparent', overflow: 'hidden', borderRadius: 20, minWidth: 34, textAlign: 'center', paddingVertical: 8, fontWeight: isSelected ? '900' : '600' }}>{day}</Text>
                    </Pressable>;
                  })}
                </View>
                <Pressable onPress={() => setCalendarVisible(false)} style={{ alignSelf: 'flex-end', padding: 10, marginTop: 8 }}><Text style={{ color: C.green, fontWeight: '900' }}>Fermer</Text></Pressable>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      <Text style={s.selectorLabel}>Type de pièce</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 2 }}>
        {([
          ['NATIONAL_ID', 'Carte d’identité'], ['PASSPORT', 'Passeport'], ['DRIVER_LICENSE', 'Permis'],
        ] as const).map(([value, label]) => (
          <Pressable key={value} onPress={() => setDocumentType(value)} style={[s.chip, documentType === value && s.chipSelected]}>
            <Text style={[s.chipText, documentType === value && s.chipTextSelected]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={[s.selectorLabel, { marginTop: 18 }]}>Justificatifs à fournir</Text>
      <View style={{ gap: 8 }}>
        {documents.filter(item => documentType !== 'PASSPORT' || item.kind !== 'ID_BACK').map(item => {
          const image = selected[item.kind];
          return (
            <View key={item.kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 13, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: image ? '#B2D8C8' : C.line }}>
              {image ? <Image source={{ uri: image.uri }} style={{ width: 46, height: 46, borderRadius: 9, backgroundColor: C.pale }} /> : <View style={{ width: 46, height: 46, borderRadius: 9, backgroundColor: C.pale, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 18, color: C.muted }}>＋</Text></View>}
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 12, color: C.ink, fontWeight: '800' }}>{item.label}</Text>
                <Text style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>{image ? 'Image prête à envoyer' : item.hint}</Text>
              </View>
              {item.kind === 'SELFIE' ? (
                <Pressable
                  onPress={() => Platform.OS === 'web' ? setWebCameraKind(item.kind) : void pickDocument(item.kind, 'camera')}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={image ? 'Reprendre le selfie avec la caméra' : 'Prendre un selfie avec la caméra'}
                  style={{ paddingHorizontal: 11, paddingVertical: 8, borderRadius: 9, backgroundColor: C.greenLight }}
                >
                  <Text style={{ color: C.green, fontWeight: '900', fontSize: 11 }}>{image ? 'Reprendre' : 'Prendre'}</Text>
                </Pressable>
              ) : (
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Pressable
                    onPress={() => void pickDocument(item.kind, 'library')}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={`${image ? 'Changer' : 'Choisir'} ${item.label} depuis la galerie`}
                    style={{ paddingHorizontal: 9, paddingVertical: 8, borderRadius: 9, backgroundColor: C.greenLight }}
                  >
                    <Text style={{ color: C.green, fontWeight: '900', fontSize: 11 }}>Galerie</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => Platform.OS === 'web' ? setWebCameraKind(item.kind) : void pickDocument(item.kind, 'camera')}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={`Photographier ${item.label}`}
                    style={{ paddingHorizontal: 9, paddingVertical: 8, borderRadius: 9, backgroundColor: C.greenLight }}
                  >
                    <Text style={{ color: C.green, fontWeight: '900', fontSize: 11 }}>Caméra</Text>
                  </Pressable>
                </View>
              )}
            </View>
          );
        })}
      </View>
      {webCameraKind && Platform.OS === 'web' && (
        <View style={{ marginTop: 12, gap: 10 }}>
          <View ref={cameraHostRef} style={{ width: '100%', height: 280, overflow: 'hidden', borderRadius: 14, backgroundColor: '#10251D' }} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable onPress={captureWebDocument} style={{ flex: 1, alignItems: 'center', padding: 12, borderRadius: 10, backgroundColor: C.green }}>
              <Text style={{ color: '#FFFFFF', fontWeight: '800' }}>{webCameraKind === 'SELFIE' ? 'Prendre le selfie' : `Photographier le ${webCameraKind === 'ID_FRONT' ? 'recto' : 'verso'}`}</Text>
            </Pressable>
            <Pressable onPress={() => setWebCameraKind(null)} style={{ alignItems: 'center', padding: 12, borderRadius: 10, backgroundColor: C.pale }}>
              <Text style={{ color: C.ink, fontWeight: '800' }}>Annuler</Text>
            </Pressable>
          </View>
        </View>
      )}

      <Pressable onPress={() => setConsent(value => !value)} accessibilityRole="checkbox" accessibilityState={{ checked: consent }} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9, marginTop: 16 }}>
        <View style={{ width: 20, height: 20, borderRadius: 6, borderWidth: 1, borderColor: consent ? C.green : C.line, backgroundColor: consent ? C.green : '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
          {consent && <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '900' }}>✓</Text>}
        </View>
        <Text style={{ flex: 1, color: C.muted, fontSize: 11, lineHeight: 16 }}>J’autorise Afribuild à traiter ces informations et justificatifs pour vérifier mon identité, prévenir la fraude et conserver la preuve de ma décision selon la politique de confidentialité.</Text>
      </Pressable>

      {!!error && <Text style={{ color: C.danger, fontSize: 12, fontWeight: '700', marginTop: 12 }}>{error}</Text>}
      {!!notice && <Text style={s.notice}>{notice}</Text>}
      <Pressable onPress={() => void submit()} disabled={busy} style={[s.primaryButton, { alignSelf: 'stretch', marginTop: 14, opacity: busy ? 0.65 : 1 }]}>
        {busy ? <ActivityIndicator color={C.limeDark} /> : <Text style={s.primaryButtonText}>Envoyer pour vérification</Text>}
      </Pressable>
      <Text style={{ color: C.mutedLight, fontSize: 10, lineHeight: 15, marginTop: 9 }}>Photos JPEG/PNG, 4 Mo maximum chacune. La revue est manuelle ; ne transmettez pas de données de production avant validation de vos règles de conservation et de confidentialité.</Text>
    </View>
  );
}
