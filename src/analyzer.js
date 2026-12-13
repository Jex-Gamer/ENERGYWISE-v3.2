function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position), fraction = position - lower;
  return sorted[lower] + fraction * (sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]);
}
function sampleStdDev(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / (values.length - 1));
}
function correlation(x, y) {
  if (x.length !== y.length || x.length < 2) return null;
  const mx = mean(x), my = mean(y);
  const numerator = x.reduce((sum, value, i) => sum + (value - mx) * (y[i] - my), 0);
  const dx = x.reduce((sum, value) => sum + (value - mx) ** 2, 0);
  const dy = y.reduce((sum, value) => sum + (value - my) ** 2, 0);
  const denominator = Math.sqrt(dx * dy);
  return denominator === 0 ? null : numerator / denominator;
}
function linearRegression(x, y) {
  if (x.length !== y.length || x.length < 2) return null;
  const mx = mean(x), my = mean(y);
  const denominator = x.reduce((sum, value) => sum + (value - mx) ** 2, 0);
  if (denominator === 0) return null;
  const slope = x.reduce((sum, value, i) => sum + (value - mx) * (y[i] - my), 0) / denominator;
  const intercept = my - slope * mx;
  const predicted = x.map(value => intercept + slope * value);
  const total = y.reduce((sum, value) => sum + (value - my) ** 2, 0);
  const residual = y.reduce((sum, value, i) => sum + (value - predicted[i]) ** 2, 0);
  return { slope, intercept, rSquared: total === 0 ? null : 1 - residual / total, predicted };
}
function round(value, places = 2) {
  if (value === null || !Number.isFinite(value)) return null;
  return Number(value.toFixed(places));
}

