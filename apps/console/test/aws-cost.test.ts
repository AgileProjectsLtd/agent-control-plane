// SPDX-License-Identifier: Apache-2.0
// How the estimate of an agent's cost at AWS is worded: always US dollars, always an estimate, never zero for
// something that is not known or has no price, and never part of the cost recorded in the list.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { AwsAgentCost, AwsCostEstimate, UseCaseSummary } from '@acp/contracts';
import { AWS_ESTIMATE_MEANS, AwsCostDetail, AwsCostSummary, estimateText, lineText, monthsOf, usd } from '../src/components/AwsCost';
import { UseCaseCard } from '../src/components/UseCaseCard';
import { connectionSummary } from '../src/pages/AwsAgents';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const november: AwsCostEstimate = {
  month: '2026-11',
  known: true,
  lines: [
    { unit: 'input-tokens', model: 'amazon.nova-micro-v1:0', quantity: 1_200_000, usdMicros: 42_000, pricedAs: 'Nova Micro' },
    { unit: 'output-tokens', model: 'amazon.nova-micro-v1:0', quantity: 300_000, usdMicros: 42_000, pricedAs: 'Nova Micro' },
    { unit: 'input-tokens', model: 'meta.llama3-3-70b-instruct-v1:0', quantity: 5_000, unpriced: 'price not found: AWS’s price list has no standard on-demand price under this model’s name' },
  ],
  usdMicros: 84_000,
  incomplete: true,
  readAt: '2026-12-05T03:00:00.000Z',
};
const december: AwsCostEstimate = { month: '2026-12', known: true, lines: [{ unit: 'vcpu-hours', quantity: 10.5, usdMicros: 1_339_800, pricedAs: 'Runtime:Consumption-based:vCPU-v2' }, { unit: 'gb-hours', quantity: 20.25, usdMicros: 342_225, pricedAs: 'Runtime:Consumption-based:Memory-v2' }], usdMicros: 1_682_025, incomplete: false };
const cost = (over: Partial<AwsAgentCost> = {}): AwsAgentCost => ({ simulated: false, months: [november, december], ...over });

