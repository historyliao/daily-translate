const EMPTY_USAGE = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0
};
const EMPTY_LATENCY_AGGREGATE = {
  successCount: 0,
  failureCount: 0,
  timeoutCount: 0,
  canceledCount: 0,
  ttfb: { count: 0, totalMs: 0, minMs: 0, maxMs: 0 },
  ttft: { count: 0, totalMs: 0, minMs: 0, maxMs: 0 },
  duration: { count: 0, totalMs: 0, minMs: 0, maxMs: 0 }
};
const DEFAULT_TARGET_LANGUAGE = "zh-CN";
const DEFAULT_TRANSLATION_MODE = "selection";
const TARGET_LANGUAGES = new Set([
  "zh-CN", "zh-TW", "en", "ja", "ko", "fr", "de",
  "es", "pt", "it", "ru", "ar", "hi"
]);
const TRANSLATION_MODES = new Set(["selection", "page"]);
const numberFormatter = new Intl.NumberFormat("zh-CN");
const timeFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false
});

const tabButtons = Array.from(document.querySelectorAll(".tab"));
const tabPanels = Array.from(document.querySelectorAll(".tab-panel"));
const translationEnabledInput = document.querySelector("#translation-enabled");
const translationStatus = document.querySelector("#translation-status");
const translationModeInput = document.querySelector("#translation-mode");
const translationModeHelp = document.querySelector("#translation-mode-help");
const floatingPanelEnabledInput = document.querySelector("#floating-panel-enabled");
const targetLanguageInput = document.querySelector("#target-language");
const openOptionsButton = document.querySelector("#open-options");
const resetTokenUsageButton = document.querySelector("#reset-token-usage");
const resetLatencyMetricsButton = document.querySelector("#reset-latency-metrics");
const clearLogsButton = document.querySelector("#clear-logs");
const filterButtons = Array.from(document.querySelectorAll(".filter"));
const errorMessage = document.querySelector("#error");
const dailyChart = document.querySelector("#daily-chart");
const chartEmpty = document.querySelector("#chart-empty");
const modelUsageList = document.querySelector("#model-usage");
const modelsEmpty = document.querySelector("#models-empty");
const dailyUsageList = document.querySelector("#daily-usage");
const dailyEmpty = document.querySelector("#daily-empty");
const latencyTargetsList = document.querySelector("#latency-targets");
const latencyTargetsEmpty = document.querySelector("#latency-targets-empty");
const latencyDailyList = document.querySelector("#latency-daily");
const latencyDailyEmpty = document.querySelector("#latency-daily-empty");
const runtimeLogsList = document.querySelector("#runtime-logs");
const logsEmpty = document.querySelector("#logs-empty");
let translationEnabled = true;
let translationMode = DEFAULT_TRANSLATION_MODE;
let translationModeAvailable = false;
let floatingPanelEnabled = true;
let targetLanguage = DEFAULT_TARGET_LANGUAGE;
let tokenUsage = null;
let latencyMetrics = null;
let runtimeLogs = [];
let logLevel = "all";

loadPopupData();

for (const button of tabButtons) {
  button.addEventListener("click", () => selectTab(button));
}

translationEnabledInput.addEventListener("change", async () => {
  const previousTranslationEnabled = translationEnabled;
  const nextTranslationEnabled = translationEnabledInput.checked;
  translationEnabledInput.disabled = true;
  errorMessage.textContent = "";

  try {
    await chrome.storage.local.set({ translationEnabled: nextTranslationEnabled });
    translationEnabled = nextTranslationEnabled;
    if (!translationEnabled) {
      translationMode = DEFAULT_TRANSLATION_MODE;
      renderTranslationMode();
    }
    renderTranslationState();
  } catch (error) {
    console.error("Failed to save translation status", error);
    reportRuntimeLog("translation_state_write_failed");
    translationEnabled = previousTranslationEnabled;
    renderTranslationState();
    errorMessage.textContent = "无法保存翻译状态，请重试";
  } finally {
    translationEnabledInput.disabled = false;
    translationModeInput.disabled = !translationEnabled || !translationModeAvailable;
  }
});

