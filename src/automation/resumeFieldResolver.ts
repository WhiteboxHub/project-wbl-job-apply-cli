import type { QAPair } from "../config/types";

export interface FieldDescriptor {
  index: number;
  tag: string;
  type: string;
  name: string;
  id: string;
  ariaLabel: string;
  placeholder: string;
  label: string;
  /** Option labels for <select> */
  options?: string[];
  /** For radios: surrounding question / group text (fieldset, radiogroup, or container). */
  groupContext?: string;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").replace(/[*:]/g, "").trim();
}

/** Recursively flatten resume JSON into string values for lookup by key hints. */
export function flattenResumeJson(obj: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};

  function setKey(key: string, value: string) {
    if (!key || value === undefined || value === null) return;
    const v = String(value).trim();
    if (!v) return;
    out[key] = v;
    const short = key.split(".").pop();
    if (short && short !== key && out[short] === undefined) {
      out[short] = v;
    }
  }

  function walk(o: unknown, prefix: string): void {
    if (o === null || o === undefined) return;
    if (typeof o === "string" || typeof o === "number" || typeof o === "boolean") {
      if (prefix) setKey(prefix, String(o));
      return;
    }
    if (Array.isArray(o)) {
      const primitives = o.filter((x) => typeof x === "string" || typeof x === "number" || typeof x === "boolean");
      if (primitives.length === o.length && o.length > 0) {
        setKey(prefix, o.map(String).join(", "));
        return;
      }
      o.forEach((item, i) => {
        if (typeof item === "object" && item !== null) {
          walk(item, prefix ? `${prefix}[${i}]` : `[${i}]`);
        }
      });
      return;
    }
    if (typeof o === "object") {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        const next = prefix ? `${prefix}.${k}` : k;
        walk(v, next);
      }
    }
  }

  walk(obj, "");
  return out;
}

function findInFlat(flat: Record<string, string>, hints: string[]): string | null {
  for (const hint of hints) {
    if (flat[hint]) return flat[hint];
  }
  const lowerHints = hints.map((h) => h.toLowerCase());
  for (const [k, v] of Object.entries(flat)) {
    const kl = k.toLowerCase();
    for (const h of lowerHints) {
      if (kl === h || kl.endsWith(`.${h}`) || kl.endsWith(`[${h}]`)) return v;
    }
  }
  for (const h of lowerHints) {
    for (const [k, v] of Object.entries(flat)) {
      if (k.toLowerCase().includes(h) && v) return v;
    }
  }
  return null;
}

function tokenOverlap(a: string, b: string): number {
  const wordsA = new Set(
    a
      .split(/\W+/)
      .map((w) => w.toLowerCase())
      .filter((w) => w.length > 2)
  );
  const wordsB = b.split(/\W+/).map((w) => w.toLowerCase()).filter((w) => w.length > 2);
  let n = 0;
  for (const w of wordsB) {
    if (wordsA.has(w)) n += 1;
  }
  return n;
}

function matchQaForLabel(label: string, qaPairs: QAPair[]): string | null {
  const n = normalize(label);
  if (n.length < 4) return null;
  for (const qa of qaPairs) {
    const qn = normalize(qa.question);
    if (qn.length < 4) continue;
    const prefix = 48;
    if (n.includes(qn.slice(0, Math.min(prefix, qn.length))) || qn.includes(n.slice(0, Math.min(prefix, n.length)))) {
      return qa.answer;
    }
    const overlap = tokenOverlap(n, qn);
    const minWords = Math.min(12, qn.split(/\s+/).filter((w) => w.length > 2).length);
    if (overlap >= 4 || (minWords > 0 && overlap >= Math.max(3, Math.ceil(minWords * 0.2)))) {
      return qa.answer;
    }
  }
  return null;
}

