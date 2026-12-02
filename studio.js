import {
  QUALITY_PRESETS,
  createRecorderState,
  transitionRecorderState,
  getElapsedMs,
  computePipRect,
  clampTrimRange,
  formatTimecode,
  addChapterCue,
  buildChapterExports,
  pickSupportedMimeType,
  estimateRecordingBytes,
  buildExportFilename,
  isFeatureAllowed,
  normalizeReceiptId,
  isValidStripeReceiptId,
  parseProCheckoutFromSearch,
} from "./studio_engine.mjs";

const PRO_STORAGE_KEY = "framecut_pro_v1";
const PROFILES_STORAGE_KEY = "framecut_profiles_v1";

const el = {
  stageCanvas: document.getElementById("stageCanvas"),
  reviewPlayer: document.getElementById("reviewPlayer"),
  tallyChip: document.getElementById("tallyChip"),
  tallyLabel: document.getElementById("tallyLabel"),
  timecodeReadout: document.getElementById("timecodeReadout"),
  specReadout: document.getElementById("specReadout"),
  sizeReadout: document.getElementById("sizeReadout"),
  stageModeSwitch: document.getElementById("stageModeSwitch"),
  recordBtn: document.getElementById("recordBtn"),
  recordBtnLabel: document.getElementById("recordBtnLabel"),
  pauseBtn: document.getElementById("pauseBtn"),
  pauseBtnLabel: document.getElementById("pauseBtnLabel"),
  keyframeBtn: document.getElementById("keyframeBtn"),
  downloadBtn: document.getElementById("downloadBtn"),
  transportFeedback: document.getElementById("transportFeedback"),
  trimStartRange: document.getElementById("trimStartRange"),
  trimEndRange: document.getElementById("trimEndRange"),
  trimStartReadout: document.getElementById("trimStartReadout"),
  trimEndReadout: document.getElementById("trimEndReadout"),
  trimWindowReadout: document.getElementById("trimWindowReadout"),
  cueLabelInput: document.getElementById("cueLabelInput"),
  addCueBtn: document.getElementById("addCueBtn"),
  cueList: document.getElementById("cueList"),
  exportCuesBtn: document.getElementById("exportCuesBtn"),
  exportNotesBtn: document.getElementById("exportNotesBtn"),
  exportTrimBtn: document.getElementById("exportTrimBtn"),
  sourceDemoBtn: document.getElementById("sourceDemoBtn"),
  sourceScreenBtn: document.getElementById("sourceScreenBtn"),
  micToggle: document.getElementById("micToggle"),
  sysAudioToggle: document.getElementById("sysAudioToggle"),
  qualitySelect: document.getElementById("qualitySelect"),
  pipToggle: document.getElementById("pipToggle"),
  pipPreviewBtn: document.getElementById("pipPreviewBtn"),
  pipCornerGroup: document.getElementById("pipCornerGroup"),
  pipShapeGroup: document.getElementById("pipShapeGroup"),
  pipScaleRange: document.getElementById("pipScaleRange"),
  pipScaleReadout: document.getElementById("pipScaleReadout"),
  profileNameInput: document.getElementById("profileNameInput"),
  saveProfileBtn: document.getElementById("saveProfileBtn"),
  profilesList: document.getElementById("profilesList"),
  clipCountBadge: document.getElementById("clipCountBadge"),
  clipList: document.getElementById("clipList"),
  proBadge: document.getElementById("proBadge"),
  openProBtn: document.getElementById("openProBtn"),
  trimProTag: document.getElementById("trimProTag"),
  pipProTag: document.getElementById("pipProTag"),
  profileProTag: document.getElementById("profileProTag"),
  proModal: document.getElementById("proModal"),
  closeProBtn: document.getElementById("closeProBtn"),
  receiptInput: document.getElementById("receiptInput"),
  activateProBtn: document.getElementById("activateProBtn"),
  receiptStatus: document.getElementById("receiptStatus"),
};

const ctx = el.stageCanvas.getContext("2d");

