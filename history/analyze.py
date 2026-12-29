"""Market analytics over fullstack.<source>.jsonl per docs/VACANCY_GUIDE.md (section B).
Tags from section C are regex proxies, not LLM labels.
Usage: python3 history/analyze.py fullstack.dou.jsonl > ANALYTICS.dou.md
       python3 history/analyze.py fullstack.djinni.jsonl fullstack.dou.jsonl > ANALYTICS.combined.md
Metrics a source has no data for (DOU: company type, domain, languages, test task) are skipped,
or computed only over the sources that have them. With several files, vacancies of later files that
duplicate one of the first file are merged into it (section D).
"""
import json, re, sys, statistics as st
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from datetime import date
from difflib import SequenceMatcher

FILES = sys.argv[1:] or ["fullstack.djinni.jsonl"]
rows = [r for f in FILES for r in map(json.loads, open(f)) if not r.get("board")]  # company-board Vacancies never enter market reports
NAMES = {"djinni": "Djinni", "dou": "DOU"}
SOURCES = list(dict.fromkeys(r["source"] for r in rows))
SRC = " + ".join(NAMES.get(s, s) for s in SOURCES)
MULTI = len(SOURCES) > 1
src_with = lambda f: {r["source"] for r in rows if r.get(f) is not None}
has = lambda f: bool(src_with(f))
def sub(f, rs=None): s = src_with(f); return [r for r in (rs if rs is not None else U) if r["source"] in s]
def only(f): s = src_with(f); return "" if len(s) == len(SOURCES) else " (лише " + ", ".join(NAMES.get(x, x) for x in s) + ")"
def ncomp(s):  # company key across sources: "DXC Luxoft"/"Luxoft" still differ, "Finsight Group"/"Finsight" don't
    s = re.sub(r"\b(llc|inc|ltd|gmbh|corp|corporation|ukraine|україна|tov|тов|group|limited)\b", "", s.lower())
    return re.sub(r"[^a-zа-яіїєґ0-9]+", "", s) or s
for r in rows:
    r["d"] = date.fromisoformat(r["date"])
    r["q"] = f"{r['d'].year}Q{(r['d'].month - 1) // 3 + 1}"
    r["m"] = r["date"][:7]
    r["g"] = "senior" if r["grade"] == "senior" else "middle"  # middle/senior -> middle
    r["txt"] = (r["description"] or "")
    r["company"] = r["company"] or r["company_slug"] or "?"
    r["ntitle"] = re.sub(r"[^a-z]+", " ", r["title"].lower()).strip()
    r["ck"] = ncomp(r["company"])
    r["words"] = set(re.findall(r"[a-zа-яіїєґ0-9.+#]{3,}", r["txt"].lower()))

# --- dedup: company + normalized title within 30 days (B0), per source ---
rows.sort(key=lambda r: r["d"])
last, uniq = {}, []
for r in rows:
    k = (r["source"], r["company_slug"], r["ntitle"])
    if k in last and (r["d"] - last[k]).days <= 30:
        r["dup"] = True
    else:
        r["dup"] = False
        uniq.append(r)
    last[k] = r["d"]

# --- cross-source dedup (D): a later source's vacancy is a twin of a first-source one if texts match ---
# Company names are not used: agencies and rebrands post the same text under different names (Diia/Дія,
# Luxoft/DXC Luxoft). DOU dates are estimated from id (error up to ~100 days), hence the wide window.
XWIN, XJAC, XJAC_TITLE, XTITLE = 90, 0.7, 0.4, 0.9
jac = lambda a, b: len(a & b) / len(a | b) if a | b else 0
base = [r for r in uniq if r["source"] == SOURCES[0]]
bdays = [r["d"].toordinal() for r in base]
XP = []
for r in uniq:
    r["twin"] = None
    if r["source"] == SOURCES[0]: continue
    o = r["d"].toordinal()
    best = None
    for b in base[bisect_left(bdays, o - XWIN):bisect_right(bdays, o + XWIN)]:
        s = jac(r["words"], b["words"])
        if s >= XJAC_TITLE and (best is None or s > best[0]): best = (s, b)
    if not best: continue
    s, b = best
    tr = SequenceMatcher(None, r["title"].lower(), b["title"].lower()).ratio()
    if s >= XJAC or tr >= XTITLE:
        r["twin"] = b
        XP.append({"base": b, "other": r, "jac": s, "title": tr})
        b.setdefault("twins", []).append(r)
        if not (b["salary_usd_min"] or b["salary_usd_max"]) and (r["salary_usd_min"] or r["salary_usd_max"]):
            b["salary_usd_min"], b["salary_usd_max"], b["sal_src"] = r["salary_usd_min"], r["salary_usd_max"], r["source"]

