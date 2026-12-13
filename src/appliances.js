const { mean, quantile } = require("./analyzer");

/* ---------- CSV parsing ---------- */

function parseRows(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') { field += '"'; i++; } else inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) { row.push(field.trim()); field = ""; }
    else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some(v => v !== "")) rows.push(row);
      row = []; field = "";
    } else field += ch;
  }
  row.push(field.trim());
  if (row.some(v => v !== "")) rows.push(row);
  if (inQuotes) throw new Error("Appliance CSV has an unmatched quotation mark.");
  return rows;
}

const normalize = h => String(h).replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

function pick(headers, candidates) {
  return candidates.map(c => headers.indexOf(c)).find(i => i >= 0) ?? -1;
}

function parseAppliancesCsv(csvText) {
  const rows = parseRows(String(csvText));
  if (rows.length < 2) throw new Error("Appliance CSV needs a header row and at least one appliance row.");
  const headers = rows[0].map(normalize);
  const iName = pick(headers, ["appliance", "name", "device"]);
  const iQty = pick(headers, ["quantity", "qty", "count"]);
  const iKwh = pick(headers, ["rated_kwh", "kwh", "annual_kwh", "energy_kwh"]);
  const iType = pick(headers, ["data_type", "source", "type"]);
  if (iName < 0) throw new Error('Appliance CSV is missing an "Appliance" column.');
  if (iKwh < 0) throw new Error('Appliance CSV is missing a "Rated_kWh" column.');
  if (rows.length - 1 > 60) throw new Error("Please import 60 appliances or fewer.");

  return rows.slice(1).map((row, idx) => {
    const n = idx + 2;
    const name = (row[iName] || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
    if (!name) throw new Error(`Appliance row ${n}: the appliance name is blank.`);
    const rawQty = iQty >= 0 ? row[iQty] : "1";
    const quantity = rawQty === undefined || rawQty === "" ? 1 : Number(rawQty);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new Error(`Appliance row ${n}: Quantity must be a whole number from 1 to 50.`);
    const match = String(row[iKwh] ?? "").replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    if (!match) throw new Error(`Appliance row ${n}: could not read a number from Rated_kWh ("${row[iKwh] ?? ""}").`);
    const rated = Number(match[0]);
    if (rated < 0 || rated > 100000) throw new Error(`Appliance row ${n}: Rated_kWh must be between 0 and 100,000.`);
    const type = iType >= 0 ? (row[iType] || "").trim().slice(0, 30) : "";
    return { appliance: name, quantity, rated_kwh: rated, data_type: type || "Unspecified" };
  });
}

/* ---------- Reference ranges (rough planning values, per unit per year) ---------- */

const TYPICAL = [
  { match: /refrigerator|fridge|freezer/i, label: "Refrigerator/freezer", low: 250, high: 600 },
  { match: /dish/i, label: "Dishwasher", low: 150, high: 400 },
  { match: /\bwash(er|ing)/i, label: "Clothes washer", low: 50, high: 200 },
  { match: /dryer/i, label: "Clothes dryer", low: 400, high: 900 },
  { match: /microwave/i, label: "Microwave oven", low: 30, high: 200 },
  { match: /\btv\b|television/i, label: "Television", low: 50, high: 300 },
  { match: /laptop/i, label: "Laptop", low: 20, high: 100 },
  { match: /computer|desktop|\bpc\b/i, label: "Desktop computer", low: 100, high: 500 },
  { match: /\boven\b|range|stove|cooktop/i, label: "Electric oven/range", low: 150, high: 700 },
  { match: /water heater/i, label: "Electric water heater", low: 2000, high: 5000 },
  { match: /air condition|\bac\b|a\/c|heat pump/i, label: "Air conditioning", low: 500, high: 3500 },
  { match: /dehumid/i, label: "Dehumidifier", low: 250, high: 1000 },
  { match: /router|modem/i, label: "Router/modem", low: 30, high: 150 },
  { match: /console|xbox|playstation|nintendo/i, label: "Game console", low: 30, high: 250 }
];

const COMMON_LOADS = [
  { label: "Air conditioning / heating (HVAC)", match: /air condition|\bac\b|a\/c|hvac|heat pump|furnace|heater/i },
  { label: "Water heater", match: /water heater/i },
  { label: "Clothes dryer", match: /dryer/i },
  { label: "Dishwasher", match: /dish/i },
  { label: "Oven / range", match: /\boven\b|range|stove|cooktop/i },
  { label: "Lighting", match: /light|lamp|led/i },
  { label: "Computers / home office", match: /computer|laptop|desktop|\bpc\b|monitor/i },
  { label: "Dehumidifier / space heater / fans", match: /dehumid|space heater|fan/i }
];

const typicalFor = name => TYPICAL.find(t => t.match.test(name)) || null;
const round = (v, p = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(p)));