function buildInsights(enriched, stats) {
  const insights = [];
  const daily = enriched.map(b => b.daily_kwh);
  const typicalDaily = median(daily);
  const typicalRate = median(enriched.map(b => b.cost_per_kwh).filter(Number.isFinite));
  const currency = value => round(value, 2);
  const add = item => insights.push({ id: insights.length + 1, ...item });

  // Detect high-use periods against the household's own robust baseline.
  const highPeriods = enriched.filter(b => b.daily_kwh > stats.q3 + 1.5 * stats.iqr && b.daily_kwh > typicalDaily);
  if (highPeriods.length) {
    const excessKwh = highPeriods.reduce((sum, b) => sum + Math.max(0, b.daily_kwh - typicalDaily) * b.billing_days, 0);
    const estimatedCost = highPeriods.reduce((sum, b) => sum + Math.max(0, b.daily_kwh - typicalDaily) * b.billing_days * (b.cost_per_kwh || typicalRate || 0), 0);
    add({
      category: "Unusually high consumption", severity: "investigate", confidence: "Moderate",
      title: `${highPeriods.length} billing period${highPeriods.length > 1 ? "s" : ""} had unusually high daily use`,
      evidence: `These periods exceeded the dataset's upper IQR screening threshold. Their combined use was approximately ${currency(excessKwh)} kWh above the overall median daily-use baseline (${currency(typicalDaily)} kWh/day).`,
      interpretation: "Atypical consumption is a signal to investigate, not proof of wasted electricity. Weather, occupancy, heating/cooling demand, or a new appliance could explain it.",
      action: "Compare these dates with thermostat settings, unusually hot/cold weather, guests, laundry/dryer use, space heaters, dehumidifiers, and any newly added equipment. Check the largest suspected loads with a plug-in energy meter where safe.",
      potential_kwh: currency(excessKwh), potential_savings: currency(estimatedCost),
      savings_note: "Illustrative upper-bound opportunity if usage above the household median were avoidable; not a measured or guaranteed saving.",
      periods: highPeriods.map(b => `${b.period_start} to ${b.period_end}`)
    });
  }

  // Compare the last three complete periods with the preceding periods.
  if (enriched.length >= 8) {
    const recent = enriched.slice(-3), prior = enriched.slice(-6, -3);
    const recentMean = mean(recent.map(b => b.daily_kwh));
    const priorMean = mean(prior.map(b => b.daily_kwh));
    const change = priorMean > 0 ? ((recentMean - priorMean) / priorMean) * 100 : 0;
    if (change >= 12) {
      const recentDays = recent.reduce((sum, b) => sum + b.billing_days, 0);
      const excess = Math.max(0, recentMean - priorMean) * recentDays;
      const rate = median(recent.map(b => b.cost_per_kwh).filter(Number.isFinite)) || typicalRate || 0;
      add({
        category: "Recent upward shift", severity: "review", confidence: "Moderate",
        title: `Daily electricity use is ${currency(change)}% higher in the latest three periods`,
        evidence: `Latest three-period average: ${currency(recentMean)} kWh/day; previous three-period average: ${currency(priorMean)} kWh/day.`,
        interpretation: "The recent increase may reflect a change in equipment, routines, weather, or occupancy. Monthly billing totals cannot identify the appliance responsible.",
        action: "Review what changed around the first higher-use bill. Check HVAC runtime and filter condition, water-heater settings, dryer frequency, space heaters, and always-on electronics. Compare against local weather before attributing the increase to waste.",
        potential_kwh: currency(excess), potential_savings: currency(excess * rate),
        savings_note: "Illustrative difference versus the preceding three-period average, not a verified avoidable load.",
        periods: recent.map(b => `${b.period_start} to ${b.period_end}`)
      });
    }
  }

  // Distinguish rate/charge pressure from actual consumption change.
  const recentBills = enriched.slice(-3), olderBills = enriched.slice(0, -3);
  if (recentBills.length === 3 && olderBills.length >= 3) {
    const recentRate = mean(recentBills.map(b => b.cost_per_kwh).filter(Number.isFinite));
    const olderRate = mean(olderBills.map(b => b.cost_per_kwh).filter(Number.isFinite));
    if (recentRate && olderRate && recentRate > olderRate * 1.08) {
      const pct = ((recentRate - olderRate) / olderRate) * 100;
      add({
        category: "Electricity cost intensity", severity: "review", confidence: "Moderate",
        title: `Average charge per kWh is ${currency(pct)}% higher in the latest three bills`,
        evidence: `Latest three-period average: $${currency(recentRate)}/kWh; earlier-period average: $${currency(olderRate)}/kWh, calculated as current charges divided by usage.`,
        interpretation: "This can happen because of rate changes, fuel adjustments, fees, taxes, or billing details—not necessarily because the household used more electricity.",
        action: "Compare the supply and delivery rate lines, riders, fees, and billing dates on the actual bills. Check whether the utility rate plan changed before trying to reduce appliance use.",
        potential_kwh: null, potential_savings: null,
        savings_note: "No energy-savings estimate is shown because this pattern may be price-driven rather than usage-driven.", periods: recentBills.map(b => `${b.period_start} to ${b.period_end}`)
      });
    }
  }

  if (!highPeriods.length && insights.length === 0) {
    add({
      category: "No strong signal detected", severity: "info", confidence: "Limited",
      title: "No strong hidden-waste signal was detected in the current bill history",
      evidence: `The analysis compared ${enriched.length} billing periods using daily-normalized use, robust spread, and recent-period comparisons.`,
      interpretation: "This does not mean there is no waste. Monthly totals can hide short daily peaks and always-on loads.",
      action: "For a stronger hidden-waste audit, add hourly or daily smart-meter data, local weather, and a simple inventory of major appliances. A plug-in energy meter can test individual compatible devices.",
      potential_kwh: null, potential_savings: null,
      savings_note: "Not enough evidence to estimate savings from monthly bills alone.", periods: []
    });
  }

  add({
    category: "Important data gap", severity: "info", confidence: "High",
    title: "Monthly bills cannot reveal appliance-level standby waste",
    evidence: "The uploaded dataset contains one total kWh value per billing period, not hourly readings or appliance measurements.",
    interpretation: "A flat baseload, overnight consumption, and individual devices cannot be separated from monthly totals alone.",
    action: "If available, export hourly or 15-minute usage from the utility portal. Otherwise, test selected devices with a plug-in energy meter and record watts while idle and active.",
    potential_kwh: null, potential_savings: null,
    savings_note: "No savings estimate: the required appliance-level measurements are not present.", periods: []
  });

  return insights;
}