describe('wording an estimate of cost at AWS', () => {
  it('writes US dollars, and never shows a small amount as nothing', () => {
    expect(usd(1_682_025)).toBe('US$1.68');
    expect(usd(37_250_000)).toBe('US$37.25');
    expect(usd(1_234_567_890_000)).toBe('US$1,234,567.89');
    expect(usd(0)).toBe('US$0.00');
    expect(usd(3_150)).toBe('under US$0.01');
  });

  it('tells apart nothing known, nothing priced, part priced and all priced', () => {
    expect(estimateText(undefined)).toBe('AWS reports no usage figures');
    expect(estimateText({ known: false, incomplete: false })).toBe('AWS reports no usage figures');
    expect(estimateText({ known: true, incomplete: true })).toBe('usage found, price not found');
    expect(estimateText(november)).toBe('US$0.08, plus usage with no price found');
    expect(estimateText(december)).toBe('US$1.68');
    expect(estimateText({ known: true, usdMicros: 0, incomplete: false })).toBe('US$0.00');
  });

  it('says what was used on each line, and what it was priced as or why it has no figure', () => {
    expect(november.lines.map(lineText)).toEqual([
      '1,200,000 tokens in, model amazon.nova-micro-v1:0: US$0.04 (priced as “Nova Micro”)',
      '300,000 tokens out, model amazon.nova-micro-v1:0: US$0.04 (priced as “Nova Micro”)',
      '5,000 tokens in, model meta.llama3-3-70b-instruct-v1:0: price not found: AWS’s price list has no standard on-demand price under this model’s name',
    ]);
    expect(december.lines.map(lineText)).toEqual(['10.5 vCPU-hours of processing: US$1.34 (priced as “Runtime:Consumption-based:vCPU-v2”)', '20.25 GB-hours of memory: US$0.34 (priced as “Runtime:Consumption-based:Memory-v2”)']);
    expect(lineText({ unit: 'gb-hours', quantity: 2 })).toBe('2 GB-hours of memory: price not found');
  });

  it('the table cell gives each month in a few words, newest first, and says when nothing was read', () => {
    expect(monthsOf(cost()).map((m) => m.month)).toEqual(['2026-12', '2026-11']);
    expect(text(renderToStaticMarkup(createElement(AwsCostSummary, { cost: cost() })))).toBe('December 2026: US$1.68 November 2026: US$0.08, plus usage with no price found');
    expect(text(renderToStaticMarkup(createElement(AwsCostSummary, { cost: undefined })))).toBe('Not read yet');
    expect(text(renderToStaticMarkup(createElement(AwsCostSummary, { cost: cost({ simulated: true }) })))).toMatch(/Made up \(simulated\)$/);
  });

  it('the full view always carries what the figure is not, and labels made-up figures as made up', () => {
    const real = text(renderToStaticMarkup(createElement(AwsCostDetail, { cost: cost() })));
    for (const part of ['An estimate, not your AWS bill', 'public list prices, in US dollars', 'No discount, credit, free tier or tax', 'model tokens only', 'compute only', 'can run an hour or more behind', 'never added to it or to a budget', 'December 2026: US$1.68', '5,000 tokens in, model meta.llama3-3-70b-instruct-v1:0: price not found'])
      expect(real, part).toContain(part);
    expect(real).not.toContain('Simulated');
    const made = text(renderToStaticMarkup(createElement(AwsCostDetail, { cost: cost({ simulated: true }) })));
    expect(made).toContain('Simulated');
    expect(text(renderToStaticMarkup(createElement(AwsCostDetail, { cost: undefined })))).toBe('Not read yet. It is read with the next look at AWS.');
    expect(AWS_ESTIMATE_MEANS).toMatch(/^An estimate, not your AWS bill/);
  });

  it('the connection says it estimates cost at list prices, in both modes', () => {
    expect(connectionSummary({ mode: 'read-only', regions: ['eu-west-1'] })).toBe('Looks in eu-west-1. It reads which agents exist and how often they are used, and estimates what that use costs at AWS’s list prices. It has no permission to switch one off.');
    expect(connectionSummary({ mode: 'full', regions: ['eu-west-1'] })).toMatch(/how often they are used, estimates what that use costs at AWS’s list prices, and switches them off and on/);
    expect(connectionSummary({ mode: 'off', regions: [] })).not.toMatch(/cost/);
  });
});

describe('the estimate on a use-case card', () => {
  const base = {
    useCaseId: 'client-enquiry-assistant',
    name: 'Client enquiry assistant',
    type: 'agent',
    provider: 'In-house',
    businessUnitId: 'operations',
    risk: 'medium',
    dataCategories: [],
    state: 'live',
    approval: 'approved',
    coverage: 'connected',
    reviewDue: false,
    flags: [],
  } as unknown as UseCaseSummary;
  const record = { uses: 420, activeUsers: null, costMicros: 12_000_000, source: 'aws' as const };
  const draw = (u: UseCaseSummary, month: string) => text(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(UseCaseCard, { useCase: u, unitName: 'Operations', currency: 'AUD', figures: { month, record, limitMicros: 0 } }))));

  it('shows the estimate for the month on the card as its own figure in US dollars, apart from the recorded cost', () => {
    const t = draw({ ...base, awsAgent: { simulated: false, cost: cost() } as never }, '2026-11');
    expect(t).toContain('Estimated cost at AWS, list prices: US$0.08, plus usage with no price found');
    // The recorded cost keeps the workspace's own currency and is not changed by the estimate.
    expect(t).toContain('A$12.00');
  });
  it('labels a simulated estimate, and shows none where no estimate was read for that month or there is no link', () => {
    expect(draw({ ...base, awsAgent: { simulated: true, cost: cost({ simulated: true }) } as never }, '2026-12')).toContain('Estimated cost at AWS (simulated), list prices: US$1.68');
    expect(draw({ ...base, awsAgent: { simulated: false, cost: cost() } as never }, '2026-10')).not.toContain('Estimated cost at AWS');
    expect(draw({ ...base, awsAgent: { simulated: false } as never }, '2026-11')).not.toContain('Estimated cost at AWS');
    expect(draw(base, '2026-11')).not.toContain('Estimated cost at AWS');
  });
});
