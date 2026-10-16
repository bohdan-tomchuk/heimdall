// Profile: the Owner's fixed application data (profile.json, outside git; profile.example.json is the template).
// Fixed fields go into the Submission Package verbatim; only open questions are generated.
import { readFileSync } from 'node:fs';

const REQUIRED = ['salary', 'notice_period', 'english', 'location', 'format', 'links'];

export function loadProfile(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { throw new Error(`profile not found at ${file} (set PROFILE_FILE; copy profile.example.json)`); }
  let p;
  try { p = JSON.parse(text); } catch (e) { throw new Error(`profile ${file} is not valid JSON: ${e.message}`); }
  const missing = REQUIRED.filter((k) => !p?.[k]);
  if (!p?.salary?.middle || !p?.salary?.senior) missing.push('salary.middle/senior');
  if (missing.length) throw new Error(`profile ${file} lacks: ${missing.join(', ')}`);
  return p;
}

// Expected salary by the Vacancy's grade; middle/senior counts as senior so the model never names a lowered sum.
export const salaryFor = (profile, grade) => (grade === 'middle' ? profile.salary.middle : profile.salary.senior);

// Djinni refuses applications when the Vacancy strictly demands more years than the Owner's profile has: such a Card is never sent.
export const exceedsExperience = (profile, j) => !!j.experience_strict && profile?.experience_years != null && j.experience_years > profile.experience_years;
