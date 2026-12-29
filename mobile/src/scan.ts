import * as Crypto from "expo-crypto";
import type { Assignment, Verification } from "./state";

/** The phone only has a salted hash of each number, made the same way by the server. */
async function matches(digits: string, token: Verification) {
  const hash = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${token.salt}:${digits}`,
  );
  return hash.toLowerCase() === token.hash.toLowerCase();
}

/** Assigned cards whose number is the one in the barcode. */
export async function findScanned(code: string, assignments: Assignment[]) {
  const digits = code.replace(/\D/g, "");
  if (!digits) return [];
  const found = await Promise.all(assignments.map((item) => matches(digits, item.scanVerification)));
  return assignments.filter((_, index) => found[index]);
}
