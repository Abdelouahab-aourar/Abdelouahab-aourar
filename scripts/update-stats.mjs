#!/usr/bin/env node
/**
 * Regenerates assets/stats.svg from live GitHub data.
 * Usage: node scripts/update-stats.mjs
 * Optional env: GITHUB_TOKEN (recommended, avoids low rate limits), STATS_USER
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USER = process.env.STATS_USER || 'Abdelouahab-Aourar';
const TOKEN = process.env.GITHUB_TOKEN || '';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'assets', 'stats.svg');

const FONT_SANS = "'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const FONT_MONO = "'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace";

/* ----------------------------- data helpers ----------------------------- */

const escapeXml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtNum = (n) => Number(n).toLocaleString('en-US');
const decodeEntities = (s) =>
  s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');

async function request(url, { headers = {}, as = 'text' } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Abdelouahab-Aourar-profile-stats', ...headers },
  });
  if (!res.ok) throw new Error(`Request failed (${res.status}) for ${url}`);
  return as === 'json' ? res.json() : res.text();
}

function apiHeaders(extra = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  return headers;
}

const apiJson = (url) => request(url, { headers: apiHeaders(), as: 'json' });

async function searchCount(kind, query) {
  const url = `https://api.github.com/search/${kind}?q=${encodeURIComponent(query)}&per_page=1`;
  const data = await apiJson(url);
  if (typeof data.total_count !== 'number') throw new Error(`Unexpected search response for ${query}`);
  return data.total_count;
}

/* ----------------------------- date helpers ----------------------------- */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parseIso = (iso) => new Date(`${iso}T00:00:00Z`);
const toIso = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => {
  const d = parseIso(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toIso(d);
};
const fmtDay = (iso) => {
  const d = parseIso(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
const fmtRange = (start, end) => {
  if (!start || !end) return '—';
  const a = parseIso(start);
  const b = parseIso(end);
  if (a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()) {
    return `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()} – ${b.getUTCDate()}`;
  }
  return `${fmtDay(start)} – ${fmtDay(end)}`;
};
const fmtMonthYear = (isoDateTime) => {
  const d = new Date(isoDateTime);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/* ----------------------------- fetching ----------------------------- */

function parseCalendar(html) {
  const tdTags = html.match(/<td\b[^>]*ContributionCalendar-day[^>]*>/g) || [];
  const tooltips = new Map();
  for (const m of html.matchAll(/<tool-tip[^>]*\bfor="([^"]+)"[^>]*>([\s\S]*?)<\/tool-tip>/g)) {
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, '')).trim();
    const n = /^(\d+)\s+contributions?\b/i.exec(text);
    tooltips.set(m[1], n ? Number(n[1]) : 0);
  }
  const cells = [];
  for (const td of tdTags) {
    const idMatch = /id="(contribution-day-component-(\d+)-(\d+))"/.exec(td);
    const dateMatch = /data-date="(\d{4}-\d{2}-\d{2})"/.exec(td);
    const levelMatch = /data-level="(\d+)"/.exec(td);
    if (!idMatch || !dateMatch) continue;
    // GitHub ids look like contribution-day-component-<weekday>-<week>.
    const [, id, dayStr, weekStr] = idMatch;
    cells.push({
      id,
      week: Number(weekStr),
      day: Number(dayStr),
      date: dateMatch[1],
      level: levelMatch ? Math.min(4, Number(levelMatch[1])) : 0,
      count: tooltips.get(id) ?? 0,
    });
  }
  return cells;
}

async function fetchAllTimeContributions(fallback) {
  try {
    const html = await request(`https://streak-stats.demolab.com/?user=${encodeURIComponent(USER)}&theme=tokyonight`);
    const texts = [...html.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) =>
      decodeEntities(m[1]).replace(/\s+/g, ' ').trim()
    );
    const labelIndex = texts.findIndex((t) => /^total contributions$/i.test(t));
    if (labelIndex > 0) {
      for (let i = labelIndex - 1; i >= 0; i--) {
        const cleaned = texts[i].replace(/[,\s]/g, '');
        if (/^\d+$/.test(cleaned)) return Number(cleaned);
      }
    }
  } catch (err) {
    console.warn(`Could not read all-time contributions from streak-stats: ${err.message}`);
  }
  return fallback;
}

