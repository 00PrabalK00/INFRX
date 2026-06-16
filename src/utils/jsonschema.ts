// Minimal JSON Schema (draft-07-ish) validator. Covers the subset our
// tool definitions actually use: type, required, properties, enum,
// minimum/maximum, minLength/maxLength, items, additionalProperties.
// Returns a list of human-readable violations.

export interface SchemaError { path: string; reason: string }

export function validateAgainstSchema(value: unknown, schema: any, basePath = "$"): SchemaError[] {
  const errors: SchemaError[] = [];
  if (!schema || typeof schema !== "object") return errors;

  const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length && !types.includes(jsonTypeOf(value))) {
    errors.push({ path: basePath, reason: `expected type ${types.join("|")}, got ${jsonTypeOf(value)}` });
    return errors; // type mismatch makes deeper checks meaningless
  }

  if (Array.isArray(schema.enum) && schema.enum.length) {
    if (!schema.enum.some((opt: unknown) => deepEqual(opt, value))) {
      errors.push({ path: basePath, reason: `not in enum [${schema.enum.map((v: unknown) => JSON.stringify(v)).join(", ")}]` });
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push({ path: basePath, reason: `string shorter than minLength ${schema.minLength}` });
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push({ path: basePath, reason: `string longer than maxLength ${schema.maxLength}` });
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push({ path: basePath, reason: `below minimum ${schema.minimum}` });
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push({ path: basePath, reason: `above maximum ${schema.maximum}` });
    }
  }

  if (Array.isArray(value) && schema.items) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push({ path: basePath, reason: `array shorter than minItems ${schema.minItems}` });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push({ path: basePath, reason: `array longer than maxItems ${schema.maxItems}` });
    }
    value.forEach((item, idx) => {
      errors.push(...validateAgainstSchema(item, schema.items, `${basePath}[${idx}]`));
    });
  }

  if (jsonTypeOf(value) === "object" && (schema.properties || schema.required)) {
    const obj = value as Record<string, unknown>;
    for (const req of (schema.required ?? []) as string[]) {
      if (!(req in obj)) {
        errors.push({ path: `${basePath}.${req}`, reason: "required field missing" });
      }
    }
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (k in obj) {
        errors.push(...validateAgainstSchema(obj[k], sub, `${basePath}.${k}`));
      }
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}));
      for (const k of Object.keys(obj)) {
        if (!allowed.has(k)) {
          errors.push({ path: `${basePath}.${k}`, reason: "unexpected property (additionalProperties=false)" });
        }
      }
    }
  }

  return errors;
}

function jsonTypeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (Number.isInteger(v)) return "integer";
  return typeof v;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === "object") return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

export function formatErrors(errors: SchemaError[]): string {
  return errors.map((e) => `  ${e.path}: ${e.reason}`).join("\n");
}
