import * as XLSX from 'xlsx';

export interface ReportSection {
  title: string;
  headers: string[];
  rows: (string | number)[][];
}

export interface SummaryCard {
  label: string;
  value: string;
  color?: string;
}

/**
 * Export a single table to an Excel file (.xlsx)
 */
export function exportToExcel(
  data: Record<string, any>[],
  filename: string,
  sheetName: string = 'گزارش'
) {
  try {
    const worksheet = XLSX.utils.json_to_sheet(data);
    
    // Set RTL direction for Iranian Excel users
    worksheet['!dir'] = 'rtl';

    // Auto-calculate column widths
    if (data.length > 0) {
      const keys = Object.keys(data[0]);
      const colWidths = keys.map((key) => {
        let maxLen = String(key).length;
        data.forEach((row) => {
          const val = row[key];
          if (val !== null && val !== undefined) {
            maxLen = Math.max(maxLen, String(val).length);
          }
        });
        return { wch: Math.min(Math.max(maxLen + 4, 12), 40) };
      });
      worksheet['!cols'] = colWidths;
    }

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
    XLSX.writeFile(workbook, `${filename}.xlsx`);
  } catch (err) {
    console.error('Excel export error:', err);
    alert('خطا در صدور فایل اکسل.');
  }
}

/**
 * Export multiple tables into a single multi-sheet Excel workbook (.xlsx)
 */
export function exportMultipleSheetsToExcel(
  sheets: { name: string; data: Record<string, any>[] }[],
  filename: string
) {
  try {
    const workbook = XLSX.utils.book_new();

    sheets.forEach((sheet) => {
      if (!sheet.data || sheet.data.length === 0) return;
      const worksheet = XLSX.utils.json_to_sheet(sheet.data);
      worksheet['!dir'] = 'rtl';

      const keys = Object.keys(sheet.data[0]);
      const colWidths = keys.map((key) => {
        let maxLen = String(key).length;
        sheet.data.forEach((row) => {
          const val = row[key];
          if (val !== null && val !== undefined) {
            maxLen = Math.max(maxLen, String(val).length);
          }
        });
        return { wch: Math.min(Math.max(maxLen + 4, 12), 40) };
      });
      worksheet['!cols'] = colWidths;

      XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name.substring(0, 31));
    });

    XLSX.writeFile(workbook, `${filename}.xlsx`);
  } catch (err) {
    console.error('Multi-sheet Excel export error:', err);
    alert('خطا در صدور فایل اکسل چندبرگه.');
  }
}

export interface PrintReportOptions {
  orientation?: 'portrait' | 'landscape';
  metaLines?: string[];
  showSignatures?: boolean;
  footerNote?: string;
  reportTypeLabel?: string;
}

