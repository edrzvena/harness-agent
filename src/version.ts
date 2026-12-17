import { readFileSync } from "node:fs";

interface PackageJson {
  version: string;
}

// package.json sits one level above both src/ (dev) and dist/ (build).
const packageJsonUrl = new URL("../package.json", import.meta.url);
const pkg = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as PackageJson;

/** Full semver version, e.g. "0.1.0". */
export const VERSION = pkg.version;

/** Short version shown in the header, e.g. "0.1". */
export const SHORT_VERSION = VERSION.split(".").slice(0, 2).join(".");
