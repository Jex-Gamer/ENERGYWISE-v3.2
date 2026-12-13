try { process.loadEnvFile(); } catch { /* no .env file: use real environment variables */ }
const express = require("express");
const path = require("node:path");
const { parseBillsCsv } = require("./src/csv");
const { analyzeBills } = require("./src/analyzer");
const { parseAppliancesCsv, analyzeAppliances } = require("./src/appliances");
const ai = require("./src/ai");

const app = express();
const PORT = process.env.PORT || 3000;
// Each browser gets a separate workspace. Nothing is written to a shared server file.
// The browser keeps its own CSV locally and restores it after refresh/reconnect.
const workspaces = new Map();
const applianceSpaces = new Map();

app.disable("x-powered-by");
app.set("trust proxy", 1); // Render sits behind a proxy; needed for per-IP limits
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

function workspaceId(req, res) {
  const id = req.get("x-workspace-id") || "";
  if (!/^[a-f0-9-]{36}$/i.test(id)) {
    res.status(400).json({ error: "A valid browser workspace is required. Refresh the page and try again." });
    return null;
  }
  if (!workspaces.has(id)) workspaces.set(id, []);
  return id;
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, app: "ENERGYWISE", version: "2.3.0", mode: "isolated-browser-workspaces" });
});

app.get("/api/bills", (req, res) => {
  const id = workspaceId(req, res);
  if (id) res.json({ bills: workspaces.get(id) });
});

app.get("/api/analysis", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const bills = workspaces.get(id);
  if (bills.length < 3) return res.status(400).json({ error: "Load a demonstration dataset or import at least 3 valid billing records.", recordCount: bills.length });
  try { res.json(analyzeBills(bills)); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.post("/api/import", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "No CSV text was received." });
  try {
    const incoming = parseBillsCsv(csv);
    if (incoming.length < 3) return res.status(400).json({ error: "The CSV must contain at least 3 valid bill rows." });
    const existing = workspaces.get(id);
    const byPeriod = new Map(existing.map(b => [`${b.period_start}|${b.period_end}`, b]));
    for (const bill of incoming) byPeriod.set(`${bill.period_start}|${bill.period_end}`, bill);
    const merged = [...byPeriod.values()].sort((a, b) => a.period_start.localeCompare(b.period_start));
    workspaces.set(id, merged);
    res.json({ message: `Imported ${incoming.length} rows into this browser workspace. ${merged.length} unique billing periods are available.`, imported: incoming.length, totalRecords: merged.length });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.post("/api/restore", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  if (typeof csv !== "string" || !csv.trim()) return res.json({ restored: false, totalRecords: 0 });
  try {
    const bills = parseBillsCsv(csv);
    if (bills.length < 3) return res.json({ restored: false, totalRecords: 0 });
    workspaces.set(id, bills.sort((a, b) => a.period_start.localeCompare(b.period_start)));
    res.json({ restored: true, totalRecords: bills.length });
  } catch { res.json({ restored: false, totalRecords: 0 }); }
});

app.delete("/api/bills", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  workspaces.set(id, []);
  res.json({ message: "This browser workspace was cleared." });
});

/* ---------- Appliance data ---------- */

function basisFrom(value) { return value === "monthly" ? "monthly" : "annual"; }

app.post("/api/appliances/import", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "No appliance CSV text was received." });
  try {
    const rows = parseAppliancesCsv(csv);
    applianceSpaces.set(id, rows);
    res.json({ message: `Imported ${rows.length} appliance${rows.length === 1 ? "" : "s"} into this browser workspace.`, imported: rows.length });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.post("/api/appliances/restore", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const csv = req.body && req.body.csv;
  try {
    const rows = typeof csv === "string" && csv.trim() ? parseAppliancesCsv(csv) : [];
    if (rows.length) applianceSpaces.set(id, rows);
    res.json({ restored: rows.length > 0, totalRecords: rows.length });
  } catch { res.json({ restored: false, totalRecords: 0 }); }
});

