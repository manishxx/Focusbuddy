/** The relevance classifier (CLASSIFIER_SPEC, ARCHITECTURE §5.3): pure, total, no AI. */
export { CLASSIFY_FAILED_DIAG, classifyPage, matchAllowedHost } from "./classify";
export {
  COMMON_TITLE_WORDS,
  DISTRACTION_HOSTS,
  DISTRACTION_PHRASES,
  DISTRACTION_PHRASE_TOKENS,
  STRONG_DISTRACTION_PHRASES,
  STRONG_PHRASE_TOKENS,
  WEAK_DISTRACTION_PHRASES,
  WEAK_PHRASE_TOKENS,
  isDistractionHost,
  matchesDistractionPhrase,
  phraseAuthoringErrors,
} from "./distraction";
export {
  PACK_REGISTRY_BYTE_LIMIT,
  PACK_TERM_LIMIT,
  TOPIC_PACKS,
  packRegistryErrors,
  registryBytes,
  selectPacks,
  utf8Length,
} from "./packs";
export type { TopicPack } from "./packs";
export { buildTopicContext } from "./topic";
export type { TopicContext } from "./topic";
export {
  KEEP_SHORT_DIGITS,
  MIN_TOKEN_CHARS,
  STOPWORDS,
  TOKENISE_MAX_CHARS,
  hasAllTokens,
  hasAnyPhrase,
  hasPhrase,
  hasToken,
  keepsLength,
  stem,
  tokenSet,
  tokenise,
} from "./tokens";
export type { Classification } from "../observation/types";
