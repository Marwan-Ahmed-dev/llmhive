import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  checkedAt: string;
  source: 'release' | 'tag' | 'disabled' | 'cache' | 'error';
  updateCommand: string;
  disabled: boolean;
  error?: string;
}

export interface CheckForUpdateOptions {
  force?: boolean;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_UPDATE_REPO = 'Marwan-Ahmed-dev/llmhive';
export const UPDATE_COMMAND =
  'curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash';

const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_NOTES_LENGTH = 500;
const SEMVER_TAG_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

interface CacheEntry {
  expiresAt: number;
  repo: string;
  url: string;
  result: UpdateCheckResult;
}

let cachedResult: CacheEntry | null = null;

function parseSemver(version: string | null | undefined): ParsedSemver | null {
  if (!version) return null;
  const match = SEMVER_TAG_RE.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function normalizeVersion(version: string | null | undefined): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^[vV]/, '');
}

/**
 * Compares two semver strings (with optional leading `v` and prerelease tag).
 * Returns -1 when a < b, 0 when equal or malformed, and 1 when a > b.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1;
    }
  }
  return 0;
}

export function getCurrentVersion(): string {
  const envVersion = process.env.LLMHIVE_VERSION?.trim();
  if (envVersion) {
    return normalizeVersion(envVersion) ?? envVersion;
  }

  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkgPath = resolve(here, '../../package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return normalizeVersion(pkg.version) ?? pkg.version.trim();
    }
  } catch {
    // Fall back to default package version if package.json cannot be read.
  }

  return '0.2.1';
}

export function resetUpdateCheckCache(): void {
  cachedResult = null;
}

function getCacheTtlMs(): number {
  const parsed = Number(process.env.UPDATE_CHECK_TTL_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TTL_MS;
}

function trimReleaseNotes(body: unknown): string | null {
  if (typeof body !== 'string') return null;
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.length <= MAX_NOTES_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_NOTES_LENGTH - 1).trimEnd()}…`;
}

export async function checkForUpdate(options: CheckForUpdateOptions = {}): Promise<UpdateCheckResult> {
  const currentVersion = getCurrentVersion();
  const checkedAt = new Date().toISOString();

  if (process.env.DISABLE_UPDATE_CHECK === '1') {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      releaseName: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt,
      source: 'disabled',
      updateCommand: UPDATE_COMMAND,
      disabled: true,
    };
  }

  const repo = process.env.UPDATE_CHECK_REPO?.trim() || DEFAULT_UPDATE_REPO;
  const customUrl = process.env.UPDATE_CHECK_URL?.trim() || '';
  const releaseApiUrl = customUrl || `https://api.github.com/repos/${repo}/releases/latest`;
  const force = options.force === true;

  if (
    !force &&
    cachedResult &&
    cachedResult.expiresAt > Date.now() &&
    cachedResult.repo === repo &&
    cachedResult.url === releaseApiUrl &&
    cachedResult.result.currentVersion === currentVersion
  ) {
    return {
      ...cachedResult.result,
      source: 'cache',
    };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `llmhive/${currentVersion}`,
  };

  try {
    const response = await fetchImpl(releaseApiUrl, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.ok) {
      const payload = (await response.json()) as {
        tag_name?: unknown;
        name?: unknown;
        html_url?: unknown;
        body?: unknown;
        published_at?: unknown;
      };
      const tagName = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
      const latestVersion = normalizeVersion(tagName);
      const updateAvailable = latestVersion !== null && compareSemver(latestVersion, currentVersion) > 0;
      const result: UpdateCheckResult = {
        currentVersion,
        latestVersion,
        updateAvailable,
        releaseUrl:
          typeof payload.html_url === 'string' && payload.html_url.trim()
            ? payload.html_url.trim()
            : tagName
              ? `https://github.com/${repo}/releases/tag/${encodeURIComponent(tagName)}`
              : `https://github.com/${repo}/releases`,
        releaseName:
          typeof payload.name === 'string' && payload.name.trim()
            ? payload.name.trim()
            : tagName || null,
        releaseNotes: trimReleaseNotes(payload.body),
        publishedAt:
          typeof payload.published_at === 'string' && payload.published_at.trim()
            ? payload.published_at.trim()
            : null,
        checkedAt,
        source: 'release',
        updateCommand: UPDATE_COMMAND,
        disabled: false,
      };
      cachedResult = {
        expiresAt: Date.now() + getCacheTtlMs(),
        repo,
        url: releaseApiUrl,
        result,
      };
      return result;
    }

    if (response.status === 404 && !customUrl) {
      const tagsUrl = `https://api.github.com/repos/${repo}/tags?per_page=20`;
      const tagsResponse = await fetchImpl(tagsUrl, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!tagsResponse.ok) {
        const result: UpdateCheckResult = {
          currentVersion,
          latestVersion: null,
          updateAvailable: false,
          releaseUrl: null,
          releaseName: null,
          releaseNotes: null,
          publishedAt: null,
          checkedAt,
          source: 'error',
          updateCommand: UPDATE_COMMAND,
          disabled: false,
          error: `GitHub tags lookup returned HTTP ${tagsResponse.status}`,
        };
        return result;
      }

      const tags = (await tagsResponse.json()) as Array<{ name?: unknown }>;
      let bestTag: string | null = null;
      let bestVersion: string | null = null;

      if (Array.isArray(tags)) {
        for (const entry of tags) {
          if (typeof entry?.name !== 'string') continue;
          const rawTag = entry.name.trim();
          if (!SEMVER_TAG_RE.test(rawTag)) continue;
          const normalized = normalizeVersion(rawTag);
          if (!normalized) continue;
          if (!bestVersion || compareSemver(normalized, bestVersion) > 0) {
            bestTag = rawTag;
            bestVersion = normalized;
          }
        }
      }

      const result: UpdateCheckResult = {
        currentVersion,
        latestVersion: bestVersion,
        updateAvailable: bestVersion !== null && compareSemver(bestVersion, currentVersion) > 0,
        releaseUrl: bestTag
          ? `https://github.com/${repo}/releases/tag/${encodeURIComponent(bestTag)}`
          : null,
        releaseName: bestTag,
        releaseNotes: null,
        publishedAt: null,
        checkedAt,
        source: 'tag',
        updateCommand: UPDATE_COMMAND,
        disabled: false,
      };
      cachedResult = {
        expiresAt: Date.now() + getCacheTtlMs(),
        repo,
        url: releaseApiUrl,
        result,
      };
      return result;
    }

    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      releaseName: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt,
      source: 'error',
      updateCommand: UPDATE_COMMAND,
      disabled: false,
      error: `Update check returned HTTP ${response.status}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      releaseName: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt,
      source: 'error',
      updateCommand: UPDATE_COMMAND,
      disabled: false,
      error: message,
    };
  }
}
