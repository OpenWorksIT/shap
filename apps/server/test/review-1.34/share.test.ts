/**
 * From 1.34's security review: a Shap Pocket share leaves out what SHARE_WHAT_GOES says stays on
 * the phone, the details SARS's certificates ask of employees and the business's contact for SARS
 * included; and every column of a shared table has been decided about. All made up.
 */
import { readFileSync } from 'node:fs';
import { SHARE_TABLES } from '@shap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeShare, practiceAndPhone } from '../accountant/phone.js';
import { setup, type TestEnv } from '../helpers.js';

const decided = JSON.parse(readFileSync(new URL('../fixtures/pocket-share-columns.json', import.meta.url), 'utf8')).tables as Record<string, { goes: string[]; leftOut: string[] }>;

describe('every column of a table a share carries', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await setup();
  });
  afterAll(() => env.close());

  it('has been decided about: it goes with a share, or it’s left out', async () => {
    const undecided: string[] = [];
    for (const t of SHARE_TABLES) {
      const cols = await env.sql<{ c: string }[]>`
        select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ${t.table} order by ordinal_position`;
      const d = decided[t.table] ?? { goes: [], leftOut: [] };
      for (const { c } of cols) if (![...d.goes, ...d.leftOut].includes(c)) undecided.push(`${t.table}.${c}`);
    }
    // Decide whether it goes with a share (SHARE_TABLES' leaveOut, and SHARE_WHAT_GOES), then add it
    // to test/fixtures/pocket-share-columns.json, under goes or leftOut.
    expect(undecided).toEqual([]);
  });

  it('is left out as it was decided: the fixture’s left-out columns are SHARE_TABLES’ leaveOut, and none of them goes', () => {
    // (1.34's second security review: a column only listed counted as decided either way.)
    for (const t of SHARE_TABLES) {
      const d = decided[t.table] ?? { goes: [], leftOut: [] };
      expect([...(t.leaveOut ?? [])].sort(), t.table).toEqual([...d.leftOut].sort());
      expect(d.goes.filter((c) => d.leftOut.includes(c)), t.table).toEqual([]);
    }
    expect(Object.keys(decided).sort()).toEqual(SHARE_TABLES.map((t) => t.table).sort());
  });

  it('leaves out employees’ details for SARS and the business’s contact for SARS', () => {
    const left = (t: string) => SHARE_TABLES.find((x) => x.table === t)?.leaveOut ?? [];
    expect(left('employees')).toEqual(expect.arrayContaining(['id_number', 'tax_number', 'bank_details', 'tax_details']));
    expect(left('settings')).toContain('sars_employer');
  });
});

describe('a share brought into a practice', () => {
  let p: Awaited<ReturnType<typeof practiceAndPhone>>;
  beforeAll(async () => {
    p = await practiceAndPhone(`${new URL(process.env.DATABASE_URL!).pathname.slice(1)}_sars_phone`);
  }, 120_000);
  afterAll(async () => {
    await p.close();
  });

  it('leaves an employee’s bank account and home address, and the contact for SARS, on the phone', async () => {
    const s = (await p.me.get('/api/reference')).settings;
    await p.me.post('/api/settings', { ...s, features: { ...s.features, payroll: true } }, 'PUT');
    await p.me.post('/api/employees', {
      name: 'Made-up Employee',
      salaryCents: 1_000_000,
      startDate: '2026-03-01',
      idNumber: '8001015009087',
      taxDetails: { surname: 'Employee', firstNames: 'Made-up', cell: '082 555 0199', residential: { street: 'Made-up Lane', suburb: 'Nowhere', postalCode: '7925' }, bankType: 1, bankNumber: '9876543210', bankBranch: '250655', bankHolder: 'M Employee', bankRelationship: 1 },
    });
    await p.me.post('/api/payroll/sars-employer', { contactFirstName: 'Made-up', contactSurname: 'Contact', cell: '082 555 0198', email: 'contact@made-up.example', address: { street: 'Made-up Street', postalCode: '8001' } }, 'PUT');
    const id = await p.client('Made-up Phone Business');
    const share = await makeShare(p.phone.sql, { number: 1, madeAt: '2026-11-10T08:00:00.000Z', through: '2026-11-10', books: '00000000-0000-4000-8000-0000000000a1' });
    expect(JSON.stringify(share)).not.toContain('9876543210');
    const res = await p.bringIn(id, share);
    expect(res.statusCode, res.body).toBe(200);
    const copy = await p.copyOf(id);
    const [e] = await copy<{ taxDetails: string; name: string }[]>`select tax_details::text as tax_details, name from employees`;
    const [st] = await copy<{ sarsEmployer: string }[]>`select sars_employer::text as sars_employer from settings where id`;
    expect(e!.name).toBe('Made-up Employee');
    expect(e!.taxDetails).not.toContain('9876543210');
    expect(e!.taxDetails).not.toContain('Made-up Lane');
    expect(st!.sarsEmployer).not.toContain('082 555 0198');
  }, 120_000);
});
