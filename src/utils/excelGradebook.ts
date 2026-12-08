import * as XLSX from 'xlsx';

export interface ExcelColumnMapping {
  lastNameCol: number | null; // Also used as Full Name column when firstNameCol is null
  firstNameCol: number | null;
  continuousCol: number | null;
  devoirCol: number | null;
  examCol: number | null;
  averageCol: number | null;
  remarksCol: number | null;
}

export interface ImportedExcelRow {
  excelRowIndex: number;
  fullName: string;
  continuous: number | null;
  devoir: number | null;
  exam: number | null;
  reportedAverage: number | null;
  remarks: string;
}

export interface ParsedSheetPreview {
  sheetName: string;
  matrix: string[][];
  headerRowIndex: number;
  mapping: ExcelColumnMapping;
}

export function normalizeArabicAndFrenchDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/,/g, '.');
}

export function parseExcelGradeCell(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return Math.round(raw * 100) / 100;
  }
  const str = normalizeArabicAndFrenchDigits(String(raw)).trim();
  if (!str || str === '-' || str === '—' || str === '/') return null;
  const num = Number(str);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100) / 100;
}

function normalizeHeaderText(val: unknown): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

export function readWorkbookFromBuffer(buffer: ArrayBuffer): XLSX.WorkBook {
  return XLSX.read(buffer, { type: 'array', raw: false });
}

export function getSheetMatrix(wb: XLSX.WorkBook, sheetName: string): string[][] {
  const ws = wb.Sheets[sheetName];
  if (!ws) return [];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    range: 0,
    defval: '',
    blankrows: true,
  });
  return rawRows.map((row) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
  );
}

const HEADER_KEYWORDS = [
  'nom',
  'prenom',
  'eleve',
  'etudiant',
  'الاسم',
  'اللقب',
  'التلميذ',
  'تلاميذ',
  'المترشح',
  'eval',
  'continu',
  'devoir',
  'exam',
  'compo',
  'moy',
  'note',
  'observation',
  'appreciation',
  'تقويم',
  'مستمر',
  'مراقبه',
  'فرض',
  'اختبار',
  'امتحان',
  'معدل',
  'ملاحظ',
  'تقدير',
  'رقم',
  'matricule',
];

