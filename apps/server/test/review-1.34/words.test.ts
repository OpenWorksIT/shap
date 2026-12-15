/**
 * From 1.34's review of the words on screen and liability: what Shap says before it brings in
 * Sorted's figures, at setup for an employer, about leave, and in the numbers it shows. Shared
 * words only; the screens' own are checked where they're made.
 */
import { FEATURES, formatDaysExact, PARENT_NOTE, setupCautions, SORTED_WHAT_HAPPENS, sortedFeesName } from '@shap/shared';
import { describe, expect, it } from 'vitest';

describe('the words, after 1.34’s reviews', () => {
  it('says Sorted’s figures are the practice’s to check, and that none of it is advice', () => {
    const said = SORTED_WHAT_HAPPENS.join(' ');
    expect(said).toMatch(/checks only that each day comes to Sorted’s own totals/);
    expect(said).toMatch(/check them, and the VAT201 they go into, with your accountant before you rely on them or file anything/);
    expect(said).toMatch(/aren’t accountants, tax practitioners or auditors, and none of this is advice/);
  });

  it('tells an employer at setup that what they owe their people under labour law is theirs to follow', () => {
    const cautions = setupCautions({ vatRegistered: true, employees: true, payeRegistered: 'yes', uifRegistered: 'yes', sdl: 'yes' });
    expect(cautions).toContainEqual(expect.stringMatching(/^Leave: Shap keeps leave balances .* check it with your accountant or a labour practitioner\.$/));
  });

  it('says a birth mother may not work for six weeks unless she’s certified fit, and a labour practitioner, not an adviser', () => {
    expect(PARENT_NOTE).toMatch(/may not work for six weeks after it, unless a doctor or midwife certifies she’s fit to \(s25\(3\)\)/);
    expect(PARENT_NOTE).toMatch(/labour practitioner/);
    expect(PARENT_NOTE).not.toMatch(/labour adviser/);
  });

  it('shows days to the hundredth beside the money worked from them', () => {
    expect(formatDaysExact(20.79)).toBe('20.79 days');
    expect(formatDaysExact(21)).toBe('21 days');
    expect(formatDaysExact(10.5)).toBe('10.5 days');
  });

  it('names fees as a person would, without a dash, and usage billing for what it does', () => {
    expect(sortedFeesName('psychology')).toBe('Psychology fees (Sorted)');
    expect(sortedFeesName('gp')).toBe('GP fees (Sorted)');
    expect(FEATURES.usageBilling.hint).toMatch(/lines your supplier’s invoice up with it/);
  });
});
