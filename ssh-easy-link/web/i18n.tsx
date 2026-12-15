import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { EN_DICT, translateText, type Lang } from './i18nDict';

export { EN_DICT, translateText, type Lang };

const STORAGE_KEY = 'sel.lang';

function readInitialLang(): Lang {
  try {
    const queryLang = new URLSearchParams(window.location.search).get('lang');
    if (queryLang === 'en' || queryLang === 'zh') {
      return queryLang;
    }
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'en' || stored === 'zh') {
      return stored;
    }
  } catch {}
  return 'zh';
}

interface I18nContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  t: (zhText: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'zh',
  setLang: () => {},
  t: text => text,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = lang === 'en' ? 'SSH Easy Link' : 'SSH 简易连接';
  }, [lang]);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang: next => {
        setLangState(next);
        try {
          window.localStorage.setItem(STORAGE_KEY, next);
        } catch {}
      },
      t: zhText => translateText(lang, zhText),
    }),
    [lang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
