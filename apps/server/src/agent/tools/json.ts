import type { JsonValue } from "@deepseek-ai/dsh-util-values";

export function toLosslessJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
