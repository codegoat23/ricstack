import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SecretRedactor } from './safety.js';

export type CredentialMethod = 'oauth' | 'device_flow' | 'token';

export interface StoredCredential {
  id: string;
  method: CredentialMethod;
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  expiresAt?: string;
  scopes?: string[];
  accountLabel?: string;
  avatarUrl?: string;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecret?: string;
  resourceUrl?: string;
  updatedAt: string;
}

export interface ConnectionSummary {
  id: string;
  connected: boolean;
  source: 'vault' | 'env' | 'none';
  method?: CredentialMethod;
  accountLabel?: string;
  avatarUrl?: string;
  scopes?: string[];
  expiresAt?: string;
  hasRefreshToken?: boolean;
  resourceUrl?: string;
  updatedAt?: string;
  envVar?: string;
}

interface EncryptedEnvelope {
  version: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

interface VaultPayload {
  version: 1;
  credentials: Record<string, StoredCredential>;
}

export interface CredentialVaultOptions {
  /** Path to encrypted vault JSON file. Defaults to ~/.ricstack/credentials.enc.json */
  vaultPath?: string;
  /** Path to 32-byte AES master key file. Defaults to <vaultDir>/vault.key */
  keyPath?: string;
}

export function getDefaultVaultDir(): string {
  const override = process.env.RICSTACK_VAULT_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.ricstack');
}

export function getDefaultVaultPath(): string {
  const override = process.env.RICSTACK_VAULT_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(getDefaultVaultDir(), 'credentials.enc.json');
}

function tryChmod(filePath: string, mode: number): void {
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // chmod may be a no-op on Windows filesystems
  }
}

export class CredentialVault {
  readonly vaultPath: string;
  readonly keyPath: string;

  constructor(options: CredentialVaultOptions = {}) {
    this.vaultPath = path.resolve(options.vaultPath ?? getDefaultVaultPath());
    this.keyPath = path.resolve(
      options.keyPath ?? path.join(path.dirname(this.vaultPath), 'vault.key'),
    );
  }