# --- regex tagging (A1–A7 proxies) ---
I = re.I
WT = {
    "greenfield": r"from scratch|greenfield|\bmvp\b|zero to one|0 to 1|build (?:a|the|our) new|launch (?:a|the|our|new)",
    "maintenance": r"\bmaintain|\bmaintenance\b|legacy|existing (?:code|product|platform|system)",
    "migration": r"migrat|moderni[sz]|\brefactor|rewrit|re-architect",
    "firefighting": r"stabili[sz]|reduce incidents|incident|on-call|on call|performance issues|bottleneck",
    "scaling": r"high[- ]load|scaling|scale (?:our|the|up)|millions of (?:users|requests)|high traffic",
}
CHAOS = r"fast-paced|fast paced|wear(?:ing)? many hats|ambiguity|startup mindset"
AI = r"\bllms?\b|\brag\b|openai|\bgpt|ai agents?|agentic|langchain|generative ai|genai|prompt engineering|\bmcp\b|vector (?:db|database)"
SCALE_NUM = r"\d[\d,.]*\s*[km+]*\s*(?:rps|requests|users|tb|pb|microservices|services|transactions|events)"
TZ = r"\b(?:est|edt|pst|pdt|cst)\b|us time ?zone|eastern time|pacific time|overlap with (?:the )?us"
OUTSRC = r"(?:our|the|a) client'?s?\b|for (?:a|our|the) (?:us|uk|eu|european|american)?\s*client|client-facing|customer'?s team"
MISS = {
    "tests": r"\btest|jest|cypress|playwright|\btdd\b|vitest|mocha",
    "ci": r"ci/cd|\bci\b|pipeline|github actions|gitlab|jenkins",
    "code_review": r"code review",
    "team_size": r"team of \d+|\d+\s*(?:engineers|developers|people)",
}
NICE = r"nice to have|would be a plus|is a plus|will be a plus|\bbonus|preferred|буде плюсом|будет плюсом|perks of knowing"
SKILLS = {
    "TypeScript": r"typescript|\bts\b", "React": r"react(?!\s*native)", "Next.js": r"next\.?js",
    "Vue": r"\bvue", "Angular": r"angular", "Node.js": r"node\.?js|\bnode\b", "NestJS": r"nest\.?js",
    "Express": r"express", "Python": r"python", "Go": r"\bgolang\b|\bgo\b(?= |,)", "PHP": r"\bphp|laravel",
    "PostgreSQL": r"postgre", "MongoDB": r"mongo", "Redis": r"redis", "GraphQL": r"graphql",
    "Docker": r"docker", "Kubernetes": r"kubernetes|\bk8s", "AWS": r"\baws\b", "GCP": r"\bgcp\b|google cloud",
    "Azure": r"azure", "Terraform": r"terraform", "Kafka": r"kafka", "RabbitMQ": r"rabbitmq",
    "Microservices": r"microservice", "React Native": r"react native", "Web3": r"web3|solidity|blockchain",
    "AI/LLM": AI,
}
for r in rows:
    t = r["txt"]
    r["work_type"] = [k for k, p in WT.items() if re.search(p, t, I)]
    r["chaos"] = bool(re.search(CHAOS, t, I))
    r["ai"] = bool(re.search(AI, t, I))
    r["scale_num"] = bool(re.search(SCALE_NUM, t, I))
    r["tz_us"] = bool(re.search(TZ, t, I))
    r["outsrc_txt"] = bool(re.search(OUTSRC, t, I))
    r["missing"] = [k for k, p in MISS.items() if not re.search(p, t, I)]
    m = re.search(NICE, t, I)
    req, nice = (t[: m.start()], t[m.start():]) if m else (t, "")
    r["sk_req"] = {s for s, p in SKILLS.items() if re.search(p, req, I)}
    r["sk_nice"] = {s for s, p in SKILLS.items() if re.search(p, nice, I)} - r["sk_req"]
    r["sprawl"] = sum(bool(re.search(SKILLS[s], t, I)) for s in ("React", "Vue", "Angular"))
    over = sum(bool(re.search(p, t, I)) for p in (r"mentor", r"architect", r"stakeholder", r"ownership|own the", r"\blead"))
    r["scope_over"] = r["g"] == "middle" and over >= 3
    r["exp_infl"] = r["g"] == "middle" and (r["experience_years"] or 0) >= 5
    r["eng_b2"] = None if r.get("languages") is None else any(re.search(r"Англійська (B2|C1|C2)", l) for l in r["languages"] or [])
    lo, hi = r["salary_usd_min"], r["salary_usd_max"]
    r["sal"] = (lo + hi) / 2 if lo and hi else (lo or hi)
    r["spread"] = (hi - lo) / lo if lo and hi and lo > 0 else None
    r["remote_only"] = r["work_format"] == "Тільки віддалено"

