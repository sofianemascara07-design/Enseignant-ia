import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileSpreadsheet,
  Loader2,
  Mic,
  Plus,
  RefreshCw,
  ScanText,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { LevelType, SubjectType, TrimesterType } from '../types';
import { buildApiHeaders, getApiBase, parseJsonSafe } from '../utils/authHeaders';
import { exportFilledImportedWorkbook, ImportedExcelRow } from '../utils/excelGradebook';
import { getSubjectLabel, UiLang } from '../utils/i18n';
import { ExcelImportModal, ImportedExcelTemplateMeta } from './ExcelImportModal';

export interface GradeStudentRow {
  id: string;
  fullName: string;
  continuous: number | null;
  devoir: number | null;
  exam: number | null;
  reportedAverage: number | null;
  remarks: string;
  excelRowIndex?: number;
}

type AverageFormula = 'cem_official' | 'simple' | 'custom';

interface ConformityIssue {
  rowId: string;
  rowIndex: number;
  studentName: string;
  severity: 'error' | 'warning';
  code: 'OUT_OF_RANGE' | 'AVERAGE_MISMATCH' | 'MISSING_GRADE' | 'DUPLICATE_NAME' | 'DECIMAL_STEP';
  message: string;
  suggestedFix?: {
    field: 'continuous' | 'devoir' | 'exam' | 'reportedAverage';
    value: number;
    label: string;
  };
}

interface GradesOcrViewProps {
  uiLang?: UiLang;
  isAdmin: boolean;
  isLicensed: boolean;
  adminToken?: string | null;
  licenseCode: string | null;
  trialsUsed: number;
  maxTrials: number;
  onIncrementTrial: () => void;
  onOpenActivationModal: () => void;
}

const STORAGE_KEY = 'madrassati_gradebook_v1';

const SUBJECTS: SubjectType[] = [
  'Anglais',
  'Français',
  'Mathématiques',
  'Sciences Naturelles',
  'Physique',
  'Arabe',
  'Histoire-Géographie',
];

const LEVELS: LevelType[] = ['1AM', '2AM', '3AM', '4AM'];
const TRIMESTERS: TrimesterType[] = ['T1', 'T2', 'T3'];