translationModeInput.addEventListener("change", async () => {
  const previousTranslationMode = translationMode;
  const nextTranslationMode = getTranslationMode(translationModeInput.value);
  translationModeInput.disabled = true;
  errorMessage.textContent = "";

  try {
    const response = await chrome.runtime.sendMessage({
      type: "set-active-tab-translation-mode",
      mode: nextTranslationMode
    });
    if (!response?.ok) {
      throw new Error("ACTIVE_TAB_UNAVAILABLE");
    }
    translationMode = getTranslationMode(response.mode);
    renderTranslationMode();
  } catch (error) {
    console.error("Failed to save translation mode", error);
    reportRuntimeLog("settings_write_failed");
    translationMode = previousTranslationMode;
    renderTranslationMode();
    errorMessage.textContent = "无法保存工作模式，请重试";
  } finally {
    translationModeInput.disabled = !translationEnabled || !translationModeAvailable;
  }
});

floatingPanelEnabledInput.addEventListener("change", async () => {
  const previousFloatingPanelEnabled = floatingPanelEnabled;
  const nextFloatingPanelEnabled = floatingPanelEnabledInput.checked;
  floatingPanelEnabledInput.disabled = true;
  errorMessage.textContent = "";

  try {
    await chrome.storage.local.set({ floatingPanelEnabled: nextFloatingPanelEnabled });
    floatingPanelEnabled = nextFloatingPanelEnabled;
  } catch (error) {
    console.error("Failed to save floating panel setting", error);
    reportRuntimeLog("settings_write_failed");
    floatingPanelEnabled = previousFloatingPanelEnabled;
    floatingPanelEnabledInput.checked = previousFloatingPanelEnabled;
    errorMessage.textContent = "无法保存浮窗设置，请重试";
  } finally {
    floatingPanelEnabledInput.disabled = false;
  }
});

targetLanguageInput.addEventListener("change", async () => {
  const previousTargetLanguage = targetLanguage;
  const nextTargetLanguage = getTargetLanguage(targetLanguageInput.value);
  targetLanguageInput.disabled = true;
  errorMessage.textContent = "";

  try {
    await chrome.storage.local.set({ targetLanguage: nextTargetLanguage });
    targetLanguage = nextTargetLanguage;
    if (translationMode === "page") {
      translationMode = DEFAULT_TRANSLATION_MODE;
      renderTranslationMode();
    }
    renderTargetLanguage();
  } catch (error) {
    console.error("Failed to save target language", error);
    reportRuntimeLog("settings_write_failed");
    targetLanguage = previousTargetLanguage;
    renderTargetLanguage();
    errorMessage.textContent = "无法保存目标语言，请重试";
  } finally {
    targetLanguageInput.disabled = false;
  }
});

openOptionsButton.addEventListener("click", async () => {
  errorMessage.textContent = "";
  try {
    await chrome.runtime.openOptionsPage();
    window.close();
  } catch (error) {
    console.error("Failed to open options page", error);
    reportRuntimeLog("open_options_failed");
    errorMessage.textContent = "无法打开设置页，请重试";
  }
});

resetTokenUsageButton.addEventListener("click", async () => {
  const confirmed = window.confirm(
    "将永久清除历史总量、模型统计和每日统计，此操作不会清除日志，是否继续？"
  );
  if (!confirmed) {
    return;
  }

  resetTokenUsageButton.disabled = true;
  errorMessage.textContent = "";
  try {
    await runMonitoringCommand("reset-token-usage");
    tokenUsage = null;
    renderTokenUsage();
  } catch (error) {
    console.error("Failed to reset token usage", error);
    errorMessage.textContent = "重置 Token 统计失败，请重试";
  } finally {
    resetTokenUsageButton.disabled = false;
  }
});

resetLatencyMetricsButton.addEventListener("click", async () => {
  const confirmed = window.confirm(
    "将永久清除历史延迟、目标统计、每日统计和最近样本，此操作不会清除 Token 统计或日志，是否继续？"
  );
  if (!confirmed) {
    return;
  }

  resetLatencyMetricsButton.disabled = true;
  errorMessage.textContent = "";
  try {
    await runMonitoringCommand("reset-latency-metrics");
    latencyMetrics = null;
    renderLatencyMetrics();
  } catch (error) {
    console.error("Failed to reset latency metrics", error);
    errorMessage.textContent = "重置延迟统计失败，请重试";
  } finally {
    resetLatencyMetricsButton.disabled = false;
  }
});