  private ensureKey(): Buffer {
    if (fs.existsSync(this.keyPath)) {
      const raw = fs.readFileSync(this.keyPath, 'utf8').trim();
      const key = Buffer.from(raw, 'base64');
      if (key.length !== 32) {
        throw new Error(`Invalid RicStack vault key length at ${this.keyPath}`);
      }
      return key;
    }

    const dir = path.dirname(this.keyPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    tryChmod(dir, 0o700);

    const key = crypto.randomBytes(32);
    const tmp = `${this.keyPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, key.toString('base64'), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.keyPath);
    tryChmod(this.keyPath, 0o600);
    return key;
  }

  private readPayload(): VaultPayload {
    if (!fs.existsSync(this.vaultPath)) {
      return { version: 1, credentials: {} };
    }
    if (!fs.existsSync(this.keyPath)) {
      throw new Error(
        `Encrypted credential vault exists at ${this.vaultPath} but master key ${this.keyPath} is missing.`,
      );
    }

    const rawText = fs.readFileSync(this.vaultPath, 'utf8');
    let envelope: EncryptedEnvelope;
    try {
      envelope = JSON.parse(rawText) as EncryptedEnvelope;
    } catch {
      throw new Error(`Credential vault at ${this.vaultPath} is not valid JSON.`);
    }

    if (
      envelope.version !== 1 ||
      envelope.alg !== 'aes-256-gcm' ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.tag !== 'string' ||
      typeof envelope.ciphertext !== 'string'
    ) {
      throw new Error(`Credential vault at ${this.vaultPath} has an unsupported envelope format.`);
    }

    try {
      const key = this.ensureKey();
      const iv = Buffer.from(envelope.iv, 'base64');
      const tag = Buffer.from(envelope.tag, 'base64');
      const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
        'utf8',
      );
      const parsed = JSON.parse(plaintext) as VaultPayload;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.credentials !== 'object') {
        throw new Error('Malformed decrypted payload');
      }
      return { version: 1, credentials: parsed.credentials ?? {} };
    } catch (err) {
      throw new Error(
        `Credential vault integrity check failed at ${this.vaultPath}: ${(err as Error).message}`,
      );
    }
  }

  private writePayload(payload: VaultPayload): void {
    const dir = path.dirname(this.vaultPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    tryChmod(dir, 0o700);

    const key = this.ensureKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    const envelope: EncryptedEnvelope = {
      version: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };

    const tmp = `${this.vaultPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(envelope, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmp, this.vaultPath);
    tryChmod(this.vaultPath, 0o600);
  }

  get(id: string): StoredCredential | null {
    const payload = this.readPayload();
    const record = payload.credentials[id];
    return record ? structuredClone(record) : null;
  }

  set(
    id: string,
    input: Omit<StoredCredential, 'id' | 'updatedAt'> & { updatedAt?: string },
  ): StoredCredential {
    const trimmedId = id.trim();
    if (!trimmedId) {
      throw new Error('Credential id is required');
    }
    const token = input.accessToken.trim();
    if (!token) {
      throw new Error('Access token cannot be empty');
    }
    const payload = this.readPayload();
    const record: StoredCredential = {
      ...input,
      id: trimmedId,
      accessToken: token,
      updatedAt: input.updatedAt ?? new Date().toISOString(),
    };
    payload.credentials[trimmedId] = record;
    this.writePayload(payload);
    return structuredClone(record);
  }

  delete(id: string): boolean {
    const payload = this.readPayload();
    if (!(id in payload.credentials)) {
      return false;
    }
    delete payload.credentials[id];
    this.writePayload(payload);
    return true;
  }

  listIds(): string[] {
    const payload = this.readPayload();
    return Object.keys(payload.credentials);
  }

  /**
   * Resolves a secret from the encrypted vault first, falling back to process.env[fallbackEnvVar].
   * Vault credentials always take priority so users can override or operate without shell env vars.
   */
  resolveSecret(id: string, fallbackEnvVar?: string): string | undefined {
    const record = this.get(id);
    if (record?.accessToken) {
      return record.accessToken;
    }
    if (fallbackEnvVar) {
      const envVal = process.env[fallbackEnvVar]?.trim();
      if (envVal) return envVal;
    }
    return undefined;
  }

  getSummary(id: string, fallbackEnvVar?: string): ConnectionSummary {
    const record = this.get(id);
    if (record) {
      return {
        id,
        connected: true,
        source: 'vault',
        method: record.method,
        ...(record.accountLabel ? { accountLabel: record.accountLabel } : {}),
        ...(record.avatarUrl ? { avatarUrl: record.avatarUrl } : {}),
        ...(record.scopes && record.scopes.length > 0 ? { scopes: [...record.scopes] } : {}),
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
        hasRefreshToken: Boolean(record.refreshToken),
        ...(record.resourceUrl ? { resourceUrl: record.resourceUrl } : {}),
        updatedAt: record.updatedAt,
        ...(fallbackEnvVar ? { envVar: fallbackEnvVar } : {}),
      };
    }

    const envSet = Boolean(fallbackEnvVar && process.env[fallbackEnvVar]?.trim());
    if (envSet) {
      return {
        id,
        connected: true,
        source: 'env',
        envVar: fallbackEnvVar,
      };
    }

    return {
      id,
      connected: false,
      source: 'none',
      ...(fallbackEnvVar ? { envVar: fallbackEnvVar } : {}),
    };
  }

  listSummaries(
    targets: Array<{ id: string; fallbackEnvVar?: string }>,
  ): Record<string, ConnectionSummary> {
    const payload = this.readPayload();
    const out: Record<string, ConnectionSummary> = {};
    const seen = new Set<string>();

    for (const target of targets) {
      seen.add(target.id);
      const record = payload.credentials[target.id];
      if (record) {
        out[target.id] = {
          id: target.id,
          connected: true,
          source: 'vault',
          method: record.method,
          ...(record.accountLabel ? { accountLabel: record.accountLabel } : {}),
          ...(record.avatarUrl ? { avatarUrl: record.avatarUrl } : {}),
          ...(record.scopes && record.scopes.length > 0 ? { scopes: [...record.scopes] } : {}),
          ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
          hasRefreshToken: Boolean(record.refreshToken),
          ...(record.resourceUrl ? { resourceUrl: record.resourceUrl } : {}),
          updatedAt: record.updatedAt,
          ...(target.fallbackEnvVar ? { envVar: target.fallbackEnvVar } : {}),
        };
      } else if (target.fallbackEnvVar && process.env[target.fallbackEnvVar]?.trim()) {
        out[target.id] = {
          id: target.id,
          connected: true,
          source: 'env',
          envVar: target.fallbackEnvVar,
        };
      } else {
        out[target.id] = {
          id: target.id,
          connected: false,
          source: 'none',
          ...(target.fallbackEnvVar ? { envVar: target.fallbackEnvVar } : {}),
        };
      }
    }

    for (const [id, record] of Object.entries(payload.credentials)) {
      if (seen.has(id)) continue;
      out[id] = {
        id,
        connected: true,
        source: 'vault',
        method: record.method,
        ...(record.accountLabel ? { accountLabel: record.accountLabel } : {}),
        ...(record.avatarUrl ? { avatarUrl: record.avatarUrl } : {}),
        ...(record.scopes && record.scopes.length > 0 ? { scopes: [...record.scopes] } : {}),
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
        hasRefreshToken: Boolean(record.refreshToken),
        ...(record.resourceUrl ? { resourceUrl: record.resourceUrl } : {}),
        updatedAt: record.updatedAt,
      };
    }

    return out;
  }

  registerSecrets(redactor: SecretRedactor): void {
    let payload: VaultPayload;
    try {
      payload = this.readPayload();
    } catch {
      return;
    }
    for (const record of Object.values(payload.credentials)) {
      redactor.register(record.accessToken);
      if (record.refreshToken) redactor.register(record.refreshToken);
      if (record.clientSecret) redactor.register(record.clientSecret);
    }
  }
}