const state = {
  recorderState: createRecorderState(),
  sourceMode: "demo",
  qualityId: "720p30",
  pipEnabled: false,
  pipPreview: true,
  pipConfig: { corner: "bottom-right", shape: "rounded", scale: 0.22 },
  isPro: false,
  licenseReceipt: "",
  displayStream: null,
  displayVideo: document.createElement("video"),
  webcamStream: null,
  webcamVideo: document.createElement("video"),
  micStream: null,
  mediaRecorder: null,
  recordedChunks: [],
  clips: [],
  activeClipId: null,
  trimDurationSec: 0,
  trimStartSec: 0,
  trimEndSec: 0,
  cues: [],
  profiles: [],
  reviewVisible: false,
  tickTimer: null,
  rafId: null,
};

state.displayVideo.muted = true;
state.displayVideo.playsInline = true;
state.webcamVideo.muted = true;
state.webcamVideo.playsInline = true;

function loadStoredState() {
  try {
    const queryReceipt = parseProCheckoutFromSearch(window.location.search);
    if (queryReceipt) {
      localStorage.setItem(PRO_STORAGE_KEY, queryReceipt);
      const cleanUrl = window.location.pathname + (window.location.hash || "");
      window.history.replaceState({}, "", cleanUrl);
    }
    const stored = normalizeReceiptId(localStorage.getItem(PRO_STORAGE_KEY) || "");
    if (isValidStripeReceiptId(stored)) {
      state.isPro = true;
      state.licenseReceipt = stored;
    }
    const rawProfiles = localStorage.getItem(PROFILES_STORAGE_KEY);
    if (rawProfiles) {
      const parsed = JSON.parse(rawProfiles);
      if (Array.isArray(parsed)) {
        state.profiles = parsed;
      }
    }
  } catch {
    // Ignore storage read blocks
  }
}

function saveProfiles() {
  try {
    localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(state.profiles));
  } catch {
    // Ignore storage quota issues
  }
}

function activePreset() {
  return QUALITY_PRESETS[state.qualityId] || QUALITY_PRESETS["720p30"];
}

function activeClip() {
  return state.clips.find((c) => c.id === state.activeClipId) || null;
}