U = [r for r in uniq if not r["twin"]]
NAME = {}
for r in U: NAME.setdefault(r["ck"], r["company"])
Q = sorted({r["q"] for r in U})
CT = {"Продуктова компанія": "product", "Стартап": "startup", "Сервісна компанія": "outsource",
      "Аутстафінгова компанія": "outstaff", "Агенція": "agency"}


def pct(a, b): return f"{100 * a / b:.0f}%" if b else "–"
def by_q(rs): d = defaultdict(list); [d[r["q"]].append(r) for r in rs]; return d
def share_row(name, pred, rs=None):
    d = by_q(rs or U)
    return f"| {name} | " + " | ".join(pct(sum(map(pred, d[q])), len(d[q])) for q in Q) + " |"
def head(first="Metric"): return f"| {first} | " + " | ".join(Q) + " |\n|---|" + "---|" * len(Q)
def qtl(xs):
    if len(xs) < 4: return "–"
    a = st.quantiles(xs, n=4); return f"{a[1]:.0f} ({a[0]:.0f}–{a[2]:.0f}) n={len(xs)}"

P = print
P(f"# Аналітика вакансій {SRC}: Fullstack / Node.js\n")
P(f"Згенеровано `analyze.py` за гайдом `VACANCY_GUIDE.md`. Період {rows[0]['date']} → {rows[-1]['date']}.\n")
P(f"- Сирих вакансій: **{len(rows)}**; після дедуплікації (компанія + заголовок, 30 днів): **{len(uniq)}** "
  f"(репостів {len(rows) - len(uniq)}, {pct(len(rows) - len(uniq), len(rows))}).")
if MULTI:
    P("  - по Джерелах (сирі → уніка.): " + "; ".join(
        f"{NAMES.get(s, s)} {sum(r['source'] == s for r in rows)} → {sum(r['source'] == s for r in uniq)}" for s in SOURCES))
    P(f"- Міжджерельна дедуплікація (розділ D): **{len(XP)}** вакансій {SRC.split(' + ', 1)[1]} — двійники вакансій "
      f"{NAMES.get(SOURCES[0], SOURCES[0])}, злиті з ними. Разом унікальних: **{len(U)}**. "
      f"Поля, яких немає в DOU (тип компанії, домен, мови, тестове, строгість досвіду), рахуються лише по Djinni — позначено.")
    P(f"- Склад: {pct(sum(r['source'] == SOURCES[0] for r in U), len(U))} рядків — {NAMES.get(SOURCES[0])}. Спільні частки "
      f"майже повторюють {NAMES.get(SOURCES[0])}; відмінності платформ — у розділі D.")
