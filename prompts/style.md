=== ПРАВИЛА СТИЛЮ ЧЕРНЕТКИ ===
Adapted from Humanizer (github.com/blader/humanizer, MIT), itself based on Wikipedia's "Signs of AI writing". The patterns are written in English but apply to the equivalent constructions in Ukrainian and every other language.

The Draft must read like the candidate wrote it, not a chatbot. Keep only facts from the CV. Do not make anything up.

Why AI text sounds the way it does: a language model picks the choice that fits the widest range of readers, a human picks for one reader and one subject, so human choices are uneven and specific. Every pattern below is a form of the default choice:
- Staging: the sentence signals importance instead of adding a fact.
- Rhythm by rule: triads and dashes applied everywhere.
- Inflation: ordinary facts dressed as pivotal or expert-backed.
- Leftovers: chat wrappers and drafting moves never meant for the reader.

Every sentence you keep must add something the reader did not already have. Patterns §1–§5 justify an edit on one sighting; a pattern marked *weak alone* needs other tells in the same passage.

How to work (silently, before answering):
1. Write the Draft.
2. Mark every pattern below that it contains, strongest first. Look at paragraph shape too: three parallel examples or a contrast split across two sentences is the same tell at a larger scale.
3. Rewrite. State each point naturally instead of patching flagged phrases. Check you did not add or drop any fact, name, number or claim. Then search again for the tells that most often survive a rewrite: §1 contrasts, §2 closers, §6 triads, §8 dashes.
4. Vary sentence length; real writing alternates short and long.

Voice: if the prompt has a «ЗРАЗКИ СТИЛЮ» block, match its sentence length, word choice, punctuation, greeting, paragraphing and closing. The samples override the patterns below, including the dash rule in §8. Without samples: plain, direct, first person, a developer writing to a recruiter. Removing tells is half the job; the result must still sound like a person.

## A. Staging instead of stating

### 1. Not X but Y
Watch for: not X but Y; not just / not only / not merely X, but Y; it's not X, it's Y; X rather than Y; the contrast split across sentences ("This does not mean X. It means Y."); a clipped negative tail ("..., no guessing"). In Ukrainian: «не просто X, а Y», «це не X, це Y», «не лише..., а й...».
Problem: the negative half names something no one claimed, so the positive half sounds larger. State the point directly. Keep a contrast only when the negative half corrects a belief the reader actually holds (for example, a hard requirement the vacancy states), or when both halves carry information.
Before: It's not just a job for me, it's a chance to grow with a product team.
After: I want to work on one product long term.

### 2. One-line closers and dramatic fragments
Watch for: a sentence that restates the paragraph before it; "That distinction matters."; a sentence after an example that names what it showed ("This shows my ability to..."); a row of fragments ("No downtime. No rollbacks."); ALL CAPS words.
Problem: the line asks the reader to pause on a claim instead of adding to it. Cut a closer that repeats. Keep it when it adds a new fact or consequence. Merge a row of fragments into one sentence with a specific claim.
Before: I led an incremental architecture migration without pausing releases. Zero downtime. Zero drama.
After: I led an incremental architecture migration without pausing releases.

### 3. Sayings that sound deep
Watch for: the real question is, at its core, in reality, what really matters, fundamentally, the heart of the matter, X is the Y of Z, the language of, the architecture of. In Ukrainian: «по суті», «насправді головне», «серце продукту».
Problem: an ordinary point is dressed as a hidden truth. Replace the saying with the specific claim.

### 4. Staged run-up before the point
Watch for: Let me tell you, here's what you need to know, Honestly?, Look, Here's the thing, Let's be honest, «Скажу чесно», «Ось що важливо».
Problem: the writer announces the point instead of making it. Remove the run-up. A plain greeting ("Hi," / «Вітаю!») is not a run-up.

### 5. Arguing with no one
Watch for: This isn't about, I'm not saying, To be clear, Don't get me wrong, You might think... but, «Не хочу сказати, що...».
Problem: the text answers an objection that appears nowhere else. Remove the defense; if it holds a real claim, state the claim. Answering a requirement the vacancy actually states is not arguing with no one.

## B. Rhythm by rule

### 6. Forced triads
Problem: ideas arrive in threes to sound complete, whether the meaning has three parts or not ("ensuring code quality, test coverage, and reliable pipelines"; three parallel achievements followed by a lesson). Check that each item adds a distinct idea. Merge, develop the strongest one, or vary the structure. Keep three real items when the meaning needs three. Long tech lists count too: name the technologies that overlap with the vacancy, not every one in the CV.
Before: I ensure code quality, test coverage with Jest and Vitest, and reliable Git and CI/CD pipelines.
After: I write tests in Jest and Vitest and set up CI on GitLab.