function triggerDownload(blobOrUrl, filename) {
  const url = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof blobOrUrl !== "string") {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function openProModal(reason = "") {
  el.proModal.hidden = false;
  if (reason) {
    el.receiptStatus.classList.remove("error");
    el.receiptStatus.textContent = reason;
  }
  el.receiptInput.focus();
}

function closeProModal() {
  el.proModal.hidden = true;
}

function requirePro(feature, reason) {
  if (isFeatureAllowed(feature, state.isPro)) {
    return true;
  }
  openProModal(reason);
  return false;
}

function syncHeaderAndProUI() {
  el.proBadge.hidden = !state.isPro;
  el.openProBtn.textContent = state.isPro ? "Pro Unlocked" : "Unlock Pro — $14.99";
  [el.trimProTag, el.pipProTag, el.profileProTag].forEach((badge) => {
    badge.classList.toggle("unlocked", state.isPro);
    badge.textContent = state.isPro ? "Unlocked" : badge === el.trimProTag ? "Pro Export" : "Pro";
  });
}

function syncQualityUI() {
  const preset = activePreset();
  if (el.stageCanvas.width !== preset.width || el.stageCanvas.height !== preset.height) {
    el.stageCanvas.width = preset.width;
    el.stageCanvas.height = preset.height;
  }
  el.specReadout.textContent = `${preset.width}×${preset.height} · ${preset.fps} fps`;
}

function syncTrimUI() {
  const dur = Math.max(0, state.trimDurationSec);
  const range = clampTrimRange(state.trimStartSec, state.trimEndSec, dur, Math.min(0.25, dur));
  state.trimStartSec = range.startSec;
  state.trimEndSec = range.endSec;

  const sliderMax = dur > 0 ? dur.toFixed(1) : "10";
  el.trimStartRange.max = sliderMax;
  el.trimEndRange.max = sliderMax;
  el.trimStartRange.disabled = dur <= 0;
  el.trimEndRange.disabled = dur <= 0;
  el.trimStartRange.value = String(range.startSec);
  el.trimEndRange.value = String(range.endSec);

  el.trimStartReadout.textContent = formatTimecode(range.startSec);
  el.trimEndReadout.textContent = formatTimecode(range.endSec);
  el.trimWindowReadout.textContent = `${formatTimecode(range.startSec)} -> ${formatTimecode(range.endSec)} (${formatTimecode(range.trimmedDurationSec)})`;
}

function renderCueList() {
  if (!state.cues.length) {
    el.cueList.innerHTML = `<p class="empty-state">No chapter cues added yet. Add markers during or after recording.</p>`;
    return;
  }
  el.cueList.innerHTML = "";
  state.cues.forEach((cue) => {
    const row = document.createElement("div");
    row.className = "cue-item";

    const main = document.createElement("div");
    main.className = "item-main";
    const stamp = document.createElement("span");
    stamp.className = "item-sub";
    stamp.textContent = formatTimecode(cue.timeSec);
    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = cue.label;
    main.append(stamp, title);

    const actions = document.createElement("div");
    actions.className = "field-row";
    if (state.reviewVisible && el.reviewPlayer.src) {
      const seekBtn = document.createElement("button");
      seekBtn.type = "button";
      seekBtn.className = "btn sm";
      seekBtn.textContent = "Seek";
      seekBtn.addEventListener("click", () => {
        el.reviewPlayer.currentTime = cue.timeSec;
      });
      actions.appendChild(seekBtn);
    }
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn sm";
    delBtn.textContent = "Remove";
    delBtn.addEventListener("click", () => {
      state.cues = state.cues.filter((c) => c.id !== cue.id);
      renderCueList();
    });
    actions.appendChild(delBtn);

    row.append(main, actions);
    el.cueList.appendChild(row);
  });
}

function renderClipList() {
  el.clipCountBadge.textContent = `${state.clips.length} clip${state.clips.length === 1 ? "" : "s"}`;
  if (!state.clips.length) {
    el.clipList.innerHTML = `<p class="empty-state">Recorded zero-watermark WebM takes appear here for instant replay or download.</p>`;
    el.downloadBtn.disabled = true;
    return;
  }
  el.downloadBtn.disabled = !activeClip();
  el.clipList.innerHTML = "";

  state.clips.forEach((clip) => {
    const row = document.createElement("div");
    row.className = "clip-item";

    const main = document.createElement("div");
    main.className = "item-main";
    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = clip.filename;
    const meta = document.createElement("span");
    meta.className = "item-sub";
    meta.textContent = `${formatTimecode(clip.durationSec)} · ${(clip.blob.size / 1024).toFixed(0)} KB`;
    main.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "field-row";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = clip.id === state.activeClipId && state.reviewVisible ? "btn sm active" : "btn sm";
    playBtn.textContent = "Review";
    playBtn.addEventListener("click", () => selectClipForReview(clip.id));

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "btn sm teal";
    dlBtn.textContent = "WebM";
    dlBtn.addEventListener("click", () => triggerDownload(clip.blob, clip.filename));

    actions.append(playBtn, dlBtn);
    row.append(main, actions);
    el.clipList.appendChild(row);
  });
}

function renderProfiles() {
  if (!state.profiles.length) {
    el.profilesList.innerHTML = `<p class="empty-state">Save PiP corner, shape, and resolution presets locally.</p>`;
    return;
  }
  el.profilesList.innerHTML = "";
  state.profiles.forEach((prof) => {
    const row = document.createElement("div");
    row.className = "profile-item";

    const main = document.createElement("div");
    main.className = "item-main";
    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = prof.name;
    const sub = document.createElement("span");
    sub.className = "item-sub";
    sub.textContent = `${prof.qualityId} · ${prof.pipConfig.corner}`;
    main.append(title, sub);

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "btn sm";
    loadBtn.textContent = "Apply";
    loadBtn.addEventListener("click", () => {
      if (!requirePro("saved_profiles", "Applying saved studio profiles requires Framecut Pro ($14.99 one-time).")) return;
      state.qualityId = prof.qualityId;
      el.qualitySelect.value = prof.qualityId;
      state.pipConfig = { ...prof.pipConfig };
      state.pipEnabled = Boolean(prof.pipEnabled);
      syncQualityUI();
      syncPipUI();
      el.transportFeedback.textContent = `Applied profile "${prof.name}"`;
    });

    row.append(main, loadBtn);
    el.profilesList.appendChild(row);
  });
}

function syncPipUI() {
  el.pipToggle.classList.toggle("active", state.pipEnabled);
  el.pipToggle.setAttribute("aria-pressed", String(state.pipEnabled));
  el.pipToggle.textContent = state.pipEnabled ? "Webcam PiP Active" : "Enable Webcam PiP";

  el.pipPreviewBtn.classList.toggle("active", state.pipPreview);
  el.pipPreviewBtn.setAttribute("aria-pressed", String(state.pipPreview));

  el.pipScaleRange.value = String(state.pipConfig.scale);
  el.pipScaleReadout.textContent = `${Math.round(state.pipConfig.scale * 100)}%`;

  el.pipCornerGroup.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.corner === state.pipConfig.corner);
  });
  el.pipShapeGroup.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.shape === state.pipConfig.shape);
  });
}

