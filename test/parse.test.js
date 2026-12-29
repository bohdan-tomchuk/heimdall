import { test } from 'node:test';
import { strict as A } from 'node:assert';
import { parseSalary, uaDate, UA_DATE } from '../src/sources/parse-helpers.js';
import * as dou from '../src/sources/drivers/dou.js';
import { classify, inSegment } from '../src/vacancy/classifier.js';

test('lib parsers', () => {
  A.deepEqual(parseSalary('до $2000'), { min: null, max: 2000, cur: '$' });
  A.deepEqual(parseSalary('$1500-2000'), { min: 1500, max: 2000, cur: '$' });
  A.deepEqual(parseSalary('$1000–3000'), { min: 1000, max: 3000, cur: '$' });
  A.deepEqual(parseSalary('40 000–60 000 грн'), { min: 40000, max: 60000, cur: '₴' });
  A.equal(uaDate(['', '17', 'грудня', undefined], '2026-01-05T00:00:00Z'), '2025-12-17');
  A.equal(uaDate('Опубліковано 1 вересня 1001 перегляд'.match(UA_DATE), '2026-09-30T00:00:00Z'), '2026-09-01');
  A.equal(uaDate('Опубліковано 1 вересня 2025'.match(UA_DATE), '2026-09-30T00:00:00Z'), '2025-09-01');
});

test('dou requirements / experience', () => {
  const desc = ['About the project', 'We build things for the team.', 'Requirements:', '- 5+ years of experience', '- Node.js, React',
    'Core Technical Skills', '— TypeScript', 'Nice to have:', '- Python', 'What we offer', '- Money'].join('\n');
  A.deepEqual(dou.requirements(desc), ['5+ years of experience', 'Node.js, React', 'TypeScript']);
  A.equal(dou.requirements('Responsibilities\n- code'), null);
  A.deepEqual(dou.requirements('Що для нас важливо\n- 3+ роки з Node.js\nБуде плюсом\n- Vue'), ['3+ роки з Node.js']);
  A.equal(dou.experienceYears('5+ years in software, 2+ years with React').years, 5);
  A.equal(dou.experienceYears('від 2-3 років досвіду').years, 2);
});

test('classify', () => {
  const base = { category: 'Fullstack', category_parent: null, skills: [], description: '', experience_years: 3 };
  const c = (o) => classify({ ...base, ...o });
  A.equal(c({ title: 'Senior Full Stack Developer (Node.js, React)' }).stack_tier, 'high');
  A.equal(c({ title: 'Senior Full Stack Developer (Node.js, React)' }).grade, 'senior');
  A.equal(c({ title: 'Full Stack Developer (Laravel, React)', description: 'Node is a plus' }).stack_tier, 'low');
  A.equal(c({ category: 'React.js', title: 'Frontend Developer', skills: ['React.js'], description: 'basic Node.js' }).stack_tier, 'frontend');
  A.equal(c({ category: 'Node.js', title: 'Middle Node.js Developer', skills: ['Node.js', 'React'] }).stack_tier, 'medium'); // Node job + front framework
  A.equal(c({ title: 'Fullstack Developer', description: 'react to incidents, next steps, express interest' }).stack_tier, null);
  A.equal(c({ title: 'Tech Lead Fullstack (Node/React)' }).grade, 'lead+');
  A.equal(c({ title: 'Strong Middle/Senior Fullstack' }).grade, 'middle/senior');
  A.equal(c({ title: 'Fullstack Developer', experience_years: 5 }).grade, 'senior');
  A.equal(c({ title: 'Team Leader - Full stack Developer' }).grade, 'lead+');
  A.equal(c({ category: 'Node.js, Fullstack', title: 'Middle Node.js Developer', description: 'nodejs, vue, vuex, react' }).stack_tier, 'high');
  A.equal(c({ category: 'Node.js', title: 'Backend Nodejs Developer', skills: ['Node.js', 'Next.js'] }).stack_tier, 'medium');
  A.equal(c({ category: null, title: 'Senior Node.js Engineer', description: 'Our stack: Node, React, Angular' }).stack_tier, 'medium'); // board: no category
  A.equal(c({ category: null, title: 'Senior Java Engineer', description: 'Node.js and React a plus' }).stack_tier, null);
  A.equal(c({ category: 'JavaScript / Front-End', title: 'Frontend Engineer', skills: ['React.js', 'Node.js'] }).stack_tier, 'frontend');
  A.equal(c({ category: 'Node.js', title: 'Middle React+Node developer', skills: ['React.js', 'Node.js'] }).stack_tier, 'medium');
  A.deepEqual(c({ title: 'Fullstack', skills: ['React Native', 'Node.js'] }).frontend_hits, []);
  A.equal(c({ category: 'Node.js', title: 'Senior Node.js Developer', skills: ['Node.js', 'PostgreSQL'] }).stack_tier, 'backend');
  A.equal(c({ category: null, title: 'Backend Engineer', skills: ['NestJS'] }).stack_tier, 'backend');
  A.equal(c({ category: null, title: 'Backend Developer (PHP)', skills: ['Node.js'] }).stack_tier, null);
  A.equal(c({ category: 'React.js', title: 'Middle React Developer', skills: ['React.js'] }).stack_tier, 'frontend');
  A.equal(c({ category: 'JavaScript / Front-End', title: 'Frontend Developer', description: 'Vue 3, Pinia' }).stack_tier, 'frontend');
  A.equal(c({ category: 'Angular', title: 'Angular Developer', skills: ['Angular'] }).stack_tier, null); // pure Angular
  A.equal(c({ category: 'Angular', title: 'Frontend Developer (Angular, React)' }).stack_tier, 'frontend');
  A.equal(c({ category: null, title: 'Senior Java Engineer with React' }).stack_tier, null);
  A.equal(c({ title: 'Strong Junior Fullstack (Node/React)' }).grade, 'junior+');
  A.equal(c({ title: 'Junior+ Full Stack Developer' }).grade, 'junior+');
  A.equal(c({ title: 'Strong Junior/Middle Backend Developer' }).grade, 'middle');
  A.deepEqual(c({ title: 'Fullstack', description: 'nodejs, NUXT.JS/VUE' }).frontend_hits, ['nuxt', 'vue']);
});

test('inSegment', () => {
  A.equal(inSegment({ stack_tier: 'high', grade: 'senior' }), true);
  A.equal(inSegment({ stack_tier: 'medium', grade: 'middle/senior' }), true);
  A.equal(inSegment({ stack_tier: 'low', grade: 'senior' }), false);
  A.equal(inSegment({ stack_tier: 'high', grade: 'lead+' }), false);
  A.equal(inSegment({ stack_tier: 'backend', grade: 'middle' }), true);
  A.equal(inSegment({ stack_tier: 'frontend', grade: 'senior' }), true);
  A.equal(inSegment({ stack_tier: 'medium', grade: 'junior+' }), true);
  A.equal(inSegment({ stack_tier: 'backend', grade: 'junior+' }), false); // junior+ is fullstack only
  A.equal(inSegment({ stack_tier: 'high', grade: 'junior' }), false);
});
