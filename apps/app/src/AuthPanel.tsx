import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as SecureStore from 'expo-secure-store';
import { API } from './config';
import { styles as s, C } from './styles';
import { useI18n } from './i18n';

export { API };

let memoryAccessToken: string | null = null;
let memoryRefreshToken: string | null = null;

export async function saveSessionTokens(accessToken: string | null, refreshToken?: string | null) {
  memoryAccessToken = accessToken;
  if (refreshToken !== undefined) {
    memoryRefreshToken = refreshToken;
  } else if (!accessToken) {
    memoryRefreshToken = null;
  }

  if (Platform.OS === 'web') {
    try {
      // Keep the session across browser restarts; the server enforces the 30-day inactivity limit.
      window.localStorage?.removeItem('afribuild_token');
      window.localStorage?.removeItem('skalet_token');
      if (accessToken) {
        window.localStorage?.setItem('afribuild_access', accessToken);
      } else {
        window.localStorage?.removeItem('afribuild_access');
      }
      if (refreshToken !== undefined) {
        if (refreshToken) window.localStorage?.setItem('afribuild_refresh', refreshToken);
        else window.localStorage?.removeItem('afribuild_refresh');
      } else if (!accessToken) {
        window.localStorage?.removeItem('afribuild_refresh');
      }
      window.sessionStorage?.removeItem('afribuild_access');
      window.sessionStorage?.removeItem('afribuild_refresh');
    } catch {}
    return;
  }

  try {
    if (accessToken) await SecureStore.setItemAsync('afribuild.access', accessToken);
    else await SecureStore.deleteItemAsync('afribuild.access');

    if (refreshToken !== undefined) {
      if (refreshToken) await SecureStore.setItemAsync('afribuild.refresh', refreshToken);
      else await SecureStore.deleteItemAsync('afribuild.refresh');
    } else if (!accessToken) {
      await SecureStore.deleteItemAsync('afribuild.refresh');
    }
  } catch {}
}

export async function saveToken(token: string | null) {
  return saveSessionTokens(token, token === null ? null : undefined);
}

export async function loadToken(): Promise<string | null> {
  if (memoryAccessToken) return memoryAccessToken;
  if (Platform.OS === 'web') {
    try {
      window.localStorage?.removeItem('afribuild_token');
      window.localStorage?.removeItem('skalet_token');
      const stored = window.localStorage?.getItem('afribuild_access') || window.sessionStorage?.getItem('afribuild_access');
      if (stored) {
        memoryAccessToken = stored;
        memoryRefreshToken = window.localStorage?.getItem('afribuild_refresh') || window.sessionStorage?.getItem('afribuild_refresh') || null;
        if (!window.localStorage?.getItem('afribuild_access')) {
          window.localStorage?.setItem('afribuild_access', stored);
          if (memoryRefreshToken) window.localStorage?.setItem('afribuild_refresh', memoryRefreshToken);
          window.sessionStorage?.removeItem('afribuild_access');
          window.sessionStorage?.removeItem('afribuild_refresh');
        }
        return stored;
      }
    } catch {}
    return null;
  }
  try {
    const token = await SecureStore.getItemAsync('afribuild.access');
    memoryAccessToken = token;
    memoryRefreshToken = await SecureStore.getItemAsync('afribuild.refresh');
    return token;
  } catch {
    return null;
  }
}

export async function loadRefreshToken(): Promise<string | null> {
  if (memoryRefreshToken) return memoryRefreshToken;
  if (Platform.OS === 'web') {
    try {
      const r = window.localStorage?.getItem('afribuild_refresh') || window.sessionStorage?.getItem('afribuild_refresh') || null;
      memoryRefreshToken = r;
      return r;
    } catch {
      return null;
    }
  }
  try {
    const r = await SecureStore.getItemAsync('afribuild.refresh');
    memoryRefreshToken = r;
    return r;
  } catch {
    return null;
  }
}

