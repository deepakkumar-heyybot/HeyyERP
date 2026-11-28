// Passwords are hashed with Argon2id (BRD 9.4), using the one built into Node. Hashes written
// before that (Better Auth's scrypt) still verify, and are replaced at the next successful sign-in.
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { verifyPassword as verifyScrypt } from "better-auth/crypto";

const derive = promisify(argon2);
// OWASP's minimum for Argon2id: 19 MiB of memory, 2 passes, 1 lane.
const COST = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const plain = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

export const isArgon2 = (stored: string) => stored.startsWith("$argon2id$");

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const tag = await derive("argon2id", { message: password.normalize("NFKC"), nonce, ...COST });
  return `$argon2id$v=19$m=${COST.memory},t=${COST.passes},p=${COST.parallelism}$${plain(nonce)}$${plain(tag)}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  if (!isArgon2(hash)) return verifyScrypt({ hash, password });
  const found = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(hash);
  if (!found) return false;
  const [, memory, passes, parallelism, nonce, tag] = found;
  const expected = Buffer.from(tag!, "base64");
  const actual = await derive("argon2id", {
    message: password.normalize("NFKC"),
    nonce: Buffer.from(nonce!, "base64"),
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
    tagLength: expected.length,
  });
  return timingSafeEqual(actual, expected);
}
