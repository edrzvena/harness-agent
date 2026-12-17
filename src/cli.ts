#!/usr/bin/env node
import { VERSION } from "./version.ts";

function main(argv: readonly string[]): void {
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  process.stdout.write(`qloop ${VERSION}\n`);
}

main(process.argv.slice(2));
