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

test("PolarLicenseManager activates, avoids duplicate slot burn, supports 14-day offline grace & HPC login-node rotation, and caches revocation", async () => {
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
    machineId: "hpc-login-01",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: mockFetch,
    now: () => clock,
  });

  // 1. Free by default
  assert.equal((await mgr.validate()).isPro, false);

  // 2. Activate succeeds
  const act = await mgr.activate("SEQLENS-TEST-KEY");
  assert.equal(act.isPro, true);
  assert.equal(act.activationId, "act-123");

  // 3. Re-activating the SAME key on the same machine MUST call /validate, NOT burn a second /activate slot
  const activateCountBefore = calls.filter((c) => c.endsWith("/activate")).length;
  const react = await mgr.activate("SEQLENS-TEST-KEY");
  assert.equal(react.isPro, true);
  assert.equal(calls.filter((c) => c.endsWith("/activate")).length, activateCountBefore);

  // 4. Shared-home HPC login02 rotation offline 5 days later stays Pro via offline grace window
  const mgrNode2 = new PolarLicenseManager({
    storage,
    machineId: "hpc-login-02",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: mockFetch,
    now: () => clock,
  });
  clock += 5 * 24 * 60 * 60 * 1000;
  mode = "offline";
  const offlineOk = await mgrNode2.validate();
  assert.equal(offlineOk.isPro, true);
  assert.equal(offlineOk.source, "offline-grace");

  // 5. Past 14-day offline grace while still offline -> drops to Free
  clock += OFFLINE_GRACE_MS + 1000;
  assert.equal((await mgrNode2.validate()).isPro, false);

  // 6. Explicit server revocation -> revokes AND caches invalid status (no repeated network hammering)
  clock = 1_750_000_000_000 + 2 * 24 * 60 * 60 * 1000;
  mode = "ok";
  await mgr.activate("SEQLENS-TEST-KEY");
  mode = "revoked";
  assert.equal((await mgr.validate(true)).isPro, false);
  const callsAfterRevoke = calls.length;
  assert.equal((await mgr.validate(false)).isPro, false);
  assert.equal(calls.length, callsAfterRevoke, "Revoked key should not re-hit network on every file open");
});

