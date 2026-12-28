import { plainTextToHtml, sanitizeHtml, stripHtml, htmlToMarkdown, downloadBlob, slugifyFilename, escapeHtml } from './utils.js';

function getFileExt(filename = '') {
  const parts = filename.toLowerCase().split('.');
  return parts.length > 1 ? parts.pop() : '';
}

function titleFromFilename(filename = 'Imported Script') {
  return filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Imported Script';
}

export async function importScriptFile(file) {
  const ext = getFileExt(file.name);
  const title = titleFromFilename(file.name);

  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || file.type.startsWith('text/')) {
    const text = await file.text();
    return {
      title,
      contentHtml: plainTextToHtml(text),
      format: ext || 'txt',
    };
  }

  if (ext === 'docx') {
    if (!window.mammoth) {
      throw new Error('DOCX parser library not loaded.');
    }
    const arrayBuffer = await file.arrayBuffer();
    const result = await window.mammoth.convertToHtml({ arrayBuffer });
    const cleaned = sanitizeHtml(result.value || '');
    return {
      title,
      contentHtml: cleaned || '<p><br></p>',
      format: 'docx',
    };
  }

  if (ext === 'pdf') {
    const pdfjs = window.pdfjsLib;
    if (!pdfjs) {
      throw new Error('PDF parser library not loaded.');
    }
    pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';
    const data = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data }).promise;
    const paragraphs = [];

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      let line = '';
      let lastY = null;
      const pageLines = [];

      for (const item of tc.items) {
        if (!item.str) continue;
        const y = Math.round(item.transform[5]);
        if (lastY !== null && Math.abs(y - lastY) > 6) {
          if (line.trim()) pageLines.push(line.trim());
          line = item.str;
        } else {
          // Insert space only when appropriate (avoid splitting CJK characters)
          const needsSpace = line && !/[\s\u3400-\u9fff]$/.test(line) && !/^[\s\u3400-\u9fff,.;:!?)）]/.test(item.str);
          line += (needsSpace ? ' ' : '') + item.str;
        }
        lastY = y;
      }
      if (line.trim()) pageLines.push(line.trim());
      if (pdf.numPages > 1 && i > 1) paragraphs.push(`[SLIDE ${i}]`);
      paragraphs.push(...pageLines);
      paragraphs.push('');
    }

    return {
      title,
      contentHtml: plainTextToHtml(paragraphs.join('\n')),
      format: 'pdf',
    };
  }

  throw new Error('Unsupported file type');
}

export function exportScript(script, format) {
  const safeName = slugifyFilename(script.title);
  if (format === 'txt') {
    const text = stripHtml(script.contentHtml);
    downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${safeName}.txt`);
    return;
  }
  if (format === 'md') {
    const md = `# ${script.title}\n\n${htmlToMarkdown(script.contentHtml)}\n`;
    downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${safeName}.md`);
    return;
  }
  if (format === 'doc') {
    const docHtml = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
<head><meta charset="utf-8"><title>${escapeHtml(script.title)}</title>
<style>
  body { font-family: "Noto Sans TC", "Microsoft JhengHei", "Segoe UI", sans-serif; font-size: 14pt; line-height: 1.7; color: #111827; padding: 24px; }
  h1, h2, h3 { color: #0f172a; }
  mark.hl-amber { background: #fde68a; }
  mark.hl-cyan { background: #a5f3fc; }
  mark.hl-green { background: #bbf7d0; }
</style>
</head>
<body>
<h1>${escapeHtml(script.title)}</h1>
${sanitizeHtml(script.contentHtml)}
</body>
</html>`;
    downloadBlob(new Blob(['\ufeff' + docHtml], { type: 'application/msword;charset=utf-8' }), `${safeName}.doc`);
    return;
  }
  if (format === 'pdf') {
    const win = window.open('', '_blank', 'width=840,height=920');
    if (!win) return;
    win.document.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(script.title)}</title>
<style>
  body { font-family: "Noto Sans TC", "Microsoft JhengHei", system-ui, -apple-system, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 24px; line-height: 1.75; color: #0f172a; font-size: 16px; }
  h1 { border-bottom: 2px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 24px; }
  mark.hl-amber { background: #fef08a; padding: 0 3px; border-radius: 3px; }
  mark.hl-cyan { background: #a5f3fc; padding: 0 3px; border-radius: 3px; }
  mark.hl-green { background: #bbf7d0; padding: 0 3px; border-radius: 3px; }
  @media print { body { margin: 16px auto; } }
</style>
</head><body>
<h1>${escapeHtml(script.title)}</h1>
${sanitizeHtml(script.contentHtml)}
<script>window.onload = () => { setTimeout(() => window.print(), 250); };<\/script>
</body></html>`);
    win.document.close();
  }
}
