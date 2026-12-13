import fs from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const PROJECT_ROOT = path.resolve(process.cwd(), "..");

function resolveSafePath(relPath = ".") {
  const cleaned = String(relPath).replace(/^\/+/, "");
  const target = path.resolve(PROJECT_ROOT, cleaned);
  if (target !== PROJECT_ROOT && !target.startsWith(PROJECT_ROOT + path.sep)) {
    throw new Error("Akses di luar folder proyek ditolak.");
  }
  return target;
}

const server = new McpServer({
  name: "free-video-maker-mcp",
  version: "1.0.0",
});

server.tool(
  "list_project_files",
  "Menampilkan daftar folder dan file di dalam proyek free-video-maker",
  {
    subpath: z.string().optional().describe("Path relatif subfolder, misalnya src atau static"),
  },
  async ({ subpath = "." }) => {
    const dirPath = resolveSafePath(subpath);
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const lines = entries
      .filter((entry) => !["node_modules", ".git", ".env"].includes(entry.name))
      .map((entry) => `${entry.isDirectory() ? "[DIR]" : "[FILE]"} ${entry.name}`);

    return {
      content: [{ type: "text", text: lines.join("\n") || "(Kosong)" }],
    };
  }
);

server.tool(
  "read_project_file",
  "Membaca isi file konfigurasi atau kode di dalam proyek free-video-maker",
  {
    filepath: z.string().describe("Path relatif file, misalnya package.json atau remotion.config.ts"),
  },
  async ({ filepath }) => {
    const base = path.basename(filepath);
    if (base === ".env" || base.startsWith(".env.")) {
      throw new Error("Membaca file .env tidak diizinkan.");
    }
    const fullPath = resolveSafePath(filepath);
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) {
      throw new Error("Target bukan file.");
    }
    if (stat.size > 200_000) {
      throw new Error("Ukuran file terlalu besar untuk dibaca langsung.");
    }
    const content = await fs.readFile(fullPath, "utf8");
    return {
      content: [{ type: "text", text: content }],
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
