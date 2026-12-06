import { useState } from 'react';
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
import { Stack, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { C, styles as s } from '../src/styles';
import { API, saveSessionTokens } from '../src/AuthPanel';

export default function LoginScreen() {
  const router = useRouter();
  const [identifiant, setIdentifiant] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [otpPending, setOtpPending] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleLogin() {
    setError('');
    const cleanId = identifiant.trim().replace(/\s+/g, '');
    if (!cleanId) {
      setError('Veuillez renseigner votre numéro de téléphone ou email.');
      return;
    }
    if (!password) {
      setError('Veuillez saisir votre mot de passe.');
      return;
    }
    if (mfaRequired && mfaCode.length !== 6) {
      setError('Veuillez saisir votre code 2FA à 6 chiffres.');
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`${API}/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: cleanId,
          password,
          mfaCode: mfaCode.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.mfaRequired) setMfaRequired(true);
        if (data.verificationRequired) setOtpPending(true);
        throw new Error(data.error || 'Identifiants incorrects');
      }

      if (data.accessToken) {
        await saveSessionTokens(data.accessToken, data.refreshToken || null);
        router.replace('/');
      } else {
        throw new Error('Jeton de session non reçu');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erreur de connexion');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp() {
    setError('');
    const cleanId = identifiant.trim().replace(/\s+/g, '');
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
          destination: cleanId,
          code: otpCode.trim(),
          mfaCode: mfaCode.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Code OTP invalide');
      await saveSessionTokens(data.accessToken, data.refreshToken || null);
      router.replace('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Vérification impossible');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Connexion · Afribuild', headerShown: false }} />
      <View style={s.root}>
        <View style={s.topbar}>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Retour"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 }}
          >
            <Ionicons name="arrow-back" size={20} color={C.green} />
            <Text style={{ fontSize: 13, fontWeight: '700', color: C.green }}>Retour</Text>
          </Pressable>
          <Text style={{ fontSize: 15, fontWeight: '900', color: C.ink }}>Connexion</Text>
          <View style={{ width: 56 }} />
        </View>

        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <ScrollView
            style={s.content}
            contentContainerStyle={[s.contentInner, { maxWidth: 440, paddingTop: 28 }]}
            showsVerticalScrollIndicator={false}
          >
            <View style={{ alignItems: 'center', marginBottom: 24 }}>
              <View style={[s.logo, { width: 46, height: 46, borderRadius: 13, marginBottom: 12 }]}>
                <Text style={[s.logoText, { fontSize: 22 }]}>A</Text>
              </View>
              <Text style={{ fontSize: 22, fontWeight: '900', color: C.ink, letterSpacing: -0.3 }}>
                Bon retour parmi nous
              </Text>
              <Text style={{ fontSize: 13, color: C.muted, marginTop: 4, textAlign: 'center' }}>
                Accédez à votre compte Afribuild et à vos ordres
              </Text>
            </View>

            <View style={[s.tradeCard, { padding: 22 }]}>
              <View style={{ marginBottom: 14 }}>
                <Text style={s.selectorLabel}>Numéro de téléphone (+228...) ou Email</Text>
                <TextInput
                  value={identifiant}
                  onChangeText={setIdentifiant}
                  keyboardType="default"
                  autoCapitalize="none"
                  placeholder="+228 90 00 00 00"
                  placeholderTextColor={C.muted}
                  accessibilityLabel="Identifiant téléphone ou email"
                  style={s.addressInput}
                />
              </View>

              {otpPending ? (
                <View style={{ marginBottom: 16 }}>
                  <Text style={s.selectorLabel}>Code OTP de vérification (6 chiffres)</Text>
                  <TextInput
                    value={otpCode}
                    onChangeText={v => setOtpCode(v.replace(/\D/g, '').slice(0, 6))}
                    keyboardType="number-pad"
                    placeholder="000000"
                    placeholderTextColor={C.muted}
                    style={[s.addressInput, s.authCode]}
                  />
                </View>
              ) : (
                <>
                  <View style={{ marginBottom: 16 }}>
                    <Text style={s.selectorLabel}>Mot de passe</Text>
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

                  {mfaRequired && (
                    <View style={{ marginBottom: 16 }}>
                      <Text style={s.selectorLabel}>Code d’authentification 2FA (TOTP)</Text>
                      <TextInput
                        value={mfaCode}
                        onChangeText={v => setMfaCode(v.replace(/\D/g, '').slice(0, 6))}
                        keyboardType="number-pad"
                        placeholder="000000"
                        placeholderTextColor={C.muted}
                        accessibilityLabel="Code TOTP à 6 chiffres"
                        style={[s.addressInput, s.authCode]}
                      />
                    </View>
                  )}
                </>
              )}

              {!!error && (
                <Text style={{ fontSize: 12, color: C.danger, marginBottom: 12, fontWeight: '700', textAlign: 'center' }}>
                  {error}
                </Text>
              )}

              <Pressable
                onPress={otpPending ? handleVerifyOtp : handleLogin}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={otpPending ? 'Valider le code OTP' : 'Se connecter'}
                style={[s.primaryButton, { alignSelf: 'stretch', minHeight: 48 }]}
              >
                {busy ? (
                  <ActivityIndicator color={C.limeDark} />
                ) : (
                  <>
                    <Text style={s.primaryButtonText}>{otpPending ? 'Valider mon compte' : 'Se connecter'}</Text>
                    <Ionicons name="arrow-forward" size={18} color={C.limeDark} />
                  </>
                )}
              </Pressable>

              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'center',
                  alignItems: 'center',
                  marginTop: 18,
                  gap: 6,
                }}
              >
                <Text style={{ fontSize: 12, color: C.muted }}>Nouveau sur Afribuild ?</Text>
                <Pressable onPress={() => router.push('/register')} hitSlop={8}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: C.green }}>Créer un compte</Text>
                </Pressable>
              </View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </>
  );
}
