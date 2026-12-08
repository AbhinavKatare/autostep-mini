import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";
const ML_DIR = resolve(ROOT, "services/ml");
const VENV_DIR = resolve(ML_DIR, ".venv");
const VENV_PYTHON = resolve(VENV_DIR, IS_WIN ? "Scripts/python.exe" : "bin/python");

function runCommand(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: IS_WIN
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${command} ${args.join(" ")}`);
  }
}

function findSystemPython() {
  const candidates = IS_WIN
    ? [
        ["py", "-3.11"],
        ["py", "-3"],
        ["python", ""],
        ["python3", ""]
      ]
    : [
        ["python3", ""],
        ["python", ""]
      ];
  for (const [bin, arg] of candidates) {
    const checkArgs = arg ? [arg, "--version"] : ["--version"];
    const res = spawnSync(bin, checkArgs, { stdio: "ignore", shell: false });
    if (res.status === 0) {
      return { bin, baseArgs: arg ? [arg] : [] };
    }
  }
  return null;
}

function ensureEnvFile() {
  const envPath = resolve(ROOT, ".env");
  const examplePath = resolve(ROOT, ".env.example");
  if (!existsSync(envPath) && existsSync(examplePath)) {
    copyFileSync(examplePath, envPath);
    process.stdout.write("[setup] Created .env from .env.example\n");
  } else {
    process.stdout.write("[setup] .env already exists\n");
  }
}

function ensurePythonVenv() {
  if (process.env.SKIP_ML_SETUP === "1") {
    process.stdout.write("[setup] Skipping Python venv setup (SKIP_ML_SETUP=1)\n");
    return;
  }

  if (!existsSync(VENV_PYTHON)) {
    const python = findSystemPython();
    if (!python) {
      throw new Error(
        "Python 3.11+ not found on PATH. Install Python 3.11+ or set SKIP_ML_SETUP=1 if running via Docker."
      );
    }
    process.stdout.write("[setup] Creating Python virtual environment in services/ml/.venv...\n");
    runCommand(python.bin, [...python.baseArgs, "-m", "venv", VENV_DIR]);
  } else {
    process.stdout.write(
      "[setup] Python virtual environment already exists in services/ml/.venv\n"
    );
  }

  const reqPath = resolve(ML_DIR, "requirements.txt");
  process.stdout.write("[setup] Installing ML Python dependencies...\n");
  runCommand(VENV_PYTHON, ["-m", "pip", "install", "-q", "-r", reqPath]);
}

function main() {
  ensureEnvFile();
  ensurePythonVenv();

  process.stdout.write(
    "[setup] Building @autostep-mini/tools, @autostep-mini/mcp, and @autostep-mini/api...\n"
  );
  runCommand("pnpm", ["--filter", "@autostep-mini/tools", "build"]);
  runCommand("pnpm", ["--filter", "@autostep-mini/mcp", "build"]);
  runCommand("pnpm", ["--filter", "@autostep-mini/api", "build"]);

  process.stdout.write("[setup] Running SQLite migrations...\n");
  runCommand("pnpm", ["db:migrate"]);

  process.stdout.write(
    "[setup] Complete! Start the stack with: pnpm dev (or docker compose up --build)\n"
  );
}

main();