export function escapeHtml(val: string | number | undefined | null): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function collectLocalFontFaceCss(): string {
  if (typeof document === 'undefined') return '';
  const rules: string[] = [];
  const origin = window.location.origin;

  for (let i = 0; i < document.styleSheets.length; i++) {
    const sheet = document.styleSheets[i] as CSSStyleSheet;
    let cssRules: CSSRuleList | undefined;
    try {
      // Only read same-origin bundled stylesheets (never cross-origin)
      if (sheet.href) {
        const parsed = new URL(sheet.href, window.location.href);
        if (parsed.origin !== origin) continue;
      }
      cssRules = sheet.cssRules;
    } catch {
      continue;
    }
    if (!cssRules) continue;

    const baseHref = sheet.href || window.location.href;
    for (let j = 0; j < cssRules.length; j++) {
      const rule = cssRules[j];
      if (rule.type === CSSRule.FONT_FACE_RULE || rule.cssText.trim().startsWith('@font-face')) {
        // Resolve relative url(...) paths against stylesheet URL so about:blank iframe resolves local fonts
        const normalized = rule.cssText.replace(/url\((['"]?)([^'")]+)\1\)/g, (_m, q, rawUrl: string) => {
          const trimmed = rawUrl.trim();
          if (/^(data:|blob:|https?:\/\/)/i.test(trimmed)) return `url(${q}${trimmed}${q})`;
          try {
            const abs = new URL(trimmed, baseHref).href;
            return `url(${q}${abs}${q})`;
          } catch {
            return `url(${q}${trimmed}${q})`;
          }
        });
        rules.push(normalized);
      }
    }
  }

  return rules.join('\n');
}

/**
 * Isolated hidden-iframe print engine (works cleanly across Desktop Web, PWA, Mobile, Android & Tauri without popup blockers or screen screenshots)
 */
export function printCustomHtml(html: string): void {
  if (typeof document === 'undefined') return;
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document || iframe.contentDocument;
  if (!doc) {
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    return;
  }

  const fontCss = collectLocalFontFaceCss();
  const baseTag = `<base href="${window.location.origin}/" />`;
  const fontStyleTag = fontCss ? `<style id="arka-print-fonts">${fontCss}</style>` : '';
  const injectedHtml = html.includes('</head>')
    ? html.replace('</head>', `${baseTag}${fontStyleTag}</head>`)
    : `${baseTag}${fontStyleTag}${html}`;

  let printed = false;
  const triggerPrint = () => {
    if (printed) return;
    printed = true;
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch (e) {
      console.error('Iframe print error:', e);
    }
    setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 4000);
  };

  doc.open();
  doc.write(injectedHtml);
  doc.close();

  // Wait for bundled local fonts to finish loading (bounded timeout so printing never hangs)
  const fallbackTimer = setTimeout(triggerPrint, 600);
  const fontsReady = (doc as Document & { fonts?: FontFaceSet }).fonts?.ready;
  if (fontsReady && typeof fontsReady.then === 'function') {
    fontsReady
      .then(() => {
        clearTimeout(fallbackTimer);
        setTimeout(triggerPrint, 80);
      })
      .catch(() => {
        clearTimeout(fallbackTimer);
        triggerPrint();
      });
  }
}

/**
 * Official Print / Save-as-PDF report generator (renders clean standalone A4 document instead of page screenshot)
 */
export function printReportPDF(
  title: string,
  subtitle: string,
  summaryCards: SummaryCard[],
  sections: ReportSection[],
  restaurantName: string = 'مجموعه رستوران و کافه آرکا',
  options: PrintReportOptions = {}
) {
  const currentDate = new Date().toLocaleDateString('fa-IR');
  const currentTime = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const orientation = options.orientation === 'landscape' ? 'landscape' : 'portrait';
  const showSignatures = options.showSignatures !== false;
  const reportTypeLabel = options.reportTypeLabel || 'گزارش رسمی و حسابداری';

  const html = `<!DOCTYPE html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} - ${escapeHtml(restaurantName)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Vazirmatn', Tahoma, -apple-system, BlinkMacSystemFont, sans-serif;
      color: #111827;
      background: #ffffff;
      padding: 20px;
      font-size: 11.5px;
      line-height: 1.55;
      direction: rtl;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 12px;
      margin-bottom: 16px;
    }
    .header-title h1 { font-size: 18px; font-weight: 900; color: #0f172a; }
    .header-title .report-name { font-size: 14px; font-weight: 800; color: #1d4ed8; margin-top: 3px; }
    .header-title .subtitle { font-size: 11px; color: #475569; margin-top: 2px; }
    .header-meta {
      text-align: left;
      font-size: 10.5px;
      color: #334155;
      line-height: 1.7;
      white-space: nowrap;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 7px 11px;
    }
    .meta-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 18px;
      margin-bottom: 14px;
      padding: 8px 12px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      font-size: 10.5px;
      color: #334155;
    }
    .summary-grid {
      display: flex;
      gap: 10px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .summary-card {
      flex: 1;
      min-width: 125px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 9px 12px;
    }
    .summary-card .label { font-size: 10px; color: #64748b; font-weight: 700; }
    .summary-card .value { font-size: 13.5px; font-weight: 900; color: #0f172a; margin-top: 3px; }
    .section { margin-bottom: 18px; }
    .section-title {
      font-size: 12.5px;
      font-weight: 800;
      color: #0f172a;
      margin-bottom: 8px;
      padding: 5px 9px;
      background: #f1f5f9;
      border-right: 3px solid #2563eb;
      border-radius: 4px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 10px;
    }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th, td {
      padding: 6px 8px;
      text-align: right;
      border: 1px solid #cbd5e1;
      font-size: 10.5px;
      vertical-align: middle;
    }
    th {
      background-color: #e2e8f0;
      color: #0f172a;
      font-weight: 800;
    }
    tbody tr:nth-child(even) { background-color: #f8fafc; }
    .footer-note {
      margin-top: 10px;
      padding: 8px 10px;
      border-radius: 6px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      font-size: 10px;
      color: #475569;
    }
    .signatures {
      display: flex;
      justify-content: space-between;
      margin-top: 28px;
      padding-top: 14px;
      border-top: 1px dashed #cbd5e1;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .sig-box {
      text-align: center;
      width: 28%;
      font-size: 10.5px;
      color: #475569;
    }
    .sig-line {
      margin-top: 36px;
      border-top: 1px solid #64748b;
    }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
      @page { size: A4 ${orientation}; margin: 10mm; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-title">
      <h1>${escapeHtml(restaurantName || 'مجموعه رستوران و کافه آرکا')}</h1>
      <div class="report-name">${escapeHtml(title)}</div>
      <div class="subtitle">${escapeHtml(subtitle)}</div>
    </div>
    <div class="header-meta">
      <div>تاریخ چاپ: <strong>${escapeHtml(currentDate)}</strong></div>
      <div>ساعت چاپ: <strong>${escapeHtml(currentTime)}</strong></div>
      <div>نوع سند: ${escapeHtml(reportTypeLabel)}</div>
    </div>
  </div>

  ${
    options.metaLines && options.metaLines.length > 0
      ? `<div class="meta-strip">${options.metaLines.map((line) => `<span>${escapeHtml(line)}</span>`).join('')}</div>`
      : ''
  }

  ${
    summaryCards.length > 0
      ? `<div class="summary-grid">
          ${summaryCards
            .map(
              (c) => `
            <div class="summary-card">
              <div class="label">${escapeHtml(c.label)}</div>
              <div class="value">${escapeHtml(c.value)}</div>
            </div>
          `
            )
            .join('')}
        </div>`
      : ''
  }

  ${sections
    .map(
      (sec) => `
    <div class="section">
      ${sec.title ? `<div class="section-title">${escapeHtml(sec.title)}</div>` : ''}
      <table>
        <thead>
          <tr>
            ${sec.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${sec.rows
            .map(
              (row) => `
            <tr>
              ${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}
            </tr>
          `
            )
            .join('')}
          ${
            sec.rows.length === 0
              ? `<tr><td colspan="${sec.headers.length}" style="text-align: center; color: #64748b;">اطلاعاتی برای نمایش در این بازه ثبت نشده است.</td></tr>`
              : ''
          }
        </tbody>
      </table>
    </div>
  `
    )
    .join('')}

  ${options.footerNote ? `<div class="footer-note">${escapeHtml(options.footerNote)}</div>` : ''}

  ${
    showSignatures
      ? `<div class="signatures">
          <div class="sig-box">
            <div>تهیه و تنظیم</div>
            <div class="sig-line"></div>
          </div>
          <div class="sig-box">
            <div>تایید حسابداری / مالی</div>
            <div class="sig-line"></div>
          </div>
          <div class="sig-box">
            <div>تایید مدیریت / طرف‌حساب</div>
            <div class="sig-line"></div>
          </div>
        </div>`
      : ''
  }
</body>
</html>`;

  printCustomHtml(html);
}
