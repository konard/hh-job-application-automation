import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectTitles, formatTitles, parsePositions, parseTitles, positionChanges, unseenTitles } from '../src/position-synonyms.mjs';
import { createVacancyInsights } from '../src/vacancy-insights.mjs';

const config = `position 'DevOps Engineer'
  title DevOps
  language en
  resume abc
  include_in_about true
  synonyms
    SRE
    sre
    'Инженер инфраструктуры'
    'DevOps Engineer'
`;
const rules = parsePositions(config);
const resume = { hash: 'abc', cv: { language: 'en', title: 'DevOps', about: 'Hello!\n\nTechnical skills:\nGo' } };

test('only the selected variant gets an honest, replaceable About paragraph', () => {
  const changes = positionChanges([resume, { ...resume, hash: 'def' },
    { ...resume, cv: { ...resume.cv, language: 'ru' } }, { ...resume, cv: { ...resume.cv, title: 'QA' } }], rules);
  expect(changes).toHaveLength(1);
  const [change] = changes;
  expect(change.target.about).toBe(resume.cv.about);
  expect(change.resumeHash).toBe('abc');
  expect(change.fields.about).toContain('same position: DevOps Engineer / SRE / Инженер инфраструктуры. These are not additional roles I held.');
  const saved = { ...resume, cv: { ...resume.cv, ...change.fields } };
  expect(positionChanges([saved], rules)).toEqual([]);
  expect(positionChanges([saved], parsePositions(config.replace('SRE', 'Ops').replace('sre', 'Ops')))[0].fields.about).not.toContain('SRE');
  expect(positionChanges([saved], parsePositions(config.replace('true', 'false')))[0].fields.about).toBe(resume.cv.about);
});

test('Russian disclosure and canonical title matching, malformed and ambiguous rules', () => {
  const ru = parsePositions(config.replace('language en', 'language ru').replace('  title DevOps\n', ''));
  const cv = { ...resume.cv, language: 'ru', title: 'devops  engineer' };
  const draft = positionChanges([{ ...resume, cv }], ru)[0].fields.about;
  expect(draft).toContain('одной и той же должности');
  expect(draft).toContain('не перечень дополнительных');
  expect(() => parsePositions(config.replace('true', 'yes'))).toThrow();
  expect(() => positionChanges([resume], [...rules, ...rules])).toThrow();
});

test('search and external feeds share private first-seen titles, independent of approval', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'titles-'));
  try {
    await createVacancyInsights({ directory, collect: false }).observeTitles(['Disabled']);
    const insights = createVacancyInsights({ directory });
    await insights.observeTitles([' SRE ', 'Platform   Engineer', '']);
    const feed = parseTitles(formatTitles(['platform engineer', 'Разработчик C++', 'DevOps']));
    const { added, titles } = await collectTitles(directory, feed);
    expect(added).toEqual(['Разработчик C++', 'DevOps']);
    expect(unseenTitles(titles, rules)).toEqual(['Platform Engineer', 'Разработчик C++']);
    expect((await collectTitles(directory, feed)).added).toEqual([]);
    expect(positionChanges([resume], rules)[0].fields.about).not.toContain('Platform Engineer');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
