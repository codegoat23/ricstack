import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialVault, SecretRedactor } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-vault-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@ricstack/core CredentialVault', () => {
  it('encrypts secrets on disk with AES-256-GCM and round-trips across vault instances', () => {
    const dir = makeTempDir();
    const vaultPath = path.join(dir, 'credentials.enc.json');
    const vault1 = new CredentialVault({ vaultPath });

    const secretToken = 'ghp_TestSecretToken1234567890ABCDEF';
    vault1.set('github', {
      method: 'token',
      accessToken: secretToken,
      accountLabel: '@codegoat23',
      scopes: ['repo', 'read:user'],
    });

    // Ensure raw token is NOT written in plaintext on disk
    const rawDisk = fs.readFileSync(vaultPath, 'utf8');
    expect(rawDisk).not.toContain(secretToken);
    expect(rawDisk).not.toContain('@codegoat23');
    expect(rawDisk).toContain('"aes-256-gcm"');

    // Reopen from a fresh instance
    const vault2 = new CredentialVault({ vaultPath });
    const loaded = vault2.get('github');
    expect(loaded?.accessToken).toBe(secretToken);
    expect(loaded?.accountLabel).toBe('@codegoat23');
    expect(loaded?.scopes).toEqual(['repo', 'read:user']);

    // Summary never exposes raw tokens
    const summary = vault2.getSummary('github', 'GITHUB_TOKEN');
    expect(summary.connected).toBe(true);
    expect(summary.source).toBe('vault');
    expect(summary.accountLabel).toBe('@codegoat23');
    expect(JSON.stringify(summary)).not.toContain(secretToken);

    // Redactor automatically redacts all stored vault secrets
    const redactor = new SecretRedactor();
    vault2.registerSecrets(redactor);
    expect(redactor.redact(`Authorization failed with ${secretToken}`)).not.toContain(secretToken);
  });

  it('detects tampered ciphertext and throws an integrity error', () => {
    const dir = makeTempDir();
    const vaultPath = path.join(dir, 'credentials.enc.json');
    const vault = new CredentialVault({ vaultPath });
    vault.set('openai', { method: 'token', accessToken: 'sk-test-1234567890abcdef' });

    const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8')) as {
      ciphertext: string;
    };
    const tamperedBytes = Buffer.from(parsed.ciphertext, 'base64');
    tamperedBytes[0] = tamperedBytes[0]! ^ 0xff;
    parsed.ciphertext = tamperedBytes.toString('base64');
    fs.writeFileSync(vaultPath, JSON.stringify(parsed));

    expect(() => vault.get('openai')).toThrow(/integrity check failed/i);
  });

  it('deletes credentials and falls back to env variables cleanly', () => {
    const dir = makeTempDir();
    const vault = new CredentialVault({ vaultPath: path.join(dir, 'credentials.enc.json') });
    const envKey = 'RICSTACK_TEST_TEMP_TOKEN';
    process.env[envKey] = 'env-fallback-secret';
    try {
      expect(vault.resolveSecret('mcp:demo', envKey)).toBe('env-fallback-secret');
      expect(vault.getSummary('mcp:demo', envKey).source).toBe('env');

      vault.set('mcp:demo', { method: 'oauth', accessToken: 'vault-priority-secret' });
      expect(vault.resolveSecret('mcp:demo', envKey)).toBe('vault-priority-secret');
      expect(vault.getSummary('mcp:demo', envKey).source).toBe('vault');

      expect(vault.delete('mcp:demo')).toBe(true);
      expect(vault.resolveSecret('mcp:demo', envKey)).toBe('env-fallback-secret');
    } finally {
      delete process.env[envKey];
    }
  });
});
