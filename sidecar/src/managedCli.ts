import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, toNamespacedPath } from "node:path";

type Provider = "codex" | "claude";

/** Read the committed slot at process start for each new turn or voice session. */
export function managedCli(provider: Provider, home = process.env.USERPROFILE || process.env.HOME || homedir()): string | undefined {
  if (process.platform !== "win32") return undefined;
  const root = join(home, ".kda", "engine-cli", provider);
  try {
    const state = JSON.parse(readFileSync(join(root, "active.json"), "utf8"));
    if (typeof state.version !== "string" || !/^\d+\.\d+\.\d+$/.test(state.version) ||
        typeof state.slot !== "string" || !/^[0-9a-f]{32}$/i.test(state.slot)) return undefined;
    const modules = join(root, state.slot, "node_modules");
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const triple = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
    const relative = provider === "codex"
      ? join("@openai", `codex-win32-${arch}`, "vendor", triple, "bin", "codex.exe")
      : join("@anthropic-ai", `claude-code-win32-${arch}`, "claude.exe");
    const packageFolder = provider === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code";
    const candidates = [join(modules, relative), join(modules, packageFolder, "node_modules", relative)];
    if (provider === "claude") candidates.push(join(modules, packageFolder, "bin", "claude.exe"));
    const executable = candidates.find((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
    return executable ? toNamespacedPath(executable) : undefined;
  } catch { return undefined; }
}
