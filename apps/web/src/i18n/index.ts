/**
 * M11 PR4 · i18n 基建
 *
 * 默认 zh-CN · v0.1 定位中文用户单租户单机 · 英文翻译留 v0.2
 *
 * 用法:
 *   import { useTranslation } from 'react-i18next';
 *   const { t } = useTranslation();
 *   <h1>{t('settings.title')}</h1>
 *   <span>{t('header.subtitle_v01', { tenant: tenantName })}</span>
 *
 * 切语言(v0.2):
 *   i18n.changeLanguage('en');  // 英文 key 为空 · returnEmptyString=false → fallback 中文
 *   localStorage.setItem('i18nextLng', 'en');
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import zhCN from './locales/zh-CN.json';
import en from './locales/en.json';

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      'zh-CN': { translation: zhCN },
      en: { translation: en },
    },
    fallbackLng: 'zh-CN',
    supportedLngs: ['zh-CN', 'en'],
    interpolation: { escapeValue: false }, // React 已处理 XSS
    returnEmptyString: false, // en 留空 → fallback 到 zh-CN
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
      lookupLocalStorage: 'i18nextLng',
    },
  });

export default i18n;