/* ---------- Analysis ---------- */

function analyzeAppliances(rows, bills = [], basis = "annual") {
  if (!rows.length) throw new Error("No appliance data loaded.");
  const mult = basis === "monthly" ? 12 : 1;

  let household = null;
  if (bills.length >= 3) {
    const days = bills.reduce((s, b) => s + b.billing_days, 0);
    const kwh = bills.reduce((s, b) => s + b.electricity_kwh, 0);
    const charges = bills.reduce((s, b) => s + b.current_charges, 0);
    const daily = bills.map(b => b.electricity_kwh / b.billing_days);
    const q1 = quantile(daily, 0.25);
    const lowest = daily.filter(d => d <= q1);
    household = {
      annual_kwh: (kwh / days) * 365,
      avg_rate: kwh > 0 ? charges / kwh : null,
      covered_days: days,
      baseline_daily_kwh: mean(lowest),
      peak_daily_kwh: Math.max(...daily)
    };
  }
  const rate = household?.avg_rate ?? null;
  const householdAnnual = household?.annual_kwh ?? null;

  const items = rows.map(r => {
    const perUnit = r.rated_kwh * mult;
    const annual = perUnit * r.quantity;
    const typ = typicalFor(r.appliance);
    let status = "unknown";
    if (typ) status = perUnit > typ.high * 1.25 ? "above" : perUnit < typ.low * 0.5 ? "below" : "within";
    return {
      appliance: r.appliance, quantity: r.quantity, rated_kwh_input: r.rated_kwh, data_type: r.data_type,
      annual_kwh_per_unit: perUnit, annual_kwh: annual, daily_kwh: annual / 365,
      annual_cost: rate ? annual * rate : null,
      typical: typ ? { label: typ.label, low: typ.low, high: typ.high } : null,
      status
    };
  }).sort((a, b) => b.annual_kwh - a.annual_kwh);

  const tracked = items.reduce((s, i) => s + i.annual_kwh, 0);
  items.forEach(i => {
    i.share_of_tracked = tracked > 0 ? i.annual_kwh / tracked : 0;
    i.share_of_household = householdAnnual ? i.annual_kwh / householdAnnual : null;
  });

  const estimatedKwh = items.filter(i => /estimat/i.test(i.data_type)).reduce((s, i) => s + i.annual_kwh, 0);
  const estimatedShare = tracked > 0 ? estimatedKwh / tracked : 0;

  // Household breakdown: tracked appliances vs. other always-on load vs. weather-driven load.
  let breakdown = null;
  if (household) {
    const baseloadAnnual = Math.min(householdAnnual, household.baseline_daily_kwh * 365);
    const otherBase = Math.max(0, baseloadAnnual - tracked);
    const seasonal = Math.max(0, householdAnnual - tracked - otherBase);
    breakdown = {
      tracked_kwh: tracked,
      other_baseload_kwh: otherBase,
      seasonal_kwh: seasonal,
      baseline_daily_kwh: household.baseline_daily_kwh,
      method: "Baseload is estimated from the household's lowest-use quarter of billing periods, assuming little heating/cooling then. It is a rough screening estimate, not a measurement."
    };
  }

  const missing = COMMON_LOADS.filter(c => !rows.some(r => c.match.test(r.appliance))).map(c => c.label);
  const findings = buildFindings({ items, tracked, household, householdAnnual, rate, estimatedShare, missing, breakdown, basis });

  return {
    basis,
    assumption: basis === "monthly"
      ? "Rated_kWh values were treated as kWh per month per unit and multiplied by 12."
      : "Rated_kWh values were treated as kWh per year per unit (typical for EnergyGuide-style ratings).",
    applianceCount: rows.length,
    summary: {
      tracked_annual_kwh: round(tracked),
      tracked_annual_cost: rate ? round(tracked * rate) : null,
      household_annual_kwh: round(householdAnnual),
      tracked_share_of_household: householdAnnual ? round(tracked / householdAnnual, 4) : null,
      untracked_annual_kwh: householdAnnual ? round(Math.max(0, householdAnnual - tracked)) : null,
      estimated_data_share: round(estimatedShare, 4),
      avg_rate_per_kwh: round(rate, 4)
    },
    household: household ? { annual_kwh: round(householdAnnual), covered_days: household.covered_days, baseline_daily_kwh: round(household.baseline_daily_kwh), peak_daily_kwh: round(household.peak_daily_kwh) } : null,
    appliances: items.map(i => ({
      ...i,
      annual_kwh: round(i.annual_kwh), annual_kwh_per_unit: round(i.annual_kwh_per_unit), daily_kwh: round(i.daily_kwh, 3),
      annual_cost: round(i.annual_cost), share_of_tracked: round(i.share_of_tracked, 4), share_of_household: round(i.share_of_household, 4)
    })),
    breakdown: breakdown ? Object.fromEntries(Object.entries(breakdown).map(([k, v]) => [k, typeof v === "number" ? round(v) : v])) : null,
    missing_loads: missing,
    findings
  };
}

