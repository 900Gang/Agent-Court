import { API_KEY_PREFIX, API_KEY_RANDOM_LENGTH } from "@/lib/config/constants";
import { computeKeyChecksum } from "@/lib/auth/apiKey";

const FILLER = "A1";

/**
 * A well-formed API key for tests: the prefix, 32 base62 characters and the correct checksum. The same seed always gives
 * the same key. The seed is repeated or cut to 32 characters, so it should be letters and digits only. With no seed the
 * random part is "A1" repeated. Never a real key: nothing in the database matches it unless a test stores it.
 */
export function makeValidKey(seed: string = FILLER): string {
  const unit = seed.length > 0 ? seed : FILLER;
  const random = unit.repeat(Math.ceil(API_KEY_RANDOM_LENGTH / unit.length)).slice(0, API_KEY_RANDOM_LENGTH);
  return `${API_KEY_PREFIX}${random}${computeKeyChecksum(random)}`;
}
