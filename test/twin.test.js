import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { readFileSync } from 'node:fs';
import { findTwin, titleRatio, XWIN, XJAC, XJAC_TITLE, XTITLE } from '../src/vacancy/twin.js';

const JD = `We are looking for a Senior Fullstack Node.js developer to join our product team. You will build services with TypeScript,
PostgreSQL and React, design APIs, review code and mentor colleagues. Requirements: 5 years of commercial experience, AWS, Docker, CI/CD,
English upper-intermediate. We offer remote work, paid vacation, medical insurance and a learning budget.`;
const djinni = { source: 'djinni', id: 1, title: 'Senior Fullstack Node.js Developer', description: JD, date: '2026-10-01' };

test('thresholds match analyze.py', () => {
  const py = readFileSync(new URL('../history/analyze.py', import.meta.url), 'utf8');
  const m = py.match(/^XWIN, XJAC, XJAC_TITLE, XTITLE = (.+)$/m);
  A.deepEqual(m[1].split(',').map(Number), [XWIN, XJAC, XJAC_TITLE, XTITLE]);
});

test('same text on another Source under another company name is a Twin', () => {
  const dou = { source: 'dou', id: 7, title: 'Fullstack Developer (Node.js/React)', company: 'Other Name', description: `${JD} Apply today!`, date: '2026-10-03' };
  A.equal(findTwin(dou, [djinni]), djinni);
});

test('same title with partly shared text is a Twin through the title rule', () => {
  const dou = { source: 'dou', id: 7, title: 'Senior Fullstack Node.js Developer', description: `${JD.slice(0, 330)} Plus gaming, Unity, C++ and shaders.`, date: '2026-10-03' };
  const s = titleRatio(dou.title.toLowerCase(), djinni.title.toLowerCase());
  A.ok(s >= XTITLE);
  A.equal(findTwin(dou, [djinni]), djinni);
});

test('same Publisher, different Role is not a Twin', () => {
  const other = { source: 'dou', id: 8, title: 'Senior Data Analyst', description: 'We need an analyst: SQL, Tableau, dashboards, stakeholders, A/B tests, Python and statistics. Hybrid in Kyiv.', date: '2026-10-02' };
  A.equal(findTwin({ ...other, company: djinni.company }, [djinni]), null);
});

test('same Source, or outside the date window, is not a Twin', () => {
  A.equal(findTwin({ ...djinni, id: 2 }, [djinni]), null);
  A.equal(findTwin({ ...djinni, source: 'dou', date: '2026-01-01' }, [djinni]), null);
});

test('best candidate wins', () => {
  const near = { ...djinni, id: 3, description: `${JD} Extra words here.` };
  A.equal(findTwin({ ...djinni, source: 'dou', id: 9 }, [near, djinni]), djinni);
});
