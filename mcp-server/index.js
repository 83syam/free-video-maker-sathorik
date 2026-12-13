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
  version: "1.1.0",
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

server.tool(
  "list_static_assets",
  "Membaca daftar aset di folder static/ beserta ukuran filenya",
  {},
  async () => {
    const staticDir = resolveSafePath("static");
    try {
      await fs.access(staticDir);
    } catch {
      return {
        content: [{ type: "text", text: "Folder static/ tidak ditemukan." }],
      };
    }

    async function scanDir(currentDir, prefix = "") {
      const entries = await fs.readdir(currentDir, { withFileTypes: true });
      let results = [];
      for (const entry of entries) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          results = results.concat(await scanDir(full, rel));
        } else if (entry.isFile()) {
          const stat = await fs.stat(full);
          const kb = (stat.size / 1024).toFixed(1);
          results.push(`- ${rel} (${kb} KB)`);
        }
      }
      return results;
    }

    const assets = await scanDir(staticDir);
    return {
      content: [
        {
          type: "text",
          text: assets.length
            ? `Daftar aset di static/:\n${assets.join("\n")}`
            : "Folder static/ kosong.",
        },
      ],
    };
  }
);

server.tool(
  "create_video_draft",
  "Menyiapkan dan menyimpan draf skrip serta parameter video ke folder drafts/",
  {
    slug: z.string().describe("Nama file draf tanpa ekstensi, misalnya video-ai-agent"),
    title: z.string().describe("Judul utama video"),
    aspectRatio: z.enum(["9:16", "16:9", "1:1"]).default("9:16").describe("Rasio aspek video"),
    durationSeconds: z.number().int().positive().max(600).default(60).describe("Target durasi dalam detik"),
    voice: z.string().optional().describe("Nama atau gaya suara narasi"),
    bgMusic: z.string().optional().describe("Nama file musik latar dari static/"),
    scenes: z
      .array(
        z.object({
          sceneNumber: z.number().int().positive(),
          durationSec: z.number().positive(),
          narration: z.string(),
          visualNote: z.string().optional(),
        })
      )
      .min(1)
      .describe("Daftar adegan, durasi, narasi, dan catatan visual"),
  },
  async ({ slug, title, aspectRatio, durationSeconds, voice, bgMusic, scenes }) => {
    const safeSlug = slug
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!safeSlug) {
      throw new Error("Parameter slug tidak valid.");
    }

    const draftsDir = resolveSafePath("drafts");
    await fs.mkdir(draftsDir, { recursive: true });

    const draftData = {
      slug: safeSlug,
      title,
      aspectRatio,
      durationSeconds,
      voice: voice || null,
      bgMusic: bgMusic || null,
      createdAt: new Date().toISOString(),
      scenes,
    };

    const outPath = path.join(draftsDir, `${safeSlug}.json`);
    await fs.writeFile(outPath, JSON.stringify(draftData, null, 2) + "\n", "utf8");

    return {
      content: [
        {
          type: "text",
          text: `Draf video berhasil disimpan di drafts/${safeSlug}.json (${scenes.length} adegan, ${aspectRatio}, ${durationSeconds}s).`,
        },
      ],
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
