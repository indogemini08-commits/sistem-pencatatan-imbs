// Helper tanggal & waktu standar WIB (Asia/Jakarta, UTC+7) agar konsisten di server UTC maupun lokal

export function getWibDateParts(date: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dateStr: string;
  timeStr: string;
  dayOfWeek: number; // 0 = Minggu ... 6 = Sabtu
} {
  // Shift UTC timestamp by +7 hours to read WIB calendar fields safely via getUTC*
  const wibMs = date.getTime() + 7 * 60 * 60 * 1000;
  const wib = new Date(wibMs);
  const year = wib.getUTCFullYear();
  const month = wib.getUTCMonth() + 1;
  const day = wib.getUTCDate();
  const hour = wib.getUTCHours();
  const minute = wib.getUTCMinutes();
  const dayOfWeek = wib.getUTCDay();

  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return { year, month, day, hour, minute, dateStr, timeStr, dayOfWeek };
}

export function getWibDateString(date: Date = new Date()): string {
  return getWibDateParts(date).dateStr;
}

export function getWibTimeString(date: Date = new Date()): string {
  return getWibDateParts(date).timeStr;
}

export function addDaysToDateString(dateStr: string, offsetDays: number): string {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

export function getLastNMonthsWib(count: number, referenceDate: Date = new Date()): string[] {
  const { year, month } = getWibDateParts(referenceDate);
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(year, month - 1 - i, 1));
    const ry = dt.getUTCFullYear();
    const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    result.push(`${ry}-${rm}`);
  }
  return result;
}
