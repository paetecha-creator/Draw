import * as XLSX from 'xlsx';
import { AttendeeRegistration, EmployeeRoster, LuckyDrawRecord, Prize } from '../types/party';

// Normalize header key for flexible recognition (strips BOM, zero-width spaces, non-breaking spaces, and punctuation)
function normalizeKey(key: string): string {
  return key
    .replace(/[\uFEFF\u200B-\u200D\u00A0]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_/.:()[\]]/g, '');
}

function cleanCellValue(val: unknown): string {
  return String(val ?? '')
    .replace(/[\uFEFF\u200B-\u200D\u00A0]/g, ' ')
    .trim();
}

function isLikelyHeaderRow(cells: unknown[]): boolean {
  let score = 0;
  for (const cell of cells) {
    const norm = normalizeKey(cleanCellValue(cell));
    if (!norm) continue;
    if (
      norm.includes('รหัส') ||
      norm.includes('employeeid') ||
      norm.includes('empid') ||
      norm.includes('empno') ||
      norm.includes('empcode') ||
      norm.includes('staffid') ||
      norm === 'id' ||
      norm === 'code'
    ) {
      score += 2;
    } else if (
      norm.includes('ชื่อ') ||
      norm.includes('นามสกุล') ||
      norm.includes('fullname') ||
      norm.includes('firstname') ||
      norm.includes('name')
    ) {
      score += 2;
    } else if (
      norm.includes('โต๊ะ') ||
      norm.includes('table') ||
      norm.includes('seat')
    ) {
      score += 2;
    } else if (
      norm.includes('แผนก') ||
      norm.includes('ฝ่าย') ||
      norm.includes('สังกัด') ||
      norm.includes('department') ||
      norm.includes('dept') ||
      norm.includes('incharge')
    ) {
      score += 1;
    } else if (
      norm.includes('เบอร์') ||
      norm.includes('โทร') ||
      norm.includes('phone') ||
      norm.includes('กลุ่ม') ||
      norm.includes('บทบาท') ||
      norm.includes('ตำแหน่ง')
    ) {
      score += 1;
    }
  }
  return score >= 3;
}