export function detectHeaderRowIndex(matrix: string[][]): number {
  const scanLimit = Math.min(matrix.length, 25);
  let bestIdx = 0;
  let bestScore = -1;

  for (let r = 0; r < scanLimit; r++) {
    const row = matrix[r] || [];
    let score = 0;
    let nonEmpty = 0;

    for (const cell of row) {
      const norm = normalizeHeaderText(cell);
      if (!norm) continue;
      nonEmpty++;
      for (const kw of HEADER_KEYWORDS) {
        if (norm.includes(kw)) {
          score += 3;
          break;
        }
      }
    }

    if (nonEmpty >= 2 && score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }

  if (bestScore > 0) return bestIdx;

  // Fallback: first row with at least 2 non-empty cells
  for (let r = 0; r < scanLimit; r++) {
    const nonEmpty = (matrix[r] || []).filter((c) => c.trim().length > 0).length;
    if (nonEmpty >= 2) return r;
  }
  return 0;
}

export function suggestColumnMapping(
  matrix: string[][],
  headerRowIndex: number
): ExcelColumnMapping {
  const headerRow = matrix[headerRowIndex] || [];
  const mapping: ExcelColumnMapping = {
    lastNameCol: null,
    firstNameCol: null,
    continuousCol: null,
    devoirCol: null,
    examCol: null,
    averageCol: null,
    remarksCol: null,
  };

  let combinedNameCol: number | null = null;
  let lastNameOnlyCol: number | null = null;
  let firstNameOnlyCol: number | null = null;

  headerRow.forEach((rawHeader, colIdx) => {
    const h = normalizeHeaderText(rawHeader);
    if (!h) return;

    const hasNom = h.includes('nom') || h.includes('اللقب');
    const hasPrenom = h.includes('prenom') || h.includes('الاسم');

    if (
      (hasNom && hasPrenom) ||
      h.includes('nom et prenom') ||
      h.includes('nom_prenom') ||
      h.includes('الاسم واللقب') ||
      h.includes('اللقب والاسم') ||
      h.includes('اسم التلميذ') ||
      h === 'eleve' ||
      h === 'التلميذ'
    ) {
      if (combinedNameCol === null) combinedNameCol = colIdx;
      return;
    }

    if (hasNom && lastNameOnlyCol === null) {
      lastNameOnlyCol = colIdx;
      return;
    }
    if (hasPrenom && firstNameOnlyCol === null) {
      firstNameOnlyCol = colIdx;
      return;
    }

    if (
      mapping.continuousCol === null &&
      (h.includes('eval') ||
        h.includes('continu') ||
        h === 'cc' ||
        h.includes('تقويم') ||
        h.includes('مراقبه') ||
        h.includes('المستمر') ||
        h.includes('نشاط'))
    ) {
      mapping.continuousCol = colIdx;
      return;
    }

    if (
      mapping.devoirCol === null &&
      (h.includes('devoir') || h === 'ds' || h.includes('فرض'))
    ) {
      mapping.devoirCol = colIdx;
      return;
    }

    if (
      mapping.examCol === null &&
      (h.includes('exam') ||
        h.includes('compo') ||
        h.includes('اختبار') ||
        h.includes('امتحان'))
    ) {
      mapping.examCol = colIdx;
      return;
    }

    if (
      mapping.averageCol === null &&
      (h.includes('moy') || h.includes('معدل'))
    ) {
      mapping.averageCol = colIdx;
      return;
    }

    if (
      mapping.remarksCol === null &&
      (h.includes('obs') ||
        h.includes('remar') ||
        h.includes('apprec') ||
        h.includes('ملاحظ') ||
        h.includes('تقدير'))
    ) {
      mapping.remarksCol = colIdx;
    }
  });

  if (lastNameOnlyCol !== null && firstNameOnlyCol !== null) {
    mapping.lastNameCol = lastNameOnlyCol;
    mapping.firstNameCol = firstNameOnlyCol;
  } else if (combinedNameCol !== null) {
    mapping.lastNameCol = combinedNameCol;
    mapping.firstNameCol = null;
  } else if (lastNameOnlyCol !== null || firstNameOnlyCol !== null) {
    mapping.lastNameCol = lastNameOnlyCol ?? firstNameOnlyCol;
    mapping.firstNameCol = null;
  } else {
    // Guess first text-heavy column after headerRowIndex
    const sampleRows = matrix.slice(headerRowIndex + 1, headerRowIndex + 10);
    const maxCols = Math.max(headerRow.length, ...sampleRows.map((r) => r.length), 0);
    let bestTextCol: number | null = null;
    let bestTextScore = 0;

    for (let c = 0; c < maxCols; c++) {
      let score = 0;
      for (const row of sampleRows) {
        const val = (row[c] || '').trim();
        if (!val) continue;
        // Prefer columns with letters (not pure numbers)
        if (/[^\d\s.,/-]/.test(val)) score += 2;
      }
      if (score > bestTextScore) {
        bestTextScore = score;
        bestTextCol = c;
      }
    }
    mapping.lastNameCol = bestTextCol;
  }

  return mapping;
}

const SKIP_ROW_PATTERNS = [
  'moyenne generale',
  'moyenne de la classe',
  'total',
  'effectif',
  'signature',
  'المعدل العام',
  'معدل القسم',
  'المجموع',
  'الامضاء',
  'التوقيع',
  'الاستاذ',
];

export function extractRowsWithMapping(
  matrix: string[][],
  headerRowIndex: number,
  mapping: ExcelColumnMapping
): ImportedExcelRow[] {
  if (mapping.lastNameCol === null) return [];
  const results: ImportedExcelRow[] = [];

  for (let r = headerRowIndex + 1; r < matrix.length; r++) {
    const row = matrix[r] || [];
    const partA = (row[mapping.lastNameCol] || '').trim();
    const partB =
      mapping.firstNameCol !== null && mapping.firstNameCol !== mapping.lastNameCol
        ? (row[mapping.firstNameCol] || '').trim()
        : '';

    const fullName = [partA, partB].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (!fullName) continue;

    // Skip pure numeric index cells if column was mis-selected or footer rows
    if (/^\d+$/.test(fullName)) continue;
    const normFull = normalizeHeaderText(fullName);
    if (SKIP_ROW_PATTERNS.some((pat) => normFull.startsWith(pat) || normFull === pat)) {
      continue;
    }

    const continuous =
      mapping.continuousCol !== null ? parseExcelGradeCell(row[mapping.continuousCol]) : null;
    const devoir =
      mapping.devoirCol !== null ? parseExcelGradeCell(row[mapping.devoirCol]) : null;
    const exam =
      mapping.examCol !== null ? parseExcelGradeCell(row[mapping.examCol]) : null;
    const reportedAverage =
      mapping.averageCol !== null ? parseExcelGradeCell(row[mapping.averageCol]) : null;
    const remarks =
      mapping.remarksCol !== null ? (row[mapping.remarksCol] || '').trim() : '';

    results.push({
      excelRowIndex: r,
      fullName,
      continuous,
      devoir,
      exam,
      reportedAverage,
      remarks,
    });
  }

  return results;
}

function setSheetCellValue(
  ws: XLSX.WorkSheet,
  r: number,
  c: number,
  val: string | number | null
) {
  const addr = XLSX.utils.encode_cell({ r, c });
  if (val === null || val === '') {
    if (ws[addr]) {
      ws[addr].v = '';
      ws[addr].t = 's';
    }
    return;
  }
  const existing = ws[addr];
  if (typeof val === 'number') {
    ws[addr] = {
      ...(existing || {}),
      t: 'n',
      v: val,
    };
  } else {
    ws[addr] = {
      ...(existing || {}),
      t: 's',
      v: val,
    };
  }
}

export function exportFilledImportedWorkbook(params: {
  buffer: ArrayBuffer;
  sheetName: string;
  headerRowIndex: number;
  mapping: ExcelColumnMapping;
  rows: Array<{
    fullName: string;
    continuous: number | null;
    devoir: number | null;
    exam: number | null;
    reportedAverage: number | null;
    remarks: string;
    computedAverage: number | null;
    excelRowIndex?: number;
  }>;
  originalFileName: string;
}): number {
  const wb = XLSX.read(params.buffer, { type: 'array', cellStyles: true });
  const ws = wb.Sheets[params.sheetName];
  if (!ws) {
    throw new Error(`Feuille introuvable : ${params.sheetName}`);
  }

  const matrix = getSheetMatrix(wb, params.sheetName);

  // Build name lookup for rows in the sheet so even rows added or reordered can match
  const sheetNameToRowIdx = new Map<string, number>();
  if (params.mapping.lastNameCol !== null) {
    for (let r = params.headerRowIndex + 1; r < matrix.length; r++) {
      const row = matrix[r] || [];
      const a = (row[params.mapping.lastNameCol] || '').trim();
      const b =
        params.mapping.firstNameCol !== null &&
        params.mapping.firstNameCol !== params.mapping.lastNameCol
          ? (row[params.mapping.firstNameCol] || '').trim()
          : '';
      const combined = normalizeHeaderText([a, b].filter(Boolean).join(' '));
      if (combined && !sheetNameToRowIdx.has(combined)) {
        sheetNameToRowIdx.set(combined, r);
      }
    }
  }

  let updatedCount = 0;
  let nextAppendRow = matrix.length;

  for (const row of params.rows) {
    let targetRow =
      typeof row.excelRowIndex === 'number' && row.excelRowIndex > params.headerRowIndex
        ? row.excelRowIndex
        : sheetNameToRowIdx.get(normalizeHeaderText(row.fullName));

    if (targetRow === undefined) {
      // Append new student at the bottom if not present in original template
      targetRow = nextAppendRow++;
      if (params.mapping.lastNameCol !== null) {
        setSheetCellValue(ws, targetRow, params.mapping.lastNameCol, row.fullName);
      }
    }

    if (params.mapping.continuousCol !== null && row.continuous !== null) {
      setSheetCellValue(ws, targetRow, params.mapping.continuousCol, row.continuous);
    }
    if (params.mapping.devoirCol !== null && row.devoir !== null) {
      setSheetCellValue(ws, targetRow, params.mapping.devoirCol, row.devoir);
    }
    if (params.mapping.examCol !== null && row.exam !== null) {
      setSheetCellValue(ws, targetRow, params.mapping.examCol, row.exam);
    }
    if (params.mapping.averageCol !== null) {
      const avgVal = row.computedAverage ?? row.reportedAverage;
      if (avgVal !== null) {
        setSheetCellValue(ws, targetRow, params.mapping.averageCol, avgVal);
      }
    }
    if (params.mapping.remarksCol !== null && row.remarks) {
      setSheetCellValue(ws, targetRow, params.mapping.remarksCol, row.remarks);
    }
    updatedCount++;
  }

  // Ensure sheet !ref covers any appended rows
  const currentRef = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  if (nextAppendRow - 1 > currentRef.e.r) {
    currentRef.e.r = nextAppendRow - 1;
    ws['!ref'] = XLSX.utils.encode_range(currentRef);
  }

  const baseName = params.originalFileName.replace(/\.(xlsx|xls|csv|ods)$/i, '') || 'Classe';
  XLSX.writeFile(wb, `${baseName}_rempli.xlsx`);
  return updatedCount;
}
