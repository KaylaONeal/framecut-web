/**
 * Pure studio state, PiP compositor geometry, chapter/trim export, and license
 * validation logic for Framecut (zero DOM dependencies).
 */

export const QUALITY_PRESETS = Object.freeze({
  "720p30": Object.freeze({
    id: "720p30",
    label: "720p · 30 fps (Free)",
    width: 1280,
    height: 720,
    fps: 30,
    videoBps: 2_500_000,
    proOnly: false,
  }),
  "1080p30": Object.freeze({
    id: "1080p30",
    label: "1080p · 30 fps (Pro)",
    width: 1920,
    height: 1080,
    fps: 30,
    videoBps: 5_000_000,
    proOnly: true,
  }),
  "1080p60": Object.freeze({
    id: "1080p60",
    label: "1080p · 60 fps (Pro)",
    width: 1920,
    height: 1080,
    fps: 60,
    videoBps: 8_000_000,
    proOnly: true,
  }),
});

const FREE_FEATURES = new Set(["record_basic", "download_webm", "keyframe_png"]);
const PRO_FEATURES = new Set([
  "pip_overlay",
  "trim_export",
  "chapter_export",
  "hd_bitrate",
  "saved_profiles",
]);

const MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

const PIP_ASPECT = Object.freeze({
  circle: 1,
  rounded: 4 / 3,
  wide: 16 / 9,
});

const PIP_CORNERS = new Set(["bottom-right", "bottom-left", "top-right", "top-left"]);

export function createRecorderState() {
  return {
    status: "idle",
    startedAtMs: null,
    pausedAtMs: null,
    accumulatedMs: 0,
  };
}

export function transitionRecorderState(state, action, nowMs = Date.now()) {
  const cur = state || createRecorderState();
  const ts = Number.isFinite(nowMs) ? nowMs : Date.now();

  if (action === "RESET") {
    return createRecorderState();
  }
  if (action === "START") {
    if (cur.status !== "idle" && cur.status !== "reviewing") {
      throw new Error(`Invalid recorder transition: ${cur.status} -> START`);
    }
    return {
      status: "recording",
      startedAtMs: ts,
      pausedAtMs: null,
      accumulatedMs: 0,
    };
  }
  if (action === "PAUSE") {
    if (cur.status !== "recording" || !Number.isFinite(cur.startedAtMs)) {
      throw new Error(`Invalid recorder transition: ${cur.status} -> PAUSE`);
    }
    return {
      status: "paused",
      startedAtMs: null,
      pausedAtMs: ts,
      accumulatedMs: cur.accumulatedMs + Math.max(0, ts - cur.startedAtMs),
    };
  }
  if (action === "RESUME") {
    if (cur.status !== "paused") {
      throw new Error(`Invalid recorder transition: ${cur.status} -> RESUME`);
    }
    return {
      status: "recording",
      startedAtMs: ts,
      pausedAtMs: null,
      accumulatedMs: cur.accumulatedMs,
    };
  }
  if (action === "STOP") {
    if (cur.status === "recording") {
      const added = Number.isFinite(cur.startedAtMs) ? Math.max(0, ts - cur.startedAtMs) : 0;
      return {
        status: "reviewing",
        startedAtMs: null,
        pausedAtMs: null,
        accumulatedMs: cur.accumulatedMs + added,
      };
    }
    if (cur.status === "paused") {
      return {
        status: "reviewing",
        startedAtMs: null,
        pausedAtMs: null,
        accumulatedMs: cur.accumulatedMs,
      };
    }
    throw new Error(`Invalid recorder transition: ${cur.status} -> STOP`);
  }
  throw new Error(`Unknown recorder action: ${String(action)}`);
}

export function getElapsedMs(state, nowMs = Date.now()) {
  if (!state) return 0;
  if (state.status === "recording" && Number.isFinite(state.startedAtMs)) {
    return state.accumulatedMs + Math.max(0, nowMs - state.startedAtMs);
  }
  return state.accumulatedMs;
}

