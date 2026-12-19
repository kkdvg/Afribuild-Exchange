import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { C, styles as s } from '../src/styles';
import { API, saveSessionTokens } from '../src/AuthPanel';
import { useTelegram } from '../src/telegram';

const COUNTRIES = [
  { code: 'TG', name: 'Togo (+228)', prefix: '+228' },
  { code: 'BJ', name: 'Bénin (+229)', prefix: '+229' },
  { code: 'CI', name: 'Côte d’Ivoire (+225)', prefix: '+225' },
  { code: 'SN', name: 'Sénégal (+221)', prefix: '+221' },
  { code: 'BF', name: 'Burkina Faso (+226)', prefix: '+226' },
  { code: 'ML', name: 'Mali (+223)', prefix: '+223' },
  { code: 'NE', name: 'Niger (+227)', prefix: '+227' },
];

export default function RegisterScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ ref?: string }>();
  const telegram = useTelegram();
  const [nom, setNom] = useState('');
  const [prenom, setPrenom] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState(COUNTRIES[0]);
  const [numero, setNumero] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    const paramRef = typeof params.ref === 'string' ? params.ref.trim().toUpperCase() : '';
    if (paramRef) {
      setReferralCode(paramRef);
      try {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.sessionStorage?.setItem('afribuild_ref', paramRef);
        }
      } catch {}
      return;
    }
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const searchRef = new URLSearchParams(window.location.search).get('ref')?.trim().toUpperCase();
        const storedRef = window.sessionStorage?.getItem('afribuild_ref')?.trim().toUpperCase();
        if (searchRef || storedRef) setReferralCode(searchRef || storedRef || '');
      }
    } catch {}
  }, [params.ref]);

  const [otpStep, setOtpStep] = useState(false);
  const [fullPhone, setFullPhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [registrationComplete, setRegistrationComplete] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');


  async function handleRegister() {
    setError('');
    setInfo('');
    if (!nom.trim() || !prenom.trim()) {
      setError('Veuillez renseigner votre nom et votre prénom.');
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Veuillez renseigner une adresse e-mail valide.');
      return;
    }
    const cleanNum = numero.trim().replace(/\s+/g, '');
    if (!cleanNum || cleanNum.length < 8) {
      setError('Veuillez renseigner un numéro de téléphone valide.');
      return;
    }
    if (!password || password.length < 8) {
      setError('Le mot de passe doit comporter au moins 8 caractères.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Les mots de passe ne correspondent pas.');
      return;
    }

    const formattedPhone = cleanNum.startsWith('+') ? cleanNum : `${country.prefix}${cleanNum}`;
    setFullPhone(formattedPhone);

    setBusy(true);
    try {
      const res = await fetch(`${API}/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nom: nom.trim(),
          prenom: prenom.trim(),
          phone: formattedPhone,
          email: cleanEmail,
          country: country.code,
          password,
          referralCode: referralCode.trim().toUpperCase() || undefined,
          telegramInitData: telegram.initData || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur lors de la création du compte');
      if (!data.verificationRequired || !data.emailVerificationSent) {
        throw new Error('Le serveur n’a pas confirmé l’envoi du courriel de vérification. Réessayez.');
      }
      setRegistrationComplete(true);
      setPassword('');
      setConfirmPassword('');
    } catch (e) {
      setError(
        e instanceof TypeError && /fetch/i.test(e.message)
          ? `Le serveur d’inscription est injoignable. Vérifiez votre connexion et réessayez. (API : ${API})`
          : e instanceof Error
          ? e.message
          : 'Impossible de créer le compte'
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp() {
    setError('');
    if (otpCode.trim().length !== 6) {
      setError('Saisissez le code OTP à 6 chiffres.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${API}/v1/auth/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          destination: fullPhone,
          code: otpCode.trim(),
          country: country.code,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Code invalide ou expiré');
      await saveSessionTokens(data.accessToken, data.refreshToken || null);
      router.replace('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Vérification impossible');
    } finally {
      setBusy(false);
    }
  }

  async function resendOtp() {
    if (!fullPhone) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`${API}/v1/auth/challenges`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destination: fullPhone, country: country.code, purpose: 'register' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Renvoi impossible');
      setInfo(`Nouveau code envoyé au ${fullPhone}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erreur d’envoi');
    } finally {
      setBusy(false);
    }
  }


  return (
    <>
      <Stack.Screen options={{ title: 'Inscription · Afribuild', headerShown: false }} />
      <View style={s.root}>
        <View style={s.topbar}>
          <Pressable
            onPress={() => (otpStep ? setOtpStep(false) : router.back())}
            accessibilityRole="button"
            accessibilityLabel="Retour"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 }}
          >
            <Ionicons name="arrow-back" size={20} color={C.green} />
            <Text style={{ fontSize: 13, fontWeight: '700', color: C.green }}>Retour</Text>
          </Pressable>
          <Text style={{ fontSize: 15, fontWeight: '900', color: C.ink }}>
            {otpStep ? 'Vérification SMS' : 'Créer un compte'}
          </Text>
          <View style={{ width: 56 }} />
        </View>

        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <ScrollView
            style={s.content}
            contentContainerStyle={[s.contentInner, { maxWidth: 480, paddingTop: 20 }]}
            showsVerticalScrollIndicator={false}
          >
            <View style={s.registerHero}>
              <Text style={s.registerHeroEyebrow}>AFRIBUILD EXCHANGE · XOF</Text>
              <Text style={s.registerHeroTitle}>Votre compte, en quelques ?tapes</Text>
              <Text style={s.registerHeroSub}>Achetez et vendez vos cryptos avec des frais affichÃ©s avant confirmation. Votre adresse e-mail est demandÃ©e dÃ¨s l’inscription.</Text>
              <View style={s.registerSecure}><Ionicons name="shield-checkmark" size={15} color="#A7F3D0" /><Text style={s.registerSecureText}>Aucun code SMS requis</Text></View>
            </View>

            <View style={[s.tradeCard, { padding: 22, borderRadius: 20 }]}>
              {registrationComplete ? (
                <View style={{ alignItems: 'center', paddingVertical: 16 }}>
                  <View style={{ width: 58, height: 58, borderRadius: 29, backgroundColor: '#EAF7EF', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
                    <Ionicons name="mail-unread-outline" size={28} color={C.green} />
                  </View>
                  <Text style={{ color: C.ink, fontSize: 20, lineHeight: 27, fontWeight: '900', textAlign: 'center' }}>Compte créé avec succès</Text>
                  <Text style={{ color: C.muted, fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 10 }}>
                    Un e-mail de confirmation a été envoyé à <Text style={{ color: C.ink, fontWeight: '800' }}>{email.trim()}</Text>. Veuillez vérifier votre boîte de réception et confirmer votre adresse pour pouvoir vous connecter.
                  </Text>
                  <Pressable
                    onPress={() => router.replace('/login')}
                    accessibilityRole="button"
                    style={[s.primaryButton, { alignSelf: 'stretch', minHeight: 48, marginTop: 20 }]}
                  >
                    <Text style={s.primaryButtonText}>Aller à la connexion</Text>
                    <Ionicons name="arrow-forward" size={18} color={C.limeDark} />
                  </Pressable>
                </View>
              ) : otpStep ? (
                <>
                  <View style={{ marginBottom: 14 }}>
                    <Text style={s.selectorLabel}>Code OTP à 6 chiffres</Text>
                    <TextInput
                      value={otpCode}
                      onChangeText={v => setOtpCode(v.replace(/\D/g, '').slice(0, 6))}
                      keyboardType="number-pad"
                      placeholder="000000"
                      placeholderTextColor={C.muted}
                      accessibilityLabel="Code OTP à 6 chiffres"
                      style={[s.addressInput, s.authCode]}
                      autoFocus
                    />
                  </View>

                  {!!info && (
                    <Text style={{ fontSize: 12, color: C.green, marginBottom: 10, fontWeight: '600', textAlign: 'center' }}>
                      {info}
                    </Text>
                  )}
                  {!!error && (
                    <Text style={{ fontSize: 12, color: C.danger, marginBottom: 10, fontWeight: '700', textAlign: 'center' }}>
                      {error}
                    </Text>
                  )}

                  <Pressable
                    onPress={handleVerifyOtp}
                    disabled={busy || otpCode.length !== 6}
                    accessibilityRole="button"
                    accessibilityLabel="Valider mon numéro"
                    style={[
                      s.primaryButton,
                      { alignSelf: 'stretch', minHeight: 48, opacity: busy || otpCode.length !== 6 ? 0.55 : 1 },
                    ]}
                  >
                    {busy ? (
                      <ActivityIndicator color={C.limeDark} />
                    ) : (
                      <>
                        <Text style={s.primaryButtonText}>Valider et activer</Text>
                        <Ionicons name="checkmark-circle" size={18} color={C.limeDark} />
                      </>
                    )}
                  </Pressable>

                  <Pressable onPress={resendOtp} disabled={busy} style={{ marginTop: 14, alignItems: 'center' }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: C.green }}>Renvoyer le code</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.selectorLabel}>Prénom</Text>
                      <TextInput
                        value={prenom}
                        onChangeText={setPrenom}
                        placeholder="Ex: Koffi"
                        placeholderTextColor={C.muted}
                        accessibilityLabel="Prénom"
                        style={s.addressInput}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.selectorLabel}>Nom</Text>
                      <TextInput
                        value={nom}
                        onChangeText={setNom}
                        placeholder="Ex: Mensah"
                        placeholderTextColor={C.muted}
                        accessibilityLabel="Nom"
                        style={s.addressInput}
                      />
                    </View>
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={s.selectorLabel}>Adresse e-mail</Text>
                    <TextInput
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoComplete="email"
                      textContentType="emailAddress"
                      placeholder="vous@exemple.com"
                      placeholderTextColor={C.muted}
                      accessibilityLabel="Adresse e-mail"
                      style={s.addressInput}
                    />
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={s.selectorLabel}>Pays de résidence</Text>
                    <View style={s.registerCountryGrid}>
                      {COUNTRIES.map(c => (
                        <Pressable
                          key={c.code}
                          onPress={() => setCountry(c)}
                          style={[s.registerCountry, country.code === c.code && s.registerCountrySelected]}
                        >
                          <Text style={[s.registerCountryName, country.code === c.code && s.chipTextSelected]}>{c.name.split(' (')[0]}</Text>
                          <Text style={[s.registerCountryCode, country.code === c.code && s.chipTextSelected]}>{c.prefix}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={s.selectorLabel}>Numéro de téléphone ({country.prefix})</Text>
                    <TextInput
                      value={numero}
                      onChangeText={setNumero}
                      keyboardType="phone-pad"
                      placeholder="90 00 00 00"
                      placeholderTextColor={C.muted}
                      accessibilityLabel="Numéro de téléphone"
                      style={s.addressInput}
                    />
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={s.selectorLabel}>Mot de passe (minimum 8 caractères)</Text>
                    <View style={[s.addressInput, { flexDirection: 'row', alignItems: 'center', paddingRight: 10 }]}>
                      <TextInput
                        value={password}
                        onChangeText={setPassword}
                        secureTextEntry={!showPassword}
                        placeholder="••••••••"
                        placeholderTextColor={C.muted}
                        accessibilityLabel="Mot de passe"
                        style={{ flex: 1, height: '100%', fontSize: 13, color: C.ink }}
                      />
                      <Pressable
                        onPress={() => setShowPassword(!showPassword)}
                        accessibilityLabel="Afficher ou masquer le mot de passe"
                        hitSlop={10}
                      >
                        <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={18} color={C.muted} />
                      </Pressable>
                    </View>
                  </View>

                  <View style={{ marginBottom: 12 }}>
                    <Text style={s.selectorLabel}>Confirmer le mot de passe</Text>
                    <TextInput
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                      secureTextEntry={!showPassword}
                      placeholder="••••••••"
                      placeholderTextColor={C.muted}
                      accessibilityLabel="Confirmation du mot de passe"
                      style={s.addressInput}
                    />
                  </View>

                  <View style={{ marginBottom: 16 }}>
                    <Text style={s.selectorLabel}>Code de parrainage (facultatif)</Text>
                    <TextInput
                      value={referralCode}
                      onChangeText={val => setReferralCode(val.toUpperCase())}
                      autoCapitalize="characters"
                      placeholder="Ex: AB12CD34"
                      placeholderTextColor={C.muted}
                      accessibilityLabel="Code de parrainage"
                      style={s.addressInput}
                    />
                  </View>

                  {!!error && (
                    <Text style={{ fontSize: 12, color: C.danger, marginBottom: 10, fontWeight: '700', textAlign: 'center' }}>
                      {error}
                    </Text>
                  )}

                  <Pressable
                    onPress={handleRegister}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel="Créer mon compte"
                    style={[s.primaryButton, { alignSelf: 'stretch', minHeight: 48 }]}
                  >
                    {busy ? (
                      <ActivityIndicator color={C.limeDark} />
                    ) : (
                      <>
                        <Text style={s.primaryButtonText}>Créer mon compte</Text>
                        <Ionicons name="arrow-forward" size={18} color={C.limeDark} />
                      </>
                    )}
                  </Pressable>

                  <View
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'center',
                      alignItems: 'center',
                      marginTop: 16,
                      gap: 6,
                    }}
                  >
                    <Text style={{ fontSize: 12, color: C.muted }}>Déjà inscrit ?</Text>
                    <Pressable onPress={() => router.push('/login')} hitSlop={8}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: C.green }}>Se connecter</Text>
                    </Pressable>
                  </View>
                </>
              )}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </>
  );
}
