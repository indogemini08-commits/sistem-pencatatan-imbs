import { Router, Request, Response } from 'express';
import { query, get, run, logAudit, persistDb, addTombstone } from '../db/database';
import { normalizeTeacherName } from '../utils/teacherSync';

const router = Router();

// GET all teachers with their halaqahs
router.get('/', (req: Request, res: Response) => {
  try {
    const teachers = query<any>(`
      SELECT t.id, t.user_id, t.name, t.phone, t.status, t.created_at,
             u.email, u.role
      FROM teachers t
      LEFT JOIN users u ON u.id = t.user_id
      WHERE (u.role IS NULL OR u.role != 'guru')
      ORDER BY t.name ASC
    `);

    // Attach halaqahs for each teacher
    const halaqahs = query<any>('SELECT * FROM halaqah WHERE status = "active"');
    const result = teachers.map(t => {
      const assigned = halaqahs.filter(h => h.teacher_id === t.id);
      return {
        ...t,
        halaqahList: assigned,
        halaqahCount: assigned.length,
      };
    });

    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// POST add teacher
router.post('/', async (req: Request, res: Response) => {
  try {
    const { name, phone, userId, status = 'active', actorName = 'Admin' } = req.body;
    if (!name) {
      return res.status(400).json({ error: 'Nama muhafizh wajib diisi' });
    }

    const cleanName = name.trim();
    const normName = normalizeTeacherName(cleanName);

    // Cek apakah sudah ada data muhafizh dengan nama yang sama agar tidak terjadi duplikasi
    const existingTeachers = query<any>('SELECT * FROM teachers');
    const existingDuplicate = existingTeachers.find(
      (t) => normName && normalizeTeacherName(t.name) === normName
    );

    if (existingDuplicate) {
      const targetUserId = userId || existingDuplicate.user_id || null;
      const targetPhone = phone !== undefined && phone !== '' ? phone : existingDuplicate.phone;
      run(
        `UPDATE teachers SET name = ?, phone = ?, user_id = ?, status = ? WHERE id = ?`,
        [cleanName, targetPhone || '', targetUserId, status, existingDuplicate.id]
      );
      await persistDb();
      return res.status(200).json({ message: 'Data Muhafizh sudah ada dan telah diperbarui', teacherId: existingDuplicate.id });
    }

    // Jika userId belum dikirim, coba tautkan otomatis ke akun user ber-role 'teacher' yang namanya cocok
    let resolvedUserId = userId || null;
    if (!resolvedUserId && normName) {
      const teacherUsers = query<any>(`SELECT id, name FROM users WHERE role = 'teacher' AND status = 'active'`);
      const matchedUser = teacherUsers.find((u) => normalizeTeacherName(u.name) === normName);
      if (matchedUser) {
        const alreadyLinked = get<any>('SELECT id FROM teachers WHERE user_id = ?', [matchedUser.id]);
        if (!alreadyLinked) {
          resolvedUserId = matchedUser.id;
        }
      }
    }

    const teacherId = 'tch_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
    run(
      `INSERT INTO teachers (id, user_id, name, phone, status, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now', 'localtime'))`,
      [teacherId, resolvedUserId, cleanName, phone || '', status]
    );

    logAudit({
      userName: actorName,
      action: 'CREATE_TEACHER',
      tableName: 'teachers',
      recordId: teacherId,
      newData: { name: cleanName, phone, userId: resolvedUserId, status },
    });

    await persistDb();
    return res.status(201).json({ message: 'Data Muhafizh berhasil ditambahkan', teacherId });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// PUT edit teacher
router.put('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { name, phone, userId, status, actorName = 'Admin' } = req.body;

    const oldTeacher = get<any>('SELECT * FROM teachers WHERE id = ?', [id]);
    if (!oldTeacher) return res.status(404).json({ error: 'Muhafizh tidak ditemukan' });

    const updatedName = name ? name.trim() : oldTeacher.name;
    const updatedPhone = phone !== undefined ? phone : oldTeacher.phone;
    const updatedUserId = userId !== undefined ? userId : oldTeacher.user_id;
    const updatedStatus = status || oldTeacher.status;

    run(
      `UPDATE teachers
       SET name = ?, phone = ?, user_id = ?, status = ?
       WHERE id = ?`,
      [updatedName, updatedPhone, updatedUserId, updatedStatus, id]
    );

    // If user is linked, update user's name
    if (updatedUserId) {
      run('UPDATE users SET name = ? WHERE id = ?', [updatedName, updatedUserId]);
    }

    logAudit({
      userName: actorName,
      action: 'UPDATE_TEACHER',
      tableName: 'teachers',
      recordId: id,
      oldData: oldTeacher,
      newData: { name: updatedName, phone: updatedPhone, status: updatedStatus },
    });

    await persistDb();
    return res.json({ message: 'Data Muhafizh berhasil diperbarui' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// DELETE teacher
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const { actorName = 'Admin' } = req.body || {};

    const teacher = get<any>('SELECT * FROM teachers WHERE id = ?', [id]);
    if (!teacher) {
      return res.json({ message: 'Muhafizh sudah tidak ada atau telah dihapus' });
    }

    // Detach references safely
    run('UPDATE halaqah SET teacher_id = NULL WHERE teacher_id = ?', [id]);
    run('UPDATE student_halaqah_history SET teacher_id = NULL WHERE teacher_id = ?', [id]);
    run('UPDATE violation_records SET teacher_id = NULL WHERE teacher_id = ?', [id]);
    run('UPDATE positive_records SET teacher_id = NULL WHERE teacher_id = ?', [id]);
    run('DELETE FROM teachers WHERE id = ?', [id]);
    addTombstone(id, 'teacher');

    logAudit({
      userName: actorName,
      action: 'DELETE_TEACHER',
      tableName: 'teachers',
      recordId: id,
      oldData: teacher,
    });

    await persistDb();
    return res.json({ message: 'Muhafizh berhasil dihapus' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