async function collectData() {
  const [user, reposFirstPage, contributionsHtml] = await Promise.all([
    apiJson(`https://api.github.com/users/${encodeURIComponent(USER)}`),
    apiJson(`https://api.github.com/users/${encodeURIComponent(USER)}/repos?per_page=100&page=1`),
    request(`https://github.com/users/${encodeURIComponent(USER)}/contributions`, {
      headers: { Accept: 'text/html' },
    }),
  ]);

  const repos = [...reposFirstPage];
  if (reposFirstPage.length === 100) {
    for (let page = 2; ; page++) {
      const batch = await apiJson(
        `https://api.github.com/users/${encodeURIComponent(USER)}/repos?per_page=100&page=${page}`
      );
      repos.push(...batch);
      if (batch.length < 100) break;
    }
  }

  const cells = parseCalendar(contributionsHtml);
  if (cells.length === 0) throw new Error('Could not parse the contribution calendar');
  const dates = cells.map((c) => c.date).sort();
  const latestDate = dates[dates.length - 1];
  const countByDate = new Map(cells.map((c) => [c.date, c.count]));
  const lastYearContributions = cells.reduce((sum, c) => sum + c.count, 0);

  // Current streak: allow today to be empty and count through yesterday.
  let currentEnd = null;
  let currentStart = null;
  let currentStreak = 0;
  let cursor = latestDate;
  if (!(countByDate.get(cursor) > 0)) cursor = addDays(cursor, -1);
  if (countByDate.get(cursor) > 0) {
    currentEnd = cursor;
    while (countByDate.get(cursor) > 0) {
      currentStreak++;
      cursor = addDays(cursor, -1);
    }
    currentStart = addDays(cursor, 1);
  }

  // Longest streak within the contribution calendar year.
  let longestStreak = 0;
  let longestStart = null;
  let longestEnd = null;
  let runStart = null;
  let runLength = 0;
  for (const date of dates) {
    if (countByDate.get(date) > 0) {
      if (runLength === 0) runStart = date;
      runLength++;
      if (runLength > longestStreak) {
        longestStreak = runLength;
        longestStart = runStart;
        longestEnd = date;
      }
    } else {
      runLength = 0;
      runStart = null;
    }
  }

  const sinceDate = addDays(latestDate, -365);
  const [commitCount, prCount, mergedPrCount, totalContributions] = await Promise.all([
    searchCount('commits', `author:${USER} author-date:>=${sinceDate}`),
    searchCount('issues', `is:pr author:${USER}`),
    searchCount('issues', `is:pr author:${USER} is:merged`),
    fetchAllTimeContributions(lastYearContributions),
  ]);

  const mergedPercent = prCount > 0 ? Number(((mergedPrCount / prCount) * 100).toFixed(2)) : 0;

  return {
    user,
    cells,
    publicRepos: user.public_repos,
    followers: user.followers,
    following: user.following,
    totalStars: repos.reduce((sum, r) => sum + (r.stargazers_count || 0), 0),
    joinedLabel: fmtMonthYear(user.created_at),
    lastYearContributions,
    totalContributions,
    currentStreak,
    currentStart,
    currentEnd,
    longestStreak,
    longestStart,
    longestEnd,
    commitCount,
    prCount,
    mergedPrCount,
    mergedPercent,
    latestDate,
    updatedLabel: new Date().toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
  };
}

/* ----------------------------- SVG rendering ----------------------------- */

const HEAT_COLORS = ['#182238', '#203a61', '#315f9f', '#5b8ef0', '#7dcfff'];

