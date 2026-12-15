/**
 * From the second round of 1.34's security review: the employer's contact person for SARS goes
 * only to whoever sees the payroll, not with the settings everyone who makes invoices gets.
 * Made-up people.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectCleanAudit, login, setup, type TestEnv } from '../helpers.js';

describe('the settings staff get', () => {
  let env: TestEnv;
  let owner: Awaited<ReturnType<typeof login>>;
  beforeAll(async () => {
    env = await setup();
    owner = await login(env.app, 'owner@example.co.za');
    const { settings: s } = await owner.get('/api/reference');
    await owner.post('/api/settings', { ...s, features: { ...s.features, payroll: true } }, 'PUT');
    await owner.post('/api/payroll/sars-employer', { contactFirstName: 'Made-up', contactSurname: 'Contact', cell: '082 555 0198', email: 'contact@made-up.example', address: { street: 'Made-up Street', postalCode: '8001' } }, 'PUT');
  });
  afterAll(async () => {
    await expectCleanAudit(env.sql);
    await env.close();
  });

  it('leave out the contact person for SARS for someone who makes invoices but doesn’t see the payroll', async () => {
    await owner.post('/api/users', { name: 'Invoices only (made up)', email: 'invoices@example.co.za', role: 'staff', profileId: null, access: ['documents.view', 'documents.edit'], password: 'test-password-1' });
    const staff = await login(env.app, 'invoices@example.co.za');
    const theirs = await staff.call({ method: 'GET', url: '/api/reference' });
    expect(theirs.statusCode).toBe(200);
    expect(theirs.body).not.toContain('082 555 0198');
    expect(theirs.body).not.toContain('contact@made-up.example');
    expect(theirs.json().settings).not.toHaveProperty('sarsEmployer');
    // Someone who sees the payroll still gets it.
    expect(JSON.stringify(await owner.get('/api/reference'))).toContain('contact@made-up.example');
  });
});