clearLogsButton.addEventListener("click", async () => {
  clearLogsButton.disabled = true;
  errorMessage.textContent = "";
  try {
    await runMonitoringCommand("clear-runtime-logs");
    runtimeLogs = [];
    renderLogs();
  } catch (error) {
    console.error("Failed to clear runtime logs", error);
    errorMessage.textContent = "清空日志失败，请重试";
  } finally {
    clearLogsButton.disabled = runtimeLogs.length === 0;
  }
});

for (const button of filterButtons) {
  button.addEventListener("click", () => {
    logLevel = button.dataset.level;
    for (const filterButton of filterButtons) {
      filterButton.classList.toggle("active", filterButton === button);
    }
    renderLogs();
  });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  if (changes.translationEnabled) {
    translationEnabled = changes.translationEnabled.newValue !== false;
    if (!translationEnabled) {
      translationMode = DEFAULT_TRANSLATION_MODE;
      renderTranslationMode();
    }
    renderTranslationState();
    translationModeInput.disabled = !translationEnabled || !translationModeAvailable;
  }
  if (changes.floatingPanelEnabled) {
    floatingPanelEnabled = changes.floatingPanelEnabled.newValue !== false;
    renderFloatingPanelEnabled();
  }
  if (changes.targetLanguage) {
    targetLanguage = getTargetLanguage(changes.targetLanguage.newValue);
    renderTargetLanguage();
  }
  if (changes.tokenUsage) {
    tokenUsage = changes.tokenUsage.newValue || null;
    renderTokenUsage();
  }
  if (changes.latencyMetrics) {
    latencyMetrics = changes.latencyMetrics.newValue || null;
    renderLatencyMetrics();
  }
  if (changes.runtimeLogs) {
    runtimeLogs = Array.isArray(changes.runtimeLogs.newValue)
      ? changes.runtimeLogs.newValue
      : [];
    renderLogs();
  }
});

async function loadPopupData() {
  try {
    const [settings, modeResponse] = await Promise.all([
      chrome.storage.local.get([
        "translationEnabled",
        "floatingPanelEnabled",
        "targetLanguage",
        "tokenUsage",
        "latencyMetrics",
        "runtimeLogs"
      ]),
      chrome.runtime.sendMessage({ type: "get-active-tab-translation-mode" })
        .catch(() => ({ ok: false, mode: DEFAULT_TRANSLATION_MODE }))
    ]);
    translationEnabled = settings.translationEnabled !== false;
    translationModeAvailable = modeResponse?.ok === true;
    translationMode = translationModeAvailable
      ? getTranslationMode(modeResponse.mode)
      : DEFAULT_TRANSLATION_MODE;
    floatingPanelEnabled = settings.floatingPanelEnabled !== false;
    targetLanguage = getTargetLanguage(settings.targetLanguage);
    tokenUsage = settings.tokenUsage || null;
    latencyMetrics = settings.latencyMetrics || null;
    runtimeLogs = Array.isArray(settings.runtimeLogs) ? settings.runtimeLogs : [];
  } catch (error) {
    console.error("Failed to read popup data", error);
    reportRuntimeLog("popup_data_read_failed");
    errorMessage.textContent = "无法读取控制面板数据，请重试";
  }
  renderTranslationState();
  renderTranslationMode();
  renderFloatingPanelEnabled();
  renderTargetLanguage();
  renderTokenUsage();
  renderLatencyMetrics();
  renderLogs();
  translationEnabledInput.disabled = false;
  translationModeInput.disabled = !translationEnabled || !translationModeAvailable;
  floatingPanelEnabledInput.disabled = false;
  targetLanguageInput.disabled = false;
}

function selectTab(selectedButton) {
  for (const button of tabButtons) {
    const selected = button === selectedButton;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-selected", String(selected));
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.id !== selectedButton.dataset.panel;
  }
  errorMessage.textContent = "";
}

function renderTranslationState() {
  translationEnabledInput.checked = translationEnabled;
  translationStatus.textContent = translationEnabled ? "已开启" : "已关闭";
  translationStatus.className = `translation-status ${translationEnabled ? "enabled" : "disabled"}`;
}

