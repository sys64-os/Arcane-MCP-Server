/**
 * Arcane v3 path compatibility layer (branch fix/arcane-v3, 2026-12-29).
 *
 * Arcane v3 (diverifikasi terhadap spec OpenAPI v3.5.1 instance lokal + probe
 * live) merestrukturisasi API v1/v2:
 *   - "environments" di-rename menjadi "agents" (konsep 1:1 — /agents/{id}
 *     = "Get an environment");
 *   - verb endpoint spesifik (/containers/{id}/start) digantikan endpoint
 *     aksi generik dengan query ?action=start (enum action hasil probe live:
 *     start, stop, restart, kill, pause, unpause untuk kontainer;
 *     down, restart untuk proyek);
 *   - compose up/pull/redeploy pindah ke POST /projects/{pid}/deploy;
 *   - beberapa grup di-rename (container-registries→registries,
 *     customize/git-repositories→gitops/repositories, gitops-syncs→gitops/syncs,
 *     image-updates→images/updates, templates/variables→variables,
 *     events/environment→events/agent, api-keys→auth/me/apikeys,
 *     auto-update→autoupdate, system/docker-info→system/docker/info,
 *     deployment-snippets→deployment, volume browse→workspace).
 *
 * Lapisan ini menerjemahkan path/gaya lama (dipakai 180 tool yang ada) ke
 * bentuk v3 di satu chokepoint (ArcaneClient.request), sehingga modul tool
 * tidak perlu ditulis ulang. Fitur yang benar-benar tidak punya padanan v3
 * melempar ArcaneApiError 501 dengan pesan jelas (bukan 404 membingungkan).
 *
 * Shortcut: hanya untuk instance Arcane v3; untuk v1/v2 lama gunakan commit
 * sebelum branch ini (translate selalu aktif).
 */

import { ArcaneApiError } from "../utils/error-handler.js";

/** Verb lifecycle kontainer yang valid di v3 (probe live, container palsu → 404 vs 400). */
const CONTAINER_LIFECYCLE_VERBS = ["start", "stop", "restart", "kill", "pause", "unpause"];

/** Verb proyek yang di v3 tetap jadi ?action= (bukan endpoint terpisah). */
const PROJECT_ACTION_VERBS = ["down", "restart"];

/** Verb proyek yang pindah ke endpoint /deploy. */
const PROJECT_DEPLOY_VERBS = ["up", "pull", "redeploy", "deploy"];

