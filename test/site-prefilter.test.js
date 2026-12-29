import { test } from 'node:test';
import { strict as A } from 'node:assert';
import * as site from '../src/sources/drivers/site.js';
import { mightBeInSegment } from '../src/sources/drivers/site.js';
import { budgeted } from '../src/card/llm.js';

const slug = 'html:example.com/careers@/vacancies/';
const cliAnswer = (o) => JSON.stringify({ response: JSON.stringify(o) });
const page = (h1, body) => `<main><h1>${h1}</h1>${body}</main>`;
const itemFor = (id) => ({
  id: `${slug}:${id}`,
  url: `https://example.com/vacancies/${id}`,
  posting: { id, site: slug, url: `https://example.com/vacancies/${id}` },
});

test('mightBeInSegment: rejects clearly non-JS/non-Node/non-frontend roles', () => {
  const cases = [
    ['Murex Business Analyst', 'Capital markets, Murex 3.1, SQL, financial instruments, risk reporting.', 'https://example.com/vacancies/murex-business-analyst'],
    ['Senior Java Engineer', '5+ years with Java 17, Spring Boot, Hibernate, Kafka, PostgreSQL.', 'https://example.com/vacancies/senior-java-engineer'],
    ['DevOps Lead', 'AWS, Terraform, Kubernetes cluster nodes, Docker, CI/CD, Linux, Bash, Python.', 'https://example.com/vacancies/devops-lead'],
    ['Python Backend Developer', 'Python 3, Django, FastAPI, Celery, PostgreSQL, Redis.', 'https://example.com/vacancies/python-backend-developer'],
    ['PHP / Laravel Developer', 'PHP 8, Laravel, Symfony, MySQL, Composer.', 'https://example.com/vacancies/php-laravel-developer'],
    ['.NET Software Engineer', 'C#, .NET 8, ASP.NET Core, Azure, MS SQL Server.', 'https://example.com/vacancies/dotnet-software-engineer'],
    ['QA Engineer', 'Manual and automated testing, Postman, SQL, Jira, test plans.', 'https://example.com/vacancies/qa-engineer'],
    ['Sales Manager', 'B2B sales, react to client needs quickly, express ideas clearly, CRM.', 'https://example.com/vacancies/sales-manager'],
  ];
  for (const [heading, text, url] of cases) {
    A.equal(mightBeInSegment(heading, text, url), false, `expected false for ${heading}`);
  }
});

test('mightBeInSegment: accepts Segment and ambiguous JS/TS/web-dev roles (zero false negatives)', () => {
  const cases = [
    ['Node.js Backend Developer', 'Build APIs with Node.js, PostgreSQL, Docker.', 'https://example.com/vacancies/node-backend'],
    ['Fullstack React + Node Engineer', 'Work across React and Node.js services.', 'https://example.com/vacancies/fullstack-react-node'],
    ['Senior Vue Frontend Developer', 'Vue 3, Pinia, Vite, REST APIs.', 'https://example.com/vacancies/senior-vue-frontend'],
    ['TypeScript Engineer', 'Write strictly typed TypeScript services and tooling.', 'https://example.com/vacancies/typescript-engineer'],
    ['Software Engineer', 'Requirements:\n- 3+ years of node and react\n- SQL', 'https://example.com/vacancies/software-engineer-123'],
    ['Senior Backend Engineer', 'We use NestJS, Fastify, PostgreSQL and Redis.', 'https://example.com/vacancies/senior-backend-engineer'],
    ['Fullstack Developer', 'Join our product engineering team.', 'https://example.com/vacancies/fullstack-developer'],
    ['Frontend Engineer', 'Build responsive web interfaces.', 'https://example.com/vacancies/frontend-engineer'],
    ['Software Developer', 'Join our team.', 'https://example.com/vacancies/senior_node_developer'],
  ];
  for (const [heading, text, url] of cases) {
    A.equal(mightBeInSegment(heading, text, url), true, `expected true for ${heading}`);
  }
});

