import { Halaqah, Teacher, User } from '../types';

/**
 * Menormalkan nama pengampu / muhafizh agar pencocokan tetap akurat meskipun terdapat
 * perbedaan gelar ("Ustadz", "S.Pd", "S.H", "S.Ag", dll) atau tanda baca.
 */
export function normalizePersonName(name?: string | null): string {
  if (!name) return '';
  let cleaned = name
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = cleaned.replace(/^(ustadzah|ustadz|ust|bapak|ibu)\s+/i, '').trim();
  cleaned = cleaned
    .replace(/\b(s\s*pd\s*i|s\s*pd|s\s*h\s*i|s\s*h|s\s*ag|m\s*pd\s*i|m\s*pd|m\s*ag|lc|se|ma)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

/**
 * Resolusi terpadu daftar halaqah yang dapat diakses user.
 * Untuk role `teacher` (Muhafizh), mencocokkan via teacherId, tabel teachers (user_id / nama),
 * dan nama pengampu di halaqah secara toleran sehingga sesi cache lama tetap bekerja akurat.
 */
export function getAccessibleHalaqahsForUser(
  allHalaqahs: Halaqah[],
  currentUser: User | null | undefined,
  allTeachers: Teacher[] = []
): Halaqah[] {
  const activeHalaqahs = allHalaqahs.filter((h) => h.status !== 'inactive');

  if (!currentUser || currentUser.role !== 'teacher') {
    return activeHalaqahs;
  }

  const normUser = normalizePersonName(currentUser.name);
  const matchingTeacherIds = new Set<string>();

  if (currentUser.teacherId) {
    matchingTeacherIds.add(currentUser.teacherId);
  }
  if ((currentUser as any).teacher_id) {
    matchingTeacherIds.add((currentUser as any).teacher_id);
  }

  for (const t of allTeachers) {
    if (t.user_id && t.user_id === currentUser.id) {
      matchingTeacherIds.add(t.id);
    } else if (normUser && normalizePersonName(t.name) === normUser) {
      matchingTeacherIds.add(t.id);
    }
  }

  const matched = activeHalaqahs.filter((h) => {
    if (h.teacher_id && matchingTeacherIds.has(h.teacher_id)) {
      return true;
    }
    if (normUser && h.teacher_name && normalizePersonName(h.teacher_name) === normUser) {
      return true;
    }
    return false;
  });

  if (matched.length > 0) {
    return matched;
  }

  // Fallback terakhir jika session masih membawa assignedHalaqahs
  if (currentUser.assignedHalaqahs && currentUser.assignedHalaqahs.length > 0) {
    const assignedIds = new Set(currentUser.assignedHalaqahs.map((h) => h.id));
    const activeAssigned = activeHalaqahs.filter((h) => assignedIds.has(h.id));
    return activeAssigned.length > 0 ? activeAssigned : currentUser.assignedHalaqahs;
  }

  return [];
}