export interface TranslatedRequest {
  path: string;
  params?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

/**
 * Fitur v2 yang tidak punya padanan di v3.5.1 (hasil pemetaan spec + probe).
 * Pesan dibuat jelas agar agent pengguna tahu ini keterbatasan versi, bukan bug.
 */
const UNSUPPORTED_PATTERNS: Array<[RegExp, string]> = [
  [/^\/agents\/[^/]+\/dashboard/, "dashboard environment tidak tersedia di Arcane v3"],
  [/^\/agents\/[^/]+\/notifications/, "notifikasi per-environment tidak tersedia di Arcane v3 (notifikasi kini global)"],
  [/^\/agents\/[^/]+\/job-schedules/, "penjadwalan job per-environment tidak tersedia di Arcane v3 (jalankan job via projects/{id}/jobs/{jobName}/run)"],
  [/^\/agents\/[^/]+\/updater\/containers/, "updater per-kontainer tidak tersedia di Arcane v3 (gunakan updater/run atau autoupdate per-kontainer)"],
  [/\/swarm\/services\/[^/]+\/scale/, "scale service via path lama tidak tersedia di Arcane v3 (gunakan swarm/services/{serviceId} PUT/POST)"],
  [/\/swarm\/services\/[^/]+\/logs/, "log service via path lama tidak tersedia di Arcane v3 (gunakan swarm/services/{serviceId}/tasks)"],
  [/\/system\/containers\/(start-all|stop-all|start-stopped)/, "aksi bulk kontainer belum dipetakan ke enum v3 (gunakan aksi per-kontainer)"],
  [/\/volumes\/[^/]+\/browse\/mkdir/, "mkdir via browse volume tidak tersedia di Arcane v3 (workspace volume: GET/PATCH)"],
  [/\/image-updates\/check-(all|multiple)/, "pemeriksaan gambar massal belum memiliki padanan v3 (gunakan images/updates/check per gambar)"],
  [/^\/settings/, "pengaturan global lama tidak tersedia di v3 (pengaturan kini per-agent: /agents/{id}/settings)"],
];

/**
 * Terjemahkan satu request v2-gaya menjadi bentuk v3.
 * Mengembalikan {path, params, body} yang sudah dimutakhirkan; params/body
 * asli tidak dimutasi (salinan dangkal).
 */
export function translateRequest(
  method: string,
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
  body?: unknown,
): TranslatedRequest {
  let p = path;
  const q: Record<string, string | number | boolean | undefined> = { ...(params || {}) };
  let b = body;

  // 1. environments → agents (rename konsep 1:1)
  p = p.replace(/^\/environments/, "/agents");

  // 2. Lifecycle kontainer: POST /agents/{id}/containers/{cid}/{verb}
  //    → POST /agents/{id}/containers/{cid}?action={verb}
  const contMatch = p.match(/^(\/agents\/[^/]+\/containers\/[^/]+)\/([a-z-]+)$/);
  if (contMatch && method === "POST" && CONTAINER_LIFECYCLE_VERBS.includes(contMatch[2])) {
    p = contMatch[1];
    q.action = contMatch[2];
  }

  // 3. Proyek: down/restart → ?action=; up/pull/redeploy/deploy → /deploy
  const projMatch = p.match(/^(\/agents\/[^/]+\/projects\/[^/]+)\/([a-z-]+)$/);
  if (projMatch && method === "POST") {
    const [, base, verb] = projMatch;
    if (PROJECT_ACTION_VERBS.includes(verb)) {
      p = base;
      q.action = verb;
    } else if (PROJECT_DEPLOY_VERBS.includes(verb)) {
      // v3: POST /agents/{id}/projects/{pid}/deploy?action={up|redeploy|pull}
      // (probe live: action dibaca dari QUERY — body diabaikan; nilai valid
      // up/redeploy/pull dikonfirmasi via proyek palsu → 200 + activityId NDJSON)
      p = `${base}/deploy`;
      q.action = verb;
    }
  }

  // 4. Aturan rename struktural (urutan: yang lebih spesifik dulu)
  p = p
    .replace(/^\/agents\/([^/]+)\/agent\/pair$/, "/agents/pair")
    .replace(/^\/container-registries/, "/registries")
    .replace(/^\/customize\/git-repositories/, "/gitops/repositories")
    .replace(/\/gitops-syncs\b/, "/gitops/syncs")
    .replace(/\/image-updates\//, "/images/updates/")
    .replace(/^\/templates\/variables/, "/variables")
    .replace(/^\/events\/environment\//, "/events/agent/")
    .replace(/^\/api-keys/, "/auth/me/apikeys")
    .replace(/\/auto-update$/, "/autoupdate")
    .replace(/\/system\/docker-info\b/, "/system/docker/info")
    .replace(/\/deployment-snippets\b/, "/deployment")
    .replace(/\/volumes\/([^/]+)\/browse\/content\b/, "/volumes/$1/workspace/file")
    .replace(/\/volumes\/([^/]+)\/browse\b/, "/volumes/$1/workspace")
    // backup volume: v2 sarang di bawah nama volume; v3 datar per agent
    .replace(/\/volumes\/([^/]+)\/backups\//, "/volumes/backups/");

  // 5. Fitur tanpa padanan v3 → error 501 yang jelas
  for (const [re, msg] of UNSUPPORTED_PATTERNS) {
    if (re.test(p)) {
      throw new ArcaneApiError(
        `Arcane v3: ${msg} (path asli: ${path})`,
        501,
        "NOT_AVAILABLE_IN_V3",
        undefined,
        path,
      );
    }
  }

  return { path: p, params: Object.keys(q).length ? q : params, body: b };
}

/**
 * Nama entitas yang toleran terhadap variasi field v2/v3.
 * Runtime v3.5.1 (hasil probe live) mengirim `names` (array) pada item
 * container padahal spek/skema menjanjikan `name` tunggal — spec & runtime
 * menyimpang, runtime yang menang. Helper ini membaca keduanya (+ kapital).
 */
export function displayName(obj: unknown): string {
  if (!obj || typeof obj !== "object") return "";
  const o = obj as Record<string, unknown>;
  if (typeof o.name === "string" && o.name) return o.name;
  for (const key of ["names", "Names"]) {
    const v = o[key];
    if (Array.isArray(v) && typeof v[0] === "string" && v[0]) return v[0];
    if (typeof v === "string" && v) return v;
  }
  return "";
}

/**
 * Normalisasi paginasi respons v3 ke field yang dibaca tool v2.
 * v3 PaginationResponse: currentPage / totalItems / itemsPerPage / hasNextPage /
 * totalPages / grandTotalItems. Tool v2 membaca pagination.total / .start / .limit.
 * Field asli DIPERTAHANKAN — alias hanya ditambahkan bila belum ada. Respons
 * array (NDJSON multi-objek) dan objek tanpa paginasi dilewati apa adanya.
 */
export function normalizeV3Response(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parsed;
  const obj = parsed as Record<string, unknown>;
  const pag = obj.pagination;
  if (!pag || typeof pag !== "object") return parsed;
  const p = pag as Record<string, unknown>;
  if (typeof p.total === "number") return parsed; // sudah bentuk v2
  const out: Record<string, unknown> = { ...p };
  if (typeof p.totalItems === "number") out.total = p.totalItems;
  if (typeof p.itemsPerPage === "number") {
    out.limit = p.itemsPerPage;
    if (typeof p.currentPage === "number") out.start = (p.currentPage - 1) * p.itemsPerPage;
  }
  obj.pagination = out;
  return obj;
}