function renderFloatingPanelEnabled() {
  floatingPanelEnabledInput.checked = floatingPanelEnabled;
}

function renderTargetLanguage() {
  targetLanguageInput.value = targetLanguage;
}

function renderTranslationMode() {
  translationModeInput.value = translationMode;
  translationModeHelp.textContent = translationModeAvailable
    ? "新页面默认使用划词工具；整页翻译在当前页面持续运行，可在页面右下角面板切换原文/译文或取消。"
    : "当前页面不支持翻译，请打开普通 HTTP/HTTPS 网页后再选择模式。";
}

function getTranslationMode(value) {
  return TRANSLATION_MODES.has(value) ? value : DEFAULT_TRANSLATION_MODE;
}

function getTargetLanguage(value) {
  return TARGET_LANGUAGES.has(value) ? value : DEFAULT_TARGET_LANGUAGE;
}

function renderTokenUsage() {
  const total = tokenUsage?.total || EMPTY_USAGE;
  const today = tokenUsage?.byDate?.[getLocalDateKey(new Date())] || EMPTY_USAGE;
  renderMetric("history", total);
  renderMetric("today", today);
  renderDailyChart();
  renderUsageList(
    modelUsageList,
    modelsEmpty,
    Object.entries(tokenUsage?.byModel || {})
      .sort((left, right) => right[1].totalTokens - left[1].totalTokens)
  );

  const now = new Date();
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  cutoff.setDate(cutoff.getDate() - 89);
  const cutoffKey = getLocalDateKey(cutoff);
  const todayKey = getLocalDateKey(now);
  const dailyEntries = Object.entries(tokenUsage?.byDate || {})
    .filter(([dateKey]) => dateKey >= cutoffKey && dateKey <= todayKey)
    .sort((left, right) => right[0].localeCompare(left[0]));
  renderUsageList(dailyUsageList, dailyEmpty, dailyEntries);
}

function renderMetric(prefix, usage) {
  document.querySelector(`#${prefix}-total`).textContent = formatTokens(usage.totalTokens);
  document.querySelector(`#${prefix}-prompt`).textContent = formatTokens(usage.promptTokens);
  document.querySelector(`#${prefix}-completion`).textContent = formatTokens(usage.completionTokens);
}

function renderDailyChart() {
  const days = [];
  const now = new Date();
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const usage = tokenUsage?.byDate?.[getLocalDateKey(date)] || EMPTY_USAGE;
    days.push({ date, usage });
  }

  const maximum = Math.max(...days.map(({ usage }) => usage.totalTokens));
  dailyChart.replaceChildren();
  dailyChart.hidden = maximum === 0;
  chartEmpty.hidden = maximum !== 0;
  if (maximum === 0) {
    return;
  }

  for (const { date, usage } of days) {
    const column = document.createElement("div");
    column.className = "chart-column";
    column.title = `${date.toLocaleDateString("zh-CN")}：${formatTokens(usage.totalTokens)} Token`;

    const value = document.createElement("span");
    value.className = "chart-value";
    value.textContent = formatTokens(usage.totalTokens);
    const barArea = document.createElement("div");
    barArea.className = "chart-bar-area";
    const bar = document.createElement("div");
    bar.className = "chart-bar";
    bar.style.height = `${Math.round((usage.totalTokens / maximum) * 100)}%`;
    const label = document.createElement("span");
    label.className = "chart-label";
    label.textContent = `${date.getMonth() + 1}/${date.getDate()}`;

    barArea.appendChild(bar);
    column.append(value, barArea, label);
    dailyChart.appendChild(column);
  }
}

function renderUsageList(list, emptyState, entries) {
  list.replaceChildren();
  emptyState.hidden = entries.length > 0;
  for (const [title, usage] of entries) {
    const item = document.createElement("li");
    item.className = "usage-item";
    const heading = document.createElement("p");
    heading.className = "usage-title";
    heading.textContent = title;
    const detail = document.createElement("p");
    detail.className = "usage-detail";
    detail.textContent = `输入 ${formatTokens(usage.promptTokens)} · 输出 ${formatTokens(usage.completionTokens)} · 总计 ${formatTokens(usage.totalTokens)}`;
    item.append(heading, detail);
    list.appendChild(item);
  }
}

