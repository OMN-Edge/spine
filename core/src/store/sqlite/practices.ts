import type { Database, Statement } from './driver.js';
import type { Query } from '../postgres/query.js';
import type { AppRepository, BackboneRepository, ClinicBillingRepository, ClinicPatientsRepository, ClinicPeopleRepository, InboxRepository, PracticeRepository } from '../types.js';
import { clinicBillingRepository as clinicBillingOver } from '../clinic-billing.js';
import { clinicPatientsRepository as clinicPatientsOver } from '../clinic-patients.js';
import { clinicPeopleRepository as clinicPeopleOver } from '../clinic-people.js';
import { backboneRepository as backboneOver } from '../backbone.js';
import { appRepository as appsOver, inboxRepository as inboxesOver, practiceRepository as over } from '../practices.js';

/**
 * Doctors on Spine over SQLite: the repository written once in `../practices.ts`, handed a `Query` that runs its `$1`-style statements here.
 * Each `$n` becomes a `?` and its value is repeated where the statement repeats it; a statement that selects or returns rows is read, the
 * rest are run and answer the rows they changed.
 */
export function asQuery(db: Database): Query {
  const prepared = new Map<string, { statement: Statement; order: number[]; reads: boolean }>();
  return async (text, params = []) => {
    let entry = prepared.get(text);
    if (!entry) {
      const order: number[] = [];
      const sql = text.replace(/\$(\d+)/g, (_, n: string) => { order.push(Number(n) - 1); return '?'; });
      entry = { statement: db.prepare(sql), order, reads: /^\s*SELECT\b/i.test(text) || /\bRETURNING\b/i.test(text) };
      prepared.set(text, entry);
    }
    const values = entry.order.map(i => params[i]);
    if (entry.reads) return { rows: entry.statement.all(...values) as Array<Record<string, unknown>>, rowCount: null };
    return { rows: [], rowCount: entry.statement.run(...values).changes };
  };
}

export function practiceRepository(db: Database): PracticeRepository {
  return over(asQuery(db));
}

export function inboxRepository(db: Database): InboxRepository {
  return inboxesOver(asQuery(db));
}

export function appRepository(db: Database): AppRepository {
  return appsOver(asQuery(db));
}

export function backboneRepository(db: Database): BackboneRepository {
  return backboneOver(asQuery(db));
}

export function clinicBillingRepository(db: Database): ClinicBillingRepository {
  return clinicBillingOver(asQuery(db));
}

export function clinicPatientsRepository(db: Database): ClinicPatientsRepository {
  return clinicPatientsOver(asQuery(db));
}
export function clinicPeopleRepository(db: Database): ClinicPeopleRepository {
  return clinicPeopleOver(asQuery(db));
}
