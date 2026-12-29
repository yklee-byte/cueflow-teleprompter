import { sanitizeHtml, stripHtml, countReadableUnits, estimateReadSeconds, formatDuration, DEFAULT_SCRIPT_SETTINGS } from './utils.js';

/**
 * Rich presentation script editor controller (v3.0.0).
 * Supports bold, italic, underline, highlights, accent color, headings,
 * speaker cue pill insertion, per-script prompter settings, and debounced auto-save.
 */
export function createEditorController({
  titleEl,
  bodyEl,
  saveStatusEl,
  statCountEl,
  statTimeEl,
  onSave,
  i18n,
}) {
  let currentScript = null;
  let saveTimer = 0;

  function updateStats() {
    if (!currentScript) return;
    const text = stripHtml(bodyEl.innerHTML);
    const { totalUnits, isPrimarilyCJK } = countReadableUnits(text);
    const est = estimateReadSeconds(text, currentScript.settings?.speed ?? 45);
    const unitLabel = isPrimarilyCJK ? i18n.t('charsUnit') : i18n.t('wordsUnit');
    if (statCountEl) statCountEl.textContent = `${totalUnits} ${unitLabel}`;
    if (statTimeEl) statTimeEl.textContent = formatDuration(est);
  }

  function scheduleSave() {
    if (!currentScript) return;
    if (saveStatusEl) saveStatusEl.textContent = i18n.t('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = 0;
      await flushSave();
    }, 450);
  }

  async function flushSave() {
    if (!currentScript) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    currentScript.title = titleEl.value.trim() || i18n.t('scriptTitlePlaceholder');
    currentScript.contentHtml = sanitizeHtml(bodyEl.innerHTML);
    currentScript.updatedAt = Date.now();
    await onSave?.(currentScript);
    if (saveStatusEl) saveStatusEl.textContent = i18n.t('savedLocally');
  }

  function load(script) {
    // Cancel any pending debounced save so it never fires against the newly loaded script
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = 0;
    }
    currentScript = {
      ...script,
      settings: { ...DEFAULT_SCRIPT_SETTINGS, ...(script.settings || {}) },
    };
    titleEl.value = currentScript.title || '';
    bodyEl.innerHTML = sanitizeHtml(currentScript.contentHtml || '');
    if (saveStatusEl) saveStatusEl.textContent = i18n.t('savedLocally');
    updateStats();
  }

  function updateSetting(key, value) {
    if (!currentScript) return;
    currentScript.settings = { ...currentScript.settings, [key]: value };
    updateStats();
    scheduleSave();
  }

  function execFormat(command, value = null) {
    bodyEl.focus();
    document.execCommand(command, false, value);
    updateStats();
    scheduleSave();
  }

  function wrapSelectionWithTag(tagName, className) {
    bodyEl.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!bodyEl.contains(range.commonAncestorContainer)) return;

    const wrapper = document.createElement(tagName);
    if (className) wrapper.className = className;
    try {
      range.surroundContents(wrapper);
    } catch {
      const frag = range.extractContents();
      wrapper.appendChild(frag);
      range.insertNode(wrapper);
    }
    sel.removeAllRanges();
    const after = document.createRange();
    after.selectNodeContents(wrapper);
    after.collapse(false);
    sel.addRange(after);
    scheduleSave();
  }

  function insertCue(cueText) {
    bodyEl.focus();
    const sel = window.getSelection();
    const node = document.createTextNode(` ${cueText} `);
    if (sel && sel.rangeCount > 0 && bodyEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      const p = document.createElement('p');
      p.appendChild(node);
      bodyEl.appendChild(p);
    }
    updateStats();
    scheduleSave();
  }

  function toggleHeading() {
    bodyEl.focus();
    const sel = window.getSelection();
    const block = sel?.anchorNode?.parentElement?.closest('h2, h3, p, div');
    if (block && (block.tagName === 'H2' || block.tagName === 'H3')) {
      document.execCommand('formatBlock', false, 'P');
    } else {
      document.execCommand('formatBlock', false, 'H2');
    }
    updateStats();
    scheduleSave();
  }

  function clearFormatting() {
    bodyEl.focus();
    document.execCommand('removeFormat', false, null);

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (bodyEl.contains(range.commonAncestorContainer)) {
        // Unwrap ALL mark and span.text-accent elements intersecting the selection (bottom-up)
        const targets = Array.from(bodyEl.querySelectorAll('mark, span.text-accent'))
          .filter((el) => {
            if (range.collapsed) {
              return el.contains(range.startContainer);
            }
            try {
              return range.intersectsNode(el);
            } catch {
              return false;
            }
          })
          .reverse();

        for (const el of targets) {
          if (el.isConnected && bodyEl.contains(el)) {
            el.replaceWith(...Array.from(el.childNodes));
          }
        }
      }
    }
    updateStats();
    scheduleSave();
  }

  // Clean plain paste unless small rich text
  bodyEl.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') || '';
    document.execCommand('insertText', false, text);
  });

  titleEl.addEventListener('input', () => scheduleSave());
  bodyEl.addEventListener('input', () => {
    updateStats();
    scheduleSave();
  });

  return {
    load,
    flushSave,
    getScript: () => currentScript,
    updateSetting,
    updateStats,
    execFormat,
    wrapSelectionWithTag,
    insertCue,
    toggleHeading,
    clearFormatting,
  };
}
