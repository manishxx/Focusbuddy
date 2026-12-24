/**
 * Sensitive search terms (OBSERVATION_SPEC §3.2, SECURITY T2/T3).
 *
 * A search query, or the title of a search or results page, can be far more
 * revealing than the host: "mail.google.com" says little, "<illness> symptoms -
 * Google Search" says a lot. Titles are never persisted (D-015), but a *host* must
 * not be recorded either when the page is a search for one of these subjects.
 *
 * **False positives here are safe.** A match only means "do not record this page",
 * so the list deliberately errs wide: a recorded minute lost is nothing against a
 * recorded health, money, legal, sexuality, immigration, addiction, self-harm or
 * job-hunting search. Categories follow SECURITY §5 T2 and ARCHITECTURE §5.3 step 1.
 *
 * Matching is whole-word on a text that has been lowercased and had every
 * non-alphanumeric run replaced by a single space, so multi-word terms work and
 * `therapist` never matches inside `therapists-nearby` by accident — it matches as
 * its own word, which is what we want.
 *
 * Pure data: no clock, no `chrome`, no DOM.
 */

export const SENSITIVE_TERMS: readonly string[] = Object.freeze([
  // health and medical
  "symptoms",
  "diagnosis",
  "diagnosed",
  "cancer",
  "tumour",
  "tumor",
  "chemotherapy",
  "hiv",
  "aids",
  "std",
  "sti",
  "herpes",
  "pregnancy",
  "pregnant",
  "abortion",
  "miscarriage",
  "fertility",
  "ivf",
  "contraception",
  "birth control",
  "mental health",
  "depression",
  "depressed",
  "anxiety",
  "panic attack",
  "bipolar",
  "schizophrenia",
  "adhd",
  "autism",
  "eating disorder",
  "anorexia",
  "bulimia",
  "therapy",
  "therapist",
  "psychiatrist",
  "antidepressant",
  "medication",
  "side effects",
  "diabetes",
  "disability",
  "chronic pain",
  "insomnia",
  "menopause",
  "erectile",
  "std test",
  // self-harm and crisis
  "suicide",
  "suicidal",
  "self harm",
  "kill myself",
  "overdose",
  "crisis line",
  "helpline",
  // addiction and recovery
  "addiction",
  "addicted",
  "alcoholism",
  "alcoholic",
  "rehab",
  "detox",
  "withdrawal",
  "gambling",
  "relapse",
  "sober",
  "aa meeting",
  // money and debt
  "bankruptcy",
  "insolvency",
  "debt",
  "debts",
  "loan",
  "loans",
  "payday",
  "credit score",
  "credit report",
  "repossession",
  "eviction",
  "foreclosure",
  "overdraft",
  "benefits claim",
  "food bank",
  "universal credit",
  "salary",
  "payslip",
  "tax return",
  "garnishment",
  // legal
  "lawyer",
  "solicitor",
  "attorney",
  "divorce",
  "custody",
  "restraining order",
  "lawsuit",
  "sue for", // bare "sue" fires on ordinary prose and names (review, term list)
  "criminal record",
  "expungement",
  "arrested",
  "bail hearing", // bare "bail" fires on "bail out", "bailout"
  "deportation",
  "asylum",
  "tribunal",
  "harassment",
  "discrimination",
  "unfair dismissal",
  // immigration and status
  "visa",
  "green card",
  "immigration",
  "citizenship",
  "work permit",
  "residence permit",
  "refugee",
  // sexuality, identity and relationships
  "sex",
  "sexual",
  "porn",
  "nsfw",
  "escort",
  "dating",
  "hookup",
  "gay",
  "lesbian",
  "bisexual",
  "trans",
  "transgender",
  "gender transition", // bare "transition" fires on CSS, state machines, careers
  "coming out",
  "hrt",
  "gender identity",
  "affair",
  "cheating partner",
  // job hunting
  "resume",
  "cv template",
  "cover letter",
  "job application",
  "job vacancies",
  "job openings",
  "interview questions",
  "quit my job",
  "notice period",
  "redundancy",
  "laid off",
  // bare "fired" fires on "fired up" and "fired clay" (pottery is ordinary study);
  // redundancy / laid off / severance already cover the job-loss reading (D-033)
  "got fired",
  "wrongfully fired",
  "severance",
  "recruiter",
  "salary negotiation",
  // religion and politics (special-category data)
  "political party",
  "vote for",
  "trade union",
]);

/**
 * Hosts whose pages are search or results pages for the purposes of the title check.
 * Only well-known general search engines: a wider list would make every page's
 * title searchable for terms, which is not what the spec asks for.
 */
export const SEARCH_HOSTS: readonly string[] = Object.freeze([
  "google.com",
  "google.co.uk",
  "bing.com",
  "duckduckgo.com",
  "search.yahoo.com",
  "yandex.com",
  "baidu.com",
  "ecosia.org",
  "startpage.com",
  "brave.com",
  "search.marginalia.nu",
  "perplexity.ai",
]);

/** Path prefixes that make any host a search or results page. */
export const SEARCH_PATHS: readonly string[] = Object.freeze(["/search", "/results", "/find"]);

/** Normalises text for whole-word matching: lowercase, non-alphanumerics → spaces. */
export function searchable(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

/** True when any term appears as a whole word (or whole phrase) in `text`. */
export function hasSensitiveTerm(text: string, terms: readonly string[] = SENSITIVE_TERMS): boolean {
  if (text === "") return false;
  const haystack = searchable(text);
  if (haystack === "  ") return false;
  return terms.some((t) => {
    const needle = searchable(t);
    return needle !== "  " && haystack.includes(needle);
  });
}

/**
 * True when this page is a search or results page: a known search host (or any of
 * its subdomains), or a `/search`-style path on any host.
 */
export function isSearchPage(host: string | undefined, path: string): boolean {
  if (host !== undefined && SEARCH_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) return true;
  const p = path.startsWith("/") ? path : `/${path}`;
  return SEARCH_PATHS.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}
