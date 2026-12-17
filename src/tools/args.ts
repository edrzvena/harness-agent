import { ToolInputError } from "./types.ts";

/** Small helpers for validating tool arguments sent by the model. */

export function requireString(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ToolInputError(`"${key}" must be a non-empty string`);
  }
  return value;
}

export function optionalString(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ToolInputError(`"${key}" must be a string`);
  return value;
}

export function optionalPositiveInt(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ToolInputError(`"${key}" must be a positive integer`);
  }
  return value;
}

export function optionalBoolean(raw: Record<string, unknown>, key: string): boolean | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new ToolInputError(`"${key}" must be true or false`);
  return value;
}

/** A required string that may be empty, e.g. replacement text that deletes something. */
export function requireText(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  if (typeof value !== "string") throw new ToolInputError(`"${key}" must be a string`);
  return value;
}
