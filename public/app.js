const $ = id => document.getElementById(id);
const chartInstances = {};
const WORKSPACE_KEY = "energywise_workspace_id_v1";
const CSV_KEY = "energywise_csv_backup_v1";
let workspaceId = localStorage.getItem(WORKSPACE_KEY);
if (!workspaceId) {
  workspaceId = crypto.randomUUID();
  localStorage.setItem(WORKSPACE_KEY, workspaceId);
}
function fmt(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function showMessage(message, isError = false) {
  $("message").textContent = message;
  $("message").style.color = isError ? "#a33d31" : "#176b68";
}
async function api(url, options = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json", "X-Workspace-ID": workspaceId, ...(options.headers || {}) }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function drawChart(id, config) {
  if (chartInstances[id]) chartInstances[id].destroy();
  const canvas = $(id);
  if (!canvas || typeof Chart === "undefined") return;
  chartInstances[id] = new Chart(canvas, config);
}
function commonOptions(yTitle) {
  return { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { position: "bottom" } }, scales: { x: { ticks: { maxRotation: 55, minRotation: 0 } }, y: { beginAtZero: true, title: { display: true, text: yTitle } } } };
}
function renderMetrics(data) {
  const s = data.summary;
  const values = [["Total electricity", fmt(s.total_kwh, 0), "kWh"], ["Average bill", `$${fmt(s.average_bill)}`, "USD per billing period"], ["Average daily use", fmt(s.average_daily_kwh), "kWh/day"], ["Average energy cost", `$${fmt(s.average_cost_per_kwh, 4)}`, "per kWh (charges ÷ usage)"]];
  $("metrics").innerHTML = values.map(([label, value, unit]) => `<article class="metric"><span>${label}</span><strong>${value}</strong><small>${unit}</small></article>`).join("");
  $("recordCount").textContent = `${data.recordCount} billing periods analyzed`;
}
function renderCharts(data) {
  const rows = data.chart_data, labels = rows.map(row => row.period_start);
  drawChart("usageChart", { type: "line", data: { labels, datasets: [{ label: "Electricity use (kWh)", data: rows.map(r => r.usage_kwh), borderWidth: 2, tension: 0.2 }] }, options: commonOptions("kWh per billing period") });
  drawChart("dailyChart", { type: "bar", data: { labels, datasets: [{ label: "Daily-normalized use (kWh/day)", data: rows.map(r => r.daily_kwh), borderWidth: 1 }] }, options: commonOptions("kWh per day") });
  drawChart("costChart", { type: "scatter", data: { datasets: [{ label: "Each billing period", data: rows.map(r => ({ x: r.usage_kwh, y: r.charges })) }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" } }, scales: { x: { title: { display: true, text: "Electricity use (kWh)" } }, y: { title: { display: true, text: "Current charges ($)" } } } } });
  drawChart("trendChart", { type: "line", data: { labels, datasets: [{ label: "Actual kWh/day", data: rows.map(r => r.daily_kwh), borderWidth: 2, tension: 0.15 }, { label: "Linear fitted kWh/day", data: rows.map(r => r.regression_daily_kwh), borderWidth: 2, borderDash: [6, 5], tension: 0 }] }, options: commonOptions("kWh per day") });
  drawChart("dailyCostChart", { type: "bar", data: { labels, datasets: [{ label: "Daily charges ($/day)", data: rows.map(r => r.daily_charge), borderWidth: 1 }] }, options: commonOptions("USD per day") });
}
function renderStatistics(data) {
  const s = data.statistics;
  const rows = [["Mean daily use", s.mean_daily_kwh, "kWh/day"], ["Median daily use", s.median_daily_kwh, "kWh/day"], ["Sample standard deviation", s.sample_standard_deviation, "kWh/day"], ["Sample variance", s.sample_variance, "(kWh/day)²"], ["Minimum daily use", s.minimum_daily_kwh, "kWh/day"], ["Maximum daily use", s.maximum_daily_kwh, "kWh/day"], ["First quartile (Q1)", s.q1, "kWh/day"], ["Third quartile (Q3)", s.q3, "kWh/day"], ["Interquartile range", s.iqr, "kWh/day"], ["Median absolute deviation", s.mad, "kWh/day"], ["Coefficient of variation", s.coefficient_of_variation, "ratio"]];
  $("statisticsTable").innerHTML = `<table><thead><tr><th>Statistic</th><th>Value</th><th>Unit</th></tr></thead><tbody>${rows.map(([name, value, unit]) => `<tr><td>${name}</td><td>${fmt(value, 4)}</td><td>${unit}</td></tr>`).join("")}</tbody></table>`;
}
function renderModels(data) {
  const r = data.relationships, m = data.regression;
  const items = [["Correlation: usage vs charges", r.correlation_usage_and_charges, "Pearson r; −1 to +1"], ["Correlation: daily use vs daily charge", r.correlation_daily_usage_and_daily_charge, "Pearson r; −1 to +1"], ["Linear regression R²", m?.r_squared, "Fit of trend against daily use"], ["Regression slope", m?.slope_daily_kwh_per_period, "Change in kWh/day per period"]];
  $("modelResults").innerHTML = items.map(([label, value, note]) => `<div class="result-item"><span>${label}</span><strong>${fmt(value, 4)}</strong><span>${note}</span></div>`).join("");
}
function renderAnomalies(data) {
  $("anomalyTable").innerHTML = `<table><thead><tr><th>Period start</th><th>Period end</th><th>kWh</th><th>kWh/day</th><th>Z-score</th><th>Robust Z</th><th>IQR flag</th><th>MAD flag</th><th>Screening</th></tr></thead><tbody>${data.anomalies.map(row => `<tr><td>${escapeHtml(row.period_start)}</td><td>${escapeHtml(row.period_end)}</td><td>${fmt(row.electricity_kwh, 0)}</td><td>${fmt(row.daily_kwh)}</td><td>${fmt(row.z_score, 3)}</td><td>${fmt(row.robust_z_score, 3)}</td><td>${row.iqr_flag ? "Yes" : "No"}</td><td>${row.mad_flag ? "Yes" : "No"}</td><td class="${row.flagged ? "flag" : "normal"}">${row.flagged ? "Unusual" : "Within screen"}</td></tr>`).join("")}</tbody></table>`;
}
function renderForecast(data) {
  const f = data.forecast;
  $("forecast").innerHTML = `<div class="results-grid"><div class="result-item"><span>Estimated daily use</span><strong>${fmt(f.estimated_next_period_daily_kwh)} kWh/day</strong></div><div class="result-item"><span>Assumed period length</span><strong>${fmt(f.assumed_next_period_days, 1)} days</strong></div><div class="result-item"><span>Estimated period use</span><strong>${fmt(f.estimated_next_period_kwh)} kWh</strong></div></div><p class="subtext"><strong>Method:</strong> ${escapeHtml(f.method)}. ${escapeHtml(f.caution)}</p>`;
}
function renderInsights(data) {
  const insights = data.insights || [];
  const actionable = insights.filter(item => item.severity !== "info").length;
  $("insightSummary").innerHTML = `<strong>${actionable} finding${actionable === 1 ? "" : "s"} to investigate</strong><span> · ${data.recordCount} billing periods analyzed · No appliance-level cause is assumed</span>`;
  $("insightsList").innerHTML = insights.map(item => {
    const savings = item.potential_savings === null || item.potential_savings === undefined ? "Not estimated" : `Up to $${fmt(item.potential_savings)} (illustrative)`;
    const excess = item.potential_kwh === null || item.potential_kwh === undefined ? "Not estimated" : `${fmt(item.potential_kwh)} kWh (illustrative)`;
    const periods = item.periods?.length ? `<div class="insight-periods"><strong>Periods:</strong> ${item.periods.map(escapeHtml).join(" · ")}</div>` : "";
    return `<article class="insight-card ${escapeHtml(item.severity)}"><div class="insight-topline"><span>${escapeHtml(item.category)}</span><span>Evidence confidence: ${escapeHtml(item.confidence)}</span></div><h3>${escapeHtml(item.title)}</h3><div class="insight-section"><strong>What the data shows</strong><p>${escapeHtml(item.evidence)}</p></div><div class="insight-section"><strong>What it could mean</strong><p>${escapeHtml(item.interpretation)}</p></div><div class="action-box"><strong>Recommended investigation</strong><p>${escapeHtml(item.action)}</p></div><div class="savings-row"><div><span>Potential excess use</span><strong>${excess}</strong></div><div><span>Potential cost impact</span><strong>${savings}</strong></div></div><p class="savings-note">${escapeHtml(item.savings_note)}</p>${periods}</article>`;
  }).join("");
}
async function refresh() {
  try {
    const data = await api("/api/analysis");
    renderMetrics(data); renderCharts(data); renderStatistics(data); renderModels(data); renderAnomalies(data); renderForecast(data); renderInsights(data);
    showMessage("Statistics and hidden-waste analysis refreshed for this browser workspace.");
  } catch (error) {
    $("recordCount").textContent = "No valid dataset loaded yet.";
    showMessage(error.message, true);
    $("insightSummary").textContent = "Import at least 3 billing periods to generate findings.";
  }
  if (typeof refreshAppliances === "function") await refreshAppliances();
}
function activateTab(tabId) {
  document.querySelectorAll(".tab-button").forEach(button => button.classList.toggle("active", button.dataset.tab === tabId));
  document.querySelectorAll(".tab-panel").forEach(panel => panel.classList.toggle("active", panel.id === tabId));
  Object.values(chartInstances).forEach(chart => chart.resize());
}
document.querySelectorAll(".tab-button").forEach(button => button.addEventListener("click", () => activateTab(button.dataset.tab)));
async function checkServer() {
  try { await api("/api/health"); $("connection").textContent = "Server connected"; }
  catch { $("connection").textContent = "Server unavailable"; }
}
$("importButton").addEventListener("click", async () => {
  const file = $("csvFile").files[0];
  if (!file) return showMessage("Choose your CSV file first.", true);
  try {
    const csv = await file.text();
    const result = await api("/api/import", { method: "POST", body: JSON.stringify({ csv }) });
    localStorage.setItem(CSV_KEY, csv);
    showMessage(result.message); await refresh();
  } catch (error) { showMessage(error.message, true); }
});
$("demoButton").addEventListener("click", async () => {
  try {
    const response = await fetch("demo_dataset.csv");
    if (!response.ok) throw new Error("Could not load the demonstration dataset.");
    const csv = await response.text();
    await api("/api/bills", { method: "DELETE" });
    const result = await api("/api/import", { method: "POST", body: JSON.stringify({ csv }) });
    localStorage.setItem(CSV_KEY, csv);
    await loadApplianceCsvFromUrl("demo_appliances.csv");
    showMessage("Loaded 12 months of synthetic demonstration bills and a synthetic appliance list. These are not real household data.");
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});
$("sampleButton").addEventListener("click", async () => {
  try {
    const response = await fetch("sample_data/my_energy_data.csv");
    if (!response.ok) throw new Error("Could not load the project energy data.");
    const csv = await response.text();
    await api("/api/bills", { method: "DELETE" });
    await api("/api/import", { method: "POST", body: JSON.stringify({ csv }) });
    localStorage.setItem(CSV_KEY, csv);
    await loadApplianceCsvFromUrl("sample_data/my_appliance_data.csv");
    showMessage("Loaded the project's own billing history and appliance list.");
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});
$("refreshButton").addEventListener("click", refresh);
$("clearButton").addEventListener("click", async () => {
  if (!confirm("Delete all billing and appliance records stored by ENERGYWISE on this computer?")) return;
  try { const result = await api("/api/bills", { method: "DELETE" }); localStorage.removeItem(CSV_KEY); await clearAppliances(); showMessage(result.message); location.reload(); }
  catch (error) { showMessage(error.message, true); }
});
async function initialize() {
  try {
    await checkServer();
    const savedCsv = localStorage.getItem(CSV_KEY);
    if (savedCsv) {
      await api("/api/restore", { method: "POST", body: JSON.stringify({ csv: savedCsv }) });
    }
    if (typeof restoreAppliances === "function") await restoreAppliances();
    await refresh();
  } catch (error) {
    showMessage(error.message, true);
  }
}
// Wait for appliances.js and ai.js (deferred) before starting.
window.addEventListener("load", initialize);
