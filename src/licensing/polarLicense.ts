import crypto from "node:crypto";

export const DEFAULT_POLAR_API_BASE = "https://api.polar.sh/v1/customer-portal/license-keys";
/** Replace with your real Polar.sh Organization ID (Settings -> Identifiers) before publishing Pro. */
export const DEFAULT_POLAR_ORG_ID = "REPLACE_WITH_YOUR_POLAR_ORGANIZATION_ID";
export const OFFLINE_GRACE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days offline grace for HPC / air-gapped work

export interface LicenseCache {
  status: "active" | "invalid";
  validatedAt: number;
  activationId?: string;
  keyHash: string;
  machineHash: string;
  expiresAt?: string | null;
}

export interface LicenseCheckResult {
  isPro: boolean;
  source: "online" | "offline-grace" | "none" | "unconfigured";
  message: string;
  activationId?: string;
  expiresAt?: string | null;
}

export interface LicenseStorage {
  getSecret(key: string): Promise<string | undefined>;
  setSecret(key: string, val: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  getState<T>(key: string): T | undefined;
  setState<T>(key: string, val: T | undefined): Promise<void>;
}

const SECRET_LICENSE_KEY = "seqlens.pro.licenseKey";
const STATE_CACHE_KEY = "seqlens.pro.licenseCache";

function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export class PolarLicenseManager {
  private readonly orgId: string;
  private readonly apiBase: string;
  private readonly machineId: string;
  private readonly storage: LicenseStorage;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(opts: {
    storage: LicenseStorage;
    machineId: string;
    orgId?: string;
    apiBase?: string;
    fetchImpl?: typeof fetch;
    now?: () => number;
  }) {
    this.storage = opts.storage;
    this.machineId = opts.machineId;
    this.orgId = opts.orgId ?? DEFAULT_POLAR_ORG_ID;
    this.apiBase = (opts.apiBase ?? DEFAULT_POLAR_API_BASE).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? (() => Date.now());
  }

  isOrganizationConfigured(): boolean {
    return Boolean(this.orgId && !this.orgId.startsWith("REPLACE_WITH_"));
  }

  /**
   * Activates a Polar.sh license key on this machine via the public Customer Portal API
   * (no secret token required inside the extension).
   */
  async activate(rawKey: string, label = "VS Code"): Promise<LicenseCheckResult> {
    const key = rawKey.trim();
    if (!key) {
      return { isPro: false, source: "none", message: "License key cannot be empty." };
    }
    if (!this.isOrganizationConfigured()) {
      return {
        isPro: false,
        source: "unconfigured",
        message: "Polar Organization ID is not configured in this build yet.",
      };
    }

    const res = await this.fetchImpl(`${this.apiBase}/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        key,
        organization_id: this.orgId,
        label,
        meta: { machineHash: sha256(this.machineId).slice(0, 16) },
      }),
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { detail?: string };
        if (body?.detail) detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
      } catch {
        // ignore JSON parse failure on non-JSON error
      }
      return { isPro: false, source: "online", message: `License activation rejected: ${detail}` };
    }

    const payload = (await res.json()) as {
      id?: string;
      license_key?: { status?: string; expires_at?: string | null };
    };
    const status = payload.license_key?.status ?? "granted";
    if (status !== "granted") {
      return { isPro: false, source: "online", message: `License key is not active (status: ${status}).` };
    }

    const activationId = payload.id;
    await this.storage.setSecret(SECRET_LICENSE_KEY, key);
    await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, {
      status: "active",
      validatedAt: this.now(),
      activationId,
      keyHash: sha256(key),
      machineHash: sha256(this.machineId),
      expiresAt: payload.license_key?.expires_at ?? null,
    });

    return {
      isPro: true,
      source: "online",
      message: "SeqLens Pro license activated.",
      activationId,
      expiresAt: payload.license_key?.expires_at ?? null,
    };
  }

  /**
   * Validates the stored license key. Uses a 14-day machine-bound offline grace cache
   * so HPC Remote-SSH sessions without internet access keep working smoothly.
   * Explicit server revocations (404/403/status!=granted) immediately revoke Pro.
   */
  async validate(forceOnline = false): Promise<LicenseCheckResult> {
    const key = await this.storage.getSecret(SECRET_LICENSE_KEY);
    if (!key) {
      return { isPro: false, source: "none", message: "Free mode (no Pro license key installed)." };
    }
    if (!this.isOrganizationConfigured()) {
      return {
        isPro: false,
        source: "unconfigured",
        message: "Polar Organization ID is not configured in this build.",
      };
    }

    const cache = this.storage.getState<LicenseCache>(STATE_CACHE_KEY);
    const cacheValidForMachine =
      cache &&
      cache.status === "active" &&
      cache.keyHash === sha256(key) &&
      cache.machineHash === sha256(this.machineId) &&
      this.now() - cache.validatedAt < OFFLINE_GRACE_MS &&
      (!cache.expiresAt || Date.parse(cache.expiresAt) > this.now());

    // Avoid network latency on every file open if recently validated (< 24h)
    const freshEnough = cacheValidForMachine && !forceOnline && this.now() - cache.validatedAt < 24 * 60 * 60 * 1000;
    if (freshEnough) {
      return {
        isPro: true,
        source: "offline-grace",
        message: "SeqLens Pro active (cached).",
        activationId: cache.activationId,
        expiresAt: cache.expiresAt,
      };
    }

    try {
      const res = await this.fetchImpl(`${this.apiBase}/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          key,
          organization_id: this.orgId,
          ...(cache?.activationId ? { activation_id: cache.activationId } : {}),
        }),
      });

      if (res.status === 404 || res.status === 403 || res.status === 422) {
        await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, undefined);
        return { isPro: false, source: "online", message: "License key is invalid, expired, or revoked." };
      }

      if (!res.ok) {
        throw new Error(`Polar API temporary HTTP ${res.status}`);
      }

      const payload = (await res.json()) as { status?: string; expires_at?: string | null };
      if (payload.status !== "granted") {
        await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, undefined);
        return { isPro: false, source: "online", message: `License key status: ${payload.status ?? "unknown"}.` };
      }

      await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, {
        status: "active",
        validatedAt: this.now(),
        activationId: cache?.activationId,
        keyHash: sha256(key),
        machineHash: sha256(this.machineId),
        expiresAt: payload.expires_at ?? null,
      });

      return {
        isPro: true,
        source: "online",
        message: "SeqLens Pro active (verified online).",
        activationId: cache?.activationId,
        expiresAt: payload.expires_at ?? null,
      };
    } catch {
      if (cacheValidForMachine) {
        return {
          isPro: true,
          source: "offline-grace",
          message: "SeqLens Pro active (offline grace window).",
          activationId: cache.activationId,
          expiresAt: cache.expiresAt,
        };
      }
      return {
        isPro: false,
        source: "online",
        message: "Could not verify license online and offline grace window expired.",
      };
    }
  }

  async deactivate(): Promise<void> {
    const key = await this.storage.getSecret(SECRET_LICENSE_KEY);
    const cache = this.storage.getState<LicenseCache>(STATE_CACHE_KEY);
    if (key && cache?.activationId && this.isOrganizationConfigured()) {
      try {
        await this.fetchImpl(`${this.apiBase}/deactivate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            key,
            organization_id: this.orgId,
            activation_id: cache.activationId,
          }),
        });
      } catch {
        // Best-effort remote deactivation; always clear local credentials
      }
    }
    await this.storage.deleteSecret(SECRET_LICENSE_KEY);
    await this.storage.setState(STATE_CACHE_KEY, undefined);
  }
}
