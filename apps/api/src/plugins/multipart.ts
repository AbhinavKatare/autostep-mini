import fastifyMultipart from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MiB

async function multipartPlugin(app: FastifyInstance): Promise<void> {
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: MAX_UPLOAD_BYTES,
      files: 1
    }
  });
}

export default fp(multipartPlugin, {
  name: "autostep-multipart"
});
