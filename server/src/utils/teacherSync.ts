import { query, get, run, addTombstone } from '../db/database';

/**
 * Menormalkan nama Ustadz / Muhafizh agar pencocokan tetap akurat meskipun ada
 * perbedaan awalan ("Ustadz", "Ust.") atau tanda baca/gelar ("S.Pd", "S.H", "S.Ag", dll).
 */
export function normalizeTeacherName(name?: string | null): string {
  if (!name) return '';
  let cleaned = name
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip common honorific prefixes
  cleaned = cleaned.replace(/^(ustadzah|ustadz|ust|bapak|ibu)\s+/i, '').trim();

  // Strip common trailing academic degrees
  cleaned = cleaned
    .replace(/\b(s\s*pd\s*i|s\s*pd|s\s*h\s*i|s\s*h|s\s*ag|m\s*pd\s*i|m\s*pd|m\s*ag|lc|se|ma)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

/**
 * Mencari semua baris teachers yang terhubung ke akun user tertentu (baik lewat user_id
 * maupun pencocokan nama ternormalisasi jika belum tertaut).
 */
export function findMatchingTeachersForUser(user: { id: string; name: string }): any[] {
  const allTeachers = query<any>('SELECT * FROM teachers ORDER BY created_at ASC');
  const normUser = normalizeTeacherName(user.name);

  return allTeachers.filter((t) => {
    if (t.user_id && t.user_id === user.id) return true;
    if (!t.user_id && normUser && normalizeTeacherName(t.name) === normUser) return true;
    return false;
  });
}

/**
 * Menyusun payload sesi user lengkap dengan teacherId & assignedHalaqahs terbaru.
 */
export function buildUserSessionPayload(user: any) {
  let teacherId: string | null = null;
  let assignedHalaqahs: any[] = [];

  if (user.role === 'teacher') {
    const matchedTeachers = findMatchingTeachersForUser({ id: user.id, name: user.name });
    const primaryTeacher = matchedTeachers.find((t) => t.user_id === user.id) || matchedTeachers[0] || null;
    teacherId = primaryTeacher?.id || null;

    if (matchedTeachers.length > 0) {
      const teacherIds = matchedTeachers.map((t) => t.id);
      const placeholders = teacherIds.map(() => '?').join(',');
      assignedHalaqahs = query<any>(
        `SELECT * FROM halaqah WHERE teacher_id IN (${placeholders}) AND status = "active" ORDER BY name ASC`,
        teacherIds
      );
    }

    // Extra fallback by normalized teacher_name on halaqah if teacherIds yielded none
    if (assignedHalaqahs.length === 0) {
      const normUser = normalizeTeacherName(user.name);
      const allActiveHalaqahs = query<any>(`
        SELECT h.*, t.name as teacher_name
        FROM halaqah h
        LEFT JOIN teachers t ON t.id = h.teacher_id
        WHERE h.status = "active"
        ORDER BY h.name ASC
      `);
      assignedHalaqahs = allActiveHalaqahs.filter(
        (h) => normUser && normalizeTeacherName(h.teacher_name) === normUser
      );
    }
  }

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    teacherId,
    assignedHalaqahs,
    mustChangePassword: !!user.must_change_password,
    must_change_password: user.must_change_password || 0,
  };
}

/**
 * Mencari record teacher yang sudah ada untuk ditautkan atau membuat baru tanpa menduplikasi data.
 */
export function ensureTeacherLinkedForUser(userId: string, name: string, phone?: string): string {
  const existingLinked = get<any>('SELECT * FROM teachers WHERE user_id = ?', [userId]);
  if (existingLinked) {
    const updatedPhone = phone !== undefined && phone !== '' ? phone : existingLinked.phone;
    run('UPDATE teachers SET name = ?, phone = ?, status = "active" WHERE id = ?', [
      name.trim(),
      updatedPhone || '',
      existingLinked.id,
    ]);
    return existingLinked.id;
  }

  // Cek apakah ada record teachers tanpa user_id dengan nama yang cocok
  const normName = normalizeTeacherName(name);
  const unlinkedTeachers = query<any>('SELECT * FROM teachers WHERE user_id IS NULL');
  const matchingUnlinked = unlinkedTeachers.find(
    (t) => normName && normalizeTeacherName(t.name) === normName
  );

  if (matchingUnlinked) {
    const updatedPhone = phone !== undefined && phone !== '' ? phone : matchingUnlinked.phone;
    run('UPDATE teachers SET user_id = ?, name = ?, phone = ?, status = "active" WHERE id = ?', [
      userId,
      name.trim(),
      updatedPhone || '',
      matchingUnlinked.id,
    ]);
    return matchingUnlinked.id;
  }

  const teacherId = 'tch_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
  run(
    `INSERT INTO teachers (id, user_id, name, phone, status, created_at)
     VALUES (?, ?, ?, ?, 'active', datetime('now', 'localtime'))`,
    [teacherId, userId, name.trim(), phone || '']
  );
  return teacherId;
}

/**
 * Merekonsiliasi data teachers dan users yang terduplikasi atau belum tertaut secara otomatis.
 * Mengembalikan true jika ada perubahan data pada database.
 */
export function reconcileTeachersAndUsers(): boolean {
  let changed = false;

  const teacherUsers = query<any>(
    `SELECT id, name, status FROM users WHERE role = 'teacher' AND status = 'active'`
  );

  for (const u of teacherUsers) {
    const normUser = normalizeTeacherName(u.name);
    if (!normUser) continue;

    const allTeachers = query<any>('SELECT * FROM teachers ORDER BY created_at ASC');
    const linkedRows = allTeachers.filter((t) => t.user_id === u.id);
    const matchingUnlinked = allTeachers.filter(
      (t) => !t.user_id && normalizeTeacherName(t.name) === normUser
    );

    if (linkedRows.length === 0 && matchingUnlinked.length > 0) {
      // Pilih row yang paling banyak memegang halaqah, atau row pertama
      let canonical = matchingUnlinked[0];
      for (const cand of matchingUnlinked) {
        const count = query<{ c: number }>('SELECT COUNT(*) as c FROM halaqah WHERE teacher_id = ?', [cand.id])[0]?.c || 0;
        const canCount = query<{ c: number }>('SELECT COUNT(*) as c FROM halaqah WHERE teacher_id = ?', [canonical.id])[0]?.c || 0;
        if (count > canCount) canonical = cand;
      }

      run('UPDATE teachers SET user_id = ? WHERE id = ?', [u.id, canonical.id]);
      changed = true;

      // Gabungkan sisa row unlinked duplikat ke canonical
      for (const dup of matchingUnlinked) {
        if (dup.id === canonical.id) continue;
        mergeDuplicateTeacher(dup, canonical);
      }
    } else if (linkedRows.length > 0) {
      // Utamakan linked row yang memiliki halaqah, atau row pertama
      let canonical = linkedRows[0];
      for (const cand of linkedRows) {
        const count = query<{ c: number }>('SELECT COUNT(*) as c FROM halaqah WHERE teacher_id = ?', [cand.id])[0]?.c || 0;
        const canCount = query<{ c: number }>('SELECT COUNT(*) as c FROM halaqah WHERE teacher_id = ?', [canonical.id])[0]?.c || 0;
        if (count > canCount) canonical = cand;
      }

      for (const dup of [...linkedRows, ...matchingUnlinked]) {
        if (dup.id === canonical.id) continue;
        mergeDuplicateTeacher(dup, canonical);
        changed = true;
      }
    }
  }

  return changed;
}

function mergeDuplicateTeacher(dup: any, canonical: any) {
  if (!canonical.phone && dup.phone) {
    run('UPDATE teachers SET phone = ? WHERE id = ?', [dup.phone, canonical.id]);
    canonical.phone = dup.phone;
  }
  run('UPDATE halaqah SET teacher_id = ? WHERE teacher_id = ?', [canonical.id, dup.id]);
  run('UPDATE student_halaqah_history SET teacher_id = ? WHERE teacher_id = ?', [canonical.id, dup.id]);
  run('UPDATE violation_records SET teacher_id = ? WHERE teacher_id = ?', [canonical.id, dup.id]);
  run('UPDATE positive_records SET teacher_id = ? WHERE teacher_id = ?', [canonical.id, dup.id]);
  run('DELETE FROM teachers WHERE id = ?', [dup.id]);
  addTombstone(dup.id, 'teacher');
}
