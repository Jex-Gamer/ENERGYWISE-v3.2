/* AI assistant panels (Gemini via the server). The browser never sees the API key. */

const AI_COPY = {
  waste: {
    title: "AI energy-waste assistant",
    blurb: "Gemini reviews your billing history and the local findings above, then explains what stands out and what to do first.",
    button: "Generate AI waste report",
    placeholder: "Ask about your bills, e.g. why was July so high?",
    chips: ["Why were my summer bills so high?", "What should I check first to cut waste?", "Is my cost per kWh going up?", "What would you measure next?"]
  },
  appliances: {
    title: "AI appliance advisor",
    blurb: "Gemini reviews your appliance list against your actual bills and suggests what to verify and where savings are most likely.",
    button: "Generate AI appliance feedback",
    placeholder: "Ask about your appliances, e.g. is my microwave number realistic?",
    chips: ["Which appliance should I look at first?", "Do any of my ratings look wrong?", "What big loads am I missing?", "How do I measure an appliance with a plug-in meter?"]
  }
};

/* Minimal, safe markdown: escape first, then add bold/italic/lists/paragraphs. */
function renderMarkdown(text) {
  const inline = s => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<em>$2</em>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if (!line) { close(); continue; }
    if ((m = line.match(/^[-*•]\s+(.*)/))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^#{1,4}\s+(.*)/))) { close(); out.push(`<p><strong>${inline(m[1])}</strong></p>`); }
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join("");
}

function renderAiReport(r) {
  const str = v => (typeof v === "string" ? v : "");
  const arr = v => (Array.isArray(v) ? v : []);
  const level = v => (["high", "medium", "low"].includes(String(v).toLowerCase()) ? String(v).toLowerCase() : "medium");
  const findings = arr(r.key_findings).map(f => `<div class="ai-finding ${level(f.priority)}"><span class="tag">${level(f.priority)} priority</span><strong>${escapeHtml(str(f.title))}</strong><p>${escapeHtml(str(f.detail))}</p></div>`).join("");
  const actions = arr(r.actions).map(a => `<li><strong>${escapeHtml(str(a.action))}</strong><span>${escapeHtml(str(a.why))}</span><em>Effort: ${escapeHtml(str(a.effort) || "n/a")} · Impact: ${escapeHtml(str(a.estimated_impact) || "not estimated")}</em></li>`).join("");
  const checks = arr(r.things_to_check).map(c => `<li>${escapeHtml(typeof c === "string" ? c : JSON.stringify(c))}</li>`).join("");
  return `<div class="ai-report"><h3>${escapeHtml(str(r.headline) || "AI feedback")}</h3><div class="ai-text">${renderMarkdown(str(r.summary))}</div>${findings ? `<h4>Key findings</h4><div class="ai-findings">${findings}</div>` : ""}${actions ? `<h4>Suggested actions</h4><ol class="ai-actions">${actions}</ol>` : ""}${checks ? `<h4>Worth checking or measuring</h4><ul class="ai-checks">${checks}</ul>` : ""}${r.caveats ? `<p class="savings-note">${escapeHtml(str(r.caveats))}</p>` : ""}</div>`;
}

function mountAiPanel(root) {
  const scope = root.dataset.scope;
  const copy = AI_COPY[scope];
  const history = [];
  root.innerHTML = `<section class="panel ai-panel">
    <div class="ai-head"><div><h2>${copy.title}</h2><p>${copy.blurb}</p></div><span class="ai-badge" data-role="badge">Gemini</span></div>
    <div class="ai-setup" data-role="setup" hidden></div>
    <div class="ai-actions-row"><button data-role="generate">${copy.button}</button></div>
    <div data-role="report" class="ai-report-slot" aria-live="polite"></div>
    <h3 class="chat-title">Ask a follow-up question</h3>
    <div class="chips" data-role="chips">${copy.chips.map(c => `<button type="button" class="chip">${escapeHtml(c)}</button>`).join("")}</div>
    <div class="chat-log" data-role="log" aria-live="polite"></div>
    <div class="chat-input"><input type="text" maxlength="500" data-role="input" placeholder="${escapeHtml(copy.placeholder)}"><button data-role="send">Send</button></div>
    <p class="hint">AI answers can be wrong. They are based only on your uploaded numbers and are not professional advice. Sending a question shares a summary of your bills and appliance list with Google's Gemini API.</p>
  </section>`;
  const q = role => root.querySelector(`[data-role="${role}"]`);
  const log = q("log"), input = q("input"), sendBtn = q("send"), genBtn = q("generate"), slot = q("report"), setup = q("setup");
  const basis = () => (typeof getBasis === "function" ? getBasis() : "annual");

  function addBubble(role, html) {
    const el = document.createElement("div");
    el.className = `chat-msg ${role}`;
    el.innerHTML = html;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }
  function showSetupHelp(message) {
    setup.hidden = false;
    setup.innerHTML = `<strong>AI is not connected yet.</strong><p>${escapeHtml(message)}</p>`;
  }
  async function send(text) {
    const question = text.trim();
    if (!question) return;
    input.value = "";
    addBubble("user", escapeHtml(question));
    history.push({ role: "user", text: question });
    const pending = addBubble("assistant pending", "Thinking…");
    sendBtn.disabled = true;
    try {
      const data = await api("/api/ai/chat", { method: "POST", body: JSON.stringify({ scope, messages: history, basis: basis() }) });
      pending.className = "chat-msg assistant";
      pending.innerHTML = renderMarkdown(data.reply);
      history.push({ role: "assistant", text: data.reply });
    } catch (error) {
      pending.className = "chat-msg assistant error";
      pending.textContent = error.message;
      history.pop(); // don't keep an unanswered question
    } finally { sendBtn.disabled = false; log.scrollTop = log.scrollHeight; input.focus(); }
  }

  genBtn.addEventListener("click", async () => {
    genBtn.disabled = true;
    const original = genBtn.textContent;
    genBtn.textContent = "Analyzing with Gemini…";
    slot.innerHTML = `<p class="hint">This usually takes 5–20 seconds.</p>`;
    try {
      const data = await api("/api/ai/feedback", { method: "POST", body: JSON.stringify({ scope, basis: basis() }) });
      slot.innerHTML = renderAiReport(data.report);
    } catch (error) {
      slot.innerHTML = `<p class="message" style="color:#a33d31">${escapeHtml(error.message)}</p>`;
    } finally { genBtn.disabled = false; genBtn.textContent = original; }
  });
  sendBtn.addEventListener("click", () => send(input.value));
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); send(input.value); } });
  root.querySelectorAll(".chip").forEach(chip => chip.addEventListener("click", () => send(chip.textContent)));

  api("/api/ai/status").then(s => {
    if (!s.configured) showSetupHelp("The site owner needs to add a Google AI Studio key as the GEMINI_API_KEY environment variable on the server. Everything else in ENERGYWISE keeps working without it.");
    else q("badge").title = `Model: ${s.model}`;
  }).catch(() => {});
}

document.querySelectorAll(".ai-mount").forEach(mountAiPanel);