export function parseEmployeeExcel(fileBuffer: ArrayBuffer, fileName = ''): EmployeeRoster[] {
  let workbook: XLSX.WorkBook;
  const lowerName = fileName.toLowerCase();

  if (lowerName.endsWith('.csv')) {
    const bytes = new Uint8Array(fileBuffer);
    let csvText: string;
    try {
      csvText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Fallback for Thai ANSI / Windows-874 CSV exported by Microsoft Excel
      csvText = new TextDecoder('windows-874').decode(bytes);
    }
    csvText = csvText.replace(/^\uFEFF/, '');
    workbook = XLSX.read(csvText, { type: 'string' });
  } else {
    workbook = XLSX.read(fileBuffer, { type: 'array', codepage: 65001 });
  }

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('ไม่พบแผ่นงาน (Sheet) ในไฟล์ Excel นี้');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const matrix: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  if (matrix.length === 0) {
    throw new Error('ไฟล์ Excel ไม่มีข้อมูลแถวพนักงาน');
  }

  // Auto-detect header row within the first 15 rows (handles files with title banners above the table)
  let headerRowIdx = 0;
  const maxScan = Math.min(matrix.length, 15);
  for (let r = 0; r < maxScan; r++) {
    if (isLikelyHeaderRow(matrix[r] || [])) {
      headerRowIdx = r;
      break;
    }
  }

  const headerCells = (matrix[headerRowIdx] || []).map((cell, idx) => {
    const cleaned = cleanCellValue(cell);
    return cleaned || `__COL_${idx}`;
  });

  const rawRows: Record<string, unknown>[] = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const rowArr = matrix[r] || [];
    const hasAnyValue = rowArr.some((cell) => cleanCellValue(cell) !== '');
    if (!hasAnyValue) continue;

    const obj: Record<string, unknown> = {};
    headerCells.forEach((h, cIdx) => {
      // Avoid overwriting an existing header key if duplicate blank/named column headers exist
      const key = h in obj ? `${h}_${cIdx}` : h;
      obj[key] = rowArr[cIdx] ?? '';
    });
    rawRows.push(obj);
  }

  if (rawRows.length === 0) {
    throw new Error('ไฟล์ Excel ไม่มีข้อมูลแถวพนักงาน');
  }

  const dedupedById = new Map<string, EmployeeRoster>();
  let rowCounter = 0;

  rawRows.forEach((row) => {
    let id = '';
    let fullName = '';
    let prefixTitle = '';
    let firstName = '';
    let lastName = '';
    let nickname = '';
    let department = '';
    let tableNumber = '';
    let groupRole = 'พนักงานทั่วไป';
    let phone = '';
    let isBlockedFromDraw = false;

    // Scan all properties in the row with fuzzy Thai & English header detection
    for (const [key, val] of Object.entries(row)) {
      const norm = normalizeKey(key);
      const strVal = cleanCellValue(val);
      if (!strVal) continue;

      if (
        norm.includes('รหัส') ||
        norm.includes('employeeid') ||
        norm.includes('empid') ||
        norm.includes('empno') ||
        norm.includes('empcode') ||
        norm.includes('employeecode') ||
        norm.includes('employeeno') ||
        norm.includes('staffid') ||
        norm === 'id' ||
        norm === 'code'
      ) {
        if (!id) id = strVal;
      } else if (
        norm === 'sex' ||
        norm === 'title' ||
        norm.includes('คำนำหน้า') ||
        norm.includes('prefix')
      ) {
        if (!prefixTitle) prefixTitle = strVal;
      } else if (
        norm === 'ชื่อ' ||
        norm === 'firstname' ||
        norm === 'fname'
      ) {
        if (!firstName) firstName = strVal;
      } else if (
        norm.includes('นามสกุล') ||
        norm.includes('สกุล') ||
        norm === 'lastname' ||
        norm === 'lname' ||
        norm === 'surname'
      ) {
        if (!lastName) lastName = strVal;
      } else if (
        norm.includes('ชื่อนามสกุล') ||
        norm.includes('ชื่อสกุล') ||
        norm.includes('ชื่อพนักงาน') ||
        norm.includes('fullname') ||
        norm.includes('employeename') ||
        norm.includes('name') ||
        norm.includes('ชื่อจริง') ||
        (norm.includes('ชื่อ') && !norm.includes('เล่น'))
      ) {
        if (!fullName) fullName = strVal;
      } else if (norm.includes('ชื่อเล่น') || norm.includes('nickname') || norm.includes('nick')) {
        if (!nickname) nickname = strVal;
      } else if (
        norm.includes('incharge') ||
        norm.includes('แผนก') ||
        norm.includes('ฝ่าย') ||
        norm.includes('สังกัด') ||
        norm.includes('หน่วยงาน') ||
        norm.includes('section') ||
        norm.includes('division') ||
        norm.includes('department') ||
        norm.includes('dept')
      ) {
        if (!department) department = strVal;
      } else if (
        norm.includes('โต๊ะ') ||
        norm.includes('หมายเลขโต๊ะ') ||
        norm.includes('เลขโต๊ะ') ||
        norm.includes('table') ||
        norm.includes('seat') ||
        norm.includes('เบอร์โต๊ะ')
      ) {
        if (!tableNumber) tableNumber = strVal;
      } else if (
        norm.includes('กลุ่ม') ||
        norm.includes('บทบาท') ||
        norm.includes('role') ||
        norm.includes('group') ||
        norm.includes('ตำแหน่ง') ||
        norm.includes('position') ||
        norm.includes('level')
      ) {
        groupRole = strVal;
      } else if (norm.includes('เบอร์') || norm.includes('โทร') || norm.includes('phone') || norm.includes('mobile') || norm.includes('tel')) {
        if (!phone) phone = strVal;
      } else if (
        norm.includes('บล็อค') ||
        norm.includes('ยกเว้น') ||
        norm.includes('block') ||
        norm.includes('exclude')
      ) {
        const lower = strVal.toLowerCase();
        isBlockedFromDraw = lower === 'true' || lower === 'yes' || lower === '1' || strVal === 'ใช่' || strVal === 'บล็อค';
      }
    }

    if (!fullName && (firstName || lastName)) {
      fullName = [prefixTitle, firstName, lastName].filter(Boolean).join(' ').trim();
    } else if (fullName && prefixTitle && !fullName.startsWith(prefixTitle)) {
      fullName = `${prefixTitle} ${fullName}`.trim();
    }

    // Skip rows that have neither an employee ID nor a name (e.g., blank formatted rows or summary footers)
    if (!id && !fullName) {
      return;
    }

    rowCounter++;
    if (!id) {
      id = `EMP-${String(rowCounter).padStart(4, '0')}`;
    }
    if (!fullName) {
      fullName = `พนักงานลำดับที่ ${rowCounter}`;
    }
    if (!department) {
      department = 'ทั่วไป';
    }
    if (!tableNumber) {
      tableNumber = 'โต๊ะกลาง (รอจัดสรร)';
    }

    const dedupeKey = id.trim().toUpperCase();
    dedupedById.set(dedupeKey, {
      id: id.trim(),
      fullName,
      nickname,
      department,
      tableNumber,
      groupRole,
      phone,
      isBlockedFromDraw,
    });
  });

  return Array.from(dedupedById.values());
}

