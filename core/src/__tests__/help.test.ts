import { describe, expect, it } from 'vitest';
import { HELP_TOPICS, HELP_VALUES, helpNames, helpText, helpTopic } from '../help.js';
import { PLANS, TRIAL_MONTHS } from '../billing/plans.js';
import { buildAgentSystemPrompt } from '../llm/prompts.js';

/**
 * Stage 9b: asked on a page the help texts did not cover, the assistant said Spine has no reminders, to tag a wife's tests, that nothing is paid
 * and that nobody can reset a password. Every page a person asks about has a text now, and the assistant may not say Spine lacks something.
 */
describe('the help texts', () => {
  it('cover People, the emergency card, reminders, paying, a forgotten password and whom to talk to', () => {
    for (const id of ['people', 'card', 'reminders', 'plans', 'forgot', 'contact']) expect(helpTopic(id), id).toBeDefined();
    expect(helpTopic('reminders')!.paragraphs.join(' ')).toContain('Reminders page');
    expect(helpTopic('forgot')!.paragraphs.join(' ')).toContain('Forgot your password?');
    expect(helpTopic('people')!.paragraphs.join(' ')).toContain('People page');
    expect(new Set(HELP_TOPICS.map(t => t.id)).size).toBe(HELP_TOPICS.length);
  });

  it('take their numbers from the plans, and say in words only what a test holds to the plans', () => {
    const people = helpText(helpTopic('people')!);
    expect(people).toContain(`up to ${PLANS.family.profiles}.`);
    expect(helpText(helpTopic('plans')!)).toContain(`for ${TRIAL_MONTHS} months`);
    expect(HELP_VALUES).toEqual({ trialMonths: TRIAL_MONTHS, familyPeople: PLANS.family.profiles });
    // "one person" is written in words: if a plan keeps more, this fails and the text is to change with it.
    for (const plan of ['free', 'essential', 'premium'] as const) expect(PLANS[plan].profiles, plan).toBe(1);
    // No number is left to fill where a text is shown to the assistant.
    for (const topic of HELP_TOPICS) for (const plans of [true, false]) expect(helpText(topic, plans), topic.id).not.toMatch(/\{\w+\}/);
  });

  it('name the buttons and pages they mention, so the app can send each in the reader\'s words', () => {
    expect(helpNames()).toEqual(expect.arrayContaining(['Forgot your password?', 'Let someone in', 'People', 'Reminders', 'Plans', 'Emergency card']));
  });

  it('speak of no plan or price on a Spine that sells none', () => {
    const without = HELP_TOPICS.map(t => helpText(t, false)).join('\n');
    expect(helpText(helpTopic('plans')!, false)).toContain('This Spine sells no plans');
    expect(helpText(helpTopic('people')!, false)).not.toMatch(/Family|Premium|Essential|free plan|trial/);
    expect(helpText(helpTopic('plans')!, false)).not.toMatch(/Plans page|trial|Premium/);
    expect(without).toContain('Let someone in');
  });

  it('tell the assistant not to say Spine cannot do something no text says it cannot', () => {
    const prompt = buildAgentSystemPrompt(4, '2026-11-29');
    expect(prompt).toContain('never say that Spine cannot do something unless a topic says so');
    expect(prompt).not.toContain('do not describe features it does not mention');
    // A question about using Spine is a step, not an essay (stage 9b: a median of 190 words for someone who reads the first line).
    expect(prompt).toContain('gets one or two short sentences: the one next step');
    expect(prompt).toContain('Name only controls that list has');
    // A step that can lose something carries its warning in the same answer (the real model left out the kit when told only to be brief).
    expect(prompt).toContain('Where that step can lose something');
  });
});
