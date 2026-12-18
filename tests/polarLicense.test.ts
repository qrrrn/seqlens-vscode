import test from "node:test";
import assert from "node:assert/strict";
import { OFFLINE_GRACE_MS, PolarLicenseManager, type LicenseStorage } from "../src/licensing/polarLicense.js";

function createMemoryStorage(): LicenseStorage {
  const secrets = new Map<string, string>();
  const state = new Map<string, unknown>();
  return {
    async getSecret(k) { return secrets.get(k); },
    async setSecret(k, v) { secrets.set(k, v); },
    async deleteSecret(k) { secrets.delete(k); },
    getState<T>(k: string) { return state.get(k) as T | undefined; },
    async setState<T>(k: string, v: T | undefined) {
      if (v === undefined) state.delete(k);
      else state.set(k, v);
    },
  };
}

test("PolarLicenseManager activates, caches offline grace for 14 days, revokes on 404, and deactivates", async () => {
  const storage = createMemoryStorage();
  let clock = 1_750_000_000_000;
  let mode: "ok" | "offline" | "revoked" = "ok";
  const calls: string[] = [];

  const mockFetch = (async (url: string | URL) => {
    calls.push(String(url));
    if (mode === "offline") throw new Error("ENOTFOUND api.polar.sh");
    if (String(url).endsWith("/activate")) {
      return new Response(
        JSON.stringify({ id: "act-123", license_key: { status: "granted", expires_at: null } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (String(url).endsWith("/validate")) {
      if (mode === "revoked") return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
      return new Response(JSON.stringify({ status: "granted", expires_at: null }), { status: 200 });
    }
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;

  const mgr = new PolarLicenseManager({
    storage,
    machineId: "hpc-node-01",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: mockFetch,
    now: () => clock,
  });

  // 1. Free by default
  const initial = await mgr.validate();
  assert.equal(initial.isPro, false);

  // 2. Activate succeeds
  const act = await mgr.activate("SEQLENS-TEST-KEY");
  assert.equal(act.isPro, true);
  assert.equal(act.activationId, "act-123");

  // 3. Offline HPC session 5 days later stays Pro via offline grace window
  clock += 5 * 24 * 60 * 60 * 1000;
  mode = "offline";
  const offlineOk = await mgr.validate();
  assert.equal(offlineOk.isPro, true);
  assert.equal(offlineOk.source, "offline-grace");

  // 4. Past 14-day offline grace while still offline -> drops to Free
  clock += OFFLINE_GRACE_MS + 1000;
  const expiredGrace = await mgr.validate();
  assert.equal(expiredGrace.isPro, false);

  // 5. Explicit server revocation -> immediately revokes Pro
  clock = 1_750_000_000_000 + 2 * 24 * 60 * 60 * 1000;
  mode = "ok";
  await mgr.activate("SEQLENS-TEST-KEY");
  mode = "revoked";
  const revoked = await mgr.validate(true);
  assert.equal(revoked.isPro, false);

  // 6. Deactivate clears stored key
  mode = "ok";
  await mgr.activate("SEQLENS-TEST-KEY");
  await mgr.deactivate();
  const afterDeact = await mgr.validate();
  assert.equal(afterDeact.isPro, false);
  assert.ok(calls.some((c) => c.endsWith("/deactivate")));
});

test("PolarLicenseManager refuses activation when placeholder org ID is unconfigured", async () => {
  const mgr = new PolarLicenseManager({
    storage: createMemoryStorage(),
    machineId: "dev-box",
    orgId: "REPLACE_WITH_YOUR_POLAR_ORGANIZATION_ID",
  });
  const res = await mgr.activate("SEQLENS-ANY");
  assert.equal(res.isPro, false);
  assert.equal(res.source, "unconfigured");
});