export function computePipRect(stageWidth, stageHeight, config = {}) {
  const sw = Math.max(16, Math.round(Number(stageWidth) || 0));
  const sh = Math.max(16, Math.round(Number(stageHeight) || 0));
  const shape = Object.hasOwn(PIP_ASPECT, config.shape) ? config.shape : "rounded";
  const corner = PIP_CORNERS.has(config.corner) ? config.corner : "bottom-right";
  const rawScale = Number.isFinite(config.scale) ? config.scale : 0.22;
  const scale = Math.min(0.36, Math.max(0.12, rawScale));

  const margin = Math.max(8, Math.min(Math.round(Math.min(sw, sh) * 0.04), Math.floor(Math.min(sw, sh) * 0.2)));
  const maxWidth = Math.max(8, sw - 2 * margin);
  const maxHeight = Math.max(8, sh - 2 * margin);
  const aspect = PIP_ASPECT[shape];

  let width = Math.min(Math.max(8, Math.round(sw * scale)), maxWidth);
  let height = Math.round(width / aspect);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.min(maxWidth, Math.max(8, Math.round(height * aspect)));
    if (shape === "circle") {
      height = width;
    }
  }

  const x = corner.endsWith("right") ? sw - margin - width : margin;
  const y = corner.startsWith("bottom") ? sh - margin - height : margin;
  const radius =
    shape === "circle"
      ? Math.round(Math.min(width, height) / 2)
      : shape === "wide"
        ? Math.round(height * 0.1)
        : Math.round(height * 0.14);

  return { x, y, width, height, corner, shape, radius };
}

export function clampTrimRange(startSec, endSec, durationSec, minGapSec = 0.25) {
  const roundMs = (val) => Math.round(val * 1000) / 1000;
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? roundMs(durationSec) : 0;
  if (dur <= 0) {
    return { startSec: 0, endSec: 0, durationSec: 0, trimmedDurationSec: 0 };
  }
  const gap = Math.min(dur, Number.isFinite(minGapSec) && minGapSec > 0 ? minGapSec : 0);
  const rawStart = Number.isFinite(startSec) ? startSec : 0;
  const rawEnd = Number.isFinite(endSec) ? endSec : dur;

  const clampedStart = roundMs(Math.min(Math.max(0, rawStart), dur - gap));
  const clampedEnd = roundMs(Math.min(dur, Math.max(clampedStart + gap, rawEnd)));
  return {
    startSec: clampedStart,
    endSec: clampedEnd,
    durationSec: dur,
    trimmedDurationSec: roundMs(Math.max(0, clampedEnd - clampedStart)),
  };
}

export function formatTimecode(sec, includeTenths = true) {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalTenths = Math.floor(safe * 10 + 1e-6);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  const base = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return includeTenths ? `${base}.${tenths}` : base;
}

export function formatVttTimestamp(sec) {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return (
    `${String(hours).padStart(2, "0")}:` +
    `${String(minutes).padStart(2, "0")}:` +
    `${String(seconds).padStart(2, "0")}.` +
    `${String(ms).padStart(3, "0")}`
  );
}

export function addChapterCue(cues, timeSec, label, durationSec = Infinity) {
  const existing = Array.isArray(cues) ? cues : [];
  const ceiling = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const safeTime = Number.isFinite(timeSec)
    ? Math.round(Math.min(Math.max(0, timeSec), Number.isFinite(durationSec) ? ceiling : Math.max(0, timeSec)) * 1000) / 1000
    : 0;
  const cleanLabel = String(label || "").replace(/\s+/g, " ").trim().slice(0, 80) || "Chapter Marker";
  const next = [
    ...existing.map((c) => ({ ...c })),
    {
      id: `cue-${existing.length + 1}-${Math.round(safeTime * 1000)}`,
      timeSec: safeTime,
      label: cleanLabel,
    },
  ];
  next.sort((a, b) => a.timeSec - b.timeSec);
  return next;
}

