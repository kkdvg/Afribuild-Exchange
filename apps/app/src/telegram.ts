import { useEffect, useState } from 'react';

type TelegramMainButton = {
  text: string;
  color: string;
  textColor: string;
  isVisible: boolean;
  isActive: boolean;
  show: () => void;
  hide: () => void;
  enable: () => void;
  disable: () => void;
  setText: (text: string) => void;
  onClick: (cb: () => void) => void;
  offClick: (cb: () => void) => void;
};

type TelegramWebApp = {
  ready: () => void;
  expand: () => void;
  initData: string;
  colorScheme?: 'light' | 'dark';
  themeParams?: {
    bg_color?: string;
    text_color?: string;
    hint_color?: string;
    button_color?: string;
    button_text_color?: string;
    secondary_bg_color?: string;
  };
  MainButton?: TelegramMainButton;
};

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

export function useTelegram() {
  const [state, setState] = useState<{
    inside: boolean;
    initData: string;
    themeParams?: TelegramWebApp['themeParams'];
    webApp?: TelegramWebApp;
  }>({ inside: false, initData: '' });

  useEffect(() => {
    const app = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;
    if (app && app.initData) {
      app.ready();
      app.expand();
      setState({
        inside: true,
        initData: app.initData,
        themeParams: app.themeParams,
        webApp: app,
      });
    }
  }, []);

  return state;
}
