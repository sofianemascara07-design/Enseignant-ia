export type UiLang = 'fr' | 'ar';

export const UI_LANG_STORAGE_KEY = 'madrassati_ui_lang_v1';

export const SUBJECT_LABELS_AR: Record<string, string> = {
  Anglais: 'اللغة الإنجليزية',
  Français: 'اللغة الفرنسية',
  Mathématiques: 'الرياضيات',
  'Sciences Naturelles': 'علوم الطبيعة والحياة',
  Physique: 'العلوم الفيزيائية والتكنولوجيا',
  Arabe: 'اللغة العربية',
  'Histoire-Géographie': 'التاريخ والجغرافيا',
};

export const DOC_TYPE_LABELS_AR: Record<string, string> = {
  cours: 'درس',
  fiche: 'مذكرة بيداغوجية',
  examen: 'اختبار فصلي',
  devoir: 'فرض محروس',
  exercice: 'سلسلة تمارين',
};

export function getSubjectLabel(subject: string, uiLang: UiLang): string {
  if (uiLang === 'ar') {
    return SUBJECT_LABELS_AR[subject] || subject;
  }
  return subject;
}
