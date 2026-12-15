import fs from 'node:fs/promises';
import path from 'node:path';
import { Parser } from 'links-notation';
import { quoteLino } from './cv.mjs';
import { withFileLock } from './helpers/mutex.mjs';

const clean = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();
const key = (value) => clean(value).normalize('NFC').toLowerCase();
const groups = (text) => new Parser().parseGroups(text);

function fields(group, count) {
  const values = group.element.values.map(({ id }) => clean(id));
  if (values.length !== count || values.some((value) => !value)) {
    throw new Error('Invalid position entry. Quote multi-word titles in Links Notation.');
  }
  return values;
}

export function parsePositions(text) {
  return groups(text).map((group) => {
    const [tag, position] = fields(group, 2);
    const rule = { position };
    for (const child of group.children) {
      const name = child.element.values[0]?.id;
      if (Object.hasOwn(rule, name)) throw new Error(`Duplicate position field: ${name}`);
      if (name === 'synonyms') {
        fields(child, 1);
        rule.synonyms = child.children.map((item) => {
          if (item.children.length) throw new Error('Expected one synonym per line');
          return fields(item, 1)[0];
        });
      } else {
        if (!['language', 'title', 'resume', 'include_in_about'].includes(name) || child.children.length) {
          throw new Error(`Unexpected position field: ${name}`);
        }
        rule[name] = fields(child, 2)[1];
      }
    }
    if (tag !== 'position' || !['ru', 'en'].includes(rule.language) ||
        !['true', 'false'].includes(rule.include_in_about) || !rule.synonyms?.length) {
      throw new Error(`Invalid position rule for ${position}`);
    }
    return rule;
  });
}

export async function loadPositions(file = new URL('../data/position-synonyms.lino', import.meta.url)) {
  return parsePositions(await fs.readFile(file, 'utf8'));
}

const disclosures = {
  ru: ['Для поиска намеренно перечисляю разные названия одной и той же должности', 'Это не перечень дополнительных мест работы или должностей.'],
  en: ['For search purposes I deliberately list alternative names for the same position', 'These are not additional roles I held.'],
};

function unique(titles) {
  const seen = new Map();
  for (const title of titles) {
    if (clean(title) && !seen.has(key(title))) seen.set(key(title), clean(title));
  }
  return seen;
}

export function positionAbout({ cv, hash }, rules, about = cv.about) {
  const matches = rules.filter((rule) => rule.language === cv.language &&
    (!rule.resume || rule.resume === hash) && key(rule.title ?? rule.position) === key(cv.title));
  if (matches.length > 1) throw new Error(`Ambiguous position rules for ${cv.title}`);
  const [rule] = matches;
  if (!rule) return about;
  const [intro, end] = disclosures[cv.language];
  const first = about.split('\n', 1)[0];
  const managed = first.startsWith(intro + ': ') && first.endsWith('. ' + end);
  const body = managed ? about.slice(first.length).replace(/^\n{1,2}/, '') : about;
  if (rule.include_in_about === 'false') return body;
  const names = unique([rule.position, ...rule.synonyms]);
  return [`${intro}: ${[...names.values()].join(' / ')}. ${end}`, body].filter(Boolean).join('\n\n');
}

export function positionChanges(resumes, rules) {
  return resumes.flatMap((resume) => {
    const about = positionAbout(resume, rules);
    return about === resume.cv.about ? [] : [{ kind: 'about', resumeHash: resume.hash,
      target: { about: resume.cv.about }, fields: { about } }];
  });
}

export function parseTitles(text) {
  return groups(text).map((group) => {
    const [tag, title] = fields(group, 2);
    if (tag !== 'title' || group.children.length) throw new Error('Expected one title per entry');
    return title;
  });
}

export function unseenTitles(titles, rules) {
  const known = unique(rules.flatMap((rule) => [rule.position, rule.title, ...rule.synonyms]));
  return [...unique(titles)].filter(([id]) => !known.has(id)).map(([, title]) => title);
}

export const formatTitles = (titles) => titles.map((title) => `title ${quoteLino(title)}\n`).join('');

// Keep first-seen spelling even when a vacancy is renamed or expires.
export async function collectTitles(directory, titles) {
  const file = path.join(directory, 'position-titles.lino');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  return withFileLock(file, async () => {
    const text = await fs.readFile(file, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const seen = unique(parseTitles(text));
    const added = [...unique(titles)].filter(([id]) => !seen.has(id)).map(([, title]) => title);
    if (added.length) await fs.appendFile(file, formatTitles(added), { mode: 0o600 });
    return { added, titles: [...seen.values(), ...added] };
  });
}
