import type { Database, SqlJsStatic } from 'sql.js';
import fs from 'fs';
import path from 'path';
import { SCHEMA_SQL } from './schema';

let db: Database | null = null;
const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'data')
  : path.resolve(process.cwd(), 'server', 'data');
const DB_FILE = path.join(DATA_DIR, 'halaqah.db');

type InitSqlJsFn = (config?: any) => Promise<SqlJsStatic>;

async function loadSqlJsEngine(): Promise<SqlJsStatic> {
  try {
    // @ts-ignore
    const asmMod = await import('sql.js/dist/sql-asm.js');
    const initAsm = (asmMod.default || asmMod) as unknown as InitSqlJsFn;
    return await initAsm();
  } catch (asmErr) {
    console.warn('sql-asm.js gagal dimuat, mencoba sql.js default:', asmErr);
    const mod = await import('sql.js');
    const candidate = 'default' in mod ? (mod as { default: unknown }).default : mod;
    const init = candidate as unknown as InitSqlJsFn;
    return await init();
  }
}

export async function getDb(): Promise<Database> {
  if (db) return db;

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch (e) {
    console.warn('Gagal membuat direktori data:', e);
  }

  const SQL = await loadSqlJsEngine();

  if (fs.existsSync(DB_FILE)) {
    try {
      const fileBuffer = fs.readFileSync(DB_FILE);
      db = new SQL.Database(fileBuffer);
      db.run('PRAGMA foreign_keys = ON;');
      runMigrations(db);
      return db;
    } catch (err) {
      console.error('Gagal memuat file database yang ada, membuat baru:', err);
    }
  }

  // New database
  db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON;');
  db.run(SCHEMA_SQL);

  runMigrations(db);
  return db;
}

