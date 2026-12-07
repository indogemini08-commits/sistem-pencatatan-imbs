import { query, get } from '../db/database';

export interface DivisionPointsSummary {
  total_points: number;
  tahfizh_points: number;
  kesantrian_points: number;
  akademik_points: number;
  gross_total_points: number;
  gross_tahfizh_points: number;
  gross_kesantrian_points: number;
  gross_akademik_points: number;
  tahfizh_deductions: number;
  kesantrian_deductions: number;
  akademik_deductions: number;
  total_deductions: number;
  tahfizh_positive_count: number;
  kesantrian_positive_count: number;
  akademik_positive_count: number;
  positive_count: number;
}

export function getThresholdStatusForPoints(points: number, thresholds: any[]) {
  for (const th of thresholds) {
    if (points >= th.minimum_points && points <= th.maximum_points) {
      return {
        statusName: th.status_name,
        badgeColor: th.badge_color,
        description: th.description,
      };
    }
  }
  if (thresholds.length > 0) {
    const highest = thresholds[thresholds.length - 1];
    if (points >= highest.minimum_points) {
      return {
        statusName: highest.status_name,
        badgeColor: highest.badge_color,
        description: highest.description,
      };
    }
  }
  return { statusName: 'AMAN', badgeColor: 'emerald', description: 'Kondisi baik' };
}

export function getPositiveDeductionsMap(studentId?: string): Map<string, any> {
  const whereClause = studentId ? "WHERE status = 'active' AND student_id = ?" : "WHERE status = 'active'";
  const rows = query<any>(
    `SELECT student_id,
            COALESCE(SUM(points_deducted), 0) as total_deducted,
            COALESCE(SUM(CASE WHEN division = 'tahfizh' THEN points_deducted ELSE 0 END), 0) as tahfizh_deducted,
            COALESCE(SUM(CASE WHEN division = 'kesantrian' THEN points_deducted ELSE 0 END), 0) as kesantrian_deducted,
            COALESCE(SUM(CASE WHEN division = 'akademik' THEN points_deducted ELSE 0 END), 0) as akademik_deducted,
            COALESCE(SUM(CASE WHEN division = 'tahfizh' THEN 1 ELSE 0 END), 0) as tahfizh_positive_count,
            COALESCE(SUM(CASE WHEN division = 'kesantrian' THEN 1 ELSE 0 END), 0) as kesantrian_positive_count,
            COALESCE(SUM(CASE WHEN division = 'akademik' THEN 1 ELSE 0 END), 0) as akademik_positive_count,
            COUNT(*) as positive_count
     FROM positive_records
     ${whereClause}
     GROUP BY student_id`,
    studentId ? [studentId] : []
  );

  const map = new Map<string, any>();
  for (const r of rows) {
    map.set(r.student_id, r);
  }
  return map;
}

export function computeNetPointsFromRow(raw: any, deductionInfo?: any): DivisionPointsSummary {
  const grossTahfizh = Number(raw?.gross_tahfizh_points || 0);
  const grossKesantrian = Number(raw?.gross_kesantrian_points || 0);
  const grossAkademik = Number(raw?.gross_akademik_points || 0);

  const d = deductionInfo || {};
  const deductedTahfizh = Number(d.tahfizh_deducted || 0);
  const deductedKesantrian = Number(d.kesantrian_deducted || 0);
  const deductedAkademik = Number(d.akademik_deducted || 0);

  const netTahfizh = Math.max(0, grossTahfizh - deductedTahfizh);
  const netKesantrian = Math.max(0, grossKesantrian - deductedKesantrian);
  const netAkademik = Math.max(0, grossAkademik - deductedAkademik);

  return {
    total_points: netTahfizh + netKesantrian + netAkademik,
    tahfizh_points: netTahfizh,
    kesantrian_points: netKesantrian,
    akademik_points: netAkademik,
    gross_total_points: grossTahfizh + grossKesantrian + grossAkademik,
    gross_tahfizh_points: grossTahfizh,
    gross_kesantrian_points: grossKesantrian,
    gross_akademik_points: grossAkademik,
    tahfizh_deductions: deductedTahfizh,
    kesantrian_deductions: deductedKesantrian,
    akademik_deductions: deductedAkademik,
    total_deductions: Number(d.total_deducted || deductedTahfizh + deductedKesantrian + deductedAkademik),
    tahfizh_positive_count: Number(d.tahfizh_positive_count || 0),
    kesantrian_positive_count: Number(d.kesantrian_positive_count || 0),
    akademik_positive_count: Number(d.akademik_positive_count || 0),
    positive_count: Number(d.positive_count || 0),
  };
}

export function getStudentPointsSummary(studentId: string): DivisionPointsSummary {
  const raw = get<any>(
    `SELECT COALESCE(SUM(CASE WHEN division = 'tahfizh' THEN points_snapshot ELSE 0 END), 0) as gross_tahfizh_points,
            COALESCE(SUM(CASE WHEN division = 'kesantrian' THEN points_snapshot ELSE 0 END), 0) as gross_kesantrian_points,
            COALESCE(SUM(CASE WHEN division = 'akademik' THEN points_snapshot ELSE 0 END), 0) as gross_akademik_points
     FROM violation_records
     WHERE student_id = ? AND status = 'active'`,
    [studentId]
  );
  const dMap = getPositiveDeductionsMap(studentId);
  return computeNetPointsFromRow(raw, dMap.get(studentId));
}