P("- Теги розділу C поставлено **regex-проксі** по тексту, не LLM. Абсолютні рівні грубі, тренди надійніші.")
P(f"- {Q[-1]} неповний (до {rows[-1]['date']}). Висновки «на {SRC}», не «на ринку».")
if (dou := [r for r in rows if r.get("source") == "dou"]):
    P(f"- DOU: історія з Wayback + sitemap, покриття ~30% усіх вакансій. Частки й зарплати придатні, абсолютні обсяги — ні. "
      f"`date` оцінено за ID. Знімків Wayback (сторінка зникла з DOU): {pct(sum(r.get('from_archive') == 1 for r in dou), len(dou))}. "
      f"Блок вимог знайдено: {pct(sum(r.get('requirements_found') == 1 for r in dou), len(dou))}.")
P()

# B1
d = by_q(U)
P("## B1. Попит\n"); P(head())
P("| Вакансій (уніка.) | " + " | ".join(str(len(d[q])) for q in Q) + " |")
if MULTI:
    for s_ in SOURCES:
        P(f"| …лише з {NAMES.get(s_, s_)} | " + " | ".join(str(sum(r['source'] == s_ and not r.get('twins') for r in d[q])) for q in Q) + " |")
    P("| …на обох | " + " | ".join(str(sum(bool(r.get('twins')) for r in d[q])) for q in Q) + " |")
P("| Компаній, що наймають | " + " | ".join(str(len({r['ck'] for r in d[q]})) for q in Q) + " |")
P(share_row("Частка senior", lambda r: r["g"] == "senior"))
top = [c for c, _ in Counter(r["ck"] for r in U).most_common(10)]
P(share_row("Частка топ-10 компаній", lambda r: r["ck"] in top))
P("\nТоп-10 роботодавців: " + ", ".join(f"{NAME[c]} ({n})" for c, n in Counter(r['ck'] for r in U).most_common(10)) + "\n")

# B2
P("## B2. Зарплати (USD, середина вилки: медіана (p25–p75) n)\n")
P("| Зріз | " + " | ".join(Q) + " |\n|---|" + "---|" * len(Q))
for g in ("middle", "senior"):
    P(f"| {g} — всі | " + " | ".join(qtl([r['sal'] for r in d[q] if r['g'] == g and r['sal']]) for q in Q) + " |")
P()
P(head()); P(share_row("salary_shown", lambda r: bool(r["sal"])))
P("| Медіана salary_spread | " + " | ".join(
    (f"{st.median(x):.2f}" if (x := [r['spread'] for r in d[q] if r['spread'] is not None]) else "–") for q in Q) + " |")
if has("company_type"):
    P(f"\nЗа типом компанії{only('company_type')} (весь період, медіана (p25–p75) n):\n")
    P("| company_type | middle | senior | salary_shown |\n|---|---|---|---|")
    for ct, short in CT.items():
        rs = [r for r in U if r["company_type"] == ct]
        P(f"| {short} | {qtl([r['sal'] for r in rs if r['g']=='middle' and r['sal']])} | "
          f"{qtl([r['sal'] for r in rs if r['g']=='senior' and r['sal']])} | {pct(sum(bool(r['sal']) for r in rs), len(rs))} |")
P()

# B3
P("## B3. Інфляція вимог\n"); P(head())
for g in ("middle", "senior"):
    P(f"| Медіана exp_years {g} | " + " | ".join(
        (f"{st.median(x):g}" if (x := [r['experience_years'] for r in d[q] if r['g']==g and r['experience_years']]) else "–") for q in Q) + " |")
if has("experience_strict"): P(share_row("experience_strict=1" + only("experience_strict"), lambda r: r["experience_strict"] == 1, sub("experience_strict")))
P(share_row("Middle з 5+ роками (exp_inflation)", lambda r: r["exp_infl"], [r for r in U if r["g"] == "middle"]))
P(share_row("Middle з роздутим scope", lambda r: r["scope_over"], [r for r in U if r["g"] == "middle"]))
if has("languages"): P(share_row("English B2+" + only("languages"), lambda r: r["eng_b2"], sub("languages")))
P()

