// Arayüz geçişinde (görsel tasarım) eklenen yeni metinler.
// i18n.js'teki addStrings varsa sözlüğe eklenir; yoksa ut() kendi küçük sözlüğüne bakar.
import * as i18n from '../i18n.js';

const TR = {
  'ui.moreActions': 'Diğer işlemler',
  'ui.pdfGroup': 'PDF',
  'ui.sectionGroup': 'Bölüm',
  'ui.qaActions': 'Soru işlemleri',
  'ui.statusGroup': 'Durum',
  'ui.pdfTools': 'PDF araçları',
  'ui.colors': 'Renkler',
  'ui.pageNav': 'Sayfa gezintisi',
};

const EN = {
  'ui.moreActions': 'More actions',
  'ui.pdfGroup': 'PDF',
  'ui.sectionGroup': 'Section',
  'ui.qaActions': 'Question actions',
  'ui.statusGroup': 'Status',
  'ui.pdfTools': 'PDF tools',
  'ui.colors': 'Colors',
  'ui.pageNav': 'Page navigation',
};

const addStrings = i18n['addStrings'];
if (typeof addStrings === 'function') addStrings(TR, EN);

export function ut(key, vars) {
  const s = i18n.t(key, vars);
  if (s !== key) return s;
  const dict = i18n.getLang() === 'en' ? EN : TR;
  return dict[key] ?? TR[key] ?? key;
}