function syncTransportUI() {
  const status = state.recorderState.status;
  el.tallyChip.dataset.state = status;
  const labels = {
    idle: "STANDBY",
    recording: "REC",
    paused: "PAUSED",
    reviewing: "REVIEW",
  };
  el.tallyLabel.textContent = labels[status] || "STANDBY";

  const isRecOrPaused = status === "recording" || status === "paused";
  el.recordBtn.dataset.recording = String(isRecOrPaused);
  el.recordBtnLabel.textContent = isRecOrPaused ? "Stop Recording" : "Start Recording";
  el.pauseBtn.disabled = !isRecOrPaused;
  el.pauseBtnLabel.textContent = status === "paused" ? "Resume" : "Pause";

  const sec = getElapsedMs(state.recorderState) / 1000;
  el.timecodeReadout.textContent = formatTimecode(sec);
  const estMb = estimateRecordingBytes(sec, activePreset().videoBps) / (1024 * 1024);
  el.sizeReadout.textContent = `Est. ${estMb.toFixed(1)} MB`;

  el.stageCanvas.hidden = state.reviewVisible;
  el.reviewPlayer.hidden = !state.reviewVisible;
  el.stageModeSwitch.hidden = !activeClip();
  el.stageModeSwitch.textContent = state.reviewVisible ? "Live Monitor" : "Review Player";
}

function selectClipForReview(clipId) {
  const clip = state.clips.find((c) => c.id === clipId);
  if (!clip) return;
  state.activeClipId = clip.id;
  state.reviewVisible = true;
  el.reviewPlayer.src = clip.url;
  state.trimDurationSec = clip.durationSec;
  state.trimStartSec = 0;
  state.trimEndSec = clip.durationSec;
  syncTrimUI();
  syncTransportUI();
  renderClipList();
  renderCueList();
}

function drawRoundedRectPath(context, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + w, y, x + w, y + h, radius);
  context.arcTo(x + w, y + h, x, y + h, radius);
  context.arcTo(x, y + h, x, y, radius);
  context.arcTo(x, y, x + w, y, radius);
  context.closePath();
}

