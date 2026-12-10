// SPDX-License-Identifier: Apache-2.0
// Five yes-or-no questions that set how much could go wrong with a use case. Each answer moves the level on the
// form to the one the answers so far point to; the person can still pick a different level, and theirs stands
// until they change an answer. Only the level is kept. The answers are not stored: they would be a second record of risk that could disagree with the first.
import { RISK_LEVELS, SENSITIVE_DATA_CATEGORIES, type DataCategory, type RiskLevel } from '@acp/contracts';

export const TRIAGE_QUESTIONS = [
  { id: 'decisions', text: 'Does it help decide something about a person, such as their care, education, job or money?', because: 'it helps decide things about people' },
  { id: 'harm', text: 'If it got something wrong and nobody noticed, could a person be harmed or a law be broken?', because: 'a mistake nobody noticed could harm a person or break a law' },
  { id: 'unchecked', text: 'Does it act or send anything by itself, before a person has checked it?', because: 'it acts before a person has checked' },
  { id: 'people', text: 'Does it handle information about people, such as customers, clients, staff or members of the public?', because: 'it handles information about people' },
  { id: 'outside', text: 'Do people outside the organisation see or rely on what it produces?', because: 'people outside the organisation rely on it' },
] as const;

export type TriageQuestionId = (typeof TRIAGE_QUESTIONS)[number]['id'];
export type TriageAnswers = Partial<Record<TriageQuestionId, boolean>>;

export interface TriageSuggestion {
  level: RiskLevel;
  /** Why, as the end of the sentence "High is selected below, because …". */
  because: string;
}

/**
 * The answers as they stand once the form's ticked kinds of information are taken into account: ticking personal,
 * health or children's information answers the fourth question "yes" until the person answers it themselves.
 */
export function withInformation(answers: TriageAnswers, dataCategories: readonly DataCategory[]): TriageAnswers {
  if (answers.people !== undefined || !dataCategories.some((c) => SENSITIVE_DATA_CATEGORIES.includes(c))) return answers;
  return { ...answers, people: true };
}

/** How many of the five questions have an answer. */
export const answered = (answers: TriageAnswers): number => TRIAGE_QUESTIONS.filter((q) => answers[q.id] !== undefined).length;

const list = (parts: string[]): string => (parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/**
 * The level the answers so far point to, or nothing before the first answer. A question not answered yet counts as
 * "no" until it is, so the level can only stay or rise as more are answered "yes". It follows what each level means:
 *  - Critical: a mistake could harm someone and nothing is checked first, so the harm could be serious.
 *  - High: a mistake nobody noticed could harm a person or break a law; or it helps decide things about people
 *    and acts before a person has checked.
 *  - Medium: any other "yes": a mistake could waste time or money, or embarrass the organisation.
 *  - Low: no "yes" at all: a mistake would be a nuisance, easily noticed and fixed.
 */
export function suggestRisk(answers: TriageAnswers): TriageSuggestion | undefined {
  const count = answered(answers);
  if (count === 0) return undefined;
  const a = Object.fromEntries(TRIAGE_QUESTIONS.map((q) => [q.id, answers[q.id] === true])) as Record<TriageQuestionId, boolean>;
  if (a.harm && a.unchecked) return { level: 'critical', because: 'a mistake could harm a person or break a law, and it acts before a person has checked' };
  if (a.harm) return { level: 'high', because: 'a mistake nobody noticed could harm a person or break a law' };
  if (a.decisions && a.unchecked) return { level: 'high', because: 'it helps decide things about people and acts before a person has checked' };
  const yes = TRIAGE_QUESTIONS.filter((q) => a[q.id]).map((q) => q.because);
  if (yes.length) return { level: 'medium', because: list(yes) };
  return { level: 'low', because: count === TRIAGE_QUESTIONS.length ? 'you answered no to all five questions' : 'you have answered no so far' };
}

/** Whether `chosen` is a lower level than the one the answers point to. */
export const lowerThan = (chosen: RiskLevel, suggested: RiskLevel): boolean => RISK_LEVELS.indexOf(chosen) < RISK_LEVELS.indexOf(suggested);