function makeRowId(): string {
  return `stu_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeNameForMatch(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function findMatchingStudentRowIndex(existingRows: GradeStudentRow[], candidateName: string): number {
  const norm = normalizeNameForMatch(candidateName);
  if (!norm) return -1;

  const exactIdx = existingRows.findIndex((r) => normalizeNameForMatch(r.fullName) === norm);
  if (exactIdx !== -1) return exactIdx;

  // Fallback: match regardless of Last-First vs First-Last order (e.g. "BENALI Amine" vs "Amine Benali")
  const candidateTokens = norm.split(' ').filter(Boolean).sort().join('|');
  if (!candidateTokens.includes('|')) return -1;
  return existingRows.findIndex((r) => {
    const existingTokens = normalizeNameForMatch(r.fullName).split(' ').filter(Boolean).sort().join('|');
    return existingTokens === candidateTokens;
  });
}

function parseGradeInput(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? round2(num) : null;
}

function computeAppreciation(avg: number | null, uiLang: UiLang): string {
  if (avg === null) return '—';
  if (uiLang === 'ar') {
    if (avg >= 16) return 'ممتاز';
    if (avg >= 14) return 'جيد جداً';
    if (avg >= 12) return 'جيد';
    if (avg >= 10) return 'مقبول';
    return 'دون المتوسط';
  }
  if (avg >= 16) return 'Très Bien';
  if (avg >= 14) return 'Bien';
  if (avg >= 12) return 'Assez Bien';
  if (avg >= 10) return 'Passable';
  return 'Insuffisant';
}

function computeStudentAverage(
  row: GradeStudentRow,
  formula: AverageFormula,
  weights: { continuous: number; devoir: number; exam: number }
): number | null {
  const c = row.continuous;
  const d = row.devoir;
  const e = row.exam;

  if (formula === 'cem_official') {
    if (e === null) return null;
    if (c !== null && d !== null) {
      return round2(((c + d) / 2 + e * 2) / 3);
    }
    if (c !== null) {
      return round2((c + e * 2) / 3);
    }
    if (d !== null) {
      return round2((d + e * 2) / 3);
    }
    return null;
  }

  if (formula === 'simple') {
    const vals = [c, d, e].filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length === 0) return null;
    return round2(vals.reduce((a, b) => a + b, 0) / vals.length);
  }

  let totalWeight = 0;
  let weightedSum = 0;
  if (c !== null && weights.continuous > 0) {
    weightedSum += c * weights.continuous;
    totalWeight += weights.continuous;
  }
  if (d !== null && weights.devoir > 0) {
    weightedSum += d * weights.devoir;
    totalWeight += weights.devoir;
  }
  if (e !== null && weights.exam > 0) {
    weightedSum += e * weights.exam;
    totalWeight += weights.exam;
  }
  if (totalWeight <= 0) return null;
  return round2(weightedSum / totalWeight);
}

async function safeCopyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function fileToOptimizedDataUrl(
  file: File,
  isAr: boolean
): Promise<{ base64: string; mimeType: string; previewUrl: string }> {
  if (file.type === 'application/pdf') {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(isAr ? 'تعذرت قراءة ملف PDF.' : 'Impossible de lire le fichier PDF.'));
      reader.readAsDataURL(file);
    });
    return {
      base64: dataUrl.split(',')[1] || '',
      mimeType: 'application/pdf',
      previewUrl: '',
    };
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(isAr ? 'تعذرت قراءة الصورة.' : 'Impossible de lire l’image.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(isAr ? 'صيغة الصورة غير مدعومة.' : 'Format d’image non pris en charge.'));
    i.src = dataUrl;
  });

  const maxSide = 1800;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxSide || h > maxSide) {
    if (w >= h) {
      h = Math.round((h * maxSide) / w);
      w = maxSide;
    } else {
      w = Math.round((w * maxSide) / h);
      h = maxSide;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      base64: dataUrl.split(',')[1] || '',
      mimeType: file.type || 'image/jpeg',
      previewUrl: dataUrl,
    };
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const compressed = canvas.toDataURL('image/jpeg', 0.9);
  return {
    base64: compressed.split(',')[1] || '',
    mimeType: 'image/jpeg',
    previewUrl: compressed,
  };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      resolve(str.split(',')[1] || '');
    };
    reader.onerror = () => reject(new Error('Impossible de lire l’audio enregistré.'));
    reader.readAsDataURL(blob);
  });
}

const SAMPLE_ROWS_FR: GradeStudentRow[] = [
  {
    id: 'sample_1',
    fullName: 'Benali Amine',
    continuous: 16,
    devoir: 15.5,
    exam: 17,
    reportedAverage: 16.58,
    remarks: '',
  },
  {
    id: 'sample_2',
    fullName: 'Mansouri Sara',
    continuous: 14,
    devoir: 13.5,
    exam: 14.5,
    reportedAverage: 14.25,
    remarks: '',
  },
  {
    id: 'sample_3',
    fullName: 'Khelifi Yacine',
    continuous: 9.5,
    devoir: 10,
    exam: 11,
    reportedAverage: 10.58,
    remarks: '',
  },
];

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const GradesOcrView: React.FC<GradesOcrViewProps> = ({
  uiLang = 'fr',
  isAdmin,
  isLicensed,
  adminToken,
  licenseCode,
  trialsUsed,
  maxTrials,
  onIncrementTrial,
  onOpenActivationModal,
}) => {
  const isAr = uiLang === 'ar';
  const hasProOrAdmin = Boolean(isAdmin || isLicensed);

  const [className, setClassName] = useState('4AM M1');
  const [level, setLevel] = useState<LevelType>('4AM');
  const [subject, setSubject] = useState<SubjectType>('Anglais');
  const [trimester, setTrimester] = useState<TrimesterType>('T1');
  const [formula, setFormula] = useState<AverageFormula>('cem_official');
  const [customWeights, setCustomWeights] = useState({ continuous: 1, devoir: 1, exam: 2 });

  const [rows, setRows] = useState<GradeStudentRow[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { rows?: GradeStudentRow[] };
        if (Array.isArray(parsed.rows) && parsed.rows.length > 0) {
          return parsed.rows;
        }
      }
    } catch {
      // Ignore storage error
    }
    return SAMPLE_ROWS_FR;
  });

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as {
          className?: string;
          subject?: SubjectType;
          level?: LevelType;
          trimester?: TrimesterType;
          formula?: AverageFormula;
        };
        if (parsed.className) setClassName(parsed.className);
        if (parsed.subject) setSubject(parsed.subject);
        if (parsed.level) setLevel(parsed.level);
        if (parsed.trimester) setTrimester(parsed.trimester);
        if (parsed.formula) setFormula(parsed.formula);
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ rows, className, subject, level, trimester, formula })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [rows, className, subject, level, trimester, formula]);

  // OCR state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [ocrPreviewUrl, setOcrPreviewUrl] = useState<string>('');
  const [ocrPayload, setOcrPayload] = useState<{ base64: string; mimeType: string; fileName: string } | null>(null);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrModeReplace, setOcrModeReplace] = useState(false);

  // Voice state
  const [voiceMode, setVoiceMode] = useState<'both' | 'names_only' | 'grades_only'>('both');
  const [voiceLang, setVoiceLang] = useState<'fr-FR' | 'ar-DZ'>(isAr ? 'ar-DZ' : 'fr-FR');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [isSpeechListening, setIsSpeechListening] = useState(false);
  const [isAudioRecording, setIsAudioRecording] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    setVoiceLang(isAr ? 'ar-DZ' : 'fr-FR');
  }, [isAr]);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedExcel, setCopiedExcel] = useState(false);
  const [conformityCheckedAt, setConformityCheckedAt] = useState<string | null>(null);

  // Excel Numérisation Import Modal state
  const [showExcelImportModal, setShowExcelImportModal] = useState(false);
  const [activeExcelTemplate, setActiveExcelTemplate] = useState<ImportedExcelTemplateMeta | null>(null);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {}
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {}
    };
  }, []);

  const computedMap = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const r of rows) {
      map.set(r.id, computeStudentAverage(r, formula, customWeights));
    }
    return map;
  }, [rows, formula, customWeights]);

  const conformityIssues = useMemo<ConformityIssue[]>(() => {
    const issues: ConformityIssue[] = [];
    const seenNames = new Map<string, number>();

    rows.forEach((row, idx) => {
      const displayName = row.fullName.trim() || (isAr ? `التلميذ #${idx + 1}` : `Élève #${idx + 1}`);
      const normName = normalizeNameForMatch(row.fullName);

      if (!row.fullName.trim()) {
        issues.push({
          rowId: row.id,
          rowIndex: idx,
          studentName: displayName,
          severity: 'warning',
          code: 'MISSING_GRADE',
          message: isAr ? `السطر ${idx + 1}: اسم ولقب التلميذ مفقود.` : `Ligne ${idx + 1} : nom et prénom de l’élève manquant.`,
        });
      } else {
        const firstIdx = seenNames.get(normName);
        if (firstIdx !== undefined) {
          issues.push({
            rowId: row.id,
            rowIndex: idx,
            studentName: displayName,
            severity: 'error',
            code: 'DUPLICATE_NAME',
            message: isAr
              ? `اسم مكرر: "${displayName}" موجود مسبقاً في السطر ${firstIdx + 1}.`
              : `Doublon détecté : "${displayName}" apparaît déjà à la ligne ${firstIdx + 1}.`,
          });
        } else {
          seenNames.set(normName, idx);
        }
      }

      const fields: Array<{ key: 'continuous' | 'devoir' | 'exam' | 'reportedAverage'; label: string; val: number | null }> = [
        { key: 'continuous', label: isAr ? 'التقويم المستمر' : 'Éval. continue', val: row.continuous },
        { key: 'devoir', label: isAr ? 'الفرض' : 'Devoir', val: row.devoir },
        { key: 'exam', label: isAr ? 'الاختبار' : 'Examen', val: row.exam },
        { key: 'reportedAverage', label: isAr ? 'معدل الدفتر' : 'Moyenne carnet', val: row.reportedAverage },
      ];

      for (const f of fields) {
        if (f.val === null) continue;
        if (f.val < 0 || f.val > 20) {
          const looksLikeMissingDecimal = f.val > 20 && f.val <= 200;
          const fixedVal = looksLikeMissingDecimal ? round2(f.val / 10) : 20;
          issues.push({
            rowId: row.id,
            rowIndex: idx,
            studentName: displayName,
            severity: 'error',
            code: 'OUT_OF_RANGE',
            message: isAr
              ? `${f.label} خارج السلم [0–20]: ${f.val}${looksLikeMissingDecimal ? ` (القراءة المحتملة: ${fixedVal})` : ''}.`
              : `${f.label} hors barème [0–20] : ${f.val}${looksLikeMissingDecimal ? ` (lecture OCR probable : ${fixedVal})` : ''}.`,
            suggestedFix: {
              field: f.key,
              value: fixedVal,
              label: isAr
                ? looksLikeMissingDecimal
                  ? `تصحيح إلى ${fixedVal}`
                  : 'تثبيت عند 20'
                : looksLikeMissingDecimal
                  ? `Corriger en ${fixedVal}`
                  : 'Plafonner à 20',
            },
          });
        } else if (f.key !== 'reportedAverage') {
          const quarterDiff = Math.abs(Math.round(f.val * 4) - f.val * 4);
          if (quarterDiff > 0.01) {
            issues.push({
              rowId: row.id,
              rowIndex: idx,
              studentName: displayName,
              severity: 'warning',
              code: 'DECIMAL_STEP',
              message: isAr
                ? `نقطة ${f.label} غير معتادة (${f.val}): يرجى التأكد من الفاصلة في الدفتر.`
                : `${f.label} inhabituelle (${f.val}) : vérifiez la virgule sur le carnet (pas de 0.25 attendu).`,
            });
          }
        }
      }

      if (row.continuous === null || row.devoir === null || row.exam === null) {
        const missing: string[] = [];
        if (row.continuous === null) missing.push(isAr ? 'التقويم' : 'Éval.');
        if (row.devoir === null) missing.push(isAr ? 'الفرض' : 'Devoir');
        if (row.exam === null) missing.push(isAr ? 'الاختبار' : 'Examen');
        issues.push({
          rowId: row.id,
          rowIndex: idx,
          studentName: displayName,
          severity: 'warning',
          code: 'MISSING_GRADE',
          message: isAr ? `نقطة/نقاط ناقصة: ${missing.join('، ')}.` : `Note(s) manquante(s) : ${missing.join(', ')}.`,
        });
      }

      const calc = computedMap.get(row.id) ?? null;
      if (calc !== null && row.reportedAverage !== null && row.reportedAverage >= 0 && row.reportedAverage <= 20) {
        const diff = round2(Math.abs(calc - row.reportedAverage));
        if (diff > 0.15) {
          issues.push({
            rowId: row.id,
            rowIndex: idx,
            studentName: displayName,
            severity: 'error',
            code: 'AVERAGE_MISMATCH',
            message: isAr
              ? `فارق في المعدل: الدفتر ${row.reportedAverage.toFixed(2)} مقابل المحسوب ${calc.toFixed(2)} (فارق ${diff.toFixed(2)}).`
              : `Écart moyenne : carnet ${row.reportedAverage.toFixed(2)} vs calculée ${calc.toFixed(2)} (écart ${diff.toFixed(2)}).`,
            suggestedFix: {
              field: 'reportedAverage',
              value: calc,
              label: isAr ? `اعتماد ${calc.toFixed(2)}` : `Aligner sur ${calc.toFixed(2)}`,
            },
          });
        }
      }
    });

    return issues;
  }, [rows, computedMap, isAr]);

  const classStats = useMemo(() => {
    const avgs = rows
      .map((r) => computedMap.get(r.id) ?? r.reportedAverage)
      .filter((v): v is number => v !== null && v >= 0 && v <= 20);
    const classAvg = avgs.length > 0 ? round2(avgs.reduce((a, b) => a + b, 0) / avgs.length) : 0;
    const passed = avgs.filter((v) => v >= 10).length;
    const passRate = avgs.length > 0 ? Math.round((passed / avgs.length) * 100) : 0;
    const errorCount = conformityIssues.filter((i) => i.severity === 'error').length;
    const warningCount = conformityIssues.filter((i) => i.severity === 'warning').length;
    return {
      total: rows.length,
      evaluated: avgs.length,
      classAvg,
      passed,
      passRate,
      errorCount,
      warningCount,
    };
  }, [rows, computedMap, conformityIssues]);

  const mergeExtractedStudents = (
    incoming: Array<{
      fullName?: string;
      continuous?: number | null;
      devoir?: number | null;
      exam?: number | null;
      reportedAverage?: number | null;
      remarks?: string;
      excelRowIndex?: number;
    }>,
    replaceExisting: boolean
  ) => {
    const cleanIncoming = incoming
      .map((item) => ({
        fullName: String(item.fullName || '').trim(),
        continuous: typeof item.continuous === 'number' && Number.isFinite(item.continuous) ? round2(item.continuous) : null,
        devoir: typeof item.devoir === 'number' && Number.isFinite(item.devoir) ? round2(item.devoir) : null,
        exam: typeof item.exam === 'number' && Number.isFinite(item.exam) ? round2(item.exam) : null,
        reportedAverage:
          typeof item.reportedAverage === 'number' && Number.isFinite(item.reportedAverage)
            ? round2(item.reportedAverage)
            : null,
        remarks: String(item.remarks || '').trim(),
        excelRowIndex: item.excelRowIndex,
      }))
      .filter((item) => item.fullName.length > 0);

    if (cleanIncoming.length === 0) {
      throw new Error(
        isAr
          ? 'لم يتم العثور على أي تلميذ. يرجى التأكد من وضوح الصورة أو الإملاء الصوتي.'
          : 'Aucun élève détecté. Vérifiez la netteté de l’image ou la dictée.'
      );
    }

    if (replaceExisting) {
      setRows(
        cleanIncoming.map((item) => ({
          id: makeRowId(),
          ...item,
        }))
      );
      return cleanIncoming.length;
    }

    setRows((prev) => {
      const next = [...prev];
      for (const item of cleanIncoming) {
        const matchIdx = findMatchingStudentRowIndex(next, item.fullName);
        if (matchIdx !== -1) {
          const cur = next[matchIdx];
          next[matchIdx] = {
            ...cur,
            continuous: item.continuous !== null ? item.continuous : cur.continuous,
            devoir: item.devoir !== null ? item.devoir : cur.devoir,
            exam: item.exam !== null ? item.exam : cur.exam,
            reportedAverage: item.reportedAverage !== null ? item.reportedAverage : cur.reportedAverage,
            remarks: item.remarks || cur.remarks,
            excelRowIndex: cur.excelRowIndex ?? item.excelRowIndex,
          };
        } else {
          next.push({ id: makeRowId(), ...item });
        }
      }
      return next;
    });

    return cleanIncoming.length;
  };

  const handleImportExcelStudents = (params: {
    students: ImportedExcelRow[];
    replaceExisting: boolean;
    detectedClassName?: string;
    templateMeta?: ImportedExcelTemplateMeta;
  }) => {
    setErrorMsg(null);
    const count = mergeExtractedStudents(params.students, params.replaceExisting);
    if (params.detectedClassName && !/^Feuil|^Sheet|^ورقة/i.test(params.detectedClassName)) {
      setClassName(params.detectedClassName);
    }
    if (params.templateMeta) {
      setActiveExcelTemplate(params.templateMeta);
    } else if (params.replaceExisting) {
      setActiveExcelTemplate(null);
    }
    setConformityCheckedAt(
      new Date().toLocaleTimeString(isAr ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' })
    );
    setStatusMsg(
      isAr
        ? `تم شحن ملف الرقمنة بنجاح: ${count} تلميذ من ورقة "${params.templateMeta?.sheetName || params.detectedClassName || ''}". يمكنك الآن ملء النقاط بالكاميرا (OCR) أو بالصوت أو يدوياً.`
        : `Fichier Numérisation chargé : ${count} élève(s) importé(s). Remplissez maintenant les notes par OCR, dictée vocale ou saisie directe.`
    );
  };

  const handleExportBackToImportedExcel = () => {
    if (!activeExcelTemplate) return;
    setErrorMsg(null);
    try {
      const count = exportFilledImportedWorkbook({
        buffer: activeExcelTemplate.buffer,
        sheetName: activeExcelTemplate.sheetName,
        headerRowIndex: activeExcelTemplate.headerRowIndex,
        mapping: activeExcelTemplate.mapping,
        rows: rows.map((r) => ({
          ...r,
          computedAverage: computedMap.get(r.id) ?? null,
        })),
        originalFileName: activeExcelTemplate.fileName,
      });
      setStatusMsg(
        isAr
          ? `تم ملء وتصدير ${count} تلميذ داخل ملف الرقمنة الأصلي (${activeExcelTemplate.fileName}).`
          : `Fichier Numérisation rempli et téléchargé (${count} élève(s) mis à jour dans ${activeExcelTemplate.fileName}).`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر التصدير إلى ملف الرقمنة المستورد.'
            : 'Erreur lors de l’export dans le fichier Excel importé.'
      );
    }
  };

  const handleSelectOcrFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const optimized = await fileToOptimizedDataUrl(file, isAr);
      setOcrPreviewUrl(optimized.previewUrl);
      setOcrPayload({
        base64: optimized.base64,
        mimeType: optimized.mimeType,
        fileName: file.name,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : isAr ? 'خطأ في قراءة الملف.' : 'Erreur lecture du fichier.');
    }
  };

  const handleRunOcr = async () => {
    if (!ocrPayload) {
      setErrorMsg(
        isAr
          ? 'يرجى التقاط صورة أو استيراد صفحة من دفتر النقاط أولاً.'
          : 'Sélectionnez ou photographiez d’abord une page de carnet de notes.'
      );
      return;
    }
    if (!hasProOrAdmin && trialsUsed >= maxTrials) {
      onOpenActivationModal();
      return;
    }

    setOcrLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const apiBase = getApiBase();
      const headers = await buildApiHeaders({ licenseCode, trialsUsed, adminToken });
      const res = await fetch(`${apiBase}/api/ai/ocr-gradebook`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64: ocrPayload.base64,
          mimeType: ocrPayload.mimeType,
          className,
          subject,
          trimester,
        }),
      });
      const data = await parseJsonSafe<{
        detectedClassName?: string;
        detectedSubject?: string;
        ocrConfidenceNote?: string;
        students?: Array<{
          fullName?: string;
          continuous?: number | null;
          devoir?: number | null;
          exam?: number | null;
          reportedAverage?: number | null;
          remarks?: string;
        }>;
        error?: string;
        locked?: boolean;
      }>(res);

      if (!res.ok) {
        if (res.status === 402 || data.locked) onOpenActivationModal();
        throw new Error(data.error || (isAr ? 'تعذر استخراج النقاط عبر OCR.' : 'Échec de l’extraction OCR.'));
      }

      const count = mergeExtractedStudents(data.students || [], ocrModeReplace);
      if (data.detectedClassName && data.detectedClassName.trim()) {
        setClassName(data.detectedClassName.trim());
      }
      if (!hasProOrAdmin) onIncrementTrial();
      setConformityCheckedAt(new Date().toLocaleTimeString(isAr ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }));
      setStatusMsg(
        isAr
          ? `تم استخراج ${count} تلميذ(اً) من دفتر النقاط بنجاح. تحقق من تقرير المطابقة أدناه قبل التصدير إلى Excel.`
          : `OCR terminé : ${count} élève(s) extrait(s) du carnet. ${data.ocrConfidenceNote ? data.ocrConfidenceNote : 'Vérifiez le panneau de conformité ci-dessous avant export Excel.'}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : isAr ? 'خطأ OCR.' : 'Erreur OCR.');
    } finally {
      setOcrLoading(false);
    }
  };

  const startLiveSpeechDictation = () => {
    setErrorMsg(null);
    const SpeechRecCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionInstance; webkitSpeechRecognition?: new () => SpeechRecognitionInstance })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionInstance }).webkitSpeechRecognition;

    if (!SpeechRecCtor) {
      setErrorMsg(
        isAr
          ? 'الإملاء المباشر غير مدعوم في هذا المتصفح: استعمل زر « تسجيل صوتي ذكي » بجانبه.'
          : 'La dictée directe navigateur n’est pas disponible sur cet appareil : utilisez le bouton « Audio Micro IA » juste à côté.'
      );
      return;
    }

    try {
      const rec = new SpeechRecCtor();
      rec.lang = voiceLang;
      rec.continuous = true;
      rec.interimResults = true;
      const baseText = voiceTranscript.trim() ? `${voiceTranscript.trim()} ` : '';
      let finalSegment = '';

      rec.onresult = (event) => {
        let interim = '';
        let latestFinal = '';
        for (let i = 0; i < event.results.length; i++) {
          const r = event.results[i];
          if (r.isFinal) {
            latestFinal += `${r[0].transcript} `;
          } else {
            interim += r[0].transcript;
          }
        }
        finalSegment = latestFinal;
        setVoiceTranscript((baseText + finalSegment + interim).trim());
      };

      rec.onerror = (ev) => {
        setIsSpeechListening(false);
        if (ev.error !== 'aborted' && ev.error !== 'no-speech') {
          setErrorMsg(
            isAr
              ? `خطأ في الميكروفون (${ev.error}). جرّب زر « تسجيل صوتي ذكي ».`
              : `Erreur micro (${ev.error}). Essayez « Audio Micro IA ».`
          );
        }
      };

      rec.onend = () => {
        setIsSpeechListening(false);
      };

      recognitionRef.current = rec;
      rec.start();
      setIsSpeechListening(true);
    } catch {
      setErrorMsg(
        isAr
          ? 'تعذر تشغيل الميكروفون. تأكد من السماح بالوصول للميكروفون في المتصفح.'
          : 'Impossible de démarrer le microphone. Vérifiez les permissions du navigateur.'
      );
    }
  };

  const stopLiveSpeechDictation = () => {
    try {
      recognitionRef.current?.stop();
    } catch {}
    setIsSpeechListening(false);
  };

  const toggleAudioAiRecording = async () => {
    if (isAudioRecording) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setIsAudioRecording(false);
      return;
    }

    if (!hasProOrAdmin && trialsUsed >= maxTrials) {
      onOpenActivationModal();
      return;
    }

    setErrorMsg(null);
    setStatusMsg(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg(
        isAr
          ? 'تسجيل الصوت غير مدعوم على هذا المتصفح.'
          : 'Enregistrement micro non pris en charge par ce navigateur.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : 'audio/webm';

      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
        if (audioBlob.size < 400) return;

        setVoiceLoading(true);
        try {
          const audioBase64 = await blobToBase64(audioBlob);
          await submitVoicePayload({ audioBase64, mimeType });
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : isAr ? 'خطأ في معالجة الصوت.' : 'Erreur traitement audio.');
        } finally {
          setVoiceLoading(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsAudioRecording(true);
    } catch {
      setErrorMsg(
        isAr
          ? 'تم رفض إذن الميكروفون. يرجى تفعيل الميكروفون في إعدادات المتصفح.'
          : 'Permission microphone refusée. Autorisez l’accès au micro dans votre navigateur.'
      );
    }
  };

  const submitVoicePayload = async (payload: { audioBase64?: string; mimeType?: string; transcriptText?: string }) => {
    if (!hasProOrAdmin && trialsUsed >= maxTrials) {
      onOpenActivationModal();
      return;
    }

    setVoiceLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const apiBase = getApiBase();
      const headers = await buildApiHeaders({ licenseCode, trialsUsed, adminToken });
      const res = await fetch(`${apiBase}/api/ai/voice-gradebook`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...payload,
          mode: voiceMode,
          existingStudents: rows.map((r) => r.fullName).filter(Boolean),
        }),
      });
      const data = await parseJsonSafe<{
        heardTranscript?: string;
        students?: Array<{
          fullName?: string;
          continuous?: number | null;
          devoir?: number | null;
          exam?: number | null;
          reportedAverage?: number | null;
          remarks?: string;
        }>;
        error?: string;
        locked?: boolean;
      }>(res);

      if (!res.ok) {
        if (res.status === 402 || data.locked) onOpenActivationModal();
        throw new Error(data.error || (isAr ? 'فشل تحليل التسجيل الصوتي.' : 'Échec de l’analyse vocale.'));
      }

      if (data.heardTranscript) {
        setVoiceTranscript(data.heardTranscript);
      }

      const count = mergeExtractedStudents(data.students || [], false);
      if (!hasProOrAdmin) onIncrementTrial();
      setConformityCheckedAt(new Date().toLocaleTimeString(isAr ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }));
      setStatusMsg(
        isAr
          ? `تم تسجيل الإملاء الصوتي بنجاح: إضافة أو تحديث ${count} تلميذ(اً) في الجدول.`
          : `Saisie vocale enregistrée : ${count} élève(s) ajouté(s) ou mis à jour dans le tableau.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : isAr ? 'خطأ في التحليل الصوتي.' : 'Erreur analyse vocale.');
    } finally {
      setVoiceLoading(false);
    }
  };

  const handleAnalyzeTranscriptText = async () => {
    if (!voiceTranscript.trim()) {
      setErrorMsg(
        isAr
          ? 'يرجى إملاء أو كتابة أسماء التلاميذ ونقاطهم أولاً.'
          : 'Dictez ou saisissez d’abord des noms d’élèves et leurs notes.'
      );
      return;
    }
    await submitVoicePayload({ transcriptText: voiceTranscript.trim() });
  };

  const handleUpdateCell = (
    rowId: string,
    field: keyof Omit<GradeStudentRow, 'id'>,
    rawValue: string
  ) => {
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row;
        if (field === 'fullName' || field === 'remarks') {
          return { ...row, [field]: rawValue };
        }
        return { ...row, [field]: parseGradeInput(rawValue) };
      })
    );
  };

  const handleApplyFix = (issue: ConformityIssue) => {
    if (!issue.suggestedFix) return;
    const { field, value } = issue.suggestedFix;
    setRows((prev) =>
      prev.map((row) => (row.id === issue.rowId ? { ...row, [field]: value } : row))
    );
    setStatusMsg(
      isAr ? `تم تطبيق التصحيح للتلميذ ${issue.studentName}.` : `Correction appliquée pour ${issue.studentName}.`
    );
  };

  const handleAutoAlignAllAverages = () => {
    setRows((prev) =>
      prev.map((row) => {
        const calc = computedMap.get(row.id);
        return calc !== null && calc !== undefined ? { ...row, reportedAverage: calc } : row;
      })
    );
    setConformityCheckedAt(new Date().toLocaleTimeString(isAr ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }));
    setStatusMsg(
      isAr
        ? 'تم توحيد جميع المعدلات وفق معادلة الحساب المختارة.'
        : 'Toutes les moyennes ont été alignées sur la formule de calcul choisie.'
    );
  };

  const handleRunConformityCheck = () => {
    setConformityCheckedAt(new Date().toLocaleTimeString(isAr ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }));
    if (conformityIssues.length === 0) {
      setStatusMsg(
        isAr
          ? 'المطابقة ناجحة 100%: جميع النقاط [0–20] والمعدلات والأسماء سليمة.'
          : 'Conformité 100 % validée : toutes les notes [0–20], moyennes et noms sont conformes.'
      );
    } else {
      setStatusMsg(
        isAr
          ? `تم الفحص: اكتشاف ${classStats.errorCount} خطأً و ${classStats.warningCount} تنبيهاً.`
          : `Contrôle effectué : ${classStats.errorCount} anomalie(s) critique(s) et ${classStats.warningCount} avertissement(s) détectés.`
      );
    }
  };

  const handleExportExcelXlsx = () => {
    const safeClass = (className || level).replace(/[^a-zA-Z0-9_\-\u0600-\u06FF]/g, '_');
    const safeSubject = subject.replace(/[^a-zA-Z0-9_-]/g, '_');

    const sheetRows = rows.map((r, idx) => {
      const calc = computedMap.get(r.id) ?? null;
      const gap =
        calc !== null && r.reportedAverage !== null ? round2(Math.abs(calc - r.reportedAverage)) : null;
      const rowIssues = conformityIssues.filter((i) => i.rowId === r.id);
      const statusLabel = rowIssues.some((i) => i.severity === 'error')
        ? isAr ? 'خلل' : 'Anomalie'
        : rowIssues.length > 0
          ? isAr ? 'للمراجعة' : 'À vérifier'
          : isAr ? 'مطابق' : 'Conforme';

      if (isAr) {
        return {
          'الرقم': idx + 1,
          'الاسم واللقب': r.fullName,
          'التقويم المستمر (/20)': r.continuous ?? '',
          'الفرض (/20)': r.devoir ?? '',
          'الاختبار (/20)': r.exam ?? '',
          'المعدل المحسوب (/20)': calc ?? '',
          'معدل الدفتر (/20)': r.reportedAverage ?? '',
          'الفارق': gap ?? '',
          'المطابقة': statusLabel,
          'التقدير': computeAppreciation(calc ?? r.reportedAverage, 'ar'),
          'الملاحظات': r.remarks || '',
        };
      }

      return {
        'N°': idx + 1,
        'Nom et Prénom': r.fullName,
        'Éval. Continue (/20)': r.continuous ?? '',
        'Devoir (/20)': r.devoir ?? '',
        'Examen (/20)': r.exam ?? '',
        'Moyenne Calculée (/20)': calc ?? '',
        'Moyenne Carnet (/20)': r.reportedAverage ?? '',
        'Écart': gap ?? '',
        'Conformité': statusLabel,
        'Appréciation': computeAppreciation(calc ?? r.reportedAverage, 'fr'),
        'Observations': r.remarks || '',
      };
    });

    const wb = XLSX.utils.book_new();
    const wsNotes = XLSX.utils.json_to_sheet(sheetRows);
    wsNotes['!cols'] = [
      { wch: 6 },
      { wch: 28 },
      { wch: 18 },
      { wch: 14 },
      { wch: 14 },
      { wch: 20 },
      { wch: 20 },
      { wch: 10 },
      { wch: 14 },
      { wch: 16 },
      { wch: 24 },
    ];
    XLSX.utils.book_append_sheet(wb, wsNotes, isAr ? 'كشف_النقاط' : 'Notes_Eleves');

    const reportRows = isAr
      ? [
          { 'المؤشر': 'القسم', 'القيمة': className || level },
          { 'المؤشر': 'المستوى', 'القيمة': level },
          { 'المؤشر': 'المادة', 'القيمة': getSubjectLabel(subject, 'ar') },
          { 'المؤشر': 'الفصل', 'القيمة': trimester },
          { 'المؤشر': 'عدد التلاميذ', 'القيمة': classStats.total },
          { 'المؤشر': 'معدل القسم', 'القيمة': classStats.classAvg },
          { 'المؤشر': 'نسبة النجاح (≥10)', 'القيمة': `${classStats.passRate}% (${classStats.passed}/${classStats.evaluated})` },
          { 'المؤشر': 'أخطاء المطابقة', 'القيمة': classStats.errorCount },
          { 'المؤشر': 'التنبيهات', 'القيمة': classStats.warningCount },
          { 'المؤشر': '', 'القيمة': '' },
          ...conformityIssues.map((issue) => ({
            'المؤشر': `${issue.severity === 'error' ? 'خطأ' : 'تنبيه'} · ${issue.studentName}`,
            'القيمة': issue.message,
          })),
        ]
      : [
          { Indicateur: 'Classe', Valeur: className || level },
          { Indicateur: 'Niveau', Valeur: level },
          { Indicateur: 'Matière', Valeur: subject },
          { Indicateur: 'Trimestre', Valeur: trimester },
          {
            Indicateur: 'Formule utilisée',
            Valeur:
              formula === 'cem_official'
                ? 'CEM Officielle ((Éval+Devoir)/2 + 2×Examen)/3'
                : formula === 'simple'
                  ? 'Moyenne Simple (Éval+Devoir+Examen)/3'
                  : `Personnalisée (${customWeights.continuous}/${customWeights.devoir}/${customWeights.exam})`,
          },
          { Indicateur: 'Nombre d’élèves', Valeur: classStats.total },
          { Indicateur: 'Moyenne de la classe', Valeur: classStats.classAvg },
          { Indicateur: 'Taux de réussite (≥10)', Valeur: `${classStats.passRate}% (${classStats.passed}/${classStats.evaluated})` },
          { Indicateur: 'Anomalies critiques', Valeur: classStats.errorCount },
          { Indicateur: 'Avertissements', Valeur: classStats.warningCount },
          { Indicateur: '', Valeur: '' },
          ...conformityIssues.map((issue) => ({
            Indicateur: `${issue.severity === 'error' ? 'ANOMALIE' : 'AVERTISSEMENT'} · ${issue.studentName}`,
            Valeur: issue.message,
          })),
        ];

    const wsReport = XLSX.utils.json_to_sheet(reportRows);
    wsReport['!cols'] = [{ wch: 36 }, { wch: 64 }];
    XLSX.utils.book_append_sheet(wb, wsReport, isAr ? 'تقرير_المطابقة' : 'Rapport_Conformite');

    XLSX.writeFile(wb, `${isAr ? 'كشف_النقاط' : 'Notes'}_${safeClass}_${safeSubject}_${trimester}.xlsx`);
    setStatusMsg(
      isAr
        ? 'تم تحميل ملف Excel (.xlsx) مرفقاً بتقرير المطابقة وإحصائيات القسم.'
        : 'Fichier Excel (.xlsx) téléchargé avec la feuille des notes et le rapport de conformité.'
    );
  };

  const handleExportCsv = () => {
    const header = isAr
      ? ['الرقم', 'الاسم واللقب', 'التقويم المستمر', 'الفرض', 'الاختبار', 'المعدل المحسوب', 'معدل الدفتر', 'الملاحظات']
      : ['N°', 'Nom et Prénom', 'Éval. Continue', 'Devoir', 'Examen', 'Moyenne Calculée', 'Moyenne Carnet', 'Observations'];
    const lines = rows.map((r, idx) => {
      const calc = computedMap.get(r.id);
      return [
        idx + 1,
        `"${(r.fullName || '').replace(/"/g, '""')}"`,
        r.continuous ?? '',
        r.devoir ?? '',
        r.exam ?? '',
        calc ?? '',
        r.reportedAverage ?? '',
        `"${(r.remarks || '').replace(/"/g, '""')}"`,
      ].join(';');
    });
    const csv = '\uFEFF' + [header.join(';'), ...lines].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${isAr ? 'كشف_النقاط' : 'Notes'}_${(className || level).replace(/\s+/g, '_')}_${trimester}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyForExcel = async () => {
    const header = (
      isAr
        ? ['الاسم واللقب', 'التقويم المستمر', 'الفرض', 'الاختبار', 'المعدل المحسوب', 'معدل الدفتر', 'التقدير']
        : ['Nom et Prénom', 'Éval. Continue', 'Devoir', 'Examen', 'Moyenne Calculée', 'Moyenne Carnet', 'Appréciation']
    ).join('\t');
    const body = rows.map((r) => {
      const calc = computedMap.get(r.id) ?? null;
      return [
        r.fullName,
        r.continuous !== null ? String(r.continuous).replace('.', ',') : '',
        r.devoir !== null ? String(r.devoir).replace('.', ',') : '',
        r.exam !== null ? String(r.exam).replace('.', ',') : '',
        calc !== null ? String(calc).replace('.', ',') : '',
        r.reportedAverage !== null ? String(r.reportedAverage).replace('.', ',') : '',
        computeAppreciation(calc ?? r.reportedAverage, uiLang),
      ].join('\t');
    });
    const ok = await safeCopyText([header, ...body].join('\n'));
    if (ok) {
      setCopiedExcel(true);
      setTimeout(() => setCopiedExcel(false), 2200);
      setStatusMsg(
        isAr
          ? 'تم النسخ! الصق الجدول مباشرة (Ctrl+V) داخل Excel أو منصة الرقمنة.'
          : 'Tableau copié ! Collez directement (Ctrl+V) dans Excel ou la plateforme de numérisation.'
      );
    }
  };

  return (
    <div dir={isAr ? 'rtl' : 'ltr'} className={`max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 ${isAr ? 'font-arabic' : ''}`}>
      {/* Top Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900">
            {isAr
              ? 'مسح دفتر النقاط (OCR)، الإملاء الصوتي والتصدير إلى Excel'
              : 'Carnet de Notes OCR, Dictée Vocale & Export Excel'}
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            {isAr
              ? 'صوّر دفتر النقاط أو أملِ قائمة التلاميذ ونقاطهم بالصوت، تحقق آلياً من المطابقة وصدّر مباشرة إلى Excel (.xlsx).'
              : 'Numérisez un carnet de notes par photo, dictez la liste d’élèves et leurs notes à la voix, vérifiez la conformité CEM et exportez vers Excel (.xlsx).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowExcelImportModal(true)}
            className="h-9 px-3.5 rounded-lg border border-emerald-600 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold inline-flex items-center gap-1.5"
            title={
              isAr
                ? 'شحن ملف الرقمنة (Excel) من الهاتف أو الحاسوب لملء النقاط'
                : 'Importer un fichier Excel des classes depuis téléphone ou PC (شحن ملف الرقمنة)'
            }
          >
            <Upload className="w-3.5 h-3.5 text-emerald-700" />
            <span>{isAr ? 'شحن ملف الرقمنة' : 'شحن ملف الرقمنة · Excel'}</span>
          </button>
          <button
            type="button"
            onClick={handleRunConformityCheck}
            className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            <span>{isAr ? 'التحقق من المطابقة' : 'Vérifier la conformité'}</span>
          </button>
          <button
            type="button"
            onClick={handleCopyForExcel}
            className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {copiedExcel ? <Check className="w-4 h-4 text-emerald-700" /> : <ClipboardCopy className="w-4 h-4 text-slate-600" />}
            <span>
              {copiedExcel
                ? isAr ? 'تم النسخ إلى Excel' : 'Copié pour Excel'
                : isAr ? 'نسخ إلى Excel' : 'Copier vers Excel'}
            </span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          {activeExcelTemplate && (
            <button
              type="button"
              onClick={handleExportBackToImportedExcel}
              className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
              <span>
                {isAr
                  ? 'تصدير داخل ملف الرقمنة (.xlsx)'
                  : 'Exporter dans fichier Numérisation (.xlsx)'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={handleExportExcelXlsx}
            className="h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{isAr ? 'تحميل ملف Excel (.xlsx)' : 'Télécharger Excel (.xlsx)'}</span>
          </button>
        </div>
      </div>

      {/* Active Numérisation Excel Template Banner */}
      {activeExcelTemplate && (
        <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/70 flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-950">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
            <span className="truncate">
              {isAr ? (
                <>
                  <strong>قالب الرقمنة النشط:</strong>{' '}
                  <span className="font-mono-tabular">{activeExcelTemplate.fileName}</span> · الورقة:{' '}
                  <strong>{activeExcelTemplate.sheetName}</strong>
                </>
              ) : (
                <>
                  <strong>Modèle Numérisation (شحن ملف الرقمنة) actif :</strong>{' '}
                  <span className="font-mono-tabular">{activeExcelTemplate.fileName}</span> · Feuille :{' '}
                  <strong>{activeExcelTemplate.sheetName}</strong>
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowExcelImportModal(true)}
              className="h-7 px-2.5 rounded-md bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-800 font-semibold"
            >
              {isAr ? 'تغيير الورقة / الملف' : 'Changer feuille / fichier'}
            </button>
            <button
              type="button"
              onClick={() => setActiveExcelTemplate(null)}
              className="text-emerald-700 hover:underline"
            >
              {isAr ? 'فصل القالب' : 'Détacher'}
            </button>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {(errorMsg || statusMsg) && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            errorMsg
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <span>{errorMsg || statusMsg}</span>
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setStatusMsg(null);
            }}
            className="text-xs underline shrink-0"
          >
            {isAr ? 'إغلاق' : 'Fermer'}
          </button>
        </div>
      )}

      {/* Dual Capture Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Card 1: OCR */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {isAr ? '01. مسح دفتر النقاط بالكاميرا (OCR)' : '01. Scanner un carnet de notes (OCR)'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isAr
                    ? 'صورة ورقة التنقيط، كشف نقاط مكتوب باليد أو مطبوع (عربية وفرنسية).'
                    : 'Photo papier, relevé manuscrit ou feuille imprimée (français et arabe).'}
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={ocrModeReplace}
                  onChange={(e) => setOcrModeReplace(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                />
                <span>{isAr ? 'استبدال القائمة الحالية' : 'Remplacer la liste actuelle'}</span>
              </label>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              onChange={handleSelectOcrFile}
              className="hidden"
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleSelectOcrFile}
              className="hidden"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="h-11 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2"
              >
                <Camera className="w-4 h-4 text-emerald-700" />
                <span>{isAr ? 'التقاط صورة بالهاتف' : 'Prendre une photo'}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-11 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2"
              >
                <Upload className="w-4 h-4 text-slate-600" />
                <span>{isAr ? 'استيراد صورة / PDF' : 'Importer image / PDF'}</span>
              </button>
            </div>

            {ocrPayload && (
              <div className="flex items-center gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
                {ocrPreviewUrl ? (
                  <img
                    src={ocrPreviewUrl}
                    alt="Aperçu carnet"
                    className="w-16 h-16 object-cover rounded-md border border-slate-200 shrink-0"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-md bg-white border border-slate-200 flex items-center justify-center text-xs font-semibold text-slate-500 shrink-0">
                    PDF
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-800 truncate">{ocrPayload.fileName}</p>
                  <p className="text-[11px] text-slate-500">
                    {isAr
                      ? 'جاهز لاستخراج أسماء التلاميذ والنقاط والمعدلات.'
                      : 'Prêt pour l’extraction des noms, notes et moyennes.'}
                  </p>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleRunOcr}
            disabled={ocrLoading || !ocrPayload}
            className="w-full h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
          >
            {ocrLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanText className="w-4 h-4" />}
            <span>
              {ocrLoading
                ? isAr ? 'جارٍ استخراج النقاط...' : 'Extraction OCR en cours...'
                : isAr ? 'استخراج النقاط إلى الجدول (OCR)' : 'Extraire les notes vers le tableau (OCR)'}
            </span>
          </button>
        </section>

        {/* Card 2: Voice Entry */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {isAr ? '02. التسجيل الصوتي (قائمة التلاميذ والنقاط)' : '02. Enregistrement vocal (Élèves & Notes)'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isAr
                  ? 'انطق مثلاً: «أمين بن علي التقويم 15 الفرض 14 الاختبار 16» أو اذكر أسماء التلاميذ فقط.'
                  : 'Dictez : « Benali Amine évaluation 15 devoir 14 examen 16 » ou uniquement les noms.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  {isAr ? 'نوع الإملاء الصوتي' : 'Mode de dictée'}
                </label>
                <select
                  value={voiceMode}
                  onChange={(e) => setVoiceMode(e.target.value as 'both' | 'names_only' | 'grades_only')}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                >
                  <option value="both">{isAr ? 'أسماء التلاميذ + النقاط (/20)' : 'Noms d’élèves + Notes (/20)'}</option>
                  <option value="names_only">{isAr ? 'قائمة التلاميذ فقط' : 'Liste des élèves uniquement'}</option>
                  <option value="grades_only">{isAr ? 'تحديث نقاط تلاميذ مسجلين' : 'Notes pour élèves déjà listés'}</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  {isAr ? 'لغة الإملاء المباشر' : 'Langue dictée directe'}
                </label>
                <select
                  value={voiceLang}
                  onChange={(e) => setVoiceLang(e.target.value as 'fr-FR' | 'ar-DZ')}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                >
                  <option value="ar-DZ">{isAr ? 'العربية (الجزائر)' : 'Arabe (العربية)'}</option>
                  <option value="fr-FR">{isAr ? 'الفرنسية (الجزائر)' : 'Français (Algérie)'}</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={isSpeechListening ? stopLiveSpeechDictation : startLiveSpeechDictation}
                className={`h-10 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 border ${
                  isSpeechListening
                    ? 'bg-rose-600 border-rose-600 text-white'
                    : 'bg-white border-slate-300 hover:bg-slate-50 text-slate-800'
                }`}
              >
                {isSpeechListening ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-4 h-4 text-emerald-700" />}
                <span>
                  {isSpeechListening
                    ? isAr ? 'إيقاف الإملاء' : 'Arrêter la dictée'
                    : isAr ? 'إملاء صوتي مباشر' : 'Dictée directe'}
                </span>
              </button>

              <button
                type="button"
                onClick={toggleAudioAiRecording}
                disabled={voiceLoading}
                className={`h-10 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 border ${
                  isAudioRecording
                    ? 'bg-rose-600 border-rose-600 text-white'
                    : 'bg-slate-900 border-slate-900 hover:bg-slate-800 text-white'
                }`}
              >
                {isAudioRecording ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-4 h-4" />}
                <span>
                  {isAudioRecording
                    ? isAr ? 'إيقاف وتحويل الصوت' : 'Stopper & Transcrire'
                    : isAr ? 'تسجيل صوتي ذكي (عربية + فرنسية)' : 'Audio Micro IA (FR + AR)'}
                </span>
              </button>
            </div>

            <textarea
              value={voiceTranscript}
              onChange={(e) => setVoiceTranscript(e.target.value)}
              rows={2}
              placeholder={
                isAr
                  ? 'النص الملتقط بالصوت (قابل للتعديل) — مثال: بن علي أمين 15 14 16، منصوري سارة 14.5 13 15...'
                  : 'Texte reconnu par votre voix (modifiable) — ex: Benali Amine 15 14 16, Mansouri Sara 14,5 13 15...'
              }
              className="w-full p-2.5 rounded-lg border border-slate-300 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <button
            type="button"
            onClick={handleAnalyzeTranscriptText}
            disabled={voiceLoading || !voiceTranscript.trim()}
            className="w-full h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
          >
            {voiceLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            <span>
              {voiceLoading
                ? isAr ? 'جارٍ تحليل التسجيل الصوتي...' : 'Analyse vocale en cours...'
                : isAr ? 'تسجيل القائمة والنقاط في الجدول' : 'Enregistrer la dictée dans le tableau'}
            </span>
          </button>
        </section>
      </div>

      {/* Class Configuration + Statistics */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {isAr ? 'القسم' : 'Classe'}
            </label>
            <input
              type="text"
              value={className}
              onChange={(e) => setClassName(e.target.value)}
              placeholder={isAr ? 'مثال: 4م 1' : 'Ex: 4AM M2'}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {isAr ? 'المستوى' : 'Niveau'}
            </label>
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value as LevelType)}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            >
              {LEVELS.map((lv) => (
                <option key={lv} value={lv}>
                  {lv}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {isAr ? 'المادة' : 'Matière'}
            </label>
            <select
              value={subject}
              onChange={(e) => setSubject(e.target.value as SubjectType)}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            >
              {SUBJECTS.map((sb) => (
                <option key={sb} value={sb}>
                  {getSubjectLabel(sb, uiLang)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {isAr ? 'الفصل' : 'Trimestre'}
            </label>
            <select
              value={trimester}
              onChange={(e) => setTrimester(e.target.value as TrimesterType)}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            >
              {TRIMESTERS.map((tr) => (
                <option key={tr} value={tr}>
                  {tr}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2">
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {isAr ? 'معادلة حساب المعدل (المتوسط CEM)' : 'Formule de moyenne CEM'}
            </label>
            <select
              value={formula}
              onChange={(e) => setFormula(e.target.value as AverageFormula)}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            >
              <option value="cem_official">
                {isAr
                  ? 'الرسمية للمتوسط: ((التقويم + الفرض)/2 + 2×الاختبار) ÷ 3'
                  : 'CEM Officielle : ((Éval + Devoir)/2 + 2×Examen) / 3'}
              </option>
              <option value="simple">
                {isAr
                  ? 'معدل بسيط: (التقويم + الفرض + الاختبار) ÷ 3'
                  : 'Moyenne Simple : (Éval + Devoir + Examen) / 3'}
              </option>
              <option value="custom">
                {isAr ? 'معاملات مخصصة' : 'Coefficients personnalisés'}
              </option>
            </select>
          </div>
        </div>

        {formula === 'custom' && (
          <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-100 text-xs">
            <span className="font-semibold text-slate-700">
              {isAr ? 'المعاملات:' : 'Coefficients :'}
            </span>
            <label className="inline-flex items-center gap-1.5">
              <span>{isAr ? 'التقويم' : 'Éval. Continue'}</span>
              <input
                type="number"
                min={0}
                max={10}
                step={0.5}
                value={customWeights.continuous}
                onChange={(e) => setCustomWeights((w) => ({ ...w, continuous: Math.max(0, Number(e.target.value) || 0) }))}
                className="w-16 h-8 px-2 rounded border border-slate-300 font-mono-tabular"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>{isAr ? 'الفرض' : 'Devoir'}</span>
              <input
                type="number"
                min={0}
                max={10}
                step={0.5}
                value={customWeights.devoir}
                onChange={(e) => setCustomWeights((w) => ({ ...w, devoir: Math.max(0, Number(e.target.value) || 0) }))}
                className="w-16 h-8 px-2 rounded border border-slate-300 font-mono-tabular"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span>{isAr ? 'الاختبار' : 'Examen'}</span>
              <input
                type="number"
                min={0}
                max={10}
                step={0.5}
                value={customWeights.exam}
                onChange={(e) => setCustomWeights((w) => ({ ...w, exam: Math.max(0, Number(e.target.value) || 0) }))}
                className="w-16 h-8 px-2 rounded border border-slate-300 font-mono-tabular"
              />
            </label>
          </div>
        )}

        {/* Stats Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-3 border-t border-slate-100">
          <div>
            <p className="text-[11px] text-slate-500">{isAr ? 'عدد التلاميذ' : 'Effectif saisi'}</p>
            <p className="text-lg font-bold text-slate-900 font-mono-tabular">
              {classStats.total} {isAr ? 'تلميذ' : 'élèves'}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">{isAr ? 'معدل القسم العام' : 'Moyenne de la classe'}</p>
            <p className="text-lg font-bold text-slate-900 font-mono-tabular">{classStats.classAvg.toFixed(2)} / 20</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">{isAr ? 'نسبة النجاح (≥ 10)' : 'Taux de réussite (≥ 10)'}</p>
            <p className="text-lg font-bold text-emerald-700 font-mono-tabular">
              {classStats.passRate}% ({classStats.passed}/{classStats.evaluated})
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">
              {isAr ? 'حالة المطابقة' : 'État de conformité'}
              {conformityCheckedAt ? ` · ${conformityCheckedAt}` : ''}
            </p>
            {conformityIssues.length === 0 ? (
              <p className="text-sm font-bold text-emerald-700 inline-flex items-center gap-1.5 mt-0.5">
                <CheckCircle2 className="w-4 h-4" />
                <span>{isAr ? 'مطابق 100%' : '100 % Conforme'}</span>
              </p>
            ) : (
              <p className="text-sm font-bold text-amber-700 inline-flex items-center gap-1.5 mt-0.5 font-mono-tabular">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                <span>
                  {classStats.errorCount} {isAr ? 'خطأ' : 'erreur(s)'} · {classStats.warningCount}{' '}
                  {isAr ? 'تنبيه' : 'alerte(s)'}
                </span>
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Conformity Audit Panel */}
      {conformityIssues.length > 0 && (
        <section className="bg-white border border-amber-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {isAr
                  ? `تقرير التحقق من المطابقة (${conformityIssues.length})`
                  : `Rapport de vérification de conformité (${conformityIssues.length})`}
              </h3>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'يتحقق آلياً من السلم [0–20] وتطابق المعدلات ومنع التكرار قبل التصدير إلى Excel.'
                  : 'Vérifie automatiquement le barème [0–20], la cohérence des moyennes et les doublons avant export Excel.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleAutoAlignAllAverages}
              className="h-8 px-3 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isAr ? 'اعتماد كل المعدلات المحسوبة' : 'Aligner toutes les moyennes calculées'}</span>
            </button>
          </div>

          <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
            {conformityIssues.map((issue, idx) => (
              <div key={`${issue.rowId}_${issue.code}_${idx}`} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`font-semibold shrink-0 ${
                      issue.severity === 'error' ? 'text-rose-700' : 'text-amber-700'
                    }`}
                  >
                    {isAr ? `س${issue.rowIndex + 1}` : `L${issue.rowIndex + 1}`} · {issue.studentName}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-700">{issue.message}</span>
                </div>
                {issue.suggestedFix && (
                  <button
                    type="button"
                    onClick={() => handleApplyFix(issue)}
                    className="h-7 px-2.5 rounded-md bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-semibold shrink-0"
                  >
                    {issue.suggestedFix.label}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Editable Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            <span className="font-semibold text-slate-900">
              {isAr ? 'جدول النقاط والمعدلات' : 'Tableau des notes'}
            </span>
            <span className="mx-2 text-slate-300">·</span>
            <span>
              {isAr ? 'اضغط على أي خانة للتعديل المباشر' : 'Cliquez sur n’importe quelle cellule pour corriger directement'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowExcelImportModal(true)}
              className="h-8 px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              <span>{isAr ? 'شحن ملف الرقمنة' : 'شحن ملف الرقمنة · Excel'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setRows((prev) => [
                  ...prev,
                  {
                    id: makeRowId(),
                    fullName: '',
                    continuous: null,
                    devoir: null,
                    exam: null,
                    reportedAverage: null,
                    remarks: '',
                  },
                ])
              }
              className="h-8 px-3 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isAr ? 'إضافة تلميذ' : 'Ajouter un élève'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRows([]);
                setStatusMsg(
                  isAr
                    ? 'تم تفريغ الجدول. يمكنك شحن ملف الرقمنة أو مسح دفتر نقاط جديد أو الإملاء بالصوت.'
                    : 'Tableau vidé. Chargez un fichier Numérisation (Excel), scannez un carnet ou dictez une liste.'
                );
              }}
              className="h-8 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{isAr ? 'تفريغ' : 'Vider'}</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className={`w-full border-collapse text-xs ${isAr ? 'text-right' : 'text-left'}`}>
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <th className="py-2.5 px-3 w-10 text-center">{isAr ? 'رقم' : 'N°'}</th>
                <th className="py-2.5 px-3 min-w-[200px]">{isAr ? 'الاسم واللقب' : 'Nom et Prénom'}</th>
                <th className="py-2.5 px-3 w-28">{isAr ? 'التقويم (/20)' : 'Éval. (/20)'}</th>
                <th className="py-2.5 px-3 w-28">{isAr ? 'الفرض (/20)' : 'Devoir (/20)'}</th>
                <th className="py-2.5 px-3 w-28">{isAr ? 'الاختبار (/20)' : 'Examen (/20)'}</th>
                <th className="py-2.5 px-3 w-28">{isAr ? 'المعدل المحسوب' : 'Moy. Calculée'}</th>
                <th className="py-2.5 px-3 w-28">{isAr ? 'معدل الدفتر' : 'Moy. Carnet'}</th>
                <th className="py-2.5 px-3 w-28">{isAr ? 'المطابقة' : 'Conformité'}</th>
                <th className="py-2.5 px-3 min-w-[140px]">{isAr ? 'الملاحظات' : 'Observations'}</th>
                <th className="py-2.5 px-3 w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    {isAr
                      ? 'لا يوجد تلاميذ في الجدول حالياً. التقط صورة لدفتر النقاط أو املِ بالصوت أو أضف تلميذاً يدوياً.'
                      : 'Aucun élève dans le tableau. Scannez un carnet (OCR), dictez à la voix ou ajoutez un élève manuellement.'}
                  </td>
                </tr>
              ) : (
                rows.map((row, idx) => {
                  const calc = computedMap.get(row.id) ?? null;
                  const rowIssues = conformityIssues.filter((i) => i.rowId === row.id);
                  const hasError = rowIssues.some((i) => i.severity === 'error');
                  const hasWarn = rowIssues.length > 0;
                  const isOut = (v: number | null) => v !== null && (v < 0 || v > 20);
                  const hasAvgGap =
                    calc !== null &&
                    row.reportedAverage !== null &&
                    Math.abs(calc - row.reportedAverage) > 0.15;

                  return (
                    <tr key={row.id} className={hasError ? 'bg-rose-50/40' : 'hover:bg-slate-50/60'}>
                      <td className="py-2 px-3 text-center text-slate-400 font-mono-tabular">{idx + 1}</td>
                      <td className="py-1.5 px-2">
                        <input
                          type="text"
                          value={row.fullName}
                          onChange={(e) => handleUpdateCell(row.id, 'fullName', e.target.value)}
                          placeholder={isAr ? 'الاسم واللقب...' : 'Nom Prénom...'}
                          className="w-full h-8 px-2 rounded border border-transparent hover:border-slate-200 focus:border-emerald-600 focus:bg-white bg-transparent text-slate-900 font-medium"
                        />
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          step="0.25"
                          value={row.continuous ?? ''}
                          onChange={(e) => handleUpdateCell(row.id, 'continuous', e.target.value)}
                          placeholder="—"
                          className={`w-full h-8 px-2 rounded border font-mono-tabular ${
                            isOut(row.continuous)
                              ? 'border-rose-400 bg-rose-50 text-rose-800 font-bold'
                              : 'border-transparent hover:border-slate-200 focus:border-emerald-600 focus:bg-white bg-transparent text-slate-900'
                          }`}
                        />
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          step="0.25"
                          value={row.devoir ?? ''}
                          onChange={(e) => handleUpdateCell(row.id, 'devoir', e.target.value)}
                          placeholder="—"
                          className={`w-full h-8 px-2 rounded border font-mono-tabular ${
                            isOut(row.devoir)
                              ? 'border-rose-400 bg-rose-50 text-rose-800 font-bold'
                              : 'border-transparent hover:border-slate-200 focus:border-emerald-600 focus:bg-white bg-transparent text-slate-900'
                          }`}
                        />
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          step="0.25"
                          value={row.exam ?? ''}
                          onChange={(e) => handleUpdateCell(row.id, 'exam', e.target.value)}
                          placeholder="—"
                          className={`w-full h-8 px-2 rounded border font-mono-tabular ${
                            isOut(row.exam)
                              ? 'border-rose-400 bg-rose-50 text-rose-800 font-bold'
                              : 'border-transparent hover:border-slate-200 focus:border-emerald-600 focus:bg-white bg-transparent text-slate-900'
                          }`}
                        />
                      </td>
                      <td className="py-2 px-3 font-bold font-mono-tabular text-slate-900">
                        {calc !== null ? (
                          <span className={calc >= 10 ? 'text-emerald-700' : 'text-rose-700'}>
                            {calc.toFixed(2)}
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="number"
                          step="0.01"
                          value={row.reportedAverage ?? ''}
                          onChange={(e) => handleUpdateCell(row.id, 'reportedAverage', e.target.value)}
                          placeholder="—"
                          className={`w-full h-8 px-2 rounded border font-mono-tabular ${
                            hasAvgGap || isOut(row.reportedAverage)
                              ? 'border-amber-400 bg-amber-50 text-amber-900 font-semibold'
                              : 'border-transparent hover:border-slate-200 focus:border-emerald-600 focus:bg-white bg-transparent text-slate-700'
                          }`}
                        />
                      </td>
                      <td className="py-2 px-3">
                        {hasError ? (
                          <span className="text-rose-700 font-semibold">{isAr ? 'خلل' : 'Anomalie'}</span>
                        ) : hasWarn ? (
                          <span className="text-amber-700 font-medium">{isAr ? 'للمراجعة' : 'À vérifier'}</span>
                        ) : (
                          <span className="text-emerald-700 font-medium">{isAr ? 'مطابق' : 'Conforme'}</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2">
                        <input
                          type="text"
                          value={row.remarks}
                          onChange={(e) => handleUpdateCell(row.id, 'remarks', e.target.value)}
                          placeholder={computeAppreciation(calc ?? row.reportedAverage, uiLang)}
                          className="w-full h-8 px-2 rounded border border-transparent hover:border-slate-200 focus:border-emerald-600 focus:bg-white bg-transparent text-slate-600"
                        />
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => setRows((prev) => prev.filter((item) => item.id !== row.id))}
                          className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                          title={isAr ? 'حذف هذا السطر' : 'Supprimer cette ligne'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ExcelImportModal
        isOpen={showExcelImportModal}
        uiLang={uiLang}
        onClose={() => setShowExcelImportModal(false)}
        onImportStudents={handleImportExcelStudents}
      />
    </div>
  );
};
