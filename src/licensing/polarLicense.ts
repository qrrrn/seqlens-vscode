import crypto from "node:crypto";

export const DEFAULT_POLAR_API_BASE = "https://api.polar.sh/v1/customer-portal/license-keys";
/** Polar.sh Organization ID for seqlens-tools (Settings -> Identifiers). */
export const DEFAULT_POLAR_ORG_ID = "09a2d753-04fb-4b9b-ab66-62e61ee00a0d";
export const OFFLINE_GRACE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days offline grace for HPC / air-gapped work
const DEFAULT_HTTP_TIMEOUT_MS = 6000;
const OFFLINE_RETRY_MS = 15 * 60 * 1000;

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
  private readonly timeoutMs: number;
  private offlineUntil = 0;

  constructor(opts: {
    storage: LicenseStorage;
    machineId: string;
    orgId?: string;
    apiBase?: string;
    fetchImpl?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
  }) {
    this.storage = opts.storage;
    this.machineId = opts.machineId;
    this.orgId = opts.orgId ?? DEFAULT_POLAR_ORG_ID;
    this.apiBase = (opts.apiBase ?? DEFAULT_POLAR_API_BASE).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? (() => Date.now());
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  }

  isOrganizationConfigured(): boolean {
    return Boolean(this.orgId && !this.orgId.startsWith("REPLACE_WITH_"));
  }

  private async postJson(endpoint: string, body: Record<string, unknown>): Promise<Response> {
    return this.fetchImpl(`${this.apiBase}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  /**
   * Activates a Polar.sh license key on this machine via the public Customer Portal API.
   * Skips re-activating an already active key on this same machine to avoid burning activation slots.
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

    // Avoid burning a second Polar device slot if the exact same key is already activated here
    const existingCache = this.storage.getState<LicenseCache>(STATE_CACHE_KEY);
    if (
      existingCache?.status === "active" &&
      existingCache.keyHash === sha256(key) &&
      existingCache.machineHash === sha256(this.machineId) &&
      existingCache.activationId
    ) {
      await this.storage.setSecret(SECRET_LICENSE_KEY, key);
      return this.validate(true);
    }

    let res: Response;
    try {
      res = await this.postJson("/activate", {
        key,
        organization_id: this.orgId,
        label,
        meta: { machineHash: sha256(this.machineId).slice(0, 16) },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isPro: false,
        source: "online",
        message: `Could not reach api.polar.sh to activate key (${msg}). Check internet/proxy access and try again.`,
      };
    }

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { detail?: unknown; error?: string };
        if (body?.detail) {
          detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
        } else if (body?.error) {
          detail = body.error;
        }
      } catch {
        // ignore JSON parse failure on non-JSON error
      }
      if (/limit/i.test(detail)) {
        return {
          isPro: false,
          source: "online",
          message: `Activation limit reached (${detail}). Deactivate an old machine in your Polar Customer Portal and retry.`,
        };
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
   * Validates the stored license key with a 6s network timeout and a 14-day offline grace cache
   * so air-gapped or DROP-firewalled HPC Remote-SSH clusters never hang on file open.
   * Only 404 (key/activation gone) or status!=granted revokes; 403/422/5xx may come from proxies or
   * WAFs on university networks, so they fall back to the offline grace window like a network error.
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

    const keyHash = sha256(key);
    const cache = this.storage.getState<LicenseCache>(STATE_CACHE_KEY);

    // If explicitly marked invalid on a previous online check, do not hammer Polar on every file open
    if (!forceOnline && cache?.status === "invalid" && cache.keyHash === keyHash) {
      return { isPro: false, source: "online", message: "Stored license key was revoked or invalidated." };
    }

    // Allow shared-home HPC login node rotation when activationId + keyHash match
    const cacheMatchesKey =
      cache &&
      cache.status === "active" &&
      cache.keyHash === keyHash &&
      this.now() - cache.validatedAt < OFFLINE_GRACE_MS &&
      (!cache.expiresAt || Date.parse(cache.expiresAt) > this.now());

    // After a failed check, skip the network for a while so DROP firewalls do not add 6 s to every open.
    const freshEnough =
      cacheMatchesKey && !forceOnline && (this.now() - cache.validatedAt < 24 * 60 * 60 * 1000 || this.now() < this.offlineUntil);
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
      const res = await this.postJson("/validate", {
        key,
        organization_id: this.orgId,
        ...(cache?.activationId ? { activation_id: cache.activationId } : {}),
      });

      if (res.status === 404) {
        await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, {
          status: "invalid",
          validatedAt: this.now(),
          keyHash,
          machineHash: sha256(this.machineId),
        });
        return { isPro: false, source: "online", message: "License key is invalid, expired, or revoked." };
      }

      if (!res.ok) {
        throw new Error(`Polar API temporary HTTP ${res.status}`);
      }

      const payload = (await res.json()) as { status?: string; expires_at?: string | null };
      if (payload.status !== "granted") {
        await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, {
          status: "invalid",
          validatedAt: this.now(),
          keyHash,
          machineHash: sha256(this.machineId),
        });
        return { isPro: false, source: "online", message: `License key status: ${payload.status ?? "unknown"}.` };
      }

      await this.storage.setState<LicenseCache>(STATE_CACHE_KEY, {
        status: "active",
        validatedAt: this.now(),
        activationId: cache?.activationId,
        keyHash,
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
      if (cacheMatchesKey) {
        this.offlineUntil = this.now() + OFFLINE_RETRY_MS;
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

  async deactivate(): Promise<{ remoteDeactivated: boolean }> {
    const key = await this.storage.getSecret(SECRET_LICENSE_KEY);
    const cache = this.storage.getState<LicenseCache>(STATE_CACHE_KEY);
    let remoteDeactivated = false;

    if (key && cache?.activationId && this.isOrganizationConfigured()) {
      try {
        const res = await this.postJson("/deactivate", {
          key,
          organization_id: this.orgId,
          activation_id: cache.activationId,
        });
        remoteDeactivated = res.ok || res.status === 404;
      } catch {
        remoteDeactivated = false;
      }
    } else {
      remoteDeactivated = true;
    }

    await this.storage.deleteSecret(SECRET_LICENSE_KEY);
    await this.storage.setState(STATE_CACHE_KEY, undefined);
    return { remoteDeactivated };
  }
}
