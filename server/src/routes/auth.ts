import { Router, Request, Response } from 'express';
import { get, logAudit, persistDb } from '../db/database';
import { buildUserSessionPayload } from '../utils/teacherSync';

const router = Router();

router.post('/login', (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email dan password wajib diisi' });
    }

    const cleanInput = email.trim().toLowerCase();
    const user = get<any>('SELECT * FROM users WHERE (LOWER(email) = ? OR LOWER(name) = ?) AND status = "active"', [cleanInput, cleanInput]);
    if (!user || user.password_hash !== password) {
      return res.status(401).json({ error: 'Email / Username atau kata sandi tidak sesuai' });
    }

    logAudit({
      userId: user.id,
      userName: user.name,
      action: 'LOGIN',
      tableName: 'users',
      recordId: user.id,
      newData: { email: user.email, role: user.role }
    });

    const sessionData = {
      ...buildUserSessionPayload(user),
      token: 'sess_' + Buffer.from(`${user.id}:${Date.now()}`).toString('base64'),
    };

    return res.json({
      message: 'Login berhasil',
      user: sessionData,
    });
  } catch (err: any) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Terjadi kesalahan sistem saat login' });
  }
});

// Refresh current user session (teacherId, assignedHalaqahs, role, status) from authoritative DB
router.get('/session/:userId', (req: Request, res: Response) => {
  try {
    const userId = req.params.userId as string;
    if (!userId) {
      return res.status(400).json({ error: 'User ID wajib diisi' });
    }

    const user = get<any>('SELECT * FROM users WHERE id = ? AND status = "active"', [userId]);
    if (!user) {
      return res.status(404).json({ error: 'Sesi pengguna tidak ditemukan atau tidak aktif' });
    }

    return res.json({
      user: buildUserSessionPayload(user),
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Gagal memuat pembaruan sesi pengguna' });
  }
});

router.post('/change-password', async (req: Request, res: Response) => {
  try {
    const { userId, oldPassword, newPassword, actorName } = req.body;
    if (!userId || !newPassword) {
      return res.status(400).json({ error: 'Data tidak lengkap' });
    }

    const user = get<any>('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user) return res.status(404).json({ error: 'Pengguna tidak ditemukan' });

    if (oldPassword && user.password_hash !== oldPassword) {
      return res.status(400).json({ error: 'Password lama tidak cocok' });
    }

    run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [newPassword, userId]);

    logAudit({
      userId: userId,
      userName: actorName || user.name,
      action: 'CHANGE_PASSWORD',
      tableName: 'users',
      recordId: userId,
    });

    await persistDb();
    return res.json({ message: 'Password berhasil diperbarui' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
