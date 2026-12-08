import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  FolderOpen,
  Layers,
  Upload,
  X,
} from 'lucide-react';
import {
  detectHeaderRowIndex,
  ExcelColumnMapping,
  extractRowsWithMapping,
  getSheetMatrix,
  ImportedExcelRow,
  readWorkbookFromBuffer,
  suggestColumnMapping,
} from '../utils/excelGradebook';
import { UiLang } from '../utils/i18n';

export interface ImportedExcelTemplateMeta {
  buffer: ArrayBuffer;
  fileName: string;
  sheetName: string;
  headerRowIndex: number;
  mapping: ExcelColumnMapping;
}

interface ExcelImportModalProps {
  isOpen: boolean;
  uiLang: UiLang;
  onClose: () => void;
  onImportStudents: (params: {
    students: ImportedExcelRow[];
    replaceExisting: boolean;
    detectedClassName?: string;
    templateMeta?: ImportedExcelTemplateMeta;
  }) => void;
}

export const ExcelImportModal: React.FC<ExcelImportModalProps> = ({
  isOpen,
  uiLang,
  onClose,
  onImportStudents,
}) => {
  const isAr = uiLang === 'ar';
  const inputRef = useRef<HTMLInputElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [fileName, setFileName] = useState('');
  const [rawBuffer, setRawBuffer] = useState<ArrayBuffer | null>(null);
  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [matrix, setMatrix] = useState<string[][]>([]);
  const [headerRowIndex, setHeaderRowIndex] = useState(0);
  const [mapping, setMapping] = useState<ExcelColumnMapping>({
    lastNameCol: null,
    firstNameCol: null,
    continuousCol: null,
    devoirCol: null,
    examCol: null,
    averageCol: null,
    remarksCol: null,
  });

  const [replaceExisting, setReplaceExisting] = useState(true);
  const [keepTemplate, setKeepTemplate] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSheetIntoState = (wb: XLSX.WorkBook, sheetName: string) => {
    const nextMatrix = getSheetMatrix(wb, sheetName);
    const detectedHeader = detectHeaderRowIndex(nextMatrix);
    const suggestedMap = suggestColumnMapping(nextMatrix, detectedHeader);
    setSelectedSheet(sheetName);
    setMatrix(nextMatrix);
    setHeaderRowIndex(detectedHeader);
    setMapping(suggestedMap);
  };

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const buffer = await file.arrayBuffer();
      // Copy buffer so SheetJS mutations never invalidate stored template buffer
      const clonedBuffer = buffer.slice(0);
      const wb = readWorkbookFromBuffer(clonedBuffer);
      if (!wb.SheetNames || wb.SheetNames.length === 0) {
        throw new Error(
          isAr
            ? 'هذا الملف لا يحتوي على أي ورقة عمل صالحة.'
            : 'Ce fichier Excel ne contient aucune feuille valide.'
        );
      }
      setFileName(file.name);
      setRawBuffer(buffer.slice(0));
      setWorkbook(wb);
      setSheetNames(wb.SheetNames);
      loadSheetIntoState(wb, wb.SheetNames[0]);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذرت قراءة ملف Excel. تأكد من صيغة (.xlsx, .xls, .csv).'
            : 'Impossible de lire le fichier Excel (.xlsx, .xls, .csv).'
      );
    }
  };

  const handleSheetChange = (nextSheet: string) => {
    if (!workbook) return;
    setErrorMsg(null);
    loadSheetIntoState(workbook, nextSheet);
  };

  const handleHeaderRowChange = (oneBasedRow: number) => {
    const zeroBased = Math.max(0, Math.min(Math.max(matrix.length - 1, 0), oneBasedRow - 1));
    setHeaderRowIndex(zeroBased);
    setMapping(suggestColumnMapping(matrix, zeroBased));
  };

  const columnOptions = useMemo(() => {
    const headerRow = matrix[headerRowIndex] || [];
    const sampleRow = matrix[headerRowIndex + 1] || [];
    const maxCols = Math.max(headerRow.length, sampleRow.length, 0);
    const opts: Array<{ colIndex: number; label: string }> = [];
    for (let c = 0; c < maxCols; c++) {
      const colLetter = XLSX.utils.encode_col(c);
      const title = (headerRow[c] || '').trim();
      const sample = (sampleRow[c] || '').trim();
      const suffix = title || (sample ? `${isAr ? 'مثال:' : 'ex:'} ${sample}` : isAr ? 'عمود فارغ' : 'Colonne vide');
      opts.push({
        colIndex: c,
        label: `${colLetter} — ${suffix.slice(0, 38)}`,
      });
    }
    return opts;
  }, [matrix, headerRowIndex, isAr]);

  const extractedRows = useMemo(
    () => extractRowsWithMapping(matrix, headerRowIndex, mapping),
    [matrix, headerRowIndex, mapping]
  );

  if (!isOpen) return null;

  const handleConfirmImport = () => {
    if (mapping.lastNameCol === null) {
      setErrorMsg(
        isAr
          ? 'يرجى تحديد عمود الاسم واللقب أولاً.'
          : 'Veuillez sélectionner au moins la colonne Nom / Élève.'
      );
      return;
    }
    if (extractedRows.length === 0) {
      setErrorMsg(
        isAr
          ? 'لم يتم العثور على أي تلميذ تحت سطر العناوين المحدد. جرّب تعديل رقم سطر العناوين.'
          : 'Aucun élève trouvé sous la ligne d’en-tête choisie. Ajustez le numéro de ligne d’en-tête.'
      );
      return;
    }

    onImportStudents({
      students: extractedRows,
      replaceExisting,
      detectedClassName: selectedSheet || undefined,
      templateMeta:
        keepTemplate && rawBuffer
          ? {
              buffer: rawBuffer.slice(0),
              fileName,
              sheetName: selectedSheet,
              headerRowIndex,
              mapping,
            }
          : undefined,
    });
    onClose();
  };

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      className={`fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-3 sm:p-4 ${
        isAr ? 'font-arabic' : ''
      }`}
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-4xl w-full max-h-[92vh] flex flex-col shadow-xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {isAr
                  ? 'شحن ملف الرقمنة — استيراد جداول الأقسام (الهاتف أو الحاسوب)'
                  : 'Charger fichier Numérisation (شحن ملف الرقمنة) · Excel'}
              </h2>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'استيراد ملفات الرقمنة (.xlsx, .xls, .csv) من الهاتف أو الحاسوب مع التعرف التلقائي على الأعمدة وإعادة تصدير النقاط داخل نفس الملف.'
                  : 'Importez vos tableaux des classes (.xlsx, .xls, .csv) depuis téléphone ou PC pour remplir les notes et ré-exporter le fichier rempli.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            aria-label={isAr ? 'إغلاق' : 'Fermer'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.xls,.csv,.ods,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) handleFile(f);
            }}
            className="hidden"
          />

          {/* Dropzone / Picker */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleFile(f);
            }}
            className={`border-2 border-dashed rounded-xl p-5 text-center transition-colors ${
              isDragging
                ? 'border-emerald-600 bg-emerald-50/70'
                : 'border-slate-300 bg-slate-50/70 hover:bg-slate-50'
            }`}
          >
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="h-10 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs"
              >
                <FolderOpen className="w-4 h-4" />
                <span>
                  {fileName
                    ? isAr ? 'اختيار ملف Excel آخر' : 'Changer de fichier Excel'
                    : isAr ? 'استعراض ملف من الهاتف أو الحاسوب' : 'Choisir un fichier (Téléphone / PC)'}
                </span>
              </button>
              <span className="text-xs text-slate-500 flex items-center gap-1.5">
                <Upload className="w-3.5 h-3.5" />
                {fileName ? (
                  <strong className="text-slate-800 font-mono-tabular">{fileName}</strong>
                ) : (
                  <span>
                    {isAr
                      ? 'أو اسحب ملف .xlsx / .xls / .csv وأفلته هنا'
                      : 'ou glissez-déposez un fichier .xlsx, .xls, .csv ici'}
                  </span>
                )}
              </span>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {workbook && (
            <>
              {/* Sheet & Header Row Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-emerald-700" />
                    <span>
                      {isAr
                        ? `ورقة القسم (${sheetNames.length})`
                        : `Feuille / Onglet de classe (${sheetNames.length})`}
                    </span>
                  </label>
                  <select
                    value={selectedSheet}
                    onChange={(e) => handleSheetChange(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-900"
                  >
                    {sheetNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {isAr ? 'سطر عناوين الأعمدة' : 'Ligne d’en-tête du tableau'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(matrix.length, 1)}
                    value={headerRowIndex + 1}
                    onChange={(e) => handleHeaderRowChange(Number(e.target.value) || 1)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono-tabular text-slate-900"
                  />
                </div>
              </div>

              {/* Column Mapping */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-900">
                    {isAr ? 'تطابق أعمدة الجدول (يمكن تعديله يدوياً)' : 'Correspondance des colonnes'}
                  </h3>
                  <span className="text-[11px] text-emerald-700 font-semibold inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {isAr
                        ? `${extractedRows.length} تلميذ جاهز للاستيراد`
                        : `${extractedRows.length} élève(s) prêt(s) à importer`}
                    </span>
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'اللقب / الاسم الكامل *' : 'Nom / Nom complet *'}
                    </label>
                    <select
                      value={mapping.lastNameCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          lastNameCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? '— اختر عموداً —' : '— Choisir —'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'الاسم (إذا كان منفصلاً)' : 'Prénom (si séparé)'}
                    </label>
                    <select
                      value={mapping.firstNameCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          firstNameCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? 'مدمج في عمود واحد' : 'Combiné / Aucun'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'التقويم المستمر (/20)' : 'Éval. Continue (/20)'}
                    </label>
                    <select
                      value={mapping.continuousCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          continuousCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? '— فارغ / غير محدد —' : '— Non mappé —'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'الفرض (/20)' : 'Devoir (/20)'}
                    </label>
                    <select
                      value={mapping.devoirCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          devoirCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? '— فارغ / غير محدد —' : '— Non mappé —'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'الاختبار (/20)' : 'Examen (/20)'}
                    </label>
                    <select
                      value={mapping.examCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          examCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? '— فارغ / غير محدد —' : '— Non mappé —'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'المعدل (/20)' : 'Moyenne (/20)'}
                    </label>
                    <select
                      value={mapping.averageCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          averageCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? '— فارغ / غير محدد —' : '— Non mappé —'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-2">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      {isAr ? 'الملاحظات / التقديرات' : 'Observations / Appréciations'}
                    </label>
                    <select
                      value={mapping.remarksCol ?? ''}
                      onChange={(e) =>
                        setMapping((m) => ({
                          ...m,
                          remarksCol: e.target.value === '' ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <option value="">{isAr ? '— فارغ / غير محدد —' : '— Non mappé —'}</option>
                      {columnOptions.map((o) => (
                        <option key={o.colIndex} value={o.colIndex}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Preview */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 flex items-center justify-between">
                  <span>
                    {isAr
                      ? `معاينة البيانات المستخرجة (أول ${Math.min(6, extractedRows.length)} من ${extractedRows.length})`
                      : `Aperçu (${Math.min(6, extractedRows.length)} sur ${extractedRows.length} élèves)`}
                  </span>
                  <span className="text-slate-400">
                    {isAr ? 'الدفتر الفارغ يظهر — جاهز للملء' : 'Cases vides = prêtes à remplir'}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className={`w-full text-xs border-collapse ${isAr ? 'text-right' : 'text-left'}`}>
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 bg-white">
                        <th className="py-2 px-3 w-10 text-center">#</th>
                        <th className="py-2 px-3">{isAr ? 'الاسم واللقب' : 'Nom et Prénom'}</th>
                        <th className="py-2 px-3">{isAr ? 'التقويم' : 'Éval.'}</th>
                        <th className="py-2 px-3">{isAr ? 'الفرض' : 'Devoir'}</th>
                        <th className="py-2 px-3">{isAr ? 'الاختبار' : 'Examen'}</th>
                        <th className="py-2 px-3">{isAr ? 'المعدل' : 'Moyenne'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {extractedRows.slice(0, 6).map((r, i) => (
                        <tr key={`${r.excelRowIndex}_${i}`}>
                          <td className="py-1.5 px-3 text-center text-slate-400 font-mono-tabular">{i + 1}</td>
                          <td className="py-1.5 px-3 font-medium text-slate-900">{r.fullName}</td>
                          <td className="py-1.5 px-3 font-mono-tabular text-slate-600">{r.continuous ?? '—'}</td>
                          <td className="py-1.5 px-3 font-mono-tabular text-slate-600">{r.devoir ?? '—'}</td>
                          <td className="py-1.5 px-3 font-mono-tabular text-slate-600">{r.exam ?? '—'}</td>
                          <td className="py-1.5 px-3 font-mono-tabular text-slate-600">{r.reportedAverage ?? '—'}</td>
                        </tr>
                      ))}
                      {extractedRows.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-400">
                            {isAr
                              ? 'لا توجد صفوف تلاميذ مطابقة للإعدادات الحالية.'
                              : 'Aucune ligne détectée avec cette configuration.'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Import Options */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={replaceExisting}
                    onChange={(e) => setReplaceExisting(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span>
                    {isAr
                      ? 'استبدال الجدول الحالي بقائمة هذا القسم'
                      : 'Remplacer le tableau actuel par cette classe'}
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keepTemplate}
                    onChange={(e) => setKeepTemplate(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span>
                    {isAr
                      ? 'الاحتفاظ بهذا الملف لإعادة تصدير النقاط بداخله'
                      : 'Garder ce modèle pour ré-exporter les notes dedans'}
                  </span>
                </label>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
          >
            {isAr ? 'إلغاء' : 'Annuler'}
          </button>
          <button
            type="button"
            onClick={handleConfirmImport}
            disabled={!workbook || extractedRows.length === 0}
            className="h-9 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>
              {isAr
                ? `استيراد (${extractedRows.length}) لملء النقاط`
                : `Importer (${extractedRows.length}) pour remplir`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