test('site html detail: non-relevant vacancies skip LLM (0 calls) and do not consume llm.left() budget', async () => {
  const nonRelevant = [
    { id: 'murex-ba', h1: 'Murex Business Analyst', body: '<p>Murex 3.1, SQL, capital markets, risk analytics.</p>' },
    { id: 'senior-java', h1: 'Senior Java Engineer', body: '<p>Java 17, Spring Boot, Hibernate, Kafka, PostgreSQL.</p>' },
    { id: 'devops-lead', h1: 'DevOps Lead', body: '<p>AWS, Terraform, Kubernetes, Docker, CI/CD, Linux.</p>' },
  ];

  let calls = 0;
  const llm = budgeted(async () => {
    calls++;
    return cliAnswer({ vacancy: true, title: 'should not be called', location: null, remote: false, salary: null });
  }, 2);

  for (const v of nonRelevant) {
    const html = page(v.h1, v.body);
    const detail = await site.detail(slug, itemFor(v.id), {
      get: async () => ({ status: 200, html }),
      llm,
    });
    A.equal(detail.heading, v.h1);
    A.match(detail.text, new RegExp(v.h1));
    A.equal(detail.extracted, null);
    A.equal(detail.prompt_version, null);
  }

  A.equal(calls, 0);
  A.equal(llm.left(), 2);

  // Even when the LLM budget is already 0, skipped non-JS pages must NOT fail with an LLM budget error.
  const emptyBudget = budgeted(async () => { calls++; return ''; }, 0);
  const detail = await site.detail(slug, itemFor('senior-java'), {
    get: async () => ({ status: 200, html: page('Senior Java Engineer', '<p>Java, Spring Boot, Kafka.</p>') }),
    llm: emptyBudget,
  });
  A.equal(detail.heading, 'Senior Java Engineer');
  A.equal(detail.extracted, null);
  A.equal(detail.prompt_version, null);
  A.equal(calls, 0);
});

test('site html detail: relevant vacancies DO call extract via llm and respect llm.left() budget', async () => {
  const relevant = [
    { id: 'node-backend', h1: 'Node.js Backend Engineer', body: '<p>Node.js, Express, PostgreSQL. Kyiv, Remote.</p>' },
    { id: 'fullstack-react-node', h1: 'Fullstack React + Node Developer', body: '<p>React, Node.js, TypeScript. Remote.</p>' },
    { id: 'senior-vue-fe', h1: 'Senior Vue Frontend Engineer', body: '<p>Vue 3, Nuxt, TypeScript. Remote.</p>' },
    { id: 'ts-engineer', h1: 'TypeScript Engineer', body: '<p>TypeScript, GraphQL, AWS. Remote.</p>' },
  ];

  const prompts = [];
  const llm = budgeted(async (p) => {
    prompts.push(p);
    const title = relevant[prompts.length - 1].h1;
    return cliAnswer({ vacancy: true, title, location: null, remote: true, salary: null });
  }, relevant.length);

  for (const v of relevant) {
    const html = page(v.h1, v.body);
    const detail = await site.detail(slug, itemFor(v.id), {
      get: async () => ({ status: 200, html }),
      llm,
    });
    A.equal(detail.heading, v.h1);
    A.equal(detail.extracted?.title, v.h1);
    A.equal(detail.extracted?.remote, true);
    A.ok(detail.prompt_version);
  }

  A.equal(prompts.length, relevant.length);
  A.equal(llm.left(), 0);

  // Next relevant vacancy with exhausted budget rejects.
  await A.rejects(
    site.detail(slug, itemFor('node-backend'), {
      get: async () => ({ status: 200, html: page('Node.js Backend Engineer', '<p>Node.js, NestJS.</p>') }),
      llm,
    }),
    /LLM budget/,
  );
});