export function buildChapterExports(cues, trimRange, meta = {}) {
  const range = clampTrimRange(trimRange?.startSec, trimRange?.endSec, trimRange?.durationSec || trimRange?.endSec || 0);
  const title = String(meta.title || "Framecut Recording").trim() || "Framecut Recording";
  const rawCues = Array.isArray(cues) ? cues : [];
  const scoped = rawCues
    .filter((c) => Number.isFinite(c?.timeSec) && c.timeSec >= range.startSec && c.timeSec <= range.endSec)
    .sort((a, b) => a.timeSec - b.timeSec)
    .map((c) => ({
      absoluteSec: c.timeSec,
      relativeSec: Math.round((c.timeSec - range.startSec) * 1000) / 1000,
      label: String(c.label || "Chapter").trim() || "Chapter",
    }));

  const effective = scoped.length
    ? scoped
    : [{ absoluteSec: range.startSec, relativeSec: 0, label: title }];

  const vttBlocks = ["WEBVTT", ""];
  effective.forEach((cue, idx) => {
    const startRel = cue.relativeSec;
    const endRel =
      idx + 1 < effective.length
        ? Math.max(startRel + 0.5, effective[idx + 1].relativeSec)
        : Math.max(startRel + 1, range.trimmedDurationSec || startRel + 1);
    vttBlocks.push(`${idx + 1}`);
    vttBlocks.push(`${formatVttTimestamp(startRel)} --> ${formatVttTimestamp(endRel)}`);
    vttBlocks.push(cue.label);
    vttBlocks.push("");
  });

  const mdLines = [
    `# ${title}`,
    "",
    `- Trim Window: ${formatTimecode(range.startSec)} -> ${formatTimecode(range.endSec)} (${formatTimecode(range.trimmedDurationSec)})`,
    `- Exported Locally: Zero Watermark`,
    "",
    "## Chapter Cues",
    "",
    ...effective.map((c) => `- **${formatTimecode(c.relativeSec, false)}** — ${c.label}`),
    "",
  ];

  const jsonPayload = {
    title,
    trimRange: range,
    chapters: effective,
  };

  return {
    webvtt: vttBlocks.join("\n"),
    markdown: mdLines.join("\n"),
    json: JSON.stringify(jsonPayload, null, 2),
  };
}

export function pickSupportedMimeType(isTypeSupportedFn) {
  if (typeof isTypeSupportedFn !== "function") return "";
  for (const candidate of MIME_CANDIDATES) {
    if (isTypeSupportedFn(candidate)) return candidate;
  }
  return "";
}

export function estimateRecordingBytes(durationSec, videoBps, audioBps = 128_000) {
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const totalBitsPerSec = Math.max(0, Number(videoBps) || 0) + Math.max(0, Number(audioBps) || 0);
  return Math.round((dur * totalBitsPerSec) / 8);
}

export function buildExportFilename(prefix, ext, date = new Date()) {
  const slug =
    String(prefix || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "framecut-clip";
  const cleanExt =
    String(ext || "webm")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "") || "webm";
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const stamp =
    `${d.getUTCFullYear()}` +
    `${String(d.getUTCMonth() + 1).padStart(2, "0")}` +
    `${String(d.getUTCDate()).padStart(2, "0")}-` +
    `${String(d.getUTCHours()).padStart(2, "0")}` +
    `${String(d.getUTCMinutes()).padStart(2, "0")}` +
    `${String(d.getUTCSeconds()).padStart(2, "0")}`;
  return `${slug}-${stamp}.${cleanExt}`;
}

export function isFeatureAllowed(feature, isPro) {
  if (FREE_FEATURES.has(feature)) return true;
  if (PRO_FEATURES.has(feature)) return Boolean(isPro);
  return false;
}

export function normalizeReceiptId(raw) {
  return String(raw ?? "").trim();
}

export function isValidStripeReceiptId(raw) {
  const clean = normalizeReceiptId(raw);
  return /^(?:cs_(?:live|test)_[A-Za-z0-9]{10,}|pi_[A-Za-z0-9]{10,}|ch_[A-Za-z0-9]{10,}|in_[A-Za-z0-9]{10,}|\d{4}-\d{4})$/.test(
    clean
  );
}

export function parseProCheckoutFromSearch(search) {
  const params = new URLSearchParams(String(search || ""));
  const candidate = normalizeReceiptId(params.get("pro_checkout") || "");
  return isValidStripeReceiptId(candidate) ? candidate : null;
}