function renderLatencyMetrics() {
  const total = latencyMetrics?.total || EMPTY_LATENCY_AGGREGATE;
  const samples = Array.isArray(latencyMetrics?.samples)
    ? latencyMetrics.samples
    : [];
  document.querySelector("#latency-history-success").textContent = formatTokens(total.successCount);
  document.querySelector("#latency-history-average").textContent = formatDuration(
    getAverageDuration(total.duration)
  );
  document.querySelector("#latency-history-p50").textContent = formatDuration(
    getPercentile(samples, "durationMs", 0.5)
  );
  document.querySelector("#latency-history-p95").textContent = formatDuration(
    getPercentile(samples, "durationMs", 0.95)
  );

  const today = latencyMetrics?.byDate?.[getLocalDateKey(new Date())]
    || EMPTY_LATENCY_AGGREGATE;
  document.querySelector("#latency-today-success").textContent = formatTokens(today.successCount);
  document.querySelector("#latency-today-failure").textContent = formatTokens(today.failureCount);
  document.querySelector("#latency-today-timeout").textContent = formatTokens(today.timeoutCount);
  document.querySelector("#latency-today-canceled").textContent = formatTokens(today.canceledCount);

  const targetEntries = Object.entries(latencyMetrics?.byTarget || {})
    .sort((left, right) => (
      right[1].successCount - left[1].successCount
      || getRequestCount(right[1]) - getRequestCount(left[1])
    ));
  renderLatencyTargets(targetEntries, samples);

  const now = new Date();
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  cutoff.setDate(cutoff.getDate() - 89);
  const cutoffKey = getLocalDateKey(cutoff);
  const todayKey = getLocalDateKey(now);
  const dailyEntries = Object.entries(latencyMetrics?.byDate || {})
    .filter(([dateKey]) => dateKey >= cutoffKey && dateKey <= todayKey)
    .sort((left, right) => right[0].localeCompare(left[0]));
  renderLatencyDaily(dailyEntries);
}

function renderLatencyTargets(entries, samples) {
  latencyTargetsList.replaceChildren();
  latencyTargetsEmpty.hidden = entries.length > 0;
  for (const [targetKey, aggregate] of entries) {
    const item = document.createElement("li");
    item.className = "latency-item";
    const heading = document.createElement("p");
    heading.className = "latency-title";
    heading.append(`${aggregate.host} · ${aggregate.model}`);
    const mode = document.createElement("span");
    mode.className = "latency-mode";
    mode.textContent = `${aggregate.apiType} · ${aggregate.realtimeOutput ? "实时显示" : "完成后显示"}`;
    heading.appendChild(mode);

    const results = document.createElement("p");
    results.className = "latency-detail";
    results.textContent = `成功 ${formatTokens(aggregate.successCount)} · 失败 ${formatTokens(aggregate.failureCount)} · 超时 ${formatTokens(aggregate.timeoutCount)} · 取消 ${formatTokens(aggregate.canceledCount)}`;
    const delays = document.createElement("p");
    delays.className = "latency-detail";
    delays.textContent = `TTFB ${formatDuration(getAverageDuration(aggregate.ttfb))} · TTFT ${formatDuration(getAverageDuration(aggregate.ttft))} · 平均完成耗时 ${formatDuration(getAverageDuration(aggregate.duration))}`;
    const targetSamples = samples.filter((sample) => sample.targetKey === targetKey);
    const percentiles = document.createElement("p");
    percentiles.className = "latency-detail";
    percentiles.textContent = `最近样本 P50 ${formatDuration(getPercentile(targetSamples, "durationMs", 0.5))} · P95 ${formatDuration(getPercentile(targetSamples, "durationMs", 0.95))}`;

    item.append(heading, results, delays, percentiles);
    latencyTargetsList.appendChild(item);
  }
}

