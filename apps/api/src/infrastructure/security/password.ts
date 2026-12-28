import argon2 from 'argon2';

/** Hashes and verifies passwords. An interface so services can be tested without argon2. */
export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(hash: string, plain: string): Promise<boolean>;
}

/** Argon2id with the library's recommended defaults (OWASP password storage guidance). */
export const argon2Hasher: PasswordHasher = {
  hash: (plain) => argon2.hash(plain, { type: argon2.argon2id }),
  verify: async (hash, plain) => {
    try {
      return await argon2.verify(hash, plain);
    } catch {
      return false; // a malformed hash is a failed login, not a server error
    }
  },
};
