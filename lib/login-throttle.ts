const WINDOW_MS = 15 * 60_000;
const MAX_PER_ACCOUNT = 8;
const MAX_PER_ADDRESS = 40;

// shortcut: counted in memory, so a restart clears it; move it to the database if Celego runs in more than one process.
const failures = new Map<string, number[]>();

function recent(key: string, now: number) {
  const times = (failures.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
  if (times.length) failures.set(key, times);
  else failures.delete(key);
  return times;
}

/** The address counts with the account, so a stranger cannot lock a messenger out of their own phone. */
function keys(request: Request, email: string) {
  const address = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return { account: `${address}|${email}`, address };
}

export function isLoginBlocked(request: Request, email: string, now = Date.now()) {
  const { account, address } = keys(request, email);
  return recent(account, now).length >= MAX_PER_ACCOUNT || recent(address, now).length >= MAX_PER_ADDRESS;
}

export function recordLoginFailure(request: Request, email: string, now = Date.now()) {
  // Old entries of other people go too, so the map cannot grow forever.
  for (const key of [...failures.keys()]) recent(key, now);
  const { account, address } = keys(request, email);
  for (const key of [account, address]) failures.set(key, [...recent(key, now), now]);
}

export function clearLoginFailures(request: Request, email: string) {
  failures.delete(keys(request, email).account);
}