function renderLatencyDaily(entries) {
  latencyDailyList.replaceChildren();
  latencyDailyEmpty.hidden = entries.length > 0;
  for (const [dateKey, aggregate] of entries) {
    const item = document.createElement("li");
    item.className = "latency-item";
    const heading = document.createElement("p");
    heading.className = "latency-title";
    heading.textContent = dateKey;
    const results = document.createElement("p");
    results.className = "latency-detail";
    results.textContent = `成功 ${formatTokens(aggregate.successCount)} · 失败 ${formatTokens(aggregate.failureCount)} · 超时 ${formatTokens(aggregate.timeoutCount)} · 取消 ${formatTokens(aggregate.canceledCount)}`;
    const delays = document.createElement("p");
    delays.className = "latency-detail";
    delays.textContent = `TTFB ${formatDuration(getAverageDuration(aggregate.ttfb))} · TTFT ${formatDuration(getAverageDuration(aggregate.ttft))} · 平均完成耗时 ${formatDuration(getAverageDuration(aggregate.duration))}`;

    item.append(heading, results, delays);
    latencyDailyList.appendChild(item);
  }
}

function getRequestCount(aggregate) {
  return aggregate.successCount
    + aggregate.failureCount
    + aggregate.timeoutCount
    + aggregate.canceledCount;
}

function getAverageDuration(metric) {
  return metric?.count > 0 ? metric.totalMs / metric.count : null;
}

function getPercentile(samples, field, percentile) {
  const values = samples
    .map((sample) => sample[field])
    .filter((value) => Number.isFinite(value))
    .sort((left, right) => left - right);
  if (values.length === 0) {
    return null;
  }
  return values[Math.ceil(percentile * values.length) - 1];
}

function formatDuration(value) {
  return Number.isFinite(value)
    ? `${numberFormatter.format(Math.round(value))} ms`
    : "--";
}

function renderLogs() {
  const expandedLogs = new Set(Array.from(
    runtimeLogsList.querySelectorAll("details[open]"),
    (details) => details.dataset.logKey
  ));
  const visibleLogs = runtimeLogs
    .filter((log) => logLevel === "all" || log.level === logLevel)
    .slice()
    .sort((left, right) => right.timestamp - left.timestamp);
  runtimeLogsList.replaceChildren();
  logsEmpty.hidden = visibleLogs.length > 0;
  clearLogsButton.disabled = runtimeLogs.length === 0;

  for (const log of visibleLogs) {
    const level = log.level === "error" ? "error" : "info";
    const item = document.createElement("li");
    item.className = `log-item ${level}-level`;
    const meta = document.createElement("div");
    meta.className = "log-meta";
    const levelLabel = document.createElement("span");
    levelLabel.textContent = level === "error" ? "错误" : "信息";
    const timestamp = document.createElement("time");
    timestamp.textContent = timeFormatter.format(new Date(log.timestamp));
    const message = document.createElement("p");
    message.className = "log-message";
    message.textContent = log.message;
    const model = document.createElement("p");
    model.className = "log-model";
    model.textContent = `模型：${log.model || "-"}`;

    meta.append(levelLabel, timestamp);
    item.append(meta, message, model);
    if (log.details) {
      const { apiError, providerError, ...diagnostics } = log.details;
      const originalError = providerError || apiError;
      if (originalError) {
        const apiErrorContent = document.createElement("pre");
        apiErrorContent.className = "log-api-error";
        apiErrorContent.textContent = originalError;
        item.appendChild(apiErrorContent);
      }
      const details = document.createElement("details");
      details.className = "log-details";
      details.dataset.logKey = JSON.stringify([log.timestamp, log.event, log.model]);
      details.open = expandedLogs.has(details.dataset.logKey);
      const summary = document.createElement("summary");
      summary.textContent = "错误详情";
      const content = document.createElement("pre");
      content.textContent = JSON.stringify(diagnostics, null, 2);
      details.append(summary, content);
      item.appendChild(details);
    }
    runtimeLogsList.appendChild(item);
  }
}

function formatTokens(value) {
  return numberFormatter.format(Number.isFinite(value) ? value : 0);
}

function getLocalDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function runMonitoringCommand(type) {
  const response = await chrome.runtime.sendMessage({ type });
  if (!response?.ok) {
    throw new Error("MONITORING_COMMAND_FAILED");
  }
}

function reportRuntimeLog(event) {
  try {
    chrome.runtime.sendMessage({ type: "runtime-log", event })
      .catch((error) => console.error("Failed to report runtime log", error));
  } catch (error) {
    console.error("Failed to report runtime log", error);
  }
}