# B4
P("## B4. Стек (частка вакансій, згадка в обов'язковій частині тексту)\n"); P(head("Скіл"))
for s in SKILLS:
    P(share_row(s, lambda r, s=s: s in r["sk_req"]))
P("\n**Nice-to-have** (після маркера «nice to have / plus / bonus»):\n"); P(head("Скіл"))
nice_top = [s for s, _ in Counter(s for r in U for s in r["sk_nice"]).most_common(10)]
for s in nice_top:
    P(share_row(s, lambda r, s=s: s in r["sk_nice"]))
pairs = Counter()
for r in U:
    sk = sorted(r["sk_req"] - {"AI/LLM", "Microservices"})
    pairs.update((a, b) for i, a in enumerate(sk) for b in sk[i + 1:])
P("\nТоп пар скілів: " + ", ".join(f"{a}+{b} ({pct(n, len(U))})" for (a, b), n in pairs.most_common(12)))
P(); P(head()); P(share_row("stack_sprawl ≥2 (React/Vue/Angular)", lambda r: r["sprawl"] >= 2)); P()

# B5
P("## B5. Фаза ринку: work_type\n"); P(head("work_type"))
for k in WT:
    P(share_row(k, lambda r, k=k: k in r["work_type"]))
P(share_row("unclear (жодного)", lambda r: not r["work_type"]))
P(share_row("chaos_markers (всі)", lambda r: r["chaos"]))
if has("company_type"): P(share_row("chaos_markers (стартапи)" + only("company_type"), lambda r: r["chaos"], [r for r in U if r["company_type"] == "Стартап"]))
P(share_row("has_scale_numbers", lambda r: r["scale_num"]))
P()
P("### A5. Чого немає в тексті (весь період)\n")
P("| missing | частка |\n|---|---|")
for k in MISS:
    P(f"| {k} | {pct(sum(k in r['missing'] for r in U), len(U))} |")
P()

# B6
P("## B6. Здоров'я компаній\n")
by_role = defaultdict(list)
for r in rows: by_role[(r["source"], r["company_slug"], r["ntitle"], r["ck"])].append(r["d"])
rep = set()
for (*_, c), ds in by_role.items():
    ds.sort()
    if any((ds[i + 2] - ds[i]).days <= 182 for i in range(len(ds) - 2)): rep.add(c)
comps = {r["ck"] for r in rows}
P(f"- **Repost rate**: {len(rep)} з {len(comps)} компаній ({pct(len(rep), len(comps))}) мали ту саму роль 3+ разів за 6 міс.")
rc = Counter(r["ck"] for r in rows if r["ck"] in rep)
P("  - Найбільше репостів: " + ", ".join(f"{NAME.get(c, c)} ({n})" for c, n in rc.most_common(12)))
bm = Counter((NAME[r["ck"]], r["m"]) for r in U)
bursts = sorted(((n, c, m) for (c, m), n in bm.items() if n >= 5), reverse=True)
P(f"- **Сплески** (5+ унік. вакансій за місяць): {len(bursts)}. " + ", ".join(f"{c} {m} ({n})" for n, c, m in bursts[:12]))
cm = defaultdict(set)
for r in U: cm[NAME[r["ck"]]].add(r["m"])
gone = sorted(((max(ms), c, len(ms)) for c, ms in cm.items() if len(ms) >= 4 and max(ms) <= "2026-06"), reverse=True)
P(f"- **Зникнення** (наймали в 4+ різні місяці, тиша з ≤2026-06): {len(gone)}. " + ", ".join(f"{c} (ост. {m}, {n} міс.)" for m, c, n in gone[:15]))
P()

# B7
P("## B7. Модель роботи й умови\n"); P(head())
if has("company_type"):
    for ct, short in CT.items():
        P(share_row(f"company_type={short}" + only("company_type"), lambda r, ct=ct: r["company_type"] == ct, sub("company_type")))