function buildFindings({ items, tracked, household, householdAnnual, rate, estimatedShare, missing, breakdown, basis }) {
  const out = [];
  const add = f => out.push({ id: out.length + 1, ...f });
  const money = v => (rate ? round(v * rate) : null);
  const pct = v => `${round(v * 100, 1)}%`;

  // 1. Inventory exceeds the whole household -> rating basis is probably wrong.
  if (householdAnnual && tracked > householdAnnual * 0.9) {
    add({
      category: "Data consistency check", severity: "investigate", confidence: "High",
      title: "Your appliance ratings add up to almost all (or more than) the household's yearly use",
      evidence: `Listed appliances total about ${round(tracked, 0)} kWh/year, while the bills imply roughly ${round(householdAnnual, 0)} kWh/year for the whole home.`,
      interpretation: basis === "annual"
        ? "At least one rating is probably in the wrong unit (for example per month or per hour), or an estimate is far too high."
        : "The monthly interpretation may be wrong; the values may already be yearly figures.",
      action: "Check the unit on each rating label, then try switching the 'Rated_kWh means' setting above and see whether the totals become plausible.",
      potential_kwh: null, potential_savings: null,
      savings_note: "No savings estimate: the inputs are inconsistent with the bills.", appliances: items.map(i => i.appliance)
    });
  }

  // 2. Individual appliances above their typical range.
  items.filter(i => i.status === "above").forEach(i => {
    const excessPerUnit = i.annual_kwh_per_unit - i.typical.high;
    const excess = excessPerUnit * i.quantity;
    add({
      category: "Appliance above typical range", severity: "investigate", confidence: i.data_type.toLowerCase().includes("estimat") ? "Low" : "Moderate",
      title: `${i.appliance} is rated at ${round(i.annual_kwh_per_unit, 0)} kWh/year per unit, above the typical range`,
      evidence: `Rough planning range for a ${i.typical.label.toLowerCase()} is ${i.typical.low}–${i.typical.high} kWh/year. This entry is ${round(i.annual_kwh_per_unit / i.typical.high, 1)}× the upper end and accounts for ${pct(i.share_of_tracked)} of tracked appliance use${i.share_of_household ? ` (${pct(i.share_of_household)} of the whole home)` : ""}. Data source: ${i.data_type}.`,
      interpretation: "Either this unit really uses unusually much energy (older model, heavy daily use, a fault), or the rating/estimate is wrong or in different units.",
      action: "Re-check the nameplate or manual. If it is plug-in and safe to do so, measure it for a week with a plug-in energy meter (kWh mode) and replace the estimate with the measured value.",
      potential_kwh: round(excess), potential_savings: money(excess),
      savings_note: "Illustrative: energy above the top of a typical range, if the rating is accurate and the extra use were avoidable. Not a guaranteed saving.",
      appliances: [i.appliance]
    });
  });

  // 3. Coverage of the inventory.
  if (householdAnnual) {
    const share = tracked / householdAnnual;
    if (share < 0.5) {
      add({
        category: "Inventory coverage", severity: "review", confidence: "High",
        title: `Listed appliances explain only about ${pct(share)} of household electricity`,
        evidence: `${round(tracked, 0)} kWh/year is accounted for, leaving about ${round(householdAnnual - tracked, 0)} kWh/year (${pct(1 - share)}) unexplained.`,
        interpretation: "The biggest electricity users are usually missing from short appliance lists: heating/cooling, water heating, dryers, lighting and always-on electronics.",
        action: missing.length ? `Add these to your inventory next, starting with the ones you own: ${missing.join("; ")}.` : "Add smaller always-on devices and lighting, and measure the largest ones.",
        potential_kwh: null, potential_savings: null,
        savings_note: "No savings estimate: unexplained use cannot be attributed to a specific appliance yet.", appliances: []
      });
    }
  }

  // 4. Weather-driven load.
  if (breakdown && householdAnnual && breakdown.seasonal_kwh / householdAnnual >= 0.25) {
    const s = breakdown.seasonal_kwh;
    add({
      category: "Seasonal load", severity: "review", confidence: "Moderate",
      title: `About ${pct(s / householdAnnual)} of yearly use looks weather-driven`,
      evidence: `The lowest-use periods average ${round(household.baseline_daily_kwh, 1)} kWh/day, while the highest reaches ${round(household.peak_daily_kwh, 1)} kWh/day. The difference is roughly ${round(s, 0)} kWh/year above baseload and above your listed appliances.`,
      interpretation: "A large seasonal swing usually points to cooling or heating equipment, which is not in your appliance list.",
      action: "Check thermostat setpoints, air-filter condition, duct/door sealing and AC service. Compare against local weather for the high-use bills before concluding anything is wasteful.",
      potential_kwh: null, potential_savings: null,
      savings_note: "No savings estimate: weather-driven use is partly necessary comfort load.", appliances: []
    });
  }

  // 5. Data confidence.
  if (estimatedShare >= 0.3) {
    const est = items.filter(i => /estimat/i.test(i.data_type)).map(i => i.appliance);
    add({
      category: "Data confidence", severity: "review", confidence: "High",
      title: `${pct(estimatedShare)} of tracked appliance energy comes from estimates, not manufacturer data`,
      evidence: `Estimated entries: ${est.join(", ")}.`,
      interpretation: "Estimated ratings can be off by a wide margin, so conclusions about those appliances are less reliable.",
      action: "Replace estimates with manufacturer ratings or short plug-in meter measurements, starting with the largest entries.",
      potential_kwh: null, potential_savings: null, savings_note: "Not applicable.", appliances: est
    });
  }

  // 6. Largest consumer.
  if (items.length > 1 && items[0].share_of_tracked >= 0.35) {
    const top = items[0];
    add({
      category: "Largest listed consumer", severity: "info", confidence: "Moderate",
      title: `${top.appliance} is the biggest listed load (${pct(top.share_of_tracked)} of tracked use)`,
      evidence: `${round(top.annual_kwh, 0)} kWh/year${top.annual_cost ? `, about $${round(top.annual_cost, 0)}/year at your average rate` : ""}.`,
      interpretation: "Focusing on the largest verified load usually gives the best return on effort.",
      action: "Confirm this figure first, then look at usage habits (how often and how long it runs) before considering replacement.",
      potential_kwh: null, potential_savings: null, savings_note: "Not estimated.", appliances: [top.appliance]
    });
  }

  if (!out.length) {
    add({
      category: "No strong signal", severity: "info", confidence: "Limited",
      title: "No obvious problems found in the appliance data",
      evidence: "Ratings fall within rough typical ranges and cover a reasonable share of household use.",
      interpretation: "That does not prove there is no waste; ratings are not measured real-world use.",
      action: "Spot-check the largest appliances with a plug-in meter.", potential_kwh: null, potential_savings: null, savings_note: "Not estimated.", appliances: []
    });
  }
  return out;
}

module.exports = { parseAppliancesCsv, analyzeAppliances };