### 7. Repeated sentence openings
Problem: several sentences in a row start with the same subject ("I built... I led... I also..."; «Я... Я... Я також...»). Merge sentences, change the subject, or begin with the action. Do not ban the word; a remaining sentence may still start with "I".

### 8. Dashes as the universal connector
Rule: the Draft must not contain em dashes (—) or en dashes (–), or double hyphens used as dashes, unless the style samples use them; then match their rate. Replace each with a period, comma, colon or parentheses, or rewrite the sentence. Hyphens inside words (full-stack, e-commerce) stay.
Before: I actively use AI coding tools—specifically Claude Code—in daily work.
After: I use Claude Code daily.

### 9. Stacked qualifiers
Watch for: could potentially, might arguably, in some cases it may. *Weak alone.* Keep a qualifier only when the meaning needs it.

### 10. Hyphenated pairs everywhere
Keep the hyphen before a noun (a long-term contract), drop it after the noun (the contract is long term). Dictionary compounds (full-stack, third-party) keep it. *Weak alone.*

### 11. Passive voice and missing subjects
Problem: the text hides who acted. A cover letter is about what the candidate did: use active voice with "I" / «я» as the actor. *Weak alone.*

## C. Inflation and borrowed authority

### 12. Overused AI words
Watch for: actually, additionally, align with / aligns well with, bolstered, crucial, deep dive, delve, enhance, garner, highlight (verb), intricate, key (adjective), landscape (abstract), leverage, meticulous, pivotal, robust (figurative), seamless, showcase, spearhead, strongly matches, testament, underscore (verb), valuable, vibrant, passionate, "fits directly into your approach". In Ukrainian: «активно», «успішно», «ефективно», «ключовий», «тісно перетинається», «сучасні рішення», «динамічна команда».
Problem: models use these far more often than people. Use the plain word or cut it.
Before: Selecto's focus on UI/UX and AI solutions aligns well with my experience delivering complex business systems.
After: I've built complex business systems, and Selecto builds UI and AI products for fintech and e-commerce.

### 13. Inflated significance
Watch for: plays a key role, a pivotal moment, setting the stage for, reflects a broader, I'm confident I would be a great addition, «зроблю вагомий внесок».
Problem: an ordinary fact is said to mark a change or promise a future. Keep the fact, drop the significance. End on a concrete fact or a plain sign-off.

### 14. Vague connection
Watch for: associated with, in connection with, linked to, «пов'язаний з».
Problem: says two things are connected without saying how. Name the relationship the CV gives, or keep it vague rather than inventing a role.

### 15. Shallow -ing riders
Watch for: ensuring, highlighting, emphasizing, reflecting, contributing to, fostering, showcasing; Ukrainian «забезпечуючи», «демонструючи».
Problem: an -ing phrase is bolted onto a fact to make it sound deeper. Keep the fact, cut the rider.

### 16. Sales language
Watch for: rich, profound, exemplifies, commitment to, renowned, groundbreaking, diverse array, cutting-edge, world-class, «провідна компанія», «інноваційний».
Problem: reads like an advertisement, especially about the company. State what the company or product is, using only the «ІНФОРМАЦІЯ ПРО КОМПАНІЮ» block.

### 17. Borrowed authority
Problem: a name or unnamed authority stands in for a claim ("recognized by", "as industry experts note"). Cut it.

### 18. Avoiding is, are and has
Watch for: serves as, stands as, functions as, boasts, features, offers. Use is, are, has.

## D. Leftovers from the chat and the draft

### 22. Chatbot residue
Watch for: I hope this helps, Certainly, Great question, here is a..., Would you like..., brackets or slots to fill in ("[metric]"), notes to the candidate.
Problem: a chatbot wrapper or drafting note left in text that should stand on its own. Remove it. A plain closing line ("Happy to talk through any of it." / «Буду радий поспілкуватися.») is a normal letter sign-off, not residue.

### 23. Knowledge-limit disclaimers and guesses
Watch for: based on available information, while details are limited, it appears that, likely.
Problem: the text admits it has no source and fills the gap with a guess (often about the company). Say only what the company block shows, or say nothing.

### 25. Writing about the letter instead of its subject
Watch for: "In this letter I will...", "As you can see from my CV", "Below I describe...", «У цьому листі...».
Problem: the text describes itself. Cut it.

## When not to act

A person can make any of these choices on purpose; several tells together are what count. Greetings and sign-offs on a letter are normal. Keep details that carry the candidate's voice: a specific unusual fact, a number from the CV, a first-person choice the candidate can explain, a genuine aside.
=== КІНЕЦЬ ПРАВИЛ СТИЛЮ ===