function iconGlyph(type, cx, cy) {
  const box = (inner) => `<g transform="translate(${cx - 12},${cy - 12})">${inner}</g>`;
  const stroke = (d, extra = '') =>
    `<path d="${d}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
  switch (type) {
    case 'star':
      return box(
        `<path d="M12 2.8l2.8 5.7 6.3.9-4.6 4.4 1.1 6.3L12 17.1l-5.6 3 1.1-6.3L2.9 9.4l6.3-.9z" fill="#ffffff"/>`
      );
    case 'commit':
      return box(
        `<circle cx="12" cy="12" r="3.7" fill="none" stroke="#ffffff" stroke-width="1.9"/>${stroke(
          'M2.8 12h5.5M15.7 12h5.5'
        )}`
      );
    case 'pr':
      return box(
        `<circle cx="6" cy="5.5" r="2.2" fill="#ffffff"/><circle cx="6" cy="18.5" r="2.2" fill="#ffffff"/><circle cx="18" cy="5.5" r="2.2" fill="#ffffff"/>${stroke(
          'M6 7.7v8.6M18 7.7v4.6a4.2 4.2 0 01-4.2 4.2h-3'
        )}${stroke('M12.6 14.3L10 16.5l2.6 2.2')}`
      );
    case 'flame':
      return box(
        `<path d="M12.5 2.5c.7 4.1 5.8 6.1 5.8 11.1a6.3 6.3 0 01-12.6 0c0-2.6 1.3-4.5 3.1-6.2.2 1.7.9 2.7 1.9 3.3.1-3.3.7-6 1.8-8.2z" fill="#ffffff"/><path d="M12 12.4c.9 1.3 2.1 2.2 2.1 3.9a2.1 2.1 0 01-4.2 0c0-1.2.6-2.1 1.4-3 .1.7.4 1.1.7 1.4.1-1 .2-1.6 0-2.3z" fill="#ffffff" opacity="0.55"/>`
      );
    case 'trophy':
      return box(
        `${stroke(
          'M7 3.8h10v3.4a5 5 0 01-10 0V3.8zM7 5H3.8v1.8A3 3 0 006.8 9.8M17 5h3.2v1.8A3 3 0 0117 9.8M12 12.2v4.1M8.5 20.2h7M9.7 16.3h4.6v3.9H9.7z'
        )}`
      );
    case 'repo':
      return box(
        `${stroke(
          'M6 4.2A1.2 1.2 0 017.2 3H19v15.8H7.2A1.2 1.2 0 006 20V4.2zM6 18.8A1.2 1.2 0 017.2 17.6H19M9.5 7.2h5.3'
        )}`
      );
    default:
      return '';
  }
}

function buildSvg(data) {
  const W = 1200;
  const H = 640;

  const cells = data.cells;
  const weekMax = Math.max(...cells.map((c) => c.week));
  const weeks = weekMax + 1;
  const cell = 11;
  const gap = 3;
  const step = cell + gap;
  const gridX = 372;
  const gridY = 224;
  const gridW = weeks * step - gap;
  const gridH = 7 * step - gap;

  // Month labels on the first week that contains the 1st of a month.
  const monthLabels = cells
    .filter((c) => c.date.slice(8, 10) === '01')
    .sort((a, b) => a.week - b.week)
    .map((c) => {
      const month = MONTHS[Number(c.date.slice(5, 7)) - 1];
      const x = Math.min(gridX + c.week * step, gridX + gridW - 26);
      return `<text x="${x}" y="212" class="mono" font-size="11" fill="#7d8db3">${month}</text>`;
    })
    .join('\n      ');

  const heatCells = cells
    .sort((a, b) => a.week - b.week || a.day - b.day)
    .map((c) => {
      const x = gridX + c.week * step;
      const y = gridY + c.day * step;
      const delay = (c.week * 0.028 + c.day * 0.006).toFixed(2);
      return `<rect class="hcell" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.6" fill="${HEAT_COLORS[c.level]}" style="animation-delay:${delay}s"/>`;
    })
    .join('\n      ');

  const weekdayLabels = [
    [1, 'Mon'],
    [3, 'Wed'],
    [5, 'Fri'],
  ]
    .map(
      ([day, label]) =>
        `<text x="${gridX - 12}" y="${gridY + day * step + 9}" text-anchor="end" class="mono" font-size="10" fill="#6f7fa6">${label}</text>`
    )
    .join('\n      ');

  const legendSquares = HEAT_COLORS.map(
    (color, i) =>
      `<rect x="${412 + i * 14}" y="338" width="11" height="11" rx="2.6" fill="${color}"${i === 0 ? ' stroke="#263350" stroke-width="0.8"' : ''}/>`
  ).join('');

  const mergedPctLabel = `${data.mergedPercent}%`;
  const tileW = 170;
  const tileH = 144;
  const tileGap = 16.8;
  const tileY = 452;

  const tiles = [
    {
      label: 'TOTAL STARS',
      value: fmtNum(data.totalStars),
      sub: `across ${data.publicRepos} repos`,
      accent: '#e0af68',
      grad: ['#e0af68', '#f7768e'],
      glyph: 'star',
    },
    {
      label: 'COMMITS (1Y)',
      value: fmtNum(data.commitCount),
      sub: 'last 365 days',
      accent: '#7aa2f7',
      grad: ['#7aa2f7', '#2ac3de'],
      glyph: 'commit',
    },
    {
      label: 'PULL REQUESTS',
      value: fmtNum(data.prCount),
      subHtml: `<tspan fill="#9ece6a" font-weight="700">${escapeXml(mergedPctLabel)}</tspan> merged`,
      accent: '#9ece6a',
      grad: ['#9ece6a', '#2ac3de'],
      glyph: 'pr',
      progress: data.mergedPercent,
    },
    {
      label: 'CURRENT STREAK',
      value: fmtNum(data.currentStreak),
      unit: data.currentStreak === 1 ? 'day' : 'days',
      sub: data.currentStreak > 0 ? fmtRange(data.currentStart, data.currentEnd) : 'no active streak',
      accent: '#f7768e',
      grad: ['#f7768e', '#e0af68'],
      glyph: 'flame',
    },
    {
      label: 'LONGEST STREAK',
      value: fmtNum(data.longestStreak),
      unit: data.longestStreak === 1 ? 'day' : 'days',
      sub: data.longestStreak > 0 ? fmtRange(data.longestStart, data.longestEnd) : '—',
      accent: '#bb9af7',
      grad: ['#bb9af7', '#7aa2f7'],
      glyph: 'trophy',
    },
    {
      label: 'REPOSITORIES',
      value: fmtNum(data.publicRepos),
      sub: 'public repositories',
      accent: '#7dcfff',
      grad: ['#7dcfff', '#7aa2f7'],
      glyph: 'repo',
    },
  ];

  let tileDefs = '';
  let tileCss = '';
  let tileSvg = '';

  tiles.forEach((t, i) => {
    const x = +(48 + i * (tileW + tileGap)).toFixed(1);
    const y = tileY;
    const innerW = tileW - 32; // 138
    const barW = ((innerW * (t.progress ?? 0)) / 100).toFixed(1);
    const duration = (7.6 + (i % 3) * 0.8).toFixed(1);
    const delay = (-i * 1.25).toFixed(2);
    const floatDelay = (-i * 0.85).toFixed(2);

    tileDefs += `
    <clipPath id="tileClip${i + 1}"><rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="18"/></clipPath>
    <linearGradient id="iconGrad${i + 1}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${t.grad[0]}"/>
      <stop offset="1" stop-color="${t.grad[1]}"/>
    </linearGradient>
    <radialGradient id="tileGlow${i + 1}" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="${t.accent}" stop-opacity="0.35"/>
      <stop offset="1" stop-color="${t.accent}" stop-opacity="0"/>
    </radialGradient>`;

    tileCss += `
    .tileFloat${i + 1} { animation: floatTile ${(5.6 + (i % 3) * 0.6).toFixed(1)}s ease-in-out infinite; animation-delay: ${floatDelay}s; }
    .tileShine${i + 1} { animation: tileShine${i + 1} ${duration}s ease-in-out infinite; animation-delay: ${delay}s; }
    @keyframes tileShine${i + 1} { 0%, 62% { transform: translateX(0px); } 88%, 100% { transform: translateX(260px); } }`;

    const progressBar = t.progress
      ? `<rect x="${x + 16}" y="${y + 127}" width="${innerW}" height="4" rx="2" fill="#1c2842"/>
      <rect x="${x + 16}" y="${y + 127}" width="${barW}" height="4" rx="2" fill="url(#iconGrad${i + 1})">
        <animate attributeName="width" values="0;${barW};${barW}" keyTimes="0;0.35;1" dur="5s" repeatCount="indefinite"/>
      </rect>`
      : '';

    const numberMarkup = t.unit
      ? `<text x="${x + 16}" y="${y + 96}"><tspan font-size="36" font-weight="800" fill="${t.accent}">${escapeXml(
          t.value
        )}</tspan><tspan dx="7" font-size="12.5" fill="#7d8db3">${escapeXml(t.unit)}</tspan></text>`
      : `<text x="${x + 16}" y="${y + 96}" font-size="36" font-weight="800" fill="${t.accent}">${escapeXml(
          t.value
        )}</text>`;

    tileSvg += `
    <g class="tileFloat${i + 1}">
      <rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="18" fill="#121a2c" stroke="#273452" stroke-width="1.4"/>
      <g clip-path="url(#tileClip${i + 1})">
        <circle cx="${x + tileW - 12}" cy="${y + 8}" r="86" fill="url(#tileGlow${i + 1})"/>
        <g class="tileShine${i + 1}">
          <rect x="${x - 82}" y="${y - 30}" width="58" height="${tileH + 60}" fill="url(#shineGrad)" transform="skewX(-18)"/>
        </g>
      </g>
      <rect x="${x + 16}" y="${y}" width="42" height="2.5" fill="${t.accent}"/>
      <circle class="iconGlow" cx="${x + 32}" cy="${y + 32}" r="34" fill="url(#tileGlow${i + 1})" style="animation-delay:${floatDelay}s"/>
      <rect x="${x + 16}" y="${y + 16}" width="32" height="32" rx="10" fill="url(#iconGrad${i + 1})"/>
      ${iconGlyph(t.glyph, x + 32, y + 32)}
      <text x="${x + 58}" y="${y + 35.5}" class="mono" font-size="10.3" letter-spacing="0.7" fill="#8f9dc2">${escapeXml(
        t.label
      )}</text>
      ${numberMarkup}
      <text x="${x + 16}" y="${y + 117}" font-size="12" fill="#7d8db3">${t.subHtml ?? escapeXml(t.sub)}</text>
      ${progressBar}
    </g>`;
  });

  const chipText = 'AUTO-UPDATED';
  const chipW = Math.round(54 + chipText.length * 7.6);
  const chipX = 1152 - chipW;

  const desc = `GitHub stats for ${data.user.name || USER}: ${fmtNum(data.totalContributions)} total contributions, ${fmtNum(
    data.lastYearContributions
  )} in the last year, ${data.currentStreak}-day current streak, ${data.longestStreak}-day longest streak, ${fmtNum(
    data.totalStars
  )} stars, ${fmtNum(data.commitCount)} commits in the last year, ${fmtNum(data.prCount)} pull requests and ${fmtNum(
    data.publicRepos
  )} public repositories.`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="statsTitle statsDesc">
  <title id="statsTitle">GitHub Stats for ${escapeXml(data.user.name || USER)}</title>
  <desc id="statsDesc">${escapeXml(desc)}</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0a0f1e"/>
      <stop offset="1" stop-color="#0e1528"/>
    </linearGradient>
    <linearGradient id="heading" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#c0caf5"/>
      <stop offset="0.5" stop-color="#7dcfff"/>
      <stop offset="1" stop-color="#bb9af7"/>
    </linearGradient>
    <linearGradient id="border" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7aa2f7" stop-opacity="0.4"/>
      <stop offset="1" stop-color="#bb9af7" stop-opacity="0.35"/>
    </linearGradient>
    <linearGradient id="cardBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#121a2c"/>
      <stop offset="1" stop-color="#0f1626"/>
    </linearGradient>
    <linearGradient id="numGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#7aa2f7"><animate attributeName="offset" values="0;0.22;0" dur="7s" repeatCount="indefinite"/></stop>
      <stop offset="0.25" stop-color="#7dcfff"><animate attributeName="offset" values="0.22;0.48;0.22" dur="7s" repeatCount="indefinite"/></stop>
      <stop offset="0.5" stop-color="#bb9af7"><animate attributeName="offset" values="0.48;0.75;0.48" dur="7s" repeatCount="indefinite"/></stop>
      <stop offset="0.75" stop-color="#7dcfff"><animate attributeName="offset" values="0.72;1;0.72" dur="7s" repeatCount="indefinite"/></stop>
      <stop offset="1" stop-color="#7aa2f7"><animate attributeName="offset" values="0.92;1.2;0.92" dur="7s" repeatCount="indefinite"/></stop>
    </linearGradient>
    <radialGradient id="cardGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#2ac3de" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#2ac3de" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="scanGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#7dcfff" stop-opacity="0"/>
      <stop offset="0.5" stop-color="#c0e8ff" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#7dcfff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="shineGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0.08"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="cardClip"><rect x="48" y="144" width="1104" height="286" rx="22"/></clipPath>
    <clipPath id="gridClip"><rect x="${gridX}" y="${gridY}" width="${gridW}" height="${gridH}"/></clipPath>
    ${tileDefs}
    <style><![CDATA[
    text { font-family: ${FONT_SANS}; }
    .mono { font-family: ${FONT_MONO}; }
    .liveDot { animation: livePulse 2s ease-in-out infinite; }
    @keyframes livePulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
    .topline { animation: barPulse 3s ease-in-out infinite; }
    @keyframes barPulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
    .hcell { opacity: 0; animation: cellIn 0.55s ease-out forwards; }
    @keyframes cellIn { from { opacity: 0; } to { opacity: 1; } }
    .scan { animation: scanSweep 8s linear infinite; animation-delay: 0.8s; }
    @keyframes scanSweep {
      0% { transform: translateX(0px); opacity: 0; }
      12% { opacity: 1; }
      48% { transform: translateX(${gridW + 140}px); opacity: 1; }
      56%, 100% { transform: translateX(${gridW + 140}px); opacity: 0; }
    }
    @keyframes floatTile { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-4px); } }
    .iconGlow { animation: glowPulse 3.8s ease-in-out infinite; }
    @keyframes glowPulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.7; } }
    ${tileCss}
    ]]></style>
  </defs>

  <rect width="${W}" height="${H}" rx="26" fill="url(#bg)"/>
  <rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="25.5" fill="none" stroke="url(#border)" stroke-width="1.5"/>

  <!-- header -->
  <text x="48" y="44" class="mono" font-size="13.5" letter-spacing="2.2" fill="#7dcfff">// GITHUB ACTIVITY</text>
  <text x="48" y="92" font-size="34" font-weight="800" fill="url(#heading)">GitHub Stats</text>
  <text x="48" y="122" font-size="15" fill="#8f9dc2">A year of building in public — contributions, streaks and shipped code.</text>
  <rect x="${chipX}" y="60" width="${chipW}" height="32" rx="16" fill="#9ece6a" fill-opacity="0.08" stroke="#9ece6a" stroke-opacity="0.32"/>
  <circle class="liveDot" cx="${chipX + 20}" cy="76" r="4" fill="#9ece6a"/>
  <text x="${chipX + 34}" y="80.5" class="mono" font-size="12" letter-spacing="1" fill="#a7d98b">${chipText}</text>

  <!-- contribution heatmap card -->
  <rect x="48" y="144" width="1104" height="286" rx="22" fill="url(#cardBg)" stroke="#273452" stroke-width="1.4"/>
  <g clip-path="url(#cardClip)">
    <circle cx="176" cy="196" r="230" fill="url(#cardGlow)"/>
  </g>
  <rect class="topline" x="76" y="144" width="84" height="2.5" fill="#7dcfff"/>

  <!-- summary -->
  <text x="76" y="190" class="mono" font-size="11.5" letter-spacing="1.4" fill="#7dcfff">TOTAL CONTRIBUTIONS</text>
  <text x="76" y="250" font-size="58" font-weight="800" fill="url(#numGrad)">${fmtNum(data.totalContributions)}</text>
  <text x="76" y="280" font-size="14.5" fill="#a5b3d1"><tspan fill="#9ece6a" font-weight="700">${fmtNum(
    data.lastYearContributions
  )}</tspan> in the last year</text>
  <line x1="76" y1="306" x2="324" y2="306" stroke="#23304e" stroke-width="1"/>
  <text x="76" y="332" class="mono" font-size="11.5" fill="#8f9dc2">${fmtNum(data.publicRepos)} PUBLIC REPOS · ${fmtNum(
    data.followers
  )} FOLLOWERS</text>
  <text x="76" y="356" class="mono" font-size="11.5" fill="#6f7fa6">${fmtNum(data.following)} FOLLOWING · STARTED ${escapeXml(
    data.joinedLabel.toUpperCase()
  )}</text>

  <!-- heatmap -->
  <text x="372" y="186" class="mono" font-size="11.5" letter-spacing="1.4" fill="#8f9dc2">CONTRIBUTION ACTIVITY</text>
  <text x="1124" y="186" text-anchor="end" class="mono" font-size="11" letter-spacing="1.2" fill="#5f6f96">LAST 12 MONTHS</text>
  ${monthLabels}
  ${weekdayLabels}
  <g>
      ${heatCells}
  </g>
  <g clip-path="url(#gridClip)">
    <g class="scan">
      <rect x="${gridX - 130}" y="${gridY - 6}" width="110" height="${gridH + 12}" fill="url(#scanGrad)"/>
    </g>
  </g>
  <text x="372" y="348.5" font-size="11.5" fill="#7d8db3">Less</text>
  ${legendSquares}
  <text x="492" y="348.5" font-size="11.5" fill="#7d8db3">More</text>
  <text x="1124" y="348.5" text-anchor="end" class="mono" font-size="11" fill="#5f6f96">UPDATED ${escapeXml(
    data.updatedLabel.toUpperCase()
  )}</text>
  <text x="372" y="382" font-size="12" fill="#6f7fa6">Every cell is one day — brighter means more contributions.</text>

  <!-- stat tiles -->
  ${tileSvg}
</svg>`;
}

/* ----------------------------- main ----------------------------- */

async function main() {
  console.log(`Collecting GitHub stats for ${USER}...`);
  const data = await collectData();
  const svg = buildSvg(data);
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, svg);
  console.log(
    `Wrote ${path.relative(ROOT, OUT_FILE)} — ${fmtNum(data.totalContributions)} contributions, ` +
      `${data.currentStreak}d current streak, ${data.longestStreak}d longest, ${fmtNum(data.totalStars)} stars, ` +
      `${fmtNum(data.commitCount)} commits (1y), ${fmtNum(data.prCount)} PRs (${data.mergedPercent}% merged).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
