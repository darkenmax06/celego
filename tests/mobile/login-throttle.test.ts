import { expect, it } from "vitest";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "@/lib/login-throttle";

const from = (address: string) => new Request("http://localhost", { headers: { "x-forwarded-for": address } });
const fail = (address: string, email: string, times: number, now: number) => {
  for (let i = 0; i < times; i += 1) recordLoginFailure(from(address), email, now);
};

it("blocks guessing one account, only from that address and only for a while", () => {
  fail("1.1.1.1", "a@x.com", 7, 0);
  expect(isLoginBlocked(from("1.1.1.1"), "a@x.com", 1)).toBe(false);
  fail("1.1.1.1", "a@x.com", 1, 0);
  expect(isLoginBlocked(from("1.1.1.1"), "a@x.com", 1)).toBe(true);
  expect(isLoginBlocked(from("2.2.2.2"), "a@x.com", 1)).toBe(false);
  expect(isLoginBlocked(from("1.1.1.1"), "a@x.com", 15 * 60_000)).toBe(false);
});

it("blocks one address that tries many accounts", () => {
  for (let i = 0; i < 40; i += 1) fail("3.3.3.3", `user${i}@x.com`, 1, 0);
  expect(isLoginBlocked(from("3.3.3.3"), "new@x.com", 1)).toBe(true);
});

it("forgets the failures after a good password", () => {
  fail("4.4.4.4", "b@x.com", 8, 0);
  clearLoginFailures(from("4.4.4.4"), "b@x.com");
  expect(isLoginBlocked(from("4.4.4.4"), "b@x.com", 1)).toBe(false);
});
