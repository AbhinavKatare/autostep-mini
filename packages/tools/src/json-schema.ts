import { z } from "zod";

export interface OpenAiToolParameters {
  readonly type: "object";
  readonly properties: Record<string, Record<string, unknown>>;
  readonly required?: string[];
  readonly additionalProperties: false;
  readonly [key: string]: unknown;
}

export type AnthropicToolInputSchema = OpenAiToolParameters;

export interface AnthropicToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly input_schema: AnthropicToolInputSchema;
}

export interface OpenAiToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: OpenAiToolParameters;
  };
}

function unwrapOptionalAndDefault(schema: z.ZodTypeAny): {
  readonly inner: z.ZodTypeAny;
  readonly isOptional: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: unknown;
  readonly description?: string;
} {
  let current: z.ZodTypeAny = schema;
  let isOptional = false;
  let hasDefault = false;
  let defaultValue: unknown = undefined;
  let description = current.description;

  while (true) {
    if (current instanceof z.ZodOptional) {
      isOptional = true;
      current = current.unwrap() as z.ZodTypeAny;
      description = description ?? current.description;
      continue;
    }
    if (current instanceof z.ZodDefault) {
      hasDefault = true;
      defaultValue = (current._def as { readonly defaultValue: () => unknown }).defaultValue();
      current = current.removeDefault() as z.ZodTypeAny;
      description = description ?? current.description;
      continue;
    }
    break;
  }

  return {
    inner: current,
    isOptional,
    hasDefault,
    ...(hasDefault ? { defaultValue } : {}),
    ...(description !== undefined ? { description } : {})
  };
}

function convertZodLeafToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const { inner, hasDefault, defaultValue, description } = unwrapOptionalAndDefault(schema);
  const out: Record<string, unknown> = {};

  if (inner instanceof z.ZodString) {
    out.type = "string";
    const checks = (
      inner._def as {
        readonly checks?: readonly {
          readonly kind: string;
          readonly value?: number;
          readonly regex?: RegExp;
        }[];
      }
    ).checks;
    for (const check of checks ?? []) {
      if (check.kind === "min" && check.value !== undefined) {
        out.minLength = check.value;
      } else if (check.kind === "max" && check.value !== undefined) {
        out.maxLength = check.value;
      } else if (check.kind === "regex" && check.regex !== undefined) {
        out.pattern = check.regex.source;
      }
    }
  } else if (inner instanceof z.ZodNumber) {
    const checks = (
      inner._def as {
        readonly checks?: readonly {
          readonly kind: string;
          readonly value?: number;
          readonly inclusive?: boolean;
        }[];
      }
    ).checks;
    const isInt = (checks ?? []).some((c) => c.kind === "int");
    out.type = isInt ? "integer" : "number";

    for (const check of checks ?? []) {
      if (check.kind === "min" && check.value !== undefined) {
        if (check.inclusive === false) {
          out.exclusiveMinimum = check.value;
        } else {
          out.minimum = check.value;
        }
      } else if (check.kind === "max" && check.value !== undefined) {
        if (check.inclusive === false) {
          out.exclusiveMaximum = check.value;
        } else {
          out.maximum = check.value;
        }
      }
    }
  } else if (inner instanceof z.ZodBoolean) {
    out.type = "boolean";
  } else if (inner instanceof z.ZodLiteral) {
    const literalValue = (inner._def as { readonly value: unknown }).value;
    if (typeof literalValue === "boolean") {
      out.type = "boolean";
    } else if (typeof literalValue === "number") {
      out.type = Number.isInteger(literalValue) ? "integer" : "number";
    } else {
      out.type = "string";
    }
    out.const = literalValue;
  } else if (inner instanceof z.ZodEnum) {
    const values = (inner._def as { readonly values: readonly string[] }).values;
    out.type = "string";
    out.enum = [...values];
  } else if (inner instanceof z.ZodArray) {
    const elemType = (inner._def as { readonly type: z.ZodTypeAny }).type;
    out.type = "array";
    out.items = convertZodLeafToJsonSchema(elemType);
  } else if (inner instanceof z.ZodObject) {
    const nestedShape = inner.shape as z.ZodRawShape;
    Object.assign(out, zodShapeToOpenAiParameters(nestedShape));
  } else {
    out.type = "string";
  }

  if (hasDefault && defaultValue !== undefined) {
    out.default = defaultValue;
  }
  if (description !== undefined) {
    out.description = description;
  }

  return out;
}

export function zodShapeToOpenAiParameters(shape: z.ZodRawShape): OpenAiToolParameters {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];

  for (const [key, fieldSchema] of Object.entries(shape)) {
    const unwrapped = unwrapOptionalAndDefault(fieldSchema);
    properties[key] = convertZodLeafToJsonSchema(fieldSchema);
    if (!unwrapped.isOptional && !unwrapped.hasDefault) {
      required.push(key);
    }
  }

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false
  };
}

/**
 * Anthropic's `input_schema` is the same JSON Schema subset as OpenAI's function
 * `parameters`, so both adapters share one converter.
 */
export function zodShapeToAnthropicInputSchema(shape: z.ZodRawShape): AnthropicToolInputSchema {
  return zodShapeToOpenAiParameters(shape);
}