function analyzeBills(rawBills) {
  const bills = [...rawBills].sort((a, b) => a.period_start.localeCompare(b.period_start));
  if (bills.length < 3) throw new Error("At least 3 billing records are needed.");
  const enriched = bills.map(bill => ({
    ...bill,
    daily_kwh: bill.electricity_kwh / bill.billing_days,
    daily_charge: bill.current_charges / bill.billing_days,
    cost_per_kwh: bill.electricity_kwh > 0 ? bill.current_charges / bill.electricity_kwh : null
  }));
  const daily = enriched.map(b => b.daily_kwh);
  const usage = enriched.map(b => b.electricity_kwh);
  const charges = enriched.map(b => b.current_charges);
  const dailyCharges = enriched.map(b => b.daily_charge);
  const avg = mean(daily), med = median(daily), sd = sampleStdDev(daily);
  const q1 = quantile(daily, 0.25), q3 = quantile(daily, 0.75), iqr = q3 - q1;
  const mad = median(daily.map(value => Math.abs(value - med)));
  const robustScale = 1.4826 * mad;
  const regression = linearRegression(enriched.map((_, i) => i + 1), daily);
  const anomalyResults = enriched.map((bill, index) => {
    const z = sd === 0 ? 0 : (bill.daily_kwh - avg) / sd;
    const robustZ = robustScale === 0 ? (bill.daily_kwh === med ? 0 : null) : (bill.daily_kwh - med) / robustScale;
    const iqrFlag = bill.daily_kwh < q1 - 1.5 * iqr || bill.daily_kwh > q3 + 1.5 * iqr;
    const madFlag = robustZ !== null && Math.abs(robustZ) >= 3;
    return { period_start: bill.period_start, period_end: bill.period_end, electricity_kwh: round(bill.electricity_kwh), daily_kwh: round(bill.daily_kwh), z_score: round(z, 3), robust_z_score: round(robustZ, 3), iqr_flag: iqrFlag, mad_flag: madFlag, flagged: iqrFlag || madFlag, change_percent: index === 0 ? null : round(((daily[index] - daily[index - 1]) / daily[index - 1]) * 100) };
  });
  const nextDaily = regression ? Math.max(0, regression.intercept + regression.slope * (enriched.length + 1)) : avg;
  const typicalDays = median(enriched.map(b => b.billing_days));
  const stats = { mean_daily_kwh: round(avg), median_daily_kwh: round(med), sample_standard_deviation: round(sd), sample_variance: round(sd ** 2), minimum_daily_kwh: round(Math.min(...daily)), maximum_daily_kwh: round(Math.max(...daily)), q1: round(q1), q3: round(q3), iqr: round(iqr), mad: round(mad), coefficient_of_variation: avg === 0 ? null : round(sd / avg, 4) };
  return {
    recordCount: enriched.length,
    summary: { total_kwh: round(usage.reduce((a, b) => a + b, 0)), total_charges: round(charges.reduce((a, b) => a + b, 0)), average_bill: round(mean(charges)), average_kwh_per_bill: round(mean(usage)), average_daily_kwh: round(avg), median_daily_kwh: round(med), average_cost_per_kwh: round(mean(enriched.filter(b => b.cost_per_kwh !== null).map(b => b.cost_per_kwh)), 4) },
    statistics: stats,
    relationships: { correlation_usage_and_charges: round(correlation(usage, charges), 4), correlation_daily_usage_and_daily_charge: round(correlation(daily, dailyCharges), 4) },
    regression: regression ? { slope_daily_kwh_per_period: round(regression.slope, 4), intercept: round(regression.intercept, 4), r_squared: round(regression.rSquared, 4), fitted_daily_kwh: regression.predicted.map(value => round(value)) } : null,
    forecast: { estimated_next_period_daily_kwh: round(nextDaily), assumed_next_period_days: round(typicalDays, 1), estimated_next_period_kwh: round(nextDaily * typicalDays), method: "Simple linear trend across billing periods", caution: "Exploratory only. This model does not adjust for season, weather, occupancy, or rate changes." },
    anomalies: anomalyResults,
    insights: buildInsights(enriched, { q1, q3, iqr }),
    chart_data: enriched.map((bill, index) => ({ period: `${bill.period_start} to ${bill.period_end}`, period_start: bill.period_start, usage_kwh: round(bill.electricity_kwh), daily_kwh: round(bill.daily_kwh), charges: round(bill.current_charges), daily_charge: round(bill.daily_charge), cost_per_kwh: round(bill.cost_per_kwh, 4), regression_daily_kwh: regression ? round(regression.predicted[index]) : null }))
  };
}
module.exports = { analyzeBills, mean, median, quantile, sampleStdDev, correlation, linearRegression };