/** Map free-text answer to the best <option> visible text. */
export function pickBestSelectOption(options: string[], desired: string): string | null {
  const raw = desired.trim();
  if (!raw) return null;
  const d = normalize(raw);
  for (const o of options) {
    if (normalize(o) === d) return o;
  }
  for (const o of options) {
    const on = normalize(o);
    if (on.includes(d) || d.includes(on)) return o;
  }
  const dWords = d.split(/\s+/).filter((w) => w.length > 2);
  let best: string | null = null;
  let bestScore = 0;
  for (const o of options) {
    const on = normalize(o);
    let score = 0;
    for (const w of dWords) {
      if (on.includes(w)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  if (bestScore >= 1 && best) return best;
  return null;
}

/** Interpret screening answers as yes/no for radio groups. */
export function parseBooleanFromAnswer(answer: string): boolean | null {
  const s = normalize(answer);
  if (!s) return null;
  if (/\bnever\b|n't been|not been|haven't|hasn't|did not|do not have|no,/.test(s)) {
    return false;
  }
  if (/\b(no|false|decline)\b/.test(s) && !/\b(yes|authorized to work)\b/.test(s)) {
    return false;
  }
  if (/\b(yes|true|authorized|agree|accept|have been|i have|already|previously|former employee)\b/.test(s)) {
    return true;
  }
  return null;
}

/**
 * Whether this specific radio option (label Yes/No/…) should be selected,
 * using group context + QA + resume boolean-ish keys.
 */
export function shouldCheckRadio(
  d: FieldDescriptor,
  flat: Record<string, string>,
  qaPairs: QAPair[]
): boolean | null {
  if (d.type !== "radio") return null;
  const ctx = (d.groupContext || d.label || "").trim();
  const qa = matchQaForLabel(ctx, qaPairs);
  let decision = qa ? parseBooleanFromAnswer(qa) : null;
  if (decision === null) {
    const v =
      findInFlat(flat, [
        d.name,
        "ciscoEmployee",
        "hasEmployeeId",
        "priorEmployee",
        "previouslyEmployed",
        "workedHereBefore"
      ]) || null;
    if (v) decision = parseBooleanFromAnswer(v);
  }
  if (decision === null) return null;

  const opt = normalize(d.label).replace(/[^a-z0-9\s]/g, "").trim();
  const optCompact = opt.replace(/\s+/g, "");

  if (optCompact === "yes" || opt === "y" || opt.startsWith("yes ")) return decision === true;
  if (optCompact === "no" || opt === "n" || opt.startsWith("no ")) return decision === false;

  if (/\byes\b/.test(opt) && !/\bno\b/.test(opt)) return decision === true;
  if (/\bno\b/.test(opt) && !/\byes\b/.test(opt)) return decision === false;

  return null;
}

/**
 * Resolve a value for a visible field using flattened resume + QA pairs + label/name heuristics.
 */
export function resolveFieldValue(
  d: FieldDescriptor,
  flat: Record<string, string>,
  qaPairs: QAPair[]
): string | null {
  const haystack = normalize(`${d.label} ${d.name} ${d.id} ${d.ariaLabel} ${d.placeholder}`);

  if (d.type === "email" || /e-?mail/.test(haystack)) {
    return findInFlat(flat, ["email", "emailAddress", "eMail", "contact.email", "contactEmail"]) || findInFlat(flat, ["mail"]);
  }

  if (d.type === "tel" || /phone|mobile|cell|telephone/.test(haystack)) {
    return findInFlat(flat, [
      "phone",
      "phoneNumber",
      "mobile",
      "cell",
      "telephone",
      "contact.phone",
      "contactPhone"
    ]);
  }

  if (d.type === "password") {
    return null;
  }

  if (/given\s*name|first\s*name|forename/.test(haystack)) {
    return findInFlat(flat, [
      "firstName",
      "givenName",
      "first_name",
      "given_name",
      "first",
      "legalFirstName",
      "preferredName",
      "name.first",
      "personal.firstName"
    ]);
  }

  if (/family\s*name|last\s*name|surname/.test(haystack)) {
    return findInFlat(flat, [
      "lastName",
      "familyName",
      "surname",
      "last_name",
      "family_name",
      "last",
      "legalLastName",
      "name.last",
      "personal.lastName"
    ]);
  }

  if (/middle\s*name|middle\s*initial/.test(haystack)) {
    return findInFlat(flat, ["middleName", "middle_name", "middleInitial", "middle"]);
  }

  if (/local\s*given|local\s*first/.test(haystack)) {
    return (
      findInFlat(flat, ["localGivenName", "localFirstName", "givenNameLocal", "firstNameLocal"]) ||
      findInFlat(flat, ["firstName", "givenName"])
    );
  }

  if (/local\s*family|local\s*last|local\s*surname/.test(haystack)) {
    return (
      findInFlat(flat, ["localFamilyName", "localLastName", "familyNameLocal", "lastNameLocal"]) ||
      findInFlat(flat, ["lastName", "familyName"])
    );
  }

  if (/address\s*line\s*1|street\s*address|address\s*1|street\s*1/.test(haystack)) {
    return findInFlat(flat, [
      "addressLine1",
      "address1",
      "street",
      "streetAddress",
      "address.line1",
      "location.street",
      "mailingAddress.line1"
    ]);
  }

  if (/address\s*line\s*2|apt|suite|unit/.test(haystack)) {
    return findInFlat(flat, ["addressLine2", "address2", "apartment", "suite", "unit"]);
  }

  if (/\bcity\b|town/.test(haystack)) {
    return findInFlat(flat, ["city", "town", "address.city", "location.city", "mailingAddress.city"]);
  }

  if (/\bstate\b|province|region/.test(haystack) && !/united\s*states/.test(haystack)) {
    return findInFlat(flat, ["state", "province", "region", "address.state", "location.state"]);
  }

  if (/zip|postal|post\s*code/.test(haystack)) {
    return findInFlat(flat, ["zip", "zipCode", "postalCode", "postal", "address.zip", "location.zip"]);
  }

  if (/\bcountry\b|nation/.test(haystack)) {
    return findInFlat(flat, ["country", "countryCode", "address.country", "location.country"]);
  }

  if (/linkedin|git|github|portfolio|website|url/.test(haystack)) {
    return findInFlat(flat, [
      "linkedin",
      "linkedinUrl",
      "linkedIn",
      "github",
      "githubUrl",
      "website",
      "portfolio",
      "url",
      "personalWebsite"
    ]);
  }

  if (d.tag === "TEXTAREA" || (d.tag === "INPUT" && /summary|cover|description|message|comments|additional/.test(haystack))) {
    return findInFlat(flat, ["summary", "about", "bio", "description", "coverLetter", "objective", "profile"]);
  }

  if (d.tag === "SELECT" && d.options && d.options.length > 0) {
    const country = findInFlat(flat, ["country"]);
    const state = findInFlat(flat, ["state"]);
    if (/country/.test(haystack) && country) {
      const match = d.options.find(
        (o) =>
          normalize(o).includes(normalize(country)) || normalize(country).includes(normalize(o))
      );
      if (match) return match;
    }
    if (/state|province/.test(haystack) && state) {
      const match = d.options.find(
        (o) =>
          normalize(o).includes(normalize(state)) || normalize(state).includes(normalize(o))
      );
      if (match) return match;
    }

    if (
      /hear|heard|source|referral|how\s*did|discover|found\s*(this|us|job)|job\s*board|where\s*did/.test(
        haystack
      )
    ) {
      const src = findInFlat(flat, [
        "howDidYouHear",
        "heardAbout",
        "referralSource",
        "jobSource",
        "applicationSource",
        "jobBoard",
        "source"
      ]);
      if (src) {
        const m = pickBestSelectOption(d.options, src);
        if (m) return m;
      }
    }

    const qaSel = matchQaForLabel(d.label || d.ariaLabel || d.placeholder, qaPairs);
    if (qaSel) {
      const m = pickBestSelectOption(d.options, qaSel);
      if (m) return m;
    }
  }

  const qa = matchQaForLabel(d.label || d.ariaLabel || d.placeholder, qaPairs);
  if (qa && d.type === "checkbox") {
    const lower = qa.toLowerCase();
    if (lower.includes("yes") || lower.includes("agree") || lower.includes("accept")) return "__check__";
    return null;
  }

  if (qa && d.tag !== "SELECT" && d.type !== "checkbox" && d.type !== "radio") {
    return qa;
  }

  for (const hint of [d.name, d.id, d.ariaLabel]) {
    if (!hint || hint.length < 2) continue;
    const direct = findInFlat(flat, [hint]);
    if (direct) return direct;
  }

  return null;
}
