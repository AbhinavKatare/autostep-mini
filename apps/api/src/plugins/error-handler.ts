import type { FastifyError, FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { ZodError } from "zod";
import { formatErrorEnvelope, statusToErrorCode } from "../errors.js";

function isFastifyValidationError(error: unknown): error is FastifyError & {
  readonly validation: unknown[];
} {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const validation = (error as { readonly validation?: unknown }).validation;
  return Array.isArray(validation) && validation.length > 0;
}

function readCustomCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const raw = (error as { readonly appCode?: unknown }).appCode;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function readStatusCode(error: unknown): number {
  if (typeof error !== "object" || error === null) {
    return 500;
  }
  const raw = (error as { readonly statusCode?: unknown }).statusCode;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 400 && raw <= 599) {
    return raw;
  }
  return 500;
}

async function errorHandlerPlugin(app: FastifyInstance): Promise<void> {
  app.setNotFoundHandler(async (request, reply) => {
    const message = `Route ${request.method} ${request.url} not found`;
    return reply.status(404).send(formatErrorEnvelope("NOT_FOUND", message));
  });

  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof ZodError) {
      const details = error.issues
        .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
        .join("; ");
      return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", details));
    }

    if (isFastifyValidationError(error)) {
      return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", error.message));
    }

    const statusCode = readStatusCode(error);
    const customCode = readCustomCode(error);

    if (statusCode >= 500) {
      request.log.error({ err: error }, "Unhandled server error");
      const message =
        customCode !== undefined && error instanceof Error
          ? error.message
          : "Internal server error";
      const code = customCode ?? statusToErrorCode(statusCode);
      return reply.status(statusCode).send(formatErrorEnvelope(code, message));
    }

    const message = error instanceof Error ? error.message : "Bad request";
    const code = customCode ?? statusToErrorCode(statusCode);
    return reply.status(statusCode).send(formatErrorEnvelope(code, message));
  });
}

export default fp(errorHandlerPlugin, {
  name: "autostep-error-handler"
});
