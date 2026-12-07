// ==UserScript==
// @name         Alpha Tools — Web Table Clean Exporter (CSV / Markdown / JSON)
// @namespace    https://zghmvpgoogle.github.io/alpha-radar-hub/
// @version      0.1.0
// @description  自动识别网页中的 HTML 表格与 ARIA 网格，一键清洗多余空白与货币符号，导出或复制为干净的 CSV / Markdown / JSON 数据。
// @author       Alpha Radar Hub
// @license      MIT
// @homepageURL  https://zghmvpgoogle.github.io/alpha-radar-hub/extensions/web-table-clean-exporter/
// @supportURL   https://github.com/zghmvpGoogle/alpha-radar-hub/issues
// @downloadURL  https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/web-table-clean-exporter.user.js
// @updateURL    https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/web-table-clean-exporter.user.js
// @match        https://*/*
// @match        http://*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function (root) {
  'use strict';

  const HUB_BASE = 'https://zghmvpgoogle.github.io/alpha-radar-hub';
  const MONETIZATION = /*__MONETIZATION_CONFIG__*/ {
    "sponsorUrl": "https://github.com/sponsors/zghmvpGoogle",
    "buyMeACoffeeUrl": "https://buymeacoffee.com/",
    "afdianUrl": "https://afdian.com/",
    "gumroadUrl": ""
  } /*__END_MONETIZATION_CONFIG__*/;

  function cleanCellValue(raw, options) {
    const opts = options || {};
    let text = String(raw == null ? '' : raw);
    if (opts.normalizeWhitespace !== false) {
      text = text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }
    if (opts.stripCurrency) {
      // Strip leading currency symbols and thousands commas when value is numeric-like
      const candidate = text.replace(/^(US\$|CN¥|HK\$|NT\$|[$¥€£₹])\s*/i, '');
      if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s*%?)$/.test(candidate) || /^-?\d+(?:\.\d+)?(?:\s*%?)$/.test(candidate)) {
        text = candidate.replace(/,/g, '').trim();
      }
    }
    return text;
  }

  function escapeCsvCell(val) {
    const str = String(val == null ? '' : val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function tableMatrixToCsv(headers, rows) {
    const lines = [];
    if (headers && headers.length > 0) {
      lines.push(headers.map(escapeCsvCell).join(','));
    }
    for (const row of rows || []) {
      lines.push(row.map(escapeCsvCell).join(','));
    }
    return lines.join('\n');
  }

  function escapeMdCell(val) {
    return String(val == null ? '' : val).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  }

  function tableMatrixToMarkdown(headers, rows) {
    const cols = headers && headers.length > 0 ? headers : (rows && rows[0] ? rows[0].map((_, i) => `Col ${i + 1}`) : []);
    if (cols.length === 0) return '';
    const headerLine = `| ${cols.map(escapeMdCell).join(' | ')} |`;
    const sepLine = `| ${cols.map(() => '---').join(' | ')} |`;
    const bodyLines = (rows || []).map((row) => {
      const padded = cols.map((_, idx) => escapeMdCell(row[idx] ?? ''));
      return `| ${padded.join(' | ')} |`;
    });
    return [headerLine, sepLine, ...bodyLines].join('\n');
  }

  function tableMatrixToJson(headers, rows) {
    const keys =
      headers && headers.length > 0
        ? headers.map((h, idx) => (h && h.trim() ? h.trim() : `col_${idx + 1}`))
        : (rows && rows[0] ? rows[0].map((_, idx) => `col_${idx + 1}`) : []);
    const records = (rows || []).map((row) => {
      const obj = {};
      keys.forEach((key, idx) => {
        obj[key] = row[idx] ?? '';
      });
      return obj;
    });
    return JSON.stringify(records, null, 2);
  }

  function extractMatrixFromElement(el, options) {
    const isTable = el.tagName && el.tagName.toLowerCase() === 'table';
    let headers = [];
    const rows = [];

    if (isTable) {
      const theadCells = el.querySelectorAll('thead tr th, thead tr td');
      if (theadCells.length > 0) {
        headers = Array.from(theadCells).map((c) => cleanCellValue(c.textContent, options));
      }
      const bodyRows = el.querySelectorAll('tbody tr');
      const allRows = bodyRows.length > 0 ? bodyRows : el.querySelectorAll('tr');
      Array.from(allRows).forEach((tr, idx) => {
        const cells = Array.from(tr.querySelectorAll('th, td')).map((c) => cleanCellValue(c.textContent, options));
        if (cells.length === 0) return;
        if (idx === 0 && headers.length === 0) {
          headers = cells;
        } else {
          rows.push(cells);
        }
      });
    } else {
      const gridRows = el.querySelectorAll('[role="row"]');
      Array.from(gridRows).forEach((gr, idx) => {
        const cells = Array.from(gr.querySelectorAll('[role="columnheader"], [role="gridcell"], [role="cell"]')).map(
          (c) => cleanCellValue(c.textContent, options),
        );
        if (cells.length === 0) return;
        if (idx === 0) headers = cells;
        else rows.push(cells);
      });
    }

    return { headers, rows };
  }

  function detectDataTables() {
    const candidates = Array.from(document.querySelectorAll('table, [role="grid"]'));
    return candidates.filter((el) => {
      if (el.closest('#alpha-table-exporter-host')) return false;
      const matrix = extractMatrixFromElement(el, { normalizeWhitespace: true, stripCurrency: false });
      return matrix.headers.length >= 2 && matrix.rows.length >= 1;
    });
  }

  function mountExporter() {
    if (document.getElementById('alpha-table-exporter-host')) return;
    const tables = detectDataTables();
    if (tables.length === 0) return;

    const host = document.createElement('div');
    host.id = 'alpha-table-exporter-host';
    host.style.cssText = 'position:fixed;right:16px;bottom:62px;z-index:2147483638;font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    const optionsHtml = tables
      .map((t, i) => {
        const m = extractMatrixFromElement(t, { normalizeWhitespace: true, stripCurrency: false });
        return `<option value="${i}">表格 #${i + 1} (${m.rows.length} 行 × ${m.headers.length} 列)</option>`;
      })
      .join('');

    const sponsorLink = MONETIZATION.gumroadUrl || MONETIZATION.sponsorUrl;
    const sponsorText = MONETIZATION.gumroadUrl ? '升级 Pro 模板' : '赞助支持维护';

    shadow.innerHTML = `
      <style>
        .trigger {
          display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:999px;
          background:#0e1526;color:#f1f5f9;border:1px solid rgba(129,140,248,.5);
          box-shadow:0 8px 22px rgba(2,6,23,.4);cursor:pointer;font-size:12px;font-weight:600;
        }
        .panel {
          display:none;width:300px;max-width:calc(100vw - 24px);background:#0e1526;color:#f1f5f9;
          border:1px solid rgba(129,140,248,.45);border-radius:14px;padding:13px;
          box-shadow:0 14px 34px rgba(2,6,23,.6);font-size:12px;line-height:1.5;
        }
        .panel.open { display:block; }
        .head { display:flex;justify-content:space-between;align-items:center;margin-bottom:8px; }
        .close { background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer; }
        select {
          width:100%;background:#070b14;color:#f1f5f9;border:1px solid rgba(148,163,184,.25);
          border-radius:7px;padding:6px 8px;font-size:12px;margin-bottom:8px;
        }
        .chk { display:flex;align-items:center;gap:6px;margin-bottom:6px;color:#cbd5e1;font-size:11px; }
        .btns { display:flex;flex-wrap:wrap;gap:6px;margin-top:8px; }
        .btn {
          padding:5px 9px;border-radius:7px;border:1px solid rgba(56,189,248,.35);
          background:#111a2e;color:#f1f5f9;font-size:11px;font-weight:600;cursor:pointer;text-decoration:none;
        }
        .btn-primary { background:#38bdf8;color:#04101d;border-color:#38bdf8; }
        .status { margin-top:7px;font-size:11px;color:#34d399;min-height:16px; }
        .foot { margin-top:9px;padding-top:8px;border-top:1px solid rgba(148,163,184,.2);display:flex;justify-content:space-between;font-size:11px; }
        .foot a { color:#38bdf8;text-decoration:none; }
      </style>
      <button class="trigger" id="open-btn" type="button">⊞ 导出页面表格 (${tables.length})</button>
      <div class="panel" id="exp-panel" role="dialog" aria-label="网页表格清洗导出器">
        <div class="head">
          <strong style="color:#818cf8;">⊞ Web Table Clean Exporter</strong>
          <button class="close" id="close-btn" type="button" aria-label="折叠">×</button>
        </div>
        <select id="tbl-select">${optionsHtml}</select>
        <label class="chk"><input type="checkbox" id="opt-ws" checked /> 压缩多余换行与空白字符</label>
        <label class="chk"><input type="checkbox" id="opt-curr" checked /> 清洗货币符号与千分位逗号 ($1,200 → 1200)</label>
        <div class="btns">
          <button class="btn btn-primary" id="btn-csv" type="button">下载 CSV</button>
          <button class="btn" id="btn-md" type="button">复制 Markdown</button>
          <button class="btn" id="btn-json" type="button">复制 JSON</button>
        </div>
        <div class="status" id="status-msg"></div>
        <div class="foot">
          <a href="${HUB_BASE}/extensions/web-table-clean-exporter/" target="_blank" rel="noopener noreferrer">Alpha Radar Hub</a>
          <a href="${sponsorLink}" target="_blank" rel="noopener noreferrer">${sponsorText} ↗</a>
        </div>
      </div>
    `;

    const openBtn = shadow.getElementById('open-btn');
    const closeBtn = shadow.getElementById('close-btn');
    const panel = shadow.getElementById('exp-panel');
    const sel = shadow.getElementById('tbl-select');
    const optWs = shadow.getElementById('opt-ws');
    const optCurr = shadow.getElementById('opt-curr');
    const status = shadow.getElementById('status-msg');

    function getCurrentMatrix() {
      const idx = Number.parseInt(sel.value, 10) || 0;
      const target = tables[idx] || tables[0];
      return extractMatrixFromElement(target, {
        normalizeWhitespace: optWs.checked,
        stripCurrency: optCurr.checked,
      });
    }

    async function copyText(text, label) {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = `已复制 ${label} 到剪贴板`;
      } catch {
        status.textContent = `复制失败，请检查页面剪贴板权限`;
      }
    }

    openBtn.addEventListener('click', () => {
      panel.classList.add('open');
      openBtn.style.display = 'none';
    });
    closeBtn.addEventListener('click', () => {
      panel.classList.remove('open');
      openBtn.style.display = 'inline-flex';
    });

    shadow.getElementById('btn-csv').addEventListener('click', () => {
      const m = getCurrentMatrix();
      const csv = '\uFEFF' + tableMatrixToCsv(m.headers, m.rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `table-export-${Date.now()}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = `已导出 CSV (${m.rows.length} 行)`;
    });

    shadow.getElementById('btn-md').addEventListener('click', () => {
      const m = getCurrentMatrix();
      copyText(tableMatrixToMarkdown(m.headers, m.rows), `Markdown (${m.rows.length} 行)`);
    });

    shadow.getElementById('btn-json').addEventListener('click', () => {
      const m = getCurrentMatrix();
      copyText(tableMatrixToJson(m.headers, m.rows), `JSON (${m.rows.length} 条记录)`);
    });

    document.body.appendChild(host);
  }

  const exportedApi = {
    cleanCellValue,
    tableMatrixToCsv,
    tableMatrixToMarkdown,
    tableMatrixToJson,
    MONETIZATION,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (root) {
    root.__ALPHA_RADAR_TABLE_EXPORTER__ = exportedApi;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    mountExporter();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
