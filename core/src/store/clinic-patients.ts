import type { Query } from './postgres/query.js';
import { changed, many, one } from './postgres/query.js';
import type { ClinicPatient, ClinicPatientsRepository, ClinicPatientWay, NewClinicPatientWay } from './types.js';

/** Patients who read their copies with no Spine account (docs/clinic-backbone.md, step 10), written once for both engines as `clinic-people.ts` is: every statement is atomic on its own. */
const WAY = 'w.id, w.kind, w.wrapped, w.transports, w.auth_hash, w.kdf_salt, w.kdf_params, w.created_at, w.last_used_at';
/** A way opens something only while it seals the patient's present secret. */
const PRESENT = 'FROM clinic_patient_ways w JOIN clinic_patients p ON p.id = w.patient_id AND p.version = w.version';

export function clinicPatientsRepository(q: Query): ClinicPatientsRepository {
  /** Written only while the patient's secret is still of this version. */
  const insert = (id: string, version: number, w: NewClinicPatientWay, onConflict: string) => changed(q, `INSERT INTO clinic_patient_ways (patient_id, id, version, kind, wrapped, transports, auth_hash, kdf_salt, kdf_params, created_at)
    SELECT p.id, $2, p.version, $4, $5, $6, $7, $8, $9, $10 FROM clinic_patients p WHERE p.id = $1 AND p.version = $3 ${onConflict}`,
    [id, w.id, version, w.kind, w.wrapped, w.transports ? JSON.stringify(w.transports) : null, w.auth_hash, w.kdf_salt, w.kdf_params, w.created_at]);
  const count = async (id: string) => Number((await one<{ n: number | string }>(q, `SELECT COUNT(*) AS n ${PRESENT} WHERE p.id = $1`, [id]))?.n ?? 0);
  return {
    async byId(id) {
      const r = await one<ClinicPatient>(q, 'SELECT id, app_id, version, created_at FROM clinic_patients WHERE id = $1', [id]);
      return r ? { ...r, version: Number(r.version) } : null;
    },
    async ways(id) {
      return (await many(q, `SELECT ${WAY} ${PRESENT} WHERE p.id = $1 ORDER BY w.created_at, w.id`, [id])).map(r => ({ ...(r as unknown as ClinicPatientWay), transports: r.transports ? JSON.parse(String(r.transports)) as string[] : null }));
    },
    async begin(appId, id, from, way) {
      // One statement takes the next version: of two pages that begin at once, one has it, and the other is told. A stop before its way is kept leaves a patient with none, who begins again.
      const n = from === 0
        ? await changed(q, 'INSERT INTO clinic_patients (id, app_id, version, created_at) VALUES ($1, $2, 1, $3) ON CONFLICT (id) DO NOTHING', [id, appId, way.created_at])
        : await changed(q, 'UPDATE clinic_patients SET version = version + 1 WHERE id = $1 AND app_id = $2 AND version = $3', [id, appId, from]);
      if (n !== 1) return false;
      await q('DELETE FROM clinic_patient_ways WHERE patient_id = $1 AND version <= $2', [id, from]);
      return (await insert(id, from + 1, way, 'ON CONFLICT DO NOTHING')) === 1;
    },
    async addWay(id, version, way, most) {
      // A password in place of the one before adds none.
      if ((await count(id)) >= most && (way.kind === 'passkey' || !(await one(q, `SELECT 1 AS x ${PRESENT} WHERE p.id = $1 AND w.kind = 'password'`, [id])))) return false;
      return (await insert(id, version, way, way.kind === 'passkey' ? 'ON CONFLICT DO NOTHING'
        : `ON CONFLICT (patient_id, version) WHERE kind = 'password' DO UPDATE SET id = excluded.id, wrapped = excluded.wrapped, auth_hash = excluded.auth_hash, kdf_salt = excluded.kdf_salt, kdf_params = excluded.kdf_params, created_at = excluded.created_at, last_used_at = NULL`)) === 1;
    },
    async removeWay(id, wayId) {
      return (await changed(q, 'DELETE FROM clinic_patient_ways WHERE patient_id = $1 AND id = $2 AND (SELECT COUNT(*) FROM clinic_patient_ways x JOIN clinic_patients p ON p.id = x.patient_id AND p.version = x.version WHERE x.patient_id = $1) > 1', [id, wayId])) === 1;
    },
    async touchWay(id, wayId, at) {
      await q('UPDATE clinic_patient_ways SET last_used_at = $3 WHERE patient_id = $1 AND id = $2', [id, wayId, at]);
    },
    async erase(appId, id) {
      await q('DELETE FROM clinic_patient_ways WHERE patient_id IN (SELECT id FROM clinic_patients WHERE id = $1 AND app_id = $2)', [id, appId]);
      return (await changed(q, 'DELETE FROM clinic_patients WHERE id = $1 AND app_id = $2', [id, appId])) === 1;
    },
  };
}
