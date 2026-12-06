const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();

function resolveApiUrl(): string {
  if (envUrl) return envUrl.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    return 'http://localhost:4000';
  }
  if (process.env.NODE_ENV !== 'production') {
    return 'http://localhost:4000';
  }
  throw new Error('EXPO_PUBLIC_API_URL doit être configurée en production');
}

export const API = resolveApiUrl();
