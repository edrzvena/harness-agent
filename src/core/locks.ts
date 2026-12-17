import path from "node:path";

/**
 * Files qloop never reads, whatever the model asks.
 *
 * A pattern without a slash matches the file name anywhere in the project
 * (".env" matches "app/.env"). A pattern with a slash matches a path suffix
 * (".aws/credentials" matches "home/.aws/credentials").
 */
export const DEFAULT_LOCKED_PATTERNS: readonly string[] = [
  // Environment files and their variations
  ".env",
  ".env.*",
  "*.env",
  // Private keys and certificates
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "id_rsa*",
  "id_dsa*",
  "id_ecdsa*",
  "id_ed25519*",
  // Credential files
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".pgpass",
  "credentials.json",
  "*service-account*.json",
  "application_default_credentials.json",
  ".aws/**",
  ".docker/config.json",
  ".kube/config",
  // Git internals
  ".git",
  ".git/**",
];

/** Converts an OS-specific relative path to forward slashes for matching. */
export function toPosix(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

function matchesPattern(posixPath: string, pattern: string): boolean {
  if (pattern.includes("/")) {
    return (
      path.posix.matchesGlob(posixPath, pattern) ||
      path.posix.matchesGlob(posixPath, `**/${pattern}`)
    );
  }
  return path.posix.matchesGlob(path.posix.basename(posixPath), pattern);
}

/**
 * The list of locked patterns for a session.
 * Users can add patterns; nothing can remove them (including the model).
 */
export class LockList {
  readonly #builtIn: readonly string[];
  readonly #added: string[] = [];

  constructor(builtIn: readonly string[] = DEFAULT_LOCKED_PATTERNS) {
    this.#builtIn = builtIn;
  }

  /** Built-in patterns, which cannot be removed. */
  get builtIn(): readonly string[] {
    return this.#builtIn;
  }

  /** Patterns the user added this session. */
  get added(): readonly string[] {
    return this.#added;
  }

  get all(): readonly string[] {
    return [...this.#builtIn, ...this.#added];
  }

  /** Adds a pattern. Returns false if it was empty or already present. */
  add(pattern: string): boolean {
    const normalized = pattern.trim().replace(/^\.\//, "");
    if (normalized === "" || this.all.includes(normalized)) {
      return false;
    }
    this.#added.push(normalized);
    return true;
  }

  /**
   * Returns the first pattern that locks the given project-relative path,
   * or undefined if the path is not locked. Any locked parent folder locks
   * everything inside it.
   */
  match(relativePath: string): string | undefined {
    const posixPath = toPosix(relativePath);
    const segments = posixPath.split("/");
    for (let end = segments.length; end > 0; end--) {
      const candidate = segments.slice(0, end).join("/");
      const pattern = this.all.find((p) => matchesPattern(candidate, p));
      if (pattern !== undefined) {
        return pattern;
      }
    }
    return undefined;
  }

  isLocked(relativePath: string): boolean {
    return this.match(relativePath) !== undefined;
  }
}
