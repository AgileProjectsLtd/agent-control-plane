// SPDX-License-Identifier: Apache-2.0
// The five questions: what level each set of answers points to, and that the suggestion agrees with what the
// console says each level means.
import { describe, expect, it } from 'vitest';
import { RISK_LEVELS } from '@acp/contracts';
import { TRIAGE_QUESTIONS, answered, lowerThan, suggestRisk, withInformation, type TriageAnswers, type TriageQuestionId } from '../src/triage';
import { RISK_HELP } from '../src/words';

const NO: Record<TriageQuestionId, boolean> = { decisions: false, harm: false, unchecked: false, people: false, outside: false };
const yes = (...ids: TriageQuestionId[]): TriageAnswers => ({ ...NO, ...Object.fromEntries(ids.map((id) => [id, true])) });

describe('the five risk questions', () => {
  it('are five, in plain words, each asking for a yes or a no', () => {
    expect(TRIAGE_QUESTIONS.map((q) => q.id)).toEqual(['decisions', 'harm', 'unchecked', 'people', 'outside']);
    for (const q of TRIAGE_QUESTIONS) {
      expect(q.text.endsWith('?')).toBe(true);
      expect(q.text).not.toMatch(/\b(PII|LLM|model|autonomous|stakeholder|data subject)\b/i);
    }
  });

  it('point to a level from the first answer, counting a question not answered yet as no', () => {
    expect(suggestRisk({})).toBeUndefined();
    expect(answered({ harm: false, people: true })).toBe(2);
    // Four answered yes and the first left alone: the level is already there (this was shown as "4 of 5 answered").
    expect(suggestRisk({ harm: true, unchecked: true, people: true, outside: true })?.level).toBe('critical');
    expect(suggestRisk({ people: true })).toEqual({ level: 'medium', because: 'it handles information about people' });
    expect(suggestRisk({ harm: true })?.level).toBe('high');
    // "No" so far is Low, and says that not everything has been answered.
    expect(suggestRisk({ decisions: false })).toEqual({ level: 'low', because: 'you have answered no so far' });
    expect(suggestRisk(NO)).toEqual({ level: 'low', because: 'you answered no to all five questions' });
    // Answering one more can only keep the level or raise it.
    const ids = TRIAGE_QUESTIONS.map((q) => q.id);
    const rank = (a: TriageAnswers) => RISK_LEVELS.indexOf(suggestRisk(a)!.level);
    for (const first of ids) for (const second of ids) for (const value of [true, false]) expect(rank({ [first]: true, [second]: value || first === second }), `${first} then ${second}`).toBeGreaterThanOrEqual(rank({ [first]: true }));
  });

  it('suggest Low only when every answer is no', () => {
    expect(suggestRisk(NO)).toEqual({ level: 'low', because: 'you answered no to all five questions' });
    for (const q of TRIAGE_QUESTIONS) expect(suggestRisk(yes(q.id))?.level).not.toBe('low');
  });

  it('suggest Medium for a yes that does not point to harm, and say which', () => {
    expect(suggestRisk(yes('people'))).toEqual({ level: 'medium', because: 'it handles information about people' });
    expect(suggestRisk(yes('outside'))).toEqual({ level: 'medium', because: 'people outside the organisation rely on it' });
    expect(suggestRisk(yes('decisions', 'people', 'outside'))).toEqual({ level: 'medium', because: 'it helps decide things about people, it handles information about people and people outside the organisation rely on it' });
    expect(suggestRisk(yes('unchecked', 'outside'))?.level).toBe('medium');
  });

  it('suggest High when a mistake could harm a person or break a law, or it decides about people unchecked', () => {
    expect(suggestRisk(yes('harm'))).toEqual({ level: 'high', because: 'a mistake nobody noticed could harm a person or break a law' });
    expect(suggestRisk(yes('harm', 'decisions', 'people', 'outside'))?.level).toBe('high');
    expect(suggestRisk(yes('decisions', 'unchecked'))).toEqual({ level: 'high', because: 'it helps decide things about people and acts before a person has checked' });
  });

  it('suggest Critical when a mistake could harm someone and nothing is checked first', () => {
    expect(suggestRisk(yes('harm', 'unchecked'))).toEqual({ level: 'critical', because: 'a mistake could harm a person or break a law, and it acts before a person has checked' });
    expect(suggestRisk(yes('harm', 'unchecked', 'decisions', 'people', 'outside'))?.level).toBe('critical');
  });

  it('never suggest a lower level when another answer becomes yes', () => {
    const ids = TRIAGE_QUESTIONS.map((q) => q.id);
    const rank = (a: TriageAnswers) => RISK_LEVELS.indexOf(suggestRisk(a)!.level);
    for (let mask = 0; mask < 32; mask++) {
      const base = yes(...ids.filter((_, i) => mask & (1 << i)));
      for (const id of ids) expect(rank({ ...base, [id]: true }), `${mask} + ${id}`).toBeGreaterThanOrEqual(rank(base));
    }
  });

  it('agree with what each level is said to mean', () => {
    // High and Critical are the levels whose meaning mentions harm to a person; only a "yes" to harm, or deciding
    // about people unchecked, reaches them.
    expect(RISK_HELP.high).toMatch(/harm a person/);
    expect(RISK_HELP.critical).toMatch(/serious harm/);
    expect(RISK_HELP.low).toMatch(/easily noticed/);
    const ids = TRIAGE_QUESTIONS.map((q) => q.id);
    for (let mask = 0; mask < 32; mask++) {
      const a = yes(...ids.filter((_, i) => mask & (1 << i))) as Record<TriageQuestionId, boolean>;
      const level = suggestRisk(a)!.level;
      if (level === 'high' || level === 'critical') expect(a.harm || (a.decisions && a.unchecked)).toBe(true);
      if (a.harm) expect(['high', 'critical']).toContain(level);
    }
  });

  it('answer the question about people from the kinds of information ticked, until the person answers it', () => {
    expect(withInformation({}, ['internal', 'financial'])).toEqual({});
    expect(withInformation({}, ['internal', 'health'])).toEqual({ people: true });
    expect(withInformation({ harm: false }, ['children'])).toEqual({ harm: false, people: true });
    // The person's own answer stands, whatever is ticked.
    expect(withInformation({ people: false }, ['personal'])).toEqual({ people: false });
    expect(withInformation({ people: true }, [])).toEqual({ people: true });
  });

  it('knows when the chosen level is lower than the one suggested', () => {
    expect(lowerThan('low', 'high')).toBe(true);
    expect(lowerThan('high', 'high')).toBe(false);
    expect(lowerThan('critical', 'medium')).toBe(false);
  });
});