function drawSyntheticDemoFrame(w, h, tSec) {
  ctx.fillStyle = "#0B0D10";
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural workbench backdrop (inside monitor stage)
  ctx.fillStyle = "#141820";
  drawRoundedRectPath(ctx, w * 0.06, h * 0.09, w * 0.88, h * 0.82, 18);
  ctx.fill();
  ctx.strokeStyle = "#2A303C";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top mock editor chrome
  ctx.fillStyle = "#1B202A";
  drawRoundedRectPath(ctx, w * 0.08, h * 0.13, w * 0.84, h * 0.09, 10);
  ctx.fill();

  const colors = ["#E5484D", "#F59E0B", "#14B8A6"];
  colors.forEach((c, idx) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(w * 0.11 + idx * 24, h * 0.175, 6, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = "#F3F5F8";
  ctx.font = `600 ${Math.round(h * 0.03)}px "Space Grotesk", sans-serif`;
  ctx.fillText("Framecut Local Capture Engine — Synthetic Stage", w * 0.18, h * 0.184);

  // Animated code & waveform telemetry block
  ctx.fillStyle = "#0E1117";
  drawRoundedRectPath(ctx, w * 0.08, h * 0.25, w * 0.5, h * 0.59, 12);
  ctx.fill();
  ctx.strokeStyle = "#252B37";
  ctx.stroke();

  const barCount = 18;
  const barW = (w * 0.44) / barCount;
  for (let i = 0; i < barCount; i++) {
    const wave = 0.25 + 0.65 * Math.abs(Math.sin(tSec * 2.6 + i * 0.42));
    const barH = wave * (h * 0.28);
    ctx.fillStyle = i % 5 === 0 ? "#E5484D" : "#14B8A6";
    ctx.fillRect(
      w * 0.11 + i * barW,
      h * 0.56 - barH,
      Math.max(6, barW - 6),
      barH
    );
  }

  ctx.fillStyle = "#9BA4B5";
  ctx.font = `500 ${Math.round(h * 0.025)}px "JetBrains Mono", monospace`;
  ctx.fillText(`STREAM: CANVAS COMPOSITOR -> WEBM`, w * 0.11, h * 0.66);
  ctx.fillText(`WATERMARK: NONE · SERVER UPLOAD: 0 BYTES`, w * 0.11, h * 0.72);
  ctx.fillStyle = "#2DD4BF";
  ctx.fillText(`CLOCK: ${formatTimecode(tSec)}`, w * 0.11, h * 0.78);

  // Live swept progress sweep inside monitor
  const sweepX = w * 0.61;
  const sweepW = w * 0.31;
  ctx.fillStyle = "#10141C";
  drawRoundedRectPath(ctx, sweepX, h * 0.25, sweepW, h * 0.35, 12);
  ctx.fill();
  ctx.strokeStyle = "#252B37";
  ctx.stroke();

  ctx.fillStyle = "#F3F5F8";
  ctx.font = `600 ${Math.round(h * 0.028)}px "Space Grotesk", sans-serif`;
  ctx.fillText("Client-Side Trim", sweepX + 20, h * 0.32);
  ctx.fillStyle = "#9BA4B5";
  ctx.font = `400 ${Math.round(h * 0.022)}px "Inter", sans-serif`;
  ctx.fillText("Pause/Resume + Chapter VTT", sweepX + 20, h * 0.37);

  const pulse = (Math.sin(tSec * 3) + 1) / 2;
  ctx.fillStyle = "#21252E";
  ctx.fillRect(sweepX + 20, h * 0.45, sweepW - 40, 10);
  ctx.fillStyle = "#14B8A6";
  ctx.fillRect(sweepX + 20, h * 0.45, (sweepW - 40) * (0.25 + 0.75 * pulse), 10);
}

function drawStageLoop(now) {
  const w = el.stageCanvas.width;
  const h = el.stageCanvas.height;
  const elapsedSec =
    state.recorderState.status === "idle"
      ? now / 1000
      : getElapsedMs(state.recorderState) / 1000;

  if (state.sourceMode === "screen" && state.displayVideo.readyState >= 2) {
    ctx.fillStyle = "#0B0D10";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(state.displayVideo, 0, 0, w, h);
  } else {
    drawSyntheticDemoFrame(w, h, elapsedSec);
  }

  const showPipOverlay = state.pipEnabled || state.pipPreview;
  if (showPipOverlay) {
    const pip = computePipRect(w, h, state.pipConfig);
    ctx.save();
    drawRoundedRectPath(ctx, pip.x, pip.y, pip.width, pip.height, pip.radius);
    ctx.clip();

    if (state.pipEnabled && state.webcamVideo.readyState >= 2) {
      ctx.drawImage(state.webcamVideo, pip.x, pip.y, pip.width, pip.height);
    } else {
      ctx.fillStyle = "#1C212B";
      ctx.fillRect(pip.x, pip.y, pip.width, pip.height);
      ctx.fillStyle = "#2DD4BF";
      ctx.beginPath();
      ctx.arc(pip.x + pip.width * 0.5, pip.y + pip.height * 0.42, pip.height * 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#9BA4B5";
      const pipFontPx = Math.max(10, Math.min(Math.round(pip.height * 0.11), Math.round(pip.width * 0.095)));
      ctx.font = `600 ${pipFontPx}px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.fillText(
        state.pipEnabled ? "CAM LIVE" : "PIP PRO",
        pip.x + pip.width * 0.5,
        pip.y + pip.height * 0.78
      );
      ctx.textAlign = "left";
    }
    ctx.restore();

    ctx.save();
    drawRoundedRectPath(ctx, pip.x, pip.y, pip.width, pip.height, pip.radius);
    ctx.strokeStyle = state.pipEnabled ? "#14B8A6" : "#9BA4B5";
    ctx.lineWidth = state.pipEnabled ? 3 : 2;
    if (!state.pipEnabled) ctx.setLineDash([7, 5]);
    ctx.stroke();
    ctx.restore();
  }

  state.rafId = requestAnimationFrame(drawStageLoop);
}

async function ensureScreenCapture() {
  if (state.displayStream && state.displayStream.active) return state.displayStream;
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("Screen capture API unavailable in this browser.");
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: activePreset().fps },
    audio: el.sysAudioToggle.checked,
  });
  state.displayStream = stream;
  state.displayVideo.srcObject = stream;
  await state.displayVideo.play().catch(() => {});
  return stream;
}

async function ensureWebcamCapture() {
  if (state.webcamStream && state.webcamStream.active) return state.webcamStream;
  if (!navigator.mediaDevices?.getUserMedia) return null;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    state.webcamStream = stream;
    state.webcamVideo.srcObject = stream;
    await state.webcamVideo.play().catch(() => {});
    return stream;
  } catch {
    return null;
  }
}

async function ensureMicAudioTracks() {
  if (!el.micToggle.checked || !navigator.mediaDevices?.getUserMedia) return [];
  try {
    if (!state.micStream || !state.micStream.active) {
      state.micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }
    return state.micStream.getAudioTracks();
  } catch {
    el.transportFeedback.textContent = "Microphone blocked — recording video without mic.";
    return [];
  }
}

async function startRecording() {
  try {
    state.reviewVisible = false;
    el.reviewPlayer.pause();

    if (state.sourceMode === "screen") {
      await ensureScreenCapture();
      if (state.pipEnabled && isFeatureAllowed("pip_overlay", state.isPro)) {
        await ensureWebcamCapture();
      }
    }
    const micTracks = state.sourceMode === "screen" ? await ensureMicAudioTracks() : [];
    const sysAudioTracks =
      state.sourceMode === "screen" && el.sysAudioToggle.checked && state.displayStream
        ? state.displayStream.getAudioTracks()
        : [];

    const preset = activePreset();
    let canvasStream;
    try {
      canvasStream = el.stageCanvas.captureStream(preset.fps);
    } catch {
      canvasStream = el.stageCanvas.captureStream();
    }

    const combinedStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...sysAudioTracks,
      ...micTracks,
    ]);

    const mimeType = pickSupportedMimeType(
      (candidate) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(candidate)
    );

    let recorder;
    try {
      recorder = new MediaRecorder(combinedStream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: preset.videoBps,
      });
    } catch {
      recorder = new MediaRecorder(combinedStream);
    }

    state.recordedChunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        state.recordedChunks.push(event.data);
      }
    };

    state.mediaRecorder = recorder;
    state.recorderState = transitionRecorderState(state.recorderState, "START", Date.now());
    recorder.start(200);

    clearInterval(state.tickTimer);
    state.tickTimer = setInterval(syncTransportUI, 100);
    el.transportFeedback.textContent = "Recording locally in browser memory…";
    syncTransportUI();
  } catch (err) {
    el.transportFeedback.textContent = `Capture not started: ${err.message}`;
  }
}

async function stopRecording() {
  const recorder = state.mediaRecorder;
  if (!recorder) return;

  const stopPromise = new Promise((resolve) => {
    recorder.onstop = () => resolve();
  });

  state.recorderState = transitionRecorderState(state.recorderState, "STOP", Date.now());
  clearInterval(state.tickTimer);

  if (recorder.state !== "inactive") {
    recorder.stop();
  }
  await stopPromise;

  const mime = recorder.mimeType || "video/webm";
  const blob = new Blob(state.recordedChunks, { type: mime });
  const durationSec = Math.max(0.5, getElapsedMs(state.recorderState) / 1000);
  const clip = {
    id: `clip-${Date.now()}`,
    filename: buildExportFilename("framecut", "webm"),
    blob,
    url: URL.createObjectURL(blob),
    durationSec,
    mimeType: mime,
  };
  state.clips.unshift(clip);
  selectClipForReview(clip.id);
  el.transportFeedback.textContent = `Ready · ${clip.filename} (${(blob.size / 1024).toFixed(0)} KB)`;
}

function togglePause() {
  const recorder = state.mediaRecorder;
  if (!recorder) return;
  if (state.recorderState.status === "recording") {
    if (recorder.state === "recording" && typeof recorder.pause === "function") {
      recorder.pause();
    }
    state.recorderState = transitionRecorderState(state.recorderState, "PAUSE", Date.now());
    el.transportFeedback.textContent = "Recording paused — resume anytime";
  } else if (state.recorderState.status === "paused") {
    if (recorder.state === "paused" && typeof recorder.resume === "function") {
      recorder.resume();
    }
    state.recorderState = transitionRecorderState(state.recorderState, "RESUME", Date.now());
    el.transportFeedback.textContent = "Recording resumed…";
  }
  syncTransportUI();
}

function savePngKeyframe() {
  const filename = buildExportFilename("framecut-keyframe", "png");
  el.stageCanvas.toBlob((blob) => {
    if (!blob) return;
    triggerDownload(blob, filename);
    el.transportFeedback.textContent = `Saved keyframe ${filename}`;
  }, "image/png");
}

function handleAddCue() {
  const currentSec =
    state.reviewVisible && el.reviewPlayer.currentTime > 0
      ? el.reviewPlayer.currentTime
      : Math.max(0, getElapsedMs(state.recorderState) / 1000);
  const ceiling = state.trimDurationSec > 0 ? state.trimDurationSec : Infinity;
  state.cues = addChapterCue(state.cues, currentSec, el.cueLabelInput.value, ceiling);
  el.cueLabelInput.value = "";
  renderCueList();
  el.transportFeedback.textContent = `Added chapter cue at ${formatTimecode(currentSec)}`;
}

function wireEvents() {
  el.recordBtn.addEventListener("click", () => {
    if (state.recorderState.status === "recording" || state.recorderState.status === "paused") {
      void stopRecording();
    } else {
      void startRecording();
    }
  });

  el.pauseBtn.addEventListener("click", togglePause);
  el.keyframeBtn.addEventListener("click", savePngKeyframe);
  el.downloadBtn.addEventListener("click", () => {
    const clip = activeClip();
    if (!clip) return;
    triggerDownload(clip.blob, clip.filename);
    el.transportFeedback.textContent = `Downloaded ${clip.filename}`;
  });

  el.stageModeSwitch.addEventListener("click", () => {
    state.reviewVisible = !state.reviewVisible;
    syncTransportUI();
    renderClipList();
  });

  el.trimStartRange.addEventListener("input", () => {
    state.trimStartSec = Number(el.trimStartRange.value);
    syncTrimUI();
  });
  el.trimEndRange.addEventListener("input", () => {
    state.trimEndSec = Number(el.trimEndRange.value);
    syncTrimUI();
  });

  el.addCueBtn.addEventListener("click", handleAddCue);

  const exportArtifact = (feature, reason, key, mime, prefix, ext, statusMsg) => {
    if (!requirePro(feature, reason)) return;
    const clip = activeClip();
    const exports = buildChapterExports(
      state.cues,
      { startSec: state.trimStartSec, endSec: state.trimEndSec, durationSec: state.trimDurationSec },
      { title: clip?.filename || "Framecut Studio Session" }
    );
    triggerDownload(new Blob([exports[key]], { type: mime }), buildExportFilename(prefix, ext));
    el.transportFeedback.textContent = statusMsg;
  };

  el.exportCuesBtn.addEventListener("click", () =>
    exportArtifact("chapter_export", "Chapter (.vtt) export requires Framecut Pro ($14.99 one-time).", "webvtt", "text/vtt", "framecut-chapters", "vtt", "Exported trimmed .vtt chapters")
  );
  el.exportNotesBtn.addEventListener("click", () =>
    exportArtifact("chapter_export", "Chapter (.md) notes export requires Framecut Pro ($14.99 one-time).", "markdown", "text/markdown", "framecut-notes", "md", "Exported trimmed .md chapter notes")
  );
  el.exportTrimBtn.addEventListener("click", () =>
    exportArtifact("trim_export", "Trim cut specification export requires Framecut Pro ($14.99 one-time).", "json", "application/json", "framecut-cut-spec", "json", "Exported trimmed cut spec JSON")
  );

  el.sourceDemoBtn.addEventListener("click", () => {
    state.sourceMode = "demo";
    el.sourceDemoBtn.classList.add("active");
    el.sourceScreenBtn.classList.remove("active");
    el.transportFeedback.textContent = "Synthetic demo stage selected";
  });

  el.sourceScreenBtn.addEventListener("click", async () => {
    state.sourceMode = "screen";
    el.sourceScreenBtn.classList.add("active");
    el.sourceDemoBtn.classList.remove("active");
    try {
      await ensureScreenCapture();
      el.transportFeedback.textContent = "Live screen/window capture armed";
    } catch (err) {
      state.sourceMode = "demo";
      el.sourceDemoBtn.classList.add("active");
      el.sourceScreenBtn.classList.remove("active");
      el.transportFeedback.textContent = `Reverted to demo stage: ${err.message}`;
    }
  });

  el.qualitySelect.addEventListener("change", () => {
    const picked = QUALITY_PRESETS[el.qualitySelect.value];
    if (picked?.proOnly && !requirePro("hd_bitrate", "1080p30 & 1080p60 high-bitrate recording require Framecut Pro ($14.99 one-time).")) {
      el.qualitySelect.value = state.qualityId;
      return;
    }
    state.qualityId = el.qualitySelect.value;
    syncQualityUI();
    syncTransportUI();
  });

  el.pipToggle.addEventListener("click", async () => {
    if (!requirePro("pip_overlay", "Live Webcam PiP overlay recording requires Framecut Pro ($14.99 one-time).")) return;
    state.pipEnabled = !state.pipEnabled;
    if (state.pipEnabled && state.sourceMode === "screen") {
      await ensureWebcamCapture();
    }
    syncPipUI();
  });

  el.pipPreviewBtn.addEventListener("click", () => {
    state.pipPreview = !state.pipPreview;
    syncPipUI();
  });

  el.pipCornerGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-corner]");
    if (!btn) return;
    state.pipConfig = { ...state.pipConfig, corner: btn.dataset.corner };
    syncPipUI();
  });

  el.pipShapeGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-shape]");
    if (!btn) return;
    state.pipConfig = { ...state.pipConfig, shape: btn.dataset.shape };
    syncPipUI();
  });

  el.pipScaleRange.addEventListener("input", () => {
    state.pipConfig = { ...state.pipConfig, scale: Number(el.pipScaleRange.value) };
    syncPipUI();
  });

  el.saveProfileBtn.addEventListener("click", () => {
    if (!requirePro("saved_profiles", "Saving studio profiles requires Framecut Pro ($14.99 one-time).")) return;
    const name = String(el.profileNameInput.value || "").trim() || `Preset ${state.profiles.length + 1}`;
    state.profiles.unshift({
      name,
      qualityId: state.qualityId,
      pipEnabled: state.pipEnabled,
      pipConfig: { ...state.pipConfig },
    });
    state.profiles = state.profiles.slice(0, 6);
    el.profileNameInput.value = "";
    saveProfiles();
    renderProfiles();
  });

  el.openProBtn.addEventListener("click", () => openProModal());
  el.closeProBtn.addEventListener("click", closeProModal);
  el.proModal.addEventListener("click", (e) => {
    if (e.target === el.proModal) closeProModal();
  });

  el.activateProBtn.addEventListener("click", () => {
    const clean = normalizeReceiptId(el.receiptInput.value);
    if (!isValidStripeReceiptId(clean)) {
      el.receiptStatus.classList.add("error");
      el.receiptStatus.textContent = "Enter a valid Stripe receipt ID (e.g. cs_live_..., cs_test_..., pi_..., or 4-4 digits).";
      return;
    }
    state.isPro = true;
    state.licenseReceipt = clean;
    try {
      localStorage.setItem(PRO_STORAGE_KEY, clean);
    } catch {
      // ignore storage errors
    }
    syncHeaderAndProUI();
    el.receiptStatus.classList.remove("error");
    el.receiptStatus.textContent = `Pro unlocked with receipt ${clean}`;
    setTimeout(closeProModal, 500);
  });
}

loadStoredState();
wireEvents();
syncHeaderAndProUI();
syncQualityUI();
syncPipUI();
syncTrimUI();
syncTransportUI();
renderCueList();
renderClipList();
renderProfiles();
state.rafId = requestAnimationFrame(drawStageLoop);
