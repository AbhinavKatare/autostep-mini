import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const serviceDir = resolve(currentDir, "..");

function resolvePythonBinary() {
  const candidates =
    process.platform === "win32"
      ? [resolve(serviceDir, ".venv", "Scripts", "python.exe"), "python"]
      : [resolve(serviceDir, ".venv", "bin", "python"), "python3", "python"];

  for (const candidate of candidates) {
    if (!candidate.includes("/") && !candidate.includes("\\")) {
      return candidate;
    }
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return "python";
}

function resolvePort() {
  const rawUrl = process.env.ML_SERVICE_URL;
  if (!rawUrl) {
    return "8000";
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.port || "8000";
  } catch {
    return "8000";
  }
}

const noReload = process.argv.includes("--no-reload");
const pythonBin = resolvePythonBinary();
const port = resolvePort();

const uvicornArgs = [
  "-m",
  "uvicorn",
  "app.main:app",
  "--host",
  "127.0.0.1",
  "--port",
  port,
  ...(noReload ? [] : ["--reload"])
];

const child = spawn(pythonBin, uvicornArgs, {
  cwd: serviceDir,
  stdio: "inherit"
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
