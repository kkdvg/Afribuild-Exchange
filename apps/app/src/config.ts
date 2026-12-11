const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
const productionApiUrl = 'https://afribuild-exchange.onrender.com';

function resolveApiUrl(): string {
  if (envUrl) return envUrl.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    return 'http://localhost:4000';
  }
  if (process.env.NODE_ENV !== 'production') {
    return 'http://localhost:4000';
  }
  // Keep the public app and Telegram Mini App connected if the static host
  // doesn't inject Expo's build-time environment variable.
  return productionApiUrl;
}

export const API = resolveApiUrl();
