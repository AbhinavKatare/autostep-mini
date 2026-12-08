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

const pythonBin = resolvePythonBinary();
const child = spawn(pythonBin, process.argv.slice(2), {
  cwd: serviceDir,
  stdio: "inherit"
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