// Download Excel Template populated with all real roster records in the system
export function downloadSampleExcelTemplate(roster: EmployeeRoster[] = []) {
  const rowsToExport =
    roster.length > 0
      ? roster.map((emp) => ({
          'รหัสพนักงาน': emp.id,
          'ชื่อ-นามสกุล': emp.fullName,
          'ชื่อเล่น': emp.nickname || '',
          'แผนก': emp.department,
          'หมายเลขโต๊ะ': emp.tableNumber,
          'กลุ่ม/บทบาท': emp.groupRole || 'พนักงานทั่วไป',
          'เบอร์โทร': emp.phone || '',
        }))
      : [
          {
            'รหัสพนักงาน': 'EMP-1001',
            'ชื่อ-นามสกุล': 'กิตติศักดิ์ เจริญพร',
            'ชื่อเล่น': 'บอย',
            'แผนก': 'เทคโนโลยีสารสนเทศ (IT)',
            'หมายเลขโต๊ะ': 'โต๊ะ 01 (โซนเวที)',
            'กลุ่ม/บทบาท': 'พนักงานทั่วไป',
            'เบอร์โทร': '081-234-5678',
          },
          {
            'รหัสพนักงาน': 'EMP-1002',
            'ชื่อ-นามสกุล': 'ณัฐนันท์ วงศ์สุวรรณ',
            'ชื่อเล่น': 'แพรว',
            'แผนก': 'ฝ่ายการตลาด (Marketing)',
            'หมายเลขโต๊ะ': 'โต๊ะ 01 (โซนเวที)',
            'กลุ่ม/บทบาท': 'พนักงานทั่วไป',
            'เบอร์โทร': '082-345-6789',
          },
          {
            'รหัสพนักงาน': 'EMP-1003',
            'ชื่อ-นามสกุล': 'สมชาย รักชาติยิ่ง',
            'ชื่อเล่น': 'ต่อ',
            'แผนก': 'ฝ่ายบริหาร (Executive)',
            'หมายเลขโต๊ะ': 'โต๊ะ 06 (โซน VIP)',
            'กลุ่ม/บทบาท': 'ผู้บริหาร/กรรมการ',
            'เบอร์โทร': '083-456-7890',
          },
        ];

  const worksheet = XLSX.utils.json_to_sheet(rowsToExport);
  // Set column widths
  worksheet['!cols'] = [
    { wch: 15 },
    { wch: 28 },
    { wch: 12 },
    { wch: 24 },
    { wch: 22 },
    { wch: 20 },
    { wch: 16 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'รายชื่อพนักงานและโต๊ะ');
  XLSX.writeFile(workbook, 'Template_รายชื่อพนักงานและเลขโต๊ะ.xlsx');
}

// Export All Registered Attendees to Excel
export function exportAttendeesToExcel(
  attendees: AttendeeRegistration[],
  luckyWinners: LuckyDrawRecord[]
) {
  // Map winner prize lookup
  const winnerMap = new Map<string, string>();
  luckyWinners.forEach((w) => {
    winnerMap.set(w.employeeId, `${w.prizeName} (${w.prizeTier})`);
  });

  const exportRows = attendees.map((att, idx) => {
    const regDate = new Date(att.registeredAt);
    const formattedDate = !isNaN(regDate.getTime())
      ? regDate.toLocaleString('th-TH', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : att.registeredAt;

    return {
      'ลำดับ': idx + 1,
      'รหัสพนักงาน': att.employeeId,
      'ชื่อ-นามสกุล': att.fullName,
      'ชื่อเล่น': att.nickname || '-',
      'แผนก': att.department,
      'หมายเลขโต๊ะ': att.tableNumber,
      'กลุ่ม/บทบาท': att.groupRole || 'พนักงานทั่วไป',
      'เบอร์โทรศัพท์': att.phone || '-',
      'เวลาลงทะเบียน': formattedDate,
      'สถานะรูปภาพ': att.selfieUrl ? 'อัปโหลดรูปภาพเรียบร้อย' : 'ไม่มีภาพ',
      'รางวัล Lucky Draw ที่ได้รับ': winnerMap.get(att.employeeId) || 'ยังไม่ได้รับรางวัล',
      'หมายเหตุ/อาหาร': att.dietaryOrNote || '-',
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(exportRows);
  worksheet['!cols'] = [
    { wch: 8 },
    { wch: 16 },
    { wch: 26 },
    { wch: 12 },
    { wch: 26 },
    { wch: 22 },
    { wch: 20 },
    { wch: 16 },
    { wch: 22 },
    { wch: 20 },
    { wch: 35 },
    { wch: 25 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'สรุปผลลงทะเบียนเข้างาน');
  const now = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(workbook, `สรุปการลงทะเบียนงานเลี้ยง_${now}.xlsx`);
}

// Export Lucky Draw Winners Report to Excel
export function exportLuckyDrawReportToExcel(winners: LuckyDrawRecord[]) {
  const exportRows = winners.map((record, idx) => {
    const drawDate = new Date(record.wonAt);
    const formattedDate = !isNaN(drawDate.getTime())
      ? drawDate.toLocaleString('th-TH', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : record.wonAt;

    return {
      'ลำดับที่': idx + 1,
      'รอบการสุ่ม': `รอบที่ ${record.round}`,
      'ชื่อรางวัล': record.prizeName,
      'ระดับรางวัล': record.prizeTier,
      'รหัสพนักงานผู้โชคดี': record.employeeId,
      'ชื่อ-นามสกุล': record.winnerName,
      'ชื่อเล่น': record.nickname || '-',
      'แผนก': record.department,
      'หมายเลขโต๊ะ': record.tableNumber,
      'วัน-เวลาที่จับรางวัล': formattedDate,
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(exportRows);
  worksheet['!cols'] = [
    { wch: 8 },
    { wch: 12 },
    { wch: 30 },
    { wch: 25 },
    { wch: 18 },
    { wch: 26 },
    { wch: 12 },
    { wch: 26 },
    { wch: 20 },
    { wch: 22 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'ประวัติผู้ได้รับรางวัล');
  const now = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(workbook, `รายงานผลสุ่มจับรางวัล_${now}.xlsx`);
}

export interface RegistrationsBackupPayload {
  version: number;
  exportedAt: string;
  eventName?: string;
  count: number;
  registrations: AttendeeRegistration[];
}

// Download full registration history backup as JSON (preserves selfieUrl photos, timestamps, table numbers, flags)
export function exportRegistrationsBackupJson(
  attendees: AttendeeRegistration[],
  eventName?: string
) {
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const payload: RegistrationsBackupPayload = {
    version: 1,
    exportedAt: now.toISOString(),
    eventName: eventName || '',
    count: attendees.length,
    registrations: attendees,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `สำรองประวัติการลงทะเบียน_${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normalizeRegistrationItem(
  raw: Record<string, unknown>,
  index: number
): AttendeeRegistration | null {
  const empId = String(raw.employeeId ?? raw.id ?? '').trim();
  if (!empId) return null;

  const normalizedEmpId = empId.replace(/^REG_/i, '').trim() || empId;
  const fullName = String(raw.fullName ?? '').trim() || `พนักงาน ${normalizedEmpId}`;
  const nickname = String(raw.nickname ?? '').trim();
  const department = String(raw.department ?? '').trim() || 'ทั่วไป';
  const tableNumber = String(raw.tableNumber ?? '').trim() || 'โต๊ะกลาง';
  const phone = String(raw.phone ?? '').trim() || '-';
  const selfieUrl = String(raw.selfieUrl ?? '').trim() || 'photo-pending';
  const rawDate = String(raw.registeredAt ?? '').trim();
  const parsedDate = rawDate ? new Date(rawDate) : new Date();
  const registeredAt = !isNaN(parsedDate.getTime())
    ? parsedDate.toISOString()
    : new Date(Date.now() - index * 1000).toISOString();
  const dietaryOrNote = String(raw.dietaryOrNote ?? '').trim();
  const groupRole = String(raw.groupRole ?? '').trim() || 'พนักงานทั่วไป';
  const isBlockedFromDraw = Boolean(raw.isBlockedFromDraw);

  return {
    id: String(raw.id ?? `REG_${normalizedEmpId.toUpperCase()}`),
    employeeId: normalizedEmpId,
    fullName,
    nickname: nickname === '-' ? '' : nickname,
    department,
    tableNumber,
    phone,
    selfieUrl,
    registeredAt,
    dietaryOrNote: dietaryOrNote === '-' ? '' : dietaryOrNote,
    groupRole,
    isBlockedFromDraw,
  };
}

// Parse registration history from either a JSON backup file or an Excel/CSV export
export async function parseRegistrationsBackupFile(
  file: File
): Promise<AttendeeRegistration[]> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.json')) {
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('ไฟล์ JSON ไม่ถูกต้อง หรือโครงสร้างเสียหาย');
    }

    const rawArray: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { registrations?: unknown[] }).registrations)
        ? (parsed as { registrations: unknown[] }).registrations
        : [];

    if (rawArray.length === 0) {
      throw new Error('ไม่พบข้อมูลประวัติการลงทะเบียนในไฟล์สำรองนี้');
    }

    const items: AttendeeRegistration[] = [];
    rawArray.forEach((entry, idx) => {
      if (entry && typeof entry === 'object') {
        const normalized = normalizeRegistrationItem(
          entry as Record<string, unknown>,
          idx
        );
        if (normalized) items.push(normalized);
      }
    });

    if (items.length === 0) {
      throw new Error('ไม่พบรายการที่มีรหัสพนักงานถูกต้องในไฟล์สำรอง');
    }

    return items;
  }

  // Fallback: Excel (.xlsx / .xls) or CSV registration export
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('ไม่พบแผ่นงาน (Sheet) ในไฟล์ Excel นี้');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (rawRows.length === 0) {
    throw new Error('ไฟล์ไม่มีข้อมูลประวัติการลงทะเบียน');
  }

  const parsedList: AttendeeRegistration[] = [];
  rawRows.forEach((row, index) => {
    let employeeId = '';
    let fullName = '';
    let nickname = '';
    let department = '';
    let tableNumber = '';
    let groupRole = 'พนักงานทั่วไป';
    let phone = '';
    let registeredAt = '';
    let dietaryOrNote = '';
    let selfieUrl = '';
    let isBlockedFromDraw = false;

    for (const [key, val] of Object.entries(row)) {
      const norm = normalizeKey(key);
      const strVal = String(val ?? '').trim();

      if (
        norm.includes('รหัส') ||
        norm.includes('employeeid') ||
        norm.includes('empid') ||
        norm === 'id'
      ) {
        if (!employeeId) employeeId = strVal;
      } else if (
        norm.includes('ชื่อนามสกุล') ||
        norm.includes('fullname') ||
        norm.includes('name') ||
        (norm.includes('ชื่อ') && !norm.includes('เล่น'))
      ) {
        if (!fullName) fullName = strVal;
      } else if (norm.includes('ชื่อเล่น') || norm.includes('nickname') || norm.includes('nick')) {
        if (!nickname) nickname = strVal === '-' ? '' : strVal;
      } else if (
        norm.includes('แผนก') ||
        norm.includes('ฝ่าย') ||
        norm.includes('สังกัด') ||
        norm.includes('department') ||
        norm.includes('dept')
      ) {
        if (!department) department = strVal;
      } else if (
        norm.includes('โต๊ะ') ||
        norm.includes('table') ||
        norm.includes('seat')
      ) {
        if (!tableNumber) tableNumber = strVal;
      } else if (
        norm.includes('กลุ่ม') ||
        norm.includes('บทบาท') ||
        norm.includes('role') ||
        norm.includes('group')
      ) {
        if (strVal && strVal !== '-') groupRole = strVal;
      } else if (
        norm.includes('เบอร์') ||
        norm.includes('โทร') ||
        norm.includes('phone') ||
        norm.includes('mobile')
      ) {
        if (!phone) phone = strVal;
      } else if (
        norm.includes('เวลาลงทะเบียน') ||
        norm.includes('registeredat') ||
        norm.includes('timestamp') ||
        norm.includes('checkin')
      ) {
        if (!registeredAt) registeredAt = strVal;
      } else if (
        norm.includes('หมายเหตุ') ||
        norm.includes('อาหาร') ||
        norm.includes('note') ||
        norm.includes('diet')
      ) {
        if (!dietaryOrNote) dietaryOrNote = strVal === '-' ? '' : strVal;
      } else if (norm.includes('selfie') || norm.includes('photo') || norm.includes('รูป')) {
        if (strVal.startsWith('data:image') || strVal.startsWith('http')) {
          selfieUrl = strVal;
        }
      } else if (norm.includes('บล็อค') || norm.includes('block') || norm.includes('exclude')) {
        const lower = strVal.toLowerCase();
        isBlockedFromDraw =
          lower === 'true' || lower === 'yes' || lower === '1' || strVal === 'ใช่' || strVal === 'บล็อค';
      }
    }

    if (!employeeId) return;

    const normalized = normalizeRegistrationItem(
      {
        employeeId,
        fullName,
        nickname,
        department,
        tableNumber,
        groupRole,
        phone,
        registeredAt,
        dietaryOrNote,
        selfieUrl,
        isBlockedFromDraw,
      },
      index
    );

    if (normalized) {
      parsedList.push(normalized);
    }
  });

  if (parsedList.length === 0) {
    throw new Error('ไม่พบข้อมูลผู้ลงทะเบียนที่มีรหัสพนักงานในไฟล์ Excel นี้');
  }

  return parsedList;
}

export interface PrizesBackupPayload {
  version: number;
  exportedAt: string;
  eventName?: string;
  count: number;
  prizes: Prize[];
}

// Download full prizes backup as JSON (preserves sample images, tiers, quantities, remaining counts, sponsors, descriptions, colors)
export function exportPrizesBackupJson(prizes: Prize[], eventName?: string) {
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const payload: PrizesBackupPayload = {
    version: 1,
    exportedAt: now.toISOString(),
    eventName: eventName || '',
    count: prizes.length,
    prizes,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `สำรองรายการของรางวัล_${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normalizePrizeItem(raw: Record<string, unknown>, index: number): Prize | null {
  const name = cleanCellValue(raw.name ?? raw['ชื่อรางวัล'] ?? raw['ของรางวัล']);
  if (!name) return null;

  const rawId = cleanCellValue(raw.id ?? raw['รหัสรางวัล']);
  const id = rawId || `PRIZE-${Date.now().toString(36).toUpperCase()}-${String(index + 1).padStart(2, '0')}`;
  const tier = cleanCellValue(raw.tier ?? raw['ระดับรางวัล'] ?? raw['ประเภท']) || 'รางวัลพิเศษ';
  const parsedQty = Math.floor(Number(raw.quantity ?? raw['จำนวนทั้งหมด'] ?? raw['จำนวน']) || 1);
  const quantity = Math.min(10000, Math.max(1, parsedQty));
  const rawRem = raw.remaining ?? raw['คงเหลือ'];
  const parsedRem = rawRem !== undefined && rawRem !== '' ? Math.floor(Number(rawRem)) : quantity;
  const remaining = Math.min(quantity, Math.max(0, Number.isFinite(parsedRem) ? parsedRem : quantity));
  const sponsor = cleanCellValue(raw.sponsor ?? raw['ผู้สนับสนุน']);
  const description = cleanCellValue(raw.description ?? raw['รายละเอียด']);
  const iconName = cleanCellValue(raw.iconName);
  const color = cleanCellValue(raw.color) || 'from-amber-400 to-yellow-500';
  const imageUrl = cleanCellValue(raw.imageUrl ?? raw['รูปภาพ']);

  return {
    id,
    name,
    tier,
    quantity,
    remaining,
    sponsor: sponsor || undefined,
    description: description || undefined,
    iconName: iconName || undefined,
    color,
    imageUrl: imageUrl || undefined,
  };
}

// Parse prizes backup from JSON (full fidelity with images) or Excel/CSV
export async function parsePrizesBackupFile(file: File): Promise<Prize[]> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.json')) {
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('ไฟล์ JSON ของรางวัลไม่ถูกต้อง หรือโครงสร้างเสียหาย');
    }

    const rawArray: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { prizes?: unknown[] }).prizes)
        ? (parsed as { prizes: unknown[] }).prizes
        : [];

    if (rawArray.length === 0) {
      throw new Error('ไม่พบรายการของรางวัลในไฟล์สำรองนี้');
    }

    const items: Prize[] = [];
    rawArray.forEach((entry, idx) => {
      if (entry && typeof entry === 'object') {
        const normalized = normalizePrizeItem(entry as Record<string, unknown>, idx);
        if (normalized) items.push(normalized);
      }
    });

    if (items.length === 0) {
      throw new Error('ไม่พบรายการของรางวัลที่มีชื่อถูกต้องในไฟล์สำรอง');
    }

    return items;
  }

  // Fallback: Excel / CSV prize sheet
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('ไม่พบแผ่นงาน (Sheet) ในไฟล์ Excel นี้');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (rawRows.length === 0) {
    throw new Error('ไฟล์ไม่มีรายการของรางวัล');
  }

  const parsedPrizes: Prize[] = [];
  rawRows.forEach((row, idx) => {
    const normalized = normalizePrizeItem(row, idx);
    if (normalized) parsedPrizes.push(normalized);
  });

  if (parsedPrizes.length === 0) {
    throw new Error('ไม่พบรายการของรางวัลที่มีชื่อรางวัลในไฟล์นี้');
  }

  return parsedPrizes;
}


