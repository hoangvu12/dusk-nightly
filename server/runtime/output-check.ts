import { compileToolSchema, schemaProblems } from "../mcp-schema-validator.ts";
import type { OutputSchema } from "./output.ts";

const MAX_SCHEMA_CHARS = 32_000;

function compile(schema: OutputSchema) {
  try {
    return compileToolSchema(schema, { allErrors: true, strict: false });
  } catch {
    return undefined;
  }
}

export function outputSchemaProblem(schema: OutputSchema): string | undefined {
  if (JSON.stringify(schema).length > MAX_SCHEMA_CHARS) return `The output schema is larger than ${MAX_SCHEMA_CHARS} characters.`;
  return compile(schema) ? undefined : "The output schema is not a usable JSON Schema.";
}

export function checkOutput(schema: OutputSchema, json: string): { value: unknown } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { problem: "`json` is not valid JSON text." };
  }
  const validate = compile(schema);
  if (!validate) return { problem: "The output schema is not a usable JSON Schema." };
  if (validate(value)) return { value };
  return { problem: ["The result does not match the schema.", ...schemaProblems(validate.errors)].join("\n") };
}
