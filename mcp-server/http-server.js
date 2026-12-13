import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod";

const PROJECT_ROOT = path.resolve(process.cwd(), "..");
const PORT = Number(process.env.PORT) || 3000;

function resolveSafePath(relPath = ".") {
  const cleaned = String(relPath).replace(/^\/+/, "");
  const target = path.resolve(PROJECT_ROOT, cleaned);
  if (target !== PROJECT_ROOT && !target.startsWith(PROJECT_ROOT + path.sep)) {
    throw new Error("Akses di luar folder proyek ditolak.");
  }
  return target;
}

function sanitizeSlug(rawSlug) {
  const safeSlug = String(rawSlug || "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!safeSlug) {
    throw new Error("Parameter slug tidak valid.");
  }
  return safeSlug;
}

const SceneSchema = z.object({
  sceneNumber: z.number().int().positive(),
  durationSec: z.number().positive(),
  narration: z.string(),
  visualNote: z.string().optional(),
});

function createVideoMakerServer() {
  const server = new McpServer({
    name: "free-video-maker-mcp",
    version: "1.3.0-http",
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
      filepath: z.string().describe("Path relatif file, misalnya package.json"),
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
        return { content: [{ type: "text", text: "Folder static/ tidak ditemukan." }] };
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
            results.push(`- ${rel} (${(stat.size / 1024).toFixed(1)} KB)`);
          }
        }
        return results;
      }

      const assets = await scanDir(staticDir);
      return {
        content: [
          {
            type: "text",
            text: assets.length ? `Daftar aset di static/:\n${assets.join("\n")}` : "Folder static/ kosong.",
          },
        ],
      };
    }
  );

  server.tool(
    "create_video_draft",
    "Menyiapkan dan menyimpan draf skrip serta parameter video ke folder drafts/",
    {
      slug: z.string(),
      title: z.string(),
      aspectRatio: z.enum(["9:16", "16:9", "1:1"]).default("9:16"),
      durationSeconds: z.number().int().positive().max(600).default(60),
      voice: z.string().optional(),
      bgMusic: z.string().optional(),
      scenes: z.array(SceneSchema).min(1),
    },
    async ({ slug, title, aspectRatio, durationSeconds, voice, bgMusic, scenes }) => {
      const safeSlug = sanitizeSlug(slug);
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
        updatedAt: new Date().toISOString(),
        scenes,
      };

      await fs.writeFile(
        path.join(draftsDir, `${safeSlug}.json`),
        JSON.stringify(draftData, null, 2) + "\n",
        "utf8"
      );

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

  server.tool(
    "list_drafts",
    "Menampilkan daftar draf video yang tersimpan di folder drafts/",
    {},
    async () => {
      const draftsDir = resolveSafePath("drafts");
      try {
        await fs.access(draftsDir);
      } catch {
        return { content: [{ type: "text", text: "Folder drafts/ belum ada atau masih kosong." }] };
      }

      const entries = await fs.readdir(draftsDir, { withFileTypes: true });
      const draftFiles = entries
        .filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.endsWith(".render-plan.json"))
        .map((e) => e.name);

      if (!draftFiles.length) {
        return { content: [{ type: "text", text: "Belum ada file draf di drafts/." }] };
      }

      const summary = [];
      for (const file of draftFiles) {
        try {
          const parsed = JSON.parse(await fs.readFile(path.join(draftsDir, file), "utf8"));
          const sceneCount = Array.isArray(parsed.scenes) ? parsed.scenes.length : 0;
          summary.push(
            `- drafts/${file} | Judul: "${parsed.title || "-"}" | Rasio: ${parsed.aspectRatio || "-"} | Durasi: ${parsed.durationSeconds || "-"}s | Adegan: ${sceneCount}`
          );
        } catch {
          summary.push(`- drafts/${file} (tidak dapat diparse)`);
        }
      }

      return { content: [{ type: "text", text: `Daftar draf:\n${summary.join("\n")}` }] };
    }
  );

  server.tool(
    "read_and_update_draft",
    "Membaca isi draf di drafts/<slug>.json dan/atau mengedit field/adegannya",
    {
      slug: z.string(),
      updates: z
        .object({
          title: z.string().optional(),
          aspectRatio: z.enum(["9:16", "16:9", "1:1"]).optional(),
          durationSeconds: z.number().int().positive().max(600).optional(),
          voice: z.string().nullable().optional(),
          bgMusic: z.string().nullable().optional(),
          scenes: z.array(SceneSchema).min(1).optional(),
        })
        .optional(),
    },
    async ({ slug, updates }) => {
      const safeSlug = sanitizeSlug(slug);
      const draftPath = path.join(resolveSafePath("drafts"), `${safeSlug}.json`);
      const draft = JSON.parse(await fs.readFile(draftPath, "utf8"));

      if (updates) {
        if (typeof updates.title === "string") draft.title = updates.title;
        if (updates.aspectRatio) draft.aspectRatio = updates.aspectRatio;
        if (typeof updates.durationSeconds === "number") draft.durationSeconds = updates.durationSeconds;
        if (updates.voice !== undefined) draft.voice = updates.voice;
        if (updates.bgMusic !== undefined) draft.bgMusic = updates.bgMusic;
        if (updates.scenes) draft.scenes = updates.scenes;
        draft.updatedAt = new Date().toISOString();

        await fs.writeFile(draftPath, JSON.stringify(draft, null, 2) + "\n", "utf8");
      }

      return {
        content: [
          {
            type: "text",
            text: `${updates ? "Draf diperbarui" : "Isi draf"} (drafts/${safeSlug}.json):\n${JSON.stringify(draft, null, 2)}`,
          },
        ],
      };
    }
  );

  server.tool(
    "build_render_plan",
    "Menyusun parameter render dari draf dan menyimpannya ke drafts/<slug>.render-plan.json",
    {
      slug: z.string(),
      fps: z.number().int().min(15).max(60).default(30),
      outputFormat: z.enum(["mp4", "webm"]).default("mp4"),
      crf: z.number().int().min(14).max(35).default(23),
    },
    async ({ slug, fps, outputFormat, crf }) => {
      const safeSlug = sanitizeSlug(slug);
      const draftsDir = resolveSafePath("drafts");
      const draft = JSON.parse(await fs.readFile(path.join(draftsDir, `${safeSlug}.json`), "utf8"));

      const resolutionMap = {
        "9:16": { width: 1080, height: 1920, label: "Vertical Short (9:16)" },
        "16:9": { width: 1920, height: 1080, label: "Landscape (16:9)" },
        "1:1": { width: 1080, height: 1080, label: "Square (1:1)" },
      };
      const res = resolutionMap[draft.aspectRatio] || resolutionMap["9:16"];
      const scenes = Array.isArray(draft.scenes) ? draft.scenes : [];
      const scenesDurationSec = scenes.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0);
      const targetDurationSec = Number(draft.durationSeconds) || scenesDurationSec || 60;

      const renderPlan = {
        slug: safeSlug,
        title: draft.title,
        generatedAt: new Date().toISOString(),
        videoSpec: {
          aspectRatio: draft.aspectRatio || "9:16",
          preset: res.label,
          width: res.width,
          height: res.height,
          fps,
          outputFormat,
          crf,
          targetDurationSec,
          scenesDurationSec,
          durationDiffSec: Number((scenesDurationSec - targetDurationSec).toFixed(2)),
          totalFrames: Math.round(targetDurationSec * fps),
        },
        media: {
          voice: draft.voice || null,
          bgMusic: draft.bgMusic ? `static/${String(draft.bgMusic).replace(/^static\/+/, "")}` : null,
          outputFile: `out/${safeSlug}.${outputFormat}`,
        },
        sceneCount: scenes.length,
      };

      await fs.writeFile(
        path.join(draftsDir, `${safeSlug}.render-plan.json`),
        JSON.stringify(renderPlan, null, 2) + "\n",
        "utf8"
      );

      return {
        content: [
          {
            type: "text",
            text: `Render plan tersimpan di drafts/${safeSlug}.render-plan.json:\n${JSON.stringify(renderPlan, null, 2)}`,
          },
        ],
      };
    }
  );

  server.tool(
    "generate_ffmpeg_command",
    "Menyusun perintah ffmpeg siap jalan di Termux berdasarkan drafts/<slug>.render-plan.json",
    {
      slug: z.string(),
      backgroundInput: z.string().optional(),
      bgColor: z.string().default("0x0f0f12"),
    },
    async ({ slug, backgroundInput, bgColor }) => {
      const safeSlug = sanitizeSlug(slug);
      const plan = JSON.parse(
        await fs.readFile(path.join(resolveSafePath("drafts"), `${safeSlug}.render-plan.json`), "utf8")
      );

      const spec = plan.videoSpec || {};
      const width = Number(spec.width) || 1080;
      const height = Number(spec.height) || 1920;
      const fps = Number(spec.fps) || 30;
      const crf = Number(spec.crf) || 23;
      const duration = Number(spec.targetDurationSec) || 60;
      const format = spec.outputFormat || "mp4";
      const outputFile = plan.media?.outputFile || `out/${safeSlug}.${format}`;
      const bgMusic = plan.media?.bgMusic || null;

      const cleanBgHex = String(bgColor || "0x0f0f12").replace(/^#/, "0x");
      const scaleFilter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:${cleanBgHex},fps=${fps},format=yuv420p`;

      const cmdParts = ["mkdir -p out"];
      if (backgroundInput) {
        const safeBg = String(backgroundInput).replace(/^\/+/, "");
        const isImage = [".png", ".jpg", ".jpeg", ".webp"].includes(path.extname(safeBg).toLowerCase());
        cmdParts.push(
          isImage
            ? `ffmpeg -y -loop 1 -t ${duration} -i "${safeBg}"` +
                (bgMusic ? ` -stream_loop -1 -i "${bgMusic}"` : "") +
                ` -vf "${scaleFilter}"` +
                (bgMusic ? ` -t ${duration} -c:v libx264 -crf ${crf} -preset veryfast -c:a aac -b:a 128k -shortest "${outputFile}"` : ` -t ${duration} -c:v libx264 -crf ${crf} -preset veryfast "${outputFile}"`)
            : `ffmpeg -y -stream_loop -1 -i "${safeBg}"` +
                (bgMusic ? ` -stream_loop -1 -i "${bgMusic}"` : "") +
                ` -t ${duration} -vf "${scaleFilter}"` +
                (bgMusic ? ` -c:v libx264 -crf ${crf} -preset veryfast -c:a aac -b:a 128k -shortest "${outputFile}"` : ` -c:v libx264 -crf ${crf} -preset veryfast "${outputFile}"`)
        );
      } else {
        cmdParts.push(
          `ffmpeg -y -f lavfi -i "color=c=${cleanBgHex}:s=${width}x${height}:r=${fps}:d=${duration}"` +
            (bgMusic ? ` -stream_loop -1 -i "${bgMusic}"` : "") +
            ` -vf "format=yuv420p"` +
            (bgMusic ? ` -t ${duration} -c:v libx264 -crf ${crf} -preset veryfast -c:a aac -b:a 128k -shortest "${outputFile}"` : ` -t ${duration} -c:v libx264 -crf ${crf} -preset veryfast "${outputFile}"`)
        );
      }

      return {
        content: [
          {
            type: "text",
            text: `Perintah FFmpeg untuk "${safeSlug}" (${width}x${height} @ ${fps}fps, ${duration}s):\n\n${cmdParts.join(" && ")}`,
          },
        ],
      };
    }
  );

  return server;
}

const app = express();
const transports = {};

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "free-video-maker-mcp" });
});

app.get("/sse", async (_req, res) => {
  const server = createVideoMakerServer();
  const transport = new SSEServerTransport("/messages", res);
  transports[transport.sessionId] = transport;

  res.on("close", () => {
    delete transports[transport.sessionId];
  });

  await server.connect(transport);
});

app.post("/messages", async (req, res) => {
  const sessionId = String(req.query.sessionId || "");
  const transport = transports[sessionId];
  if (!transport) {
    res.status(400).send("Session tidak ditemukan");
    return;
  }
  await transport.handlePostMessage(req, res);
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`MCP HTTP/SSE server berjalan di port ${PORT}`);
});