function runMigrations(database: Database) {
  try {
    database.run("ALTER TABLE violations ADD COLUMN division TEXT NOT NULL DEFAULT 'tahfizh';");
  } catch (e) {
    // Column already exists
  }
  try {
    database.run("ALTER TABLE violation_records ADD COLUMN division TEXT NOT NULL DEFAULT 'tahfizh';");
  } catch (e) {
    // Column already exists
  }
  try {
    const tableDef = database.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'")[0]?.values[0][0] as string || '';
    if (tableDef && (!tableDef.includes('kepala_kesantrian') || !tableDef.includes('badan_akademik'))) {
      database.run("PRAGMA foreign_keys=OFF;");
      database.run(`
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin', 'coordinator', 'kepala_kesantrian', 'badan_akademik', 'teacher', 'guru')),
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
          must_change_password INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);
      database.run("INSERT INTO users_new (id, name, email, password_hash, role, status, created_at) SELECT id, name, email, password_hash, role, status, created_at FROM users;");
      database.run("DROP TABLE users;");
      database.run("ALTER TABLE users_new RENAME TO users;");
      database.run("PRAGMA foreign_keys=ON;");
      console.log('Migrasi skema role tabel users selesai (kepala_kesantrian, badan_akademik & guru aktif).');
    }
  } catch (e: any) {
    console.error('Peringatan migrasi skema tabel users:', e?.message || e);
  }

  try {
    database.run("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;");
  } catch (e) {
    // Column already exists
  }

  try {
    // Role 'guru' (Guru Pengajar) does not hold or supervise halaqahs
    database.run("UPDATE halaqah SET teacher_id = NULL WHERE teacher_id IN (SELECT t.id FROM teachers t JOIN users u ON u.id = t.user_id WHERE u.role = 'guru');");
    database.run("DELETE FROM teachers WHERE user_id IN (SELECT id FROM users WHERE role = 'guru');");
    // Clean up temporary test/dummy teacher entries
    database.run("DELETE FROM teachers WHERE name LIKE 'Ustadz Test%' OR name LIKE 'Test Guru%' OR name LIKE 'Ustadz Uji%';");
  } catch (e) {
    // ignore
  }

  try {
    database.run(`
      CREATE TABLE IF NOT EXISTS positive_actions (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        division TEXT NOT NULL DEFAULT 'tahfizh' CHECK(division IN ('tahfizh', 'kesantrian', 'akademik')),
        category TEXT NOT NULL CHECK(category IN ('Tahfizh', 'Kedisiplinan', 'Ibadah & Shalat', 'Khidmat & Sosial', 'Prestasi', 'Akademik', 'Lainnya')),
        description TEXT,
        default_points_deduction INTEGER NOT NULL CHECK(default_points_deduction > 0),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS positive_records (
        id TEXT PRIMARY KEY,
        student_id TEXT NOT NULL,
        division TEXT NOT NULL DEFAULT 'tahfizh' CHECK(division IN ('tahfizh', 'kesantrian', 'akademik')),
        action_id TEXT,
        action_name_snapshot TEXT NOT NULL,
        points_deducted INTEGER NOT NULL CHECK(points_deducted > 0),
        halaqah_id TEXT,
        halaqah_name_snapshot TEXT,
        teacher_id TEXT,
        teacher_name_snapshot TEXT NOT NULL,
        student_class_snapshot TEXT NOT NULL,
        academic_year_snapshot TEXT NOT NULL,
        date TEXT NOT NULL,
        time TEXT NOT NULL,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'cancelled')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        cancelled_at TEXT,
        cancelled_by TEXT,
        cancellation_reason TEXT,
        FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
        FOREIGN KEY (action_id) REFERENCES positive_actions(id) ON DELETE SET NULL,
        FOREIGN KEY (halaqah_id) REFERENCES halaqah(id) ON DELETE SET NULL,
        FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE SET NULL
      );
    `);

    // Helper to check existing table SQL definition
    const checkTable = (tableName: string) => {
      const res = database.exec(`SELECT sql FROM sqlite_master WHERE type='table' AND name='${tableName}'`)[0]?.values[0][0] as string || '';
      return res;
    };

    const vSql = checkTable('violations');
    if (vSql && !vSql.includes('akademik')) {
      database.run("PRAGMA foreign_keys=OFF;");
      database.run(`
        CREATE TABLE violations_new (
          id TEXT PRIMARY KEY,
          code TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          division TEXT NOT NULL DEFAULT 'tahfizh' CHECK(division IN ('tahfizh', 'kesantrian', 'akademik')),
          category TEXT NOT NULL CHECK(category IN ('Tahfizh', 'Kedisiplinan', 'Kehadiran', 'Adab & Akhlak', 'Ketertiban Asrama', 'Ibadah & Shalat', 'Akademik', 'Tugas & PR', 'Ketertiban Kelas', 'Ujian & Evaluasi', 'Kehadiran KBM', 'Lainnya')),
          description TEXT,
          default_points INTEGER NOT NULL CHECK(default_points > 0),
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);
      database.run("INSERT INTO violations_new (id, code, name, division, category, description, default_points, status, created_at) SELECT id, code, name, division, category, description, default_points, status, created_at FROM violations;");
      database.run("DROP TABLE violations;");
      database.run("ALTER TABLE violations_new RENAME TO violations;");
      database.run("PRAGMA foreign_keys=ON;");
      console.log('Migrasi skema tabel violations selesai (akademik diaktifkan).');
    }

    const vrSql = checkTable('violation_records');
    if (vrSql && !vrSql.includes('akademik')) {
      database.run("PRAGMA foreign_keys=OFF;");
      database.run(`
        CREATE TABLE violation_records_new (
          id TEXT PRIMARY KEY,
          student_id TEXT NOT NULL,
          division TEXT NOT NULL DEFAULT 'tahfizh' CHECK(division IN ('tahfizh', 'kesantrian', 'akademik')),
          halaqah_id TEXT,
          teacher_id TEXT,
          violation_id TEXT,
          violation_name_snapshot TEXT NOT NULL,
          points_snapshot INTEGER NOT NULL CHECK(points_snapshot > 0),
          halaqah_name_snapshot TEXT NOT NULL,
          teacher_name_snapshot TEXT NOT NULL,
          student_class_snapshot TEXT NOT NULL,
          academic_year_snapshot TEXT NOT NULL,
          date TEXT NOT NULL,
          time TEXT NOT NULL,
          notes TEXT,
          evidence_url TEXT,
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'cancelled')),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          cancelled_at TEXT,
          cancelled_by TEXT,
          cancellation_reason TEXT,
          FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
          FOREIGN KEY (halaqah_id) REFERENCES halaqah(id) ON DELETE SET NULL,
          FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE SET NULL,
          FOREIGN KEY (violation_id) REFERENCES violations(id) ON DELETE SET NULL
        );
      `);
      database.run("INSERT INTO violation_records_new SELECT * FROM violation_records;");
      database.run("DROP TABLE violation_records;");
      database.run("ALTER TABLE violation_records_new RENAME TO violation_records;");
      database.run("PRAGMA foreign_keys=ON;");
      console.log('Migrasi skema tabel violation_records selesai (akademik diaktifkan).');
    }

    const paSql = checkTable('positive_actions');
    if (paSql && !paSql.includes('akademik')) {
      database.run("PRAGMA foreign_keys=OFF;");
      database.run(`
        CREATE TABLE positive_actions_new (
          id TEXT PRIMARY KEY,
          code TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          division TEXT NOT NULL DEFAULT 'tahfizh' CHECK(division IN ('tahfizh', 'kesantrian', 'akademik')),
          category TEXT NOT NULL CHECK(category IN ('Tahfizh', 'Kedisiplinan', 'Ibadah & Shalat', 'Khidmat & Sosial', 'Prestasi', 'Akademik', 'Lainnya')),
          description TEXT,
          default_points_deduction INTEGER NOT NULL CHECK(default_points_deduction > 0),
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);
      database.run("INSERT INTO positive_actions_new (id, code, name, division, category, description, default_points_deduction, status, created_at) SELECT id, code, name, division, category, description, default_points_deduction, status, created_at FROM positive_actions;");
      database.run("DROP TABLE positive_actions;");
      database.run("ALTER TABLE positive_actions_new RENAME TO positive_actions;");
      database.run("PRAGMA foreign_keys=ON;");
      console.log('Migrasi skema tabel positive_actions selesai (akademik diaktifkan).');
    }

    const prSql = checkTable('positive_records');
    if (prSql && !prSql.includes('akademik')) {
      database.run("PRAGMA foreign_keys=OFF;");
      database.run(`
        CREATE TABLE positive_records_new (
          id TEXT PRIMARY KEY,
          student_id TEXT NOT NULL,
          division TEXT NOT NULL DEFAULT 'tahfizh' CHECK(division IN ('tahfizh', 'kesantrian', 'akademik')),
          action_id TEXT,
          action_name_snapshot TEXT NOT NULL,
          points_deducted INTEGER NOT NULL CHECK(points_deducted > 0),
          halaqah_id TEXT,
          halaqah_name_snapshot TEXT,
          teacher_id TEXT,
          teacher_name_snapshot TEXT NOT NULL,
          student_class_snapshot TEXT NOT NULL,
          academic_year_snapshot TEXT NOT NULL,
          date TEXT NOT NULL,
          time TEXT NOT NULL,
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'cancelled')),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          cancelled_at TEXT,
          cancelled_by TEXT,
          cancellation_reason TEXT,
          FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
          FOREIGN KEY (action_id) REFERENCES positive_actions(id) ON DELETE SET NULL,
          FOREIGN KEY (halaqah_id) REFERENCES halaqah(id) ON DELETE SET NULL,
          FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE SET NULL
        );
      `);
      database.run("INSERT INTO positive_records_new SELECT * FROM positive_records;");
      database.run("DROP TABLE positive_records;");
      database.run("ALTER TABLE positive_records_new RENAME TO positive_records;");
      database.run("PRAGMA foreign_keys=ON;");
      console.log('Migrasi skema tabel positive_records selesai (akademik diaktifkan).');
    }

    // Automatic cleanup of orphaned records to ensure foreign key integrity and prevent dashboard desync
    database.run("DELETE FROM violation_records WHERE student_id NOT IN (SELECT id FROM students);");
    database.run("DELETE FROM positive_records WHERE student_id NOT IN (SELECT id FROM students);");
    database.run("DELETE FROM student_halaqah_history WHERE student_id NOT IN (SELECT id FROM students);");

    // Ensure tombstones table exists
    database.run(`
      CREATE TABLE IF NOT EXISTS tombstones (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // School settings signer columns migration
    try { database.run("ALTER TABLE school_settings ADD COLUMN signature_city TEXT DEFAULT 'Bogor';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_tahfizh_1_title TEXT DEFAULT 'Koordinator Tahfizh / Mudir';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_tahfizh_1_name TEXT DEFAULT '';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_tahfizh_2_title TEXT DEFAULT 'Petugas / Muhafizh Pengampu';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_tahfizh_2_name TEXT DEFAULT '';"); } catch (e) {}

    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_kesantrian_1_title TEXT DEFAULT 'Kepala Kesantrian / Mudir';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_kesantrian_1_name TEXT DEFAULT '';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_kesantrian_2_title TEXT DEFAULT 'Wali Asrama / Musyrif Kesantrian';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_kesantrian_2_name TEXT DEFAULT '';"); } catch (e) {}

    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_akademik_1_title TEXT DEFAULT 'Kepala Sekolah / Kurikulum';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_akademik_1_name TEXT DEFAULT '';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_akademik_2_title TEXT DEFAULT 'Wali Kelas / Guru Pengajar';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_akademik_2_name TEXT DEFAULT '';"); } catch (e) {}

    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_1_title TEXT DEFAULT 'Koordinator Tahfizh / Mudir';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_1_name TEXT DEFAULT '';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_2_title TEXT DEFAULT 'Petugas / Muhafizh Pengampu';"); } catch (e) {}
    try { database.run("ALTER TABLE school_settings ADD COLUMN signer_2_name TEXT DEFAULT '';"); } catch (e) {}

    // Synchronize legacy signer columns with tahfizh if empty
    try {
      database.run("UPDATE school_settings SET signer_tahfizh_1_title = signer_1_title WHERE (signer_tahfizh_1_title IS NULL OR signer_tahfizh_1_title = '') AND signer_1_title IS NOT NULL;");
      database.run("UPDATE school_settings SET signer_tahfizh_1_name = signer_1_name WHERE (signer_tahfizh_1_name IS NULL OR signer_tahfizh_1_name = '') AND signer_1_name IS NOT NULL;");
      database.run("UPDATE school_settings SET signer_tahfizh_2_title = signer_2_title WHERE (signer_tahfizh_2_title IS NULL OR signer_tahfizh_2_title = '') AND signer_2_title IS NOT NULL;");
      database.run("UPDATE school_settings SET signer_tahfizh_2_name = signer_2_name WHERE (signer_tahfizh_2_name IS NULL OR signer_tahfizh_2_name = '') AND signer_2_name IS NOT NULL;");
    } catch (e) {}

    // Enforce tombstones on migration/reopen: purge any deleted items that might resurrect
    database.run("DELETE FROM students WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM halaqah WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM teachers WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM violation_records WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM positive_records WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM positive_actions WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM violations WHERE id IN (SELECT id FROM tombstones);");
    database.run("DELETE FROM users WHERE id IN (SELECT id FROM tombstones) AND id != 'usr_admin_imbs';");
  } catch (e: any) {
    console.error('Peringatan pembuatan/migrasi tabel positive & violations:', e?.message || e);
  }
}

import { saveCloudSnapshot } from './cloudStorage';

export interface DatabaseSnapshot {
  version: number;
  timestamp: string;
  users: any[];
  teachers: any[];
  halaqah: any[];
  students: any[];
  student_halaqah_history: any[];
  violations: any[];
  violation_records: any[];
  positive_actions: any[];
  positive_records: any[];
  school_settings: any[];
  point_thresholds: any[];
  tombstones?: any[];
  audit_logs?: any[];
}

export function addTombstone(id: string, entityType: string) {
  if (!db || !id) return;
  try {
    run(
      "INSERT OR REPLACE INTO tombstones (id, entity_type, created_at) VALUES (?, ?, datetime('now', 'localtime'))",
      [id, entityType]
    );
  } catch (e) {
    console.warn('Gagal mencatat tombstone:', e);
  }
}

export function getTombstones(): Set<string> {
  if (!db) return new Set();
  try {
    const rows = query<{ id: string }>('SELECT id FROM tombstones');
    return new Set(rows.map((r) => r.id));
  } catch {
    return new Set();
  }
}

export function exportDatabaseState(): DatabaseSnapshot {
  if (!db) throw new Error('Database belum diinisialisasi');
  const tables = [
    'users',
    'teachers',
    'halaqah',
    'students',
    'student_halaqah_history',
    'violations',
    'violation_records',
    'positive_actions',
    'positive_records',
    'school_settings',
    'point_thresholds',
    'tombstones',
  ];
  const state: any = {
    version: 1,
    timestamp: new Date().toISOString(),
  };
  for (const t of tables) {
    try {
      state[t] = query(`SELECT * FROM ${t}`);
    } catch {
      state[t] = [];
    }
  }
  try {
    state.audit_logs = query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 300');
  } catch {
    state.audit_logs = [];
  }
  return state as DatabaseSnapshot;
}

export function importDatabaseState(snapshot: Partial<DatabaseSnapshot>): void {
  if (!db) throw new Error('Database belum diinisialisasi');
  const tables = [
    'point_thresholds',
    'school_settings',
    'users',
    'teachers',
    'halaqah',
    'students',
    'student_halaqah_history',
    'violations',
    'violation_records',
    'positive_actions',
    'positive_records',
    'tombstones',
    'audit_logs',
  ];

  db.run('PRAGMA foreign_keys = OFF;');

  for (const t of tables) {
    const rows = (snapshot as any)[t];
    if (Array.isArray(rows)) {
      try {
        db.run(`DELETE FROM ${t};`);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const placeholders = cols.map(() => '?').join(',');
          const sql = `INSERT INTO ${t} (${cols.join(',')}) VALUES (${placeholders});`;
          const stmt = db.prepare(sql);
          for (const row of rows) {
            stmt.run(cols.map((col) => row[col]));
          }
          stmt.free();
        }
      } catch (err) {
        console.warn(`Gagal mengimpor tabel ${t}:`, err);
      }
    }
  }

  // Enforce tombstones: permanently purge any resurrected items matching tombstones
  try {
    const tombstones = getTombstones();
    if (tombstones.size > 0) {
      db.run("DELETE FROM students WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM halaqah WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM teachers WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM violation_records WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM positive_records WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM positive_actions WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM violations WHERE id IN (SELECT id FROM tombstones);");
      db.run("DELETE FROM users WHERE id IN (SELECT id FROM tombstones) AND id != 'usr_admin_imbs';");
    }
  } catch (e) {}

  // Cleanup orphaned records
  try {
    db.run("DELETE FROM violation_records WHERE student_id NOT IN (SELECT id FROM students);");
    db.run("DELETE FROM positive_records WHERE student_id NOT IN (SELECT id FROM students);");
    db.run("DELETE FROM student_halaqah_history WHERE student_id NOT IN (SELECT id FROM students);");
  } catch (e) {}

  db.run('PRAGMA foreign_keys = ON;');
  persistDb(false);
}

export async function persistDb(syncToCloud = true): Promise<void> {
  if (!db) return;
  try {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_FILE, buffer);
  } catch (err) {
    console.error('Error saat menyimpan database ke disk:', err);
  }

  if (!syncToCloud) return;

  try {
    const state = exportDatabaseState();
    await saveCloudSnapshot(state);
  } catch (err) {
    console.warn('[CloudStorage] Save warning:', err);
  }
}

export function query<T = any>(sql: string, params: any[] = []): T[] {
  if (!db) throw new Error('Database belum diinisialisasi');
  const stmt = db.prepare(sql);
  if (params && params.length > 0) {
    stmt.bind(params);
  }
  const results: T[] = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject() as T);
  }
  stmt.free();
  return results;
}

export function get<T = any>(sql: string, params: any[] = []): T | null {
  const rows = query<T>(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export function run(sql: string, params: any[] = []): void {
  if (!db) throw new Error('Database belum diinisialisasi');
  if (params && params.length > 0) {
    db.run(sql, params);
  } else {
    db.run(sql);
  }
  persistDb(false);
}

export function logAudit(options: {
  userId?: string;
  userName: string;
  action: string;
  tableName: string;
  recordId?: string;
  oldData?: any;
  newData?: any;
}) {
  const id = 'aud_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
  run(
    `INSERT INTO audit_logs (id, user_id, user_name, action, table_name, record_id, old_data, new_data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))`,
    [
      id,
      options.userId || null,
      options.userName,
      options.action,
      options.tableName,
      options.recordId || null,
      options.oldData ? JSON.stringify(options.oldData) : null,
      options.newData ? JSON.stringify(options.newData) : null,
    ]
  );
}
