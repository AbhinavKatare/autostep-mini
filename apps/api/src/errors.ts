import { z } from "zod";
import type { MlClientError } from "./clients/ml-client.js";
import type { RepoError } from "./db/repositories/errors.js";

export const ERROR_CODES = [
  "BAD_REQUEST",
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "UPSTREAM_TIMEOUT",
  "UPSTREAM_ERROR",
  "INTERNAL_ERROR"
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string()
  })
});

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export interface AppError {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly message: string;
}

export function createAppError(statusCode: number, code: ErrorCode, message: string): AppError {
  return { statusCode, code, message };
}

export function formatErrorEnvelope(code: string, message: string): ErrorEnvelope {
  return {
    error: {
      code,
      message
    }
  };
}

export function statusToErrorCode(statusCode: number): ErrorCode {
  switch (statusCode) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 422:
      return "VALIDATION_ERROR";
    case 502:
    case 503:
      return "UPSTREAM_ERROR";
    case 504:
      return "UPSTREAM_TIMEOUT";
    default:
      return statusCode >= 400 && statusCode < 500 ? "BAD_REQUEST" : "INTERNAL_ERROR";
  }
}

export function repoErrorToAppError(error: RepoError): AppError {
  switch (error.kind) {
    case "not_found":
      return createAppError(404, "NOT_FOUND", error.message);
    case "constraint":
      return createAppError(409, "CONFLICT", error.message);
    case "invalid_input":
      return createAppError(400, "VALIDATION_ERROR", error.message);
    case "db":
      return createAppError(500, "INTERNAL_ERROR", "Database operation failed");
  }
}

export function mlErrorToAppError(error: MlClientError): AppError {
  switch (error.kind) {
    case "invalid_input":
      return createAppError(400, "VALIDATION_ERROR", error.message);
    case "timeout":
      return createAppError(504, "UPSTREAM_TIMEOUT", error.message);
    case "network":
    case "http_error":
    case "invalid_response":
      return createAppError(502, "UPSTREAM_ERROR", error.message);
  }
}

export const OPENAPI_ERROR_RESPONSE_SCHEMA = {
  type: "object" as const,
  required: ["error"],
  additionalProperties: false,
  properties: {
    error: {
      type: "object" as const,
      required: ["code", "message"],
      additionalProperties: false,
      properties: {
        code: { type: "string" as const, description: "Machine-readable error code" },
        message: { type: "string" as const, description: "Human-readable error description" }
      }
    }
  }
};
