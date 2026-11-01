export const esc = (value = "") =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

const paths = {
  overview:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  chart: '<path d="M3 3v18h18M6 15l4-5 4 3 6-8"/>',
  trading: '<path d="M6 3v18M3 7h6v8H3zM18 3v18M15 5h6v8h-6z"/>',
  challenge:
    '<path d="M8 3h8v5a4 4 0 0 1-8 0zM8 5H4v3a4 4 0 0 0 5 4M16 5h4v3a4 4 0 0 1-5 4M12 12v7M7 21h10M9 19h6"/>',
  wallet:
    '<path d="M3 6a2 2 0 0 1 2-2h14v4M3 6v13a2 2 0 0 0 2 2h16V8H5a2 2 0 0 1-2-2zM16 12h5v5h-5z"/>',
  users:
    '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6"/>',
  support:
    '<path d="M4 14v-3a8 8 0 0 1 16 0v3M4 11H2v7h5v-7zM20 11h2v7h-5v-7zM20 18a4 4 0 0 1-4 4h-4"/>',
  ticket: '<path d="M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM8 9h8M8 15h6"/>',
  file: '<path d="M14 2H5v20h14V7zM14 2v6h5M8 12h8M8 16h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 2v6M17 2v6M3 11h18M7 15h3M14 15h3"/>',
  credit: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  settings:
    '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M18 6l-2 2M8 16l-2 2"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="2"/>',
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  external: '<path d="M14 3h7v7M21 3 10 14M10 3H3v18h18v-7"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  minus: '<path d="M4 12h16"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19"/>',
  moon: '<path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0v6l3 3H3l3-3zM9 21h6"/>',
  logout: '<path d="M9 3H3v18h6M9 12h12m-5-5 5 5-5 5"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  refresh: '<path d="M20 8a9 9 0 1 0 1 8M20 3v6h-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  warning: '<path d="m12 3 10 18H2zM12 9v5M12 17h.01"/>',
  lock: '<rect x="4" y="10" width="16" height="12" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v4"/>',
  filter: '<path d="M3 4h18l-7 8v8l-4-2v-6z"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12"/>',
  activity: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 6 10 7 10-7"/>',
  link: '<path d="m10 14 4-4M8 16l-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 8l2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M7 21h10"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
};
Object.assign(paths, {
  layers: '<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2"/>',
  analytics: '<path d="M3 3v18h18M7 17v-5M12 17V7M17 17v-8"/>',
  trophy: paths.challenge,
  verified: paths.shield,
  "file-text": paths.file,
  briefcase: paths.wallet,
  "check-circle": paths.shield,
  award: paths.challenge,
  "credit-card": paths.credit,
  "arrow-up-right": paths.external,
  "bar-chart": paths.chart,
  sliders: paths.settings,
  "alert-triangle": paths.warning,
  tag: '<path d="M3 3h8l10 10-8 8L3 11z"/><circle cx="7.5" cy="7.5" r="1"/>',
  box: '<path d="m12 2 10 5v10l-10 5-10-5V7zM2 7l10 5 10-5M12 12v10M7 4.5l10 5"/>',
});
export function icon(name = "grid") {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.grid}</svg>`;
}
export function button(label, action = "", variant = "secondary", extra = "") {
  return `<button ${/\btype\s*=/.test(extra) ? "" : 'type="button"'} class="btn btn-${esc(variant)}" ${action ? `data-action="${esc(action)}"` : ""} ${extra}>${label}</button>`;
}
export function link(label, hash, variant = "secondary", extra = "") {
  return `<a class="btn btn-${esc(variant)}" href="${esc(hash)}" ${extra}>${label}</a>`;
}
export function badge(label, tone = "neutral") {
  return `<span class="badge badge-${esc(tone)}"><span class="status-dot"></span>${esc(label)}</span>`;
}
export function panel(title, body, actions = "", className = "") {
  return `<section class="panel ${esc(className)}">${title || actions ? `<header class="panel-head"><h2>${title}</h2><div class="panel-actions">${actions}</div></header>` : ""}<div class="panel-body">${body}</div></section>`;
}
export function metric(label, value, description = "", tone = "") {
  return `<div class="metric"><span class="metric-label">${esc(label)}</span><strong class="metric-value ${esc(tone)}">${value}</strong>${description ? `<span class="metric-description">${description}</span>` : ""}</div>`;
}
export function table(headers, rows, options = {}) {
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(options.caption || "Data table")}"><table ${options.id ? `id="${esc(options.id)}"` : ""}><caption class="sr-only">${esc(options.caption || "Sample data")}</caption><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v ?? "Unavailable"}</td>`).join("")}</tr>`).join("")}</tbody></table>${!rows.length ? '<p class="table-empty">No records match these filters.</p>' : ""}</div>`;
}
export function field(label, name, type = "text", value = "", extra = "") {
  return `<label class="field"><span>${esc(label)}</span><input type="${esc(type)}" name="${esc(name)}" value="${esc(value)}" ${extra}></label>`;
}
export function select(label, name, options, selected = "", extra = "") {
  return `<label class="field"><span>${esc(label)}</span><select name="${esc(name)}" ${extra}>${options
    .map((o) => {
      let [v, l] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(v)}" ${String(v) === String(selected) ? "selected" : ""}>${esc(l)}</option>`;
    })
    .join("")}</select></label>`;
}
export function alert(title, description = "", tone = "info") {
  return `<div class="alert alert-${esc(tone)}">${icon(tone === "warning" || tone === "negative" ? "warning" : "info")}<div><strong>${esc(title)}</strong>${description ? `<p>${description}</p>` : ""}</div></div>`;
}
export function kv(rows) {
  return `<dl class="key-values">${rows.map(([l, v]) => `<div><dt>${esc(l)}</dt><dd>${v ?? "Unavailable"}</dd></div>`).join("")}</dl>`;
}
export function tabs(items, active) {
  return `<nav class="tabs" aria-label="Page sections">${items.map(([label, hash]) => `<a href="${esc(hash)}" ${active === label ? 'aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
}
export function empty(title, description, actionHTML = "") {
  return `<div class="empty-state">${icon("file")}<h2>${esc(title)}</h2><p>${esc(description)}</p>${actionHTML}</div>`;
}
export function pageHead(title, description, actions = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><p>${description}</p></div><div class="page-actions">${actions}</div></div>`;
}

export function chart(kind = "equity", options = {}) {
  const height = options.height || 220;
  const label =
    options.label ||
    (kind === "candles"
      ? "Illustrative EURUSD candlesticks"
      : kind === "bars"
        ? "Illustrative daily realized P&L"
        : "Illustrative account equity");
  const dates = [
    "01 Oct",
    "03 Oct",
    "05 Oct",
    "07 Oct",
    "09 Oct",
    "11 Oct",
    "13 Oct",
    "15 Oct",
    "17 Oct",
    "19 Oct",
    "21 Oct",
    "23 Oct",
  ];
  const accountId = options.accountId || label.match(/PV-(?:25018|10042|F5008)/)?.[0] || "PV-25018";
  const isPnl = options.mode === "pnl" || /cumulative/i.test(label);
  const values = isPnl
    ? [
        "$0.00",
        "$112.18",
        "$214.70",
        "$380.22",
        "$514.00",
        "$726.46",
        "$810.23",
        "$1,004.10",
        "$1,200.00",
        "$1,340.86",
        "$1,500.12",
        "$1,684.20",
      ]
    : accountId === "PV-10042"
      ? [
          "$100,000.00",
          "$100,120.00",
          "$100,090.00",
          "$100,310.00",
          "$100,450.00",
          "$100,390.00",
          "$100,720.00",
          "$100,680.00",
          "$100,920.00",
          "$101,240.00",
          "$101,850.00",
          "$101,720.00",
        ]
      : accountId === "PV-F5008"
        ? [
            "$50,000.00",
            "$50,120.00",
            "$50,290.00",
            "$50,260.00",
            "$50,520.00",
            "$50,810.00",
            "$50,740.00",
            "$51,120.00",
            "$51,400.00",
            "$51,320.00",
            "$51,980.00",
            "$52,400.00",
          ]
        : [
            "$25,000.00",
            "$25,048.00",
            "$25,210.00",
            "$25,242.00",
            "$25,348.00",
            "$25,430.00",
            "$25,550.00",
            "$25,690.00",
            "$25,910.00",
            "$26,042.00",
            "$26,180.00",
            "$26,512.50",
          ];
  let points =
    options.data ||
    (options.series
      ? options.series.map((value, i) => ({
          value,
          label: options.points?.[i]?.[0] || "Sample point " + (i + 1),
          text: options.points?.[i]?.[1] || "Exact display unavailable",
        }))
      : null) ||
    values.map((text, i) => ({ label: dates[i], text, value: Number(text.replace(/[$,]/g, "")) }));
  let bounds = isPnl
    ? [0, 1800]
    : accountId === "PV-10042"
      ? [100000, 102100]
      : accountId === "PV-F5008"
        ? [50000, 52700]
        : [25000, 26800];
  let axis = isPnl
    ? ["$1,800", "$1,200", "$600", "$0"]
    : accountId === "PV-10042"
      ? ["$102.1k", "$101.4k", "$100.7k", "$100k"]
      : accountId === "PV-F5008"
        ? ["$52.7k", "$51.8k", "$50.9k", "$50k"]
        : ["$26.8k", "$26.2k", "$25.6k", "$25k"];
  if (options.bounds) bounds = options.bounds;
  if (options.axisLabels) axis = options.axisLabels;
  let xLabels = options.dates || ["01 Oct", "08 Oct", "15 Oct", "23 Oct"];
  let headers = ["Observation (UTC)", "Illustrative value"];
  let rows;
  const top = 20,
    bottom = height - 25,
    left = 54,
    right = 626;
  const y = (n) => bottom - ((n - bounds[0]) / (bounds[1] - bounds[0])) * (bottom - top);
  const x = (i) => left + (i * (right - left)) / Math.max(1, points.length - 1);
  let plot = "";
  if (kind === "bars") {
    points = options.data ||
      (options.series ? points : null) || [
        { label: "17 Oct", value: 42.1, text: "+$42.10" },
        { label: "18 Oct", value: 58.4, text: "+$58.40" },
        { label: "19 Oct", value: -18.5, text: "−$18.50" },
        { label: "20 Oct", value: 73.6, text: "+$73.60" },
        { label: "21 Oct", value: 85.24, text: "+$85.24" },
        { label: "22 Oct", value: -42.5, text: "−$42.50" },
        { label: "23 Oct", value: 145, text: "+$145.00" },
      ];
    bounds = options.bounds || [-60, 180];
    axis = options.axisLabels || ["$180", "$100", "$20", "−$60"];
    xLabels = options.dates || ["17 Oct", "19 Oct", "21 Oct", "23 Oct"];
    plot = points
      .map(
        (p, i) =>
          `<rect x="${x(i) - 16}" y="${Math.min(y(0), y(p.value))}" width="32" height="${Math.abs(y(p.value) - y(0))}" rx="3" fill="${p.value >= 0 ? "var(--positive)" : "var(--negative)"}"><title>${esc(p.label + " UTC: " + p.text)}</title></rect>`,
      )
      .join("");
  } else if (kind === "distribution") {
    points = options.data ||
      (options.series ? points : null) || [
        { label: "Below −$100", value: 5, text: "5 trades" },
        { label: "−$100 to $0", value: 10, text: "10 trades" },
        { label: "$0 to $100", value: 10, text: "10 trades" },
        { label: "$100 to $200", value: 9, text: "9 trades" },
        { label: "Above $200", value: 6, text: "6 trades" },
      ];
    bounds = options.bounds || [0, 12];
    axis = options.axisLabels || ["12 trades", "8 trades", "4 trades", "0 trades"];
    xLabels = options.dates || ["Loss", "−$100", "$100", "Profit"];
    headers = options.headers || ["Net P&L bin (USD)", "Sample count"];
    plot = points
      .map(
        (p, i) =>
          `<rect x="${x(i) - 24}" y="${y(p.value)}" width="48" height="${bottom - y(p.value)}" rx="3" fill="${i < 2 ? "var(--negative)" : "var(--positive)"}" opacity=".8"><title>${esc(p.label + ": " + p.text)}</title></rect>`,
      )
      .join("");
  } else if (kind === "candles") {
    const symbol =
      options.symbol || label.match(/EURUSD|GBPUSD|XAUUSD|USDJPY|AUDUSD|BTCUSD/)?.[0] || "EURUSD";
    const sets = {
      EURUSD: {
        bounds: [1.08, 1.086],
        axis: ["1.0860", "1.0840", "1.0820", "1.0800"],
        rows: [
          ["1.08120", "1.08210", "1.08090", "1.08180"],
          ["1.08180", "1.08240", "1.08150", "1.08220"],
          ["1.08220", "1.08260", "1.08180", "1.08200"],
          ["1.08200", "1.08320", "1.08190", "1.08290"],
          ["1.08290", "1.08350", "1.08250", "1.08330"],
          ["1.08330", "1.08370", "1.08280", "1.08300"],
          ["1.08300", "1.08410", "1.08290", "1.08380"],
          ["1.08380", "1.08450", "1.08340", "1.08420"],
          ["1.08420", "1.08450", "1.08360", "1.08390"],
          ["1.08390", "1.08470", "1.08370", "1.08440"],
          ["1.08440", "1.08460", "1.08380", "1.08410"],
          ["1.08410", "1.08450", "1.08390", "1.08430"],
        ],
      },
      GBPUSD: {
        bounds: [1.29, 1.302],
        axis: ["1.3020", "1.2980", "1.2940", "1.2900"],
        rows: [
          ["1.29210", "1.29420", "1.29180", "1.29380"],
          ["1.29380", "1.29610", "1.29320", "1.29540"],
          ["1.29540", "1.29710", "1.29410", "1.29480"],
          ["1.29480", "1.29910", "1.29420", "1.29840"],
        ],
      },
      XAUUSD: {
        bounds: [2720, 2744],
        axis: ["2744.00", "2736.00", "2728.00", "2720.00"],
        rows: [
          ["2723.20", "2729.40", "2721.60", "2727.80"],
          ["2727.80", "2733.10", "2726.20", "2731.40"],
          ["2731.40", "2735.80", "2729.10", "2730.60"],
          ["2730.60", "2738.40", "2729.20", "2734.46"],
        ],
      },
      USDJPY: {
        bounds: [151.0, 152.2],
        axis: ["152.200", "151.800", "151.400", "151.000"],
        rows: [
          ["151.210", "151.420", "151.180", "151.380"],
          ["151.380", "151.610", "151.320", "151.540"],
          ["151.540", "151.710", "151.410", "151.480"],
          ["151.480", "151.910", "151.420", "151.840"],
        ],
      },
    };
    sets.AUDUSD = {
      bounds: [0.661, 0.664],
      axis: ["0.66400", "0.66300", "0.66200", "0.66100"],
      rows: [
        ["0.66120", "0.66210", "0.66100", "0.66180"],
        ["0.66180", "0.66260", "0.66160", "0.66240"],
        ["0.66240", "0.66310", "0.66200", "0.66220"],
        ["0.66220", "0.66380", "0.66210", "0.66346"],
      ],
    };
    sets.BTCUSD = {
      bounds: [66800, 68000],
      axis: ["68,000", "67,600", "67,200", "66,800"],
      rows: [
        ["66920.00", "67240.00", "66840.00", "67180.00"],
        ["67180.00", "67420.00", "67080.00", "67360.00"],
        ["67360.00", "67540.00", "67220.00", "67300.00"],
        ["67300.00", "67620.00", "67260.00", "67426.00"],
      ],
    };
    const set = sets[symbol] || sets.EURUSD;
    bounds = set.bounds;
    axis = set.axis;
    xLabels = ["09:00", "09:15", "09:30", "09:55"];
    points = set.rows.map((r, i) => ({
      label: "23 Oct · sample candle " + (i + 1),
      value: Number(r[3]),
      text: r.join(" / "),
      ohlc: r,
    }));
    plot = points
      .map((p, i) => {
        const [o, h, l, c] = p.ohlc.map(Number);
        const color = c >= o ? "var(--positive)" : "var(--negative)";
        return `<g><title>${esc(symbol + " " + p.label + " UTC / O H L C " + p.text)}</title><line x1="${x(i)}" x2="${x(i)}" y1="${y(h)}" y2="${y(l)}" stroke="${color}"/><rect x="${x(i) - 8}" y="${Math.min(y(o), y(c))}" width="16" height="${Math.max(2, Math.abs(y(o) - y(c)))}" rx="1" fill="${color}"/></g>`;
      })
      .join("");
    headers = ["Sample candle (UTC)", "Open / High / Low / Close"];
  } else {
    const poly = points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ");
    plot =
      `<polygon points="${left},${bottom} ${poly} ${right},${bottom}" fill="var(--chart-fill)"/><polyline points="${poly}" fill="none" stroke="var(--chart-line)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>` +
      points
        .map(
          (p, i) =>
            `<circle cx="${x(i)}" cy="${y(p.value)}" r="${i === points.length - 1 ? 4 : 8}" fill="${i === points.length - 1 ? "var(--chart-line)" : "transparent"}" tabindex="0"><title>${esc(p.label + " UTC: " + p.text)}</title></circle>`,
        )
        .join("");
  }
  const levels = kind === "candles" ? options.levels || [] : [];
  const outside = levels.filter(
    (level) => Number(level.price) < bounds[0] || Number(level.price) > bounds[1],
  );
  plot += levels
    .filter((level) => Number(level.price) >= bounds[0] && Number(level.price) <= bounds[1])
    .map(
      (level) =>
        `<g><line x1="${left}" x2="${right}" y1="${y(Number(level.price))}" y2="${y(Number(level.price))}" stroke="var(--${level.tone === "negative" ? "negative" : level.tone === "positive" ? "positive" : "info"})" stroke-dasharray="4 3"/><text x="${right - 4}" y="${y(Number(level.price)) - 5}" text-anchor="end" class="chart-label">${esc(level.label + " " + level.price)}</text></g>`,
    )
    .join("");
  const grid = axis
    .map(
      (text, i) =>
        `<line x1="${left}" y1="${top + (i * (bottom - top)) / 3}" x2="${right}" y2="${top + (i * (bottom - top)) / 3}" class="chart-grid"/><text x="0" y="${top + 4 + (i * (bottom - top)) / 3}" class="chart-label">${esc(text)}</text>`,
    )
    .join("");
  rows = points.map((p) => [esc(p.label), esc(p.text)]);
  return `<figure class="chart-figure"><svg class="data-chart" viewBox="0 0 670 ${height + 20}" role="img" aria-label="${esc(label)}. SAMPLE DATA; exact points in the values table.">${grid}${plot}${xLabels.map((text, i) => `<text x="${left + (i * (right - left)) / 3}" y="${height + 12}" class="chart-label" text-anchor="${i === 3 ? "end" : "start"}">${text}</text>`).join("")}</svg><figcaption><span class="chart-legend"><i></i>${esc(label)}</span><span>SAMPLE DATA · UTC</span></figcaption>${outside.map((level) => `<p class="small muted">${esc(level.label + " " + level.price)} — outside the visible price range.</p>`).join("")}<details class="chart-values"><summary>View all chart values</summary>${table(headers, rows, { caption: "Complete illustrative chart points — sample data, not live market or execution evidence" })}<p class="small muted">All plotted values are illustrative fixtures. Financial text is preserved exactly; numeric conversion is used only for drawing geometry.</p></details></figure>`;
}