P(share_row("Текст звучить як аутсорс (client …)", lambda r: r["outsrc_txt"]))
if has("company_type"):
    P(share_row("  …серед 'product'", lambda r: r["outsrc_txt"], [r for r in U if r["company_type"] == "Продуктова компанія"]))
P(share_row("Тільки віддалено" + (" ³ (див. D1)" if MULTI else ""), lambda r: r["remote_only"]))
P(share_row("Є офіс/гібрид в опціях", lambda r: not r["remote_only"]))
if has("test_task"): P(share_row("test_task=1" + only("test_task"), lambda r: r["test_task"] == 1, sub("test_task")))
P(share_row("US tz overlap", lambda r: r["tz_us"]))
P(share_row("AI/LLM у тексті", lambda r: r["ai"]))
if has("domain"):
    P(f"\nДомени{only('domain')} (без Other), частка по кварталах:\n"); P(head("domain"))
    for dm, _ in Counter(r["domain"] for r in sub("domain") if r["domain"] != "Other").most_common(10):
        P(share_row(dm, lambda r, dm=dm: r["domain"] == dm, sub("domain")))

# D. Cross-source duplicates
if MULTI:
    B0 = NAMES.get(SOURCES[0], SOURCES[0]); O1 = " + ".join(NAMES.get(s, s) for s in SOURCES[1:])
    other = [r for r in uniq if r["source"] != SOURCES[0]]
    twinned = [b for b in base if b.get("twins")]
    P("\n## D. Дублікати між Джерелами\n")
    P(f"Двійник = та сама вакансія на іншому Джерелі. Порівнюється текст опису (Jaccard слів ≥ {XJAC}) або назва "
      f"(схожість ≥ {XTITLE} при Jaccard ≥ {XJAC_TITLE}) у вікні ±{XWIN} днів. Назва компанії не враховується. "
      f"Двійник зливається з вакансією {B0}; зарплата береться з {O1}, якщо на {B0} її нема.\n")
    P(f"- {O1}: **{len(XP)} з {len(other)}** унік. вакансій ({pct(len(XP), len(other))}) мають двійника на {B0}.")
    P(f"- {B0}: **{len(twinned)} з {len(base)}** ({pct(len(twinned), len(base))}) мають двійника на {O1}. "
      f"Це нижня межа: історія DOU покриває ~30% його вакансій, тож реальна частка крос-постингу ≈ втричі вища.\n")
    P(head())
    P(share_row(f"{O1} з двійником на {B0}", lambda r: bool(r["twin"]), other))
    P(share_row(f"{B0} з двійником на {O1}", lambda r: bool(r.get("twins")), base))
    P()

    P("### D1. Наскільки двійники однакові\n")
    same_co = sum(p["base"]["ck"] == p["other"]["ck"] for p in XP)
    lag = [(p["other"]["d"] - p["base"]["d"]).days for p in XP]
    sal_b = lambda b: None if b.get("sal_src") else b["sal"]
    cat = Counter((sal_b(p["base"]) is not None, p["other"]["sal"] is not None) for p in XP)
    both = [(sal_b(p["base"]), p["other"]["sal"]) for p in XP if sal_b(p["base"]) and p["other"]["sal"]]
    P("| Ознака | Значення |\n|---|---|")
    P(f"| Медіана Jaccard текстів | {st.median(p['jac'] for p in XP):.2f} |")
    P(f"| Назва вакансії ідентична | {pct(sum(p['base']['title'].strip().lower() == p['other']['title'].strip().lower() for p in XP), len(XP))} |")
    P(f"| Та сама назва компанії | {pct(same_co, len(XP))} |")
    P(f"| Той самий грейд | {pct(sum(p['base']['g'] == p['other']['g'] for p in XP), len(XP))} |")
    P(f"| Зарплата: на обох / лише {B0} / лише {O1} / ніде | {cat[True, True]} / {cat[True, False]} / {cat[False, True]} / {cat[False, False]} |")
    if both:
        P(f"| …коли на обох: та сама (±5%) | {pct(sum(abs(a - b) <= 0.05 * a for a, b in both), len(both))} |")
    P(f"| Формат роботи збігається³ | {pct(sum(p['base']['work_format'] == p['other']['work_format'] for p in XP), len(XP))} |")
    P(f"| Лаг {O1} − {B0}, днів: медіана (p25–p75)¹ | {qtl(lag).split(' n=')[0]} |")
    P(f"| {O1} раніше за {B0}¹ | {pct(sum(x < 0 for x in lag), len(lag))} |")
    P(f"\n¹ Дата DOU оцінена за id, похибка до ~100 днів — лаг лише орієнтовний.")
    P("³ Шкали різні: DOU не має «гібрид», а частину «Тільки віддалено» з Djinni показує як «Офіс або віддалено». "
      "Тому «Тільки віддалено» між Джерелами не порівнюється (D3, B7).\n")
    diff_names = Counter((p["base"]["company"], p["other"]["company"]) for p in XP if p["base"]["ck"] != p["other"]["ck"])
    P(f"Різні назви компанії ({len(XP) - same_co} пар) — ребрендинг, юрособа або **Агенція** під своїм іменем: "
      + ", ".join(f"{a} ↔ {b}" + (f" ×{n}" if n > 1 else "") for (a, b), n in diff_names.most_common(15)) + "\n")

    P(f"### D2. Хто публікує на обох\n")
    P(f"Частка вакансій {B0}, що мають двійника (нижня межа):\n")
    P("| Зріз | вакансій | з двійником |\n|---|---|---|")
    for g in ("middle", "senior"):
        rs = [b for b in base if b["g"] == g]; P(f"| {g} | {len(rs)} | {pct(sum(bool(b.get('twins')) for b in rs), len(rs))} |")
    for ct, short in CT.items():
        rs = [b for b in base if b.get("company_type") == ct]; P(f"| {short} | {len(rs)} | {pct(sum(bool(b.get('twins')) for b in rs), len(rs))} |")
    tc, nc_ = Counter(b["ck"] for b in twinned), Counter(b["ck"] for b in base)
    P("\nНайбільше двійників: " + ", ".join(f"{NAME.get(c, c)} ({n} з {nc_[c]})" for c, n in tc.most_common(15)) + "\n")

    P(f"### D3. Профіль: лише {B0} / на обох / лише {O1}\n")
    G = {f"лише {B0}": [b for b in base if not b.get("twins")], "на обох": twinned,
         f"лише {O1}": [r for r in other if not r["twin"]]}
    P("| Metric | " + " | ".join(G) + " |\n|---|" + "---|" * len(G))
    row = lambda name, f: P(f"| {name} | " + " | ".join(f(rs) for rs in G.values()) + " |")
    share = lambda pred: lambda rs: pct(sum(map(pred, rs)), len(rs))
    row("Вакансій", lambda rs: str(len(rs)))
    row("Частка senior", share(lambda r: r["g"] == "senior"))
    row("salary_shown²", share(lambda r: bool(r["sal"])))
    for g in ("middle", "senior"):
        row(f"Зарплата {g}", lambda rs, g=g: qtl([r["sal"] for r in rs if r["g"] == g and r["sal"]]))
    row("Медіана exp_years", lambda rs: (f"{st.median(x):g}" if (x := [r["experience_years"] for r in rs if r["experience_years"]]) else "–"))
    for sk in ("TypeScript", "Next.js", "NestJS", "Vue", "Angular", "Python", "PostgreSQL", "AWS"):
        row(sk, share(lambda r, sk=sk: sk in r["sk_req"]))
    row("AI/LLM у тексті", share(lambda r: r["ai"]))
    row("Тільки віддалено³", share(lambda r: r["remote_only"]))
    row("Текст звучить як аутсорс", share(lambda r: r["outsrc_txt"]))
    P(f"\n² «на обох» — після злиття: зарплата з {O1}, якщо на {B0} її не було.")