app.get("/api/appliances", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  const rows = applianceSpaces.get(id) || [];
  if (!rows.length) return res.status(400).json({ error: "Load appliance data to see appliance results.", recordCount: 0 });
  try { res.json(analyzeAppliances(rows, workspaces.get(id), basisFrom(req.query.basis))); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.delete("/api/appliances", (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  applianceSpaces.set(id, []);
  res.json({ message: "Appliance data for this browser workspace was cleared." });
});

/* ---------- AI feedback (Google AI Studio / Gemini) ---------- */

const AI_WINDOW_MS = 10 * 60 * 1000;
const AI_PER_WORKSPACE = Number(process.env.AI_LIMIT_PER_WORKSPACE || 15);
const AI_PER_IP = Number(process.env.AI_LIMIT_PER_IP || 40);
const AI_PER_DAY = Number(process.env.AI_DAILY_LIMIT || 400);
const aiHits = new Map();
let aiDay = { key: "", count: 0 };
setInterval(() => {
  const now = Date.now();
  for (const [key, times] of aiHits) { const kept = times.filter(t => now - t < AI_WINDOW_MS); kept.length ? aiHits.set(key, kept) : aiHits.delete(key); }
}, 60000).unref();

function aiAllowed(req, res, id) {
  const now = Date.now(), today = new Date().toISOString().slice(0, 10);
  if (aiDay.key !== today) aiDay = { key: today, count: 0 };
  if (aiDay.count >= AI_PER_DAY) { res.status(429).json({ error: "This demo has reached its daily AI limit. Try again tomorrow." }); return false; }
  const keys = [[`ws:${id}`, AI_PER_WORKSPACE], [`ip:${req.ip}`, AI_PER_IP]];
  const recent = keys.map(([key]) => (aiHits.get(key) || []).filter(t => now - t < AI_WINDOW_MS));
  if (recent.some((times, i) => times.length >= keys[i][1])) { res.status(429).json({ error: "Too many AI requests in a short time. Please wait a few minutes and try again." }); return false; }
  keys.forEach(([key], i) => aiHits.set(key, [...recent[i], now]));
  aiDay.count++;
  return true;
}

function aiContext(id, scope, basis) {
  const bills = workspaces.get(id) || [];
  const rows = applianceSpaces.get(id) || [];
  const analysis = bills.length >= 3 ? analyzeBills(bills) : null;
  const appliances = rows.length ? analyzeAppliances(rows, bills, basis) : null;
  if (scope === "appliances" && !appliances) return { error: "Load appliance data first, then ask for AI feedback." };
  if (scope !== "appliances" && !analysis) return { error: "Load at least 3 billing periods first, then ask for AI feedback." };
  return { ctx: ai.buildContext({ analysis, appliances }) };
}

function sendAiError(res, error) {
  if (error instanceof ai.AiError) return res.status(error.status).json({ error: error.message });
  console.error("AI request failed:", error.message);
  res.status(500).json({ error: "Something went wrong while generating AI feedback." });
}

const SCOPES = new Set(["waste", "appliances", "overview"]);

app.get("/api/ai/status", (req, res) => res.json({ configured: ai.isConfigured(), model: ai.model() }));

app.post("/api/ai/feedback", async (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  if (!ai.isConfigured()) return res.status(503).json({ error: ai.NOT_CONFIGURED_MESSAGE, code: "not_configured" });
  const scope = SCOPES.has(req.body?.scope) ? req.body.scope : "overview";
  const built = aiContext(id, scope, basisFrom(req.body?.basis));
  if (built.error) return res.status(400).json({ error: built.error });
  if (!aiAllowed(req, res, id)) return;
  try { res.json({ report: await ai.generateReport(scope, built.ctx), model: ai.model() }); }
  catch (error) { sendAiError(res, error); }
});

app.post("/api/ai/chat", async (req, res) => {
  const id = workspaceId(req, res);
  if (!id) return;
  if (!ai.isConfigured()) return res.status(503).json({ error: ai.NOT_CONFIGURED_MESSAGE, code: "not_configured" });
  const scope = SCOPES.has(req.body?.scope) ? req.body.scope : "overview";
  const messages = Array.isArray(req.body?.messages) ? req.body.messages
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
    .map(m => ({ role: m.role, text: m.text.trim().slice(0, 1500) })) : [];
  if (!messages.length) return res.status(400).json({ error: "Type a question first." });
  const built = aiContext(id, scope, basisFrom(req.body?.basis));
  if (built.error) return res.status(400).json({ error: built.error });
  if (!aiAllowed(req, res, id)) return;
  try { res.json({ reply: await ai.chat(scope, built.ctx, messages), model: ai.model() }); }
  catch (error) { sendAiError(res, error); }
});


app.listen(PORT, "0.0.0.0", () => console.log(`ENERGYWISE is running on port ${PORT}`));