export async function refreshSessionToken(): Promise<string | null> {
  const refreshToken = await loadRefreshToken();
  if (!refreshToken) return null;
  try {
    const res = await fetch(`${API}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) {
      await saveSessionTokens(null, null);
      return null;
    }
    const data = await res.json();
    if (data.accessToken) {
      await saveSessionTokens(data.accessToken, data.refreshToken || refreshToken);
      return data.accessToken;
    }
    return null;
  } catch {
    return null;
  }
}

export function AuthPanel({ onAuthenticated }: { onAuthenticated: (token: string) => void }) {
  const router = useRouter();
  const { t } = useI18n();
  const [authMethod, setAuthMethod] = useState<'password' | 'otp'>('password');
  const [destination, setDestination] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  async function loginWithPassword() {
    if (!destination.trim() || !password) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const res = await fetch(`${API}/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: destination.trim().replace(/\s+/g, ''),
          password,
          mfaCode: mfaCode.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.mfaRequired) setMfaRequired(true);
        throw new Error(data.error || 'Identifiants incorrects');
      }
      await saveSessionTokens(data.accessToken, data.refreshToken || null);
      onAuthenticated(data.accessToken);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erreur de connexion');
    } finally {
      setBusy(false);
    }
  }

  async function startOtp() {
    if (!destination.trim()) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const r = await fetch(`${API}/v1/auth/challenges`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destination: destination.trim(), country: 'TG', purpose: 'login' }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Impossible d’envoyer le code');
      setSent(true);
      setInfo(t.otpSentNotice);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Service OTP indisponible');
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp() {
    if (!destination.trim() || code.trim().length !== 6) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const r = await fetch(`${API}/v1/auth/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          destination: destination.trim(),
          code: code.trim(),
          mfaCode: mfaCode.trim() || undefined,
          country: 'TG',
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        if (data.mfaRequired) setMfaRequired(true);
        throw new Error(data.error || 'Code refusé');
      }
      await saveSessionTokens(data.accessToken, data.refreshToken || null);
      onAuthenticated(data.accessToken);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Vérification impossible');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={s.authCard}>
      <View style={s.authIcon}>
        <Ionicons name="person-circle-outline" size={24} color={C.green} />
      </View>
      <Text style={s.authTitle}>{t.authLoginTitle}</Text>
      <Text style={s.authHint}>{t.authPhoneOrEmail}</Text>

      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
        <Pressable
          onPress={() => {
            setAuthMethod('password');
            setError('');
            setInfo('');
          }}
          accessibilityRole="button"
          accessibilityLabel="Connexion par mot de passe"
          style={[s.chip, authMethod === 'password' && s.chipSelected, { minHeight: 38 }]}
        >
          <Text style={[s.chipText, authMethod === 'password' && s.chipTextSelected]}>Mot de passe</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            setAuthMethod('otp');
            setError('');
            setInfo('');
          }}
          accessibilityRole="button"
          accessibilityLabel="Connexion par code OTP"
          style={[s.chip, authMethod === 'otp' && s.chipSelected, { minHeight: 38 }]}
        >
          <Text style={[s.chipText, authMethod === 'otp' && s.chipTextSelected]}>Code OTP</Text>
        </Pressable>
      </View>

      <TextInput
        value={destination}
        onChangeText={setDestination}
        autoCapitalize="none"
        keyboardType="default"
        placeholder="+228 90 00 00 00 ou email"
        placeholderTextColor={C.muted}
        accessibilityLabel="Numéro de téléphone ou email"
        style={s.authInput}
      />

      {authMethod === 'password' ? (
        <>
          <View style={[s.authInput, { flexDirection: 'row', alignItems: 'center', paddingRight: 10 }]}>
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              placeholder="Mot de passe"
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

          {mfaRequired && (
            <TextInput
              value={mfaCode}
              onChangeText={v => setMfaCode(v.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              placeholder={t.authTotpPlaceholder}
              placeholderTextColor={C.muted}
              accessibilityLabel="Code de sécurité 2FA"
              style={[s.authInput, s.authCode]}
            />
          )}

          <Pressable
            onPress={loginWithPassword}
            disabled={busy || !destination.trim() || !password}
            accessibilityRole="button"
            accessibilityLabel="Se connecter"
            style={[
              s.primaryButton,
              s.authButton,
              (busy || !destination.trim() || !password) && { opacity: 0.55 },
            ]}
          >
            {busy ? (
              <ActivityIndicator color={C.limeDark} />
            ) : (
              <>
                <Text style={s.primaryButtonText}>{t.btnSignIn}</Text>
                <Ionicons name="arrow-forward" size={16} color={C.limeDark} />
              </>
            )}
          </Pressable>
        </>
      ) : (
        <>
          {sent && (
            <>
              <TextInput
                value={code}
                onChangeText={v => setCode(v.replace(/\D/g, '').slice(0, 6))}
                keyboardType="number-pad"
                placeholder={t.authCodePlaceholder}
                placeholderTextColor={C.muted}
                accessibilityLabel="Code OTP à 6 chiffres"
                style={[s.authInput, s.authCode]}
                autoFocus
              />
              {mfaRequired && (
                <TextInput
                  value={mfaCode}
                  onChangeText={v => setMfaCode(v.replace(/\D/g, '').slice(0, 6))}
                  keyboardType="number-pad"
                  placeholder={t.authTotpPlaceholder}
                  placeholderTextColor={C.muted}
                  accessibilityLabel="Code 2FA"
                  style={[s.authInput, s.authCode]}
                />
              )}
              <Pressable onPress={() => setSent(false)} style={{ marginTop: 8 }}>
                <Text style={[s.authModeActive, { textAlign: 'center', fontSize: 12 }]}>{t.authSwitchMode}</Text>
              </Pressable>
            </>
          )}

          <Pressable
            onPress={sent ? verifyOtp : startOtp}
            disabled={busy || !destination.trim() || (sent && code.length !== 6)}
            accessibilityRole="button"
            accessibilityLabel={sent ? t.btnVerifyOtp : t.btnSendOtp}
            style={[
              s.primaryButton,
              s.authButton,
              (busy || !destination.trim() || (sent && code.length !== 6)) && { opacity: 0.55 },
            ]}
          >
            {busy ? (
              <ActivityIndicator color={C.limeDark} />
            ) : (
              <>
                <Text style={s.primaryButtonText}>{sent ? t.btnVerifyOtp : t.btnSendOtp}</Text>
                <Ionicons name="arrow-forward" size={16} color={C.limeDark} />
              </>
            )}
          </Pressable>
        </>
      )}

      {!!error && <Text style={[s.authMessage, { color: C.danger }]}>{error}</Text>}
      {!!info && <Text style={s.authMessage}>{info}</Text>}

      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: C.line,
          marginTop: 14,
          paddingTop: 12,
          flexDirection: 'row',
          justifyContent: 'space-around',
        }}
      >
        <Pressable onPress={() => router.push('/login')} hitSlop={8}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: C.green }}>Page connexion</Text>
        </Pressable>
        <Text style={{ fontSize: 12, color: C.muted }}>•</Text>
        <Pressable onPress={() => router.push('/register')} hitSlop={8}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: C.green }}>Créer un compte</Text>
        </Pressable>
      </View>
    </View>
  );
}