test("PolarLicenseManager handles offline activate, activation-limit 403, timeout abort, and offline deactivate gracefully", async () => {
  const storage = createMemoryStorage();

  // 1. Offline activate does not throw unhandled exception
  const offlineMgr = new PolarLicenseManager({
    storage,
    machineId: "airgapped",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: (async () => { throw new Error("network down"); }) as unknown as typeof fetch,
  });
  const offAct = await offlineMgr.activate("SEQLENS-KEY");
  assert.equal(offAct.isPro, false);
  assert.match(offAct.message, /Could not reach api\.polar\.sh/i);

  // 2. 403 activation limit gives actionable Customer Portal guidance
  const limitMgr = new PolarLicenseManager({
    storage,
    machineId: "box4",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: (async () =>
      new Response(JSON.stringify({ detail: "Activation limit reached" }), { status: 403 })
    ) as unknown as typeof fetch,
  });
  const limRes = await limitMgr.activate("SEQLENS-KEY");
  assert.equal(limRes.isPro, false);
  assert.match(limRes.message, /Customer Portal/i);

  // 3. Timeout aborts hanging DROP-firewall fetch cleanly
  const hangMgr = new PolarLicenseManager({
    storage,
    machineId: "hpc-drop",
    orgId: "11111111-2222-3333-4444-555555555555",
    timeoutMs: 60,
    fetchImpl: (async (_u: string | URL, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        const keepAlive = setTimeout(() => rej(new Error("mock hang expired")), 5000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(keepAlive);
          rej(new Error("aborted by timeout"));
        });
      })
    ) as unknown as typeof fetch,
  });
  const t0 = Date.now();
  const hangRes = await hangMgr.activate("SEQLENS-KEY");
  assert.equal(hangRes.isPro, false);
  assert.ok(Date.now() - t0 < 500, "Timeout abort must return quickly");

  // 4. Offline deactivate clears local key and reports remoteDeactivated=false
  const okStorage = createMemoryStorage();
  let dropNet = false;
  const deactMgr = new PolarLicenseManager({
    storage: okStorage,
    machineId: "box1",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: (async () => {
      if (dropNet) throw new Error("offline");
      return new Response(JSON.stringify({ id: "act-9", license_key: { status: "granted" } }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  await deactMgr.activate("SEQLENS-KEY");
  dropNet = true;
  const deactOut = await deactMgr.deactivate();
  assert.equal(deactOut.remoteDeactivated, false);
  assert.equal((await deactMgr.validate()).isPro, false);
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

test("Regression: proxy/WAF 403 or 422 on /validate keeps Pro via grace instead of revoking; 404 still revokes", async () => {
  const storage = createMemoryStorage();
  let validateStatus = 200;
  const mgr = new PolarLicenseManager({
    storage,
    machineId: "uni-laptop",
    orgId: "11111111-2222-3333-4444-555555555555",
    now: () => 1_750_000_000_000 + (validateStatus === 200 ? 0 : 2 * 24 * 60 * 60 * 1000),
    fetchImpl: (async (url: string | URL) => {
      if (String(url).endsWith("/activate")) {
        return new Response(JSON.stringify({ id: "act-1", license_key: { status: "granted" } }), { status: 200 });
      }
      if (validateStatus !== 200) return new Response("<html>Forbidden by proxy</html>", { status: validateStatus });
      return new Response(JSON.stringify({ status: "granted" }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  assert.equal((await mgr.activate("SEQLENS-KEY")).isPro, true);
  for (const s of [403, 422]) {
    validateStatus = s;
    const r = await mgr.validate();
    assert.equal(r.isPro, true, `HTTP ${s} must not revoke a paid license`);
    assert.equal(r.source, "offline-grace");
  }
  validateStatus = 200;
  assert.equal((await mgr.validate(true)).isPro, true);
});

test("Regression: non-limit 403 on /activate shows the server reason, not 'Activation limit reached'", async () => {
  const mgr = new PolarLicenseManager({
    storage: createMemoryStorage(),
    machineId: "box",
    orgId: "11111111-2222-3333-4444-555555555555",
    fetchImpl: (async () =>
      new Response(JSON.stringify({ error: "NotPermitted", detail: "License key is no longer active." }), { status: 403 })
    ) as unknown as typeof fetch,
  });
  const r = await mgr.activate("SEQLENS-KEY");
  assert.equal(r.isPro, false);
  assert.doesNotMatch(r.message, /limit/i);
  assert.match(r.message, /no longer active/);
});

test("Regression: offline (DROP firewall) only the first file open waits for the timeout, later opens use the grace cache", async () => {
  let clock = 1_750_000_000_000;
  let calls = 0;
  let online = true;
  const mgr = new PolarLicenseManager({
    storage: createMemoryStorage(),
    machineId: "hpc",
    orgId: "11111111-2222-3333-4444-555555555555",
    now: () => clock,
    fetchImpl: (async (url: string | URL) => {
      calls += 1;
      if (!online) throw new Error("timeout");
      if (String(url).endsWith("/activate")) {
        return new Response(JSON.stringify({ id: "act-1", license_key: { status: "granted" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: "granted" }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  assert.equal((await mgr.activate("SEQLENS-KEY")).isPro, true);
  online = false;
  clock += 2 * 24 * 60 * 60 * 1000;
  const before = calls;
  assert.equal((await mgr.validate()).isPro, true);
  assert.equal((await mgr.validate()).isPro, true);
  assert.equal((await mgr.validate()).isPro, true);
  assert.equal(calls - before, 1, "only one network attempt per 15 minutes while offline");
  clock += 16 * 60 * 1000;
  await mgr.validate();
  assert.equal(calls - before, 2);
  clock += OFFLINE_GRACE_MS;
  assert.equal((await mgr.validate()).isPro, false, "grace limit unchanged");
});
