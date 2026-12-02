(function () {
  'use strict';

  // --- DOM Elements ---
  var menubar = document.getElementById('menubar');
  var workspace = document.getElementById('workspace');
  var editorPane = document.getElementById('editor-pane');
  var splitter = document.getElementById('splitter');
  var tabbar = document.getElementById('tabbar');
  var tabListEl = document.getElementById('tab-list');
  var btnAddTab = document.getElementById('btn-add-tab');
  var tabContextMenu = document.getElementById('tab-context-menu');
  var ctxCopyPath = document.getElementById('ctx-copy-path');

  var menuCmdReload = document.getElementById('menu-cmd-reload');
  var menuCmdCut = document.getElementById('menu-cmd-cut');
  var menuCmdCopy = document.getElementById('menu-cmd-copy');
  var chkMenuSplit = document.getElementById('chk-menu-split');
  var chkMenuEditor = document.getElementById('chk-menu-editor');
  var chkMenuPreview = document.getElementById('chk-menu-preview');
  var chkMenuWrap = document.getElementById('chk-menu-wrap');
  var chkMenuSync = document.getElementById('chk-menu-sync');

  // Find & Replace / Go To Line Elements
  var findPanel = document.getElementById('find-panel');
  var replaceRow = document.getElementById('replace-row');
  var btnToggleReplace = document.getElementById('btn-toggle-replace');
  var findInput = document.getElementById('find-input');
  var replaceInput = document.getElementById('replace-input');
  var findCountEl = document.getElementById('find-count');
  var btnMatchCase = document.getElementById('btn-match-case');
  var btnMatchRegex = document.getElementById('btn-match-regex');
  var btnFindPrev = document.getElementById('btn-find-prev');
  var btnFindNext = document.getElementById('btn-find-next');
  var btnFindClose = document.getElementById('btn-find-close');
  var btnReplaceOne = document.getElementById('btn-replace-one');
  var btnReplaceAll = document.getElementById('btn-replace-all');

  var gotoPanel = document.getElementById('goto-panel');
  var gotoInput = document.getElementById('goto-input');
  var gotoRangeEl = document.getElementById('goto-range');
  var btnGotoGo = document.getElementById('btn-goto-go');
  var btnGotoClose = document.getElementById('btn-goto-close');

  var editorBackdrop = document.getElementById('editor-backdrop');
  var editorStack = document.getElementById('editor-stack');
  var lineGutter = document.getElementById('line-gutter');
  var lineGutterInner = document.getElementById('line-gutter-inner');
  var largeDocBanner = document.getElementById('large-doc-banner');
  var largeDocLabel = document.getElementById('large-doc-label');
  var btnRenderFull = document.getElementById('btn-render-full');
  var previewScroll = document.getElementById('preview-scroll');
  var previewContent = document.getElementById('preview-content');
  var dirtyDot = document.getElementById('dirty-dot');
  var editorFilename = document.getElementById('editor-filename');
  var editorFilepath = document.getElementById('editor-filepath');
  var chkWrap = document.getElementById('chk-wrap');
  var btnSyncScroll = document.getElementById('btn-sync-scroll');
  var btnTheme = document.getElementById('btn-theme');
  var themeIcon = document.getElementById('theme-icon');
  var hljsLight = document.getElementById('hljs-theme-light');
  var hljsDark = document.getElementById('hljs-theme-dark');

  var statusFileState = document.getElementById('status-file-state');
  var statusCursor = document.getElementById('status-cursor');
  var statusLines = document.getElementById('status-lines');
  var statusChars = document.getElementById('status-chars');

  var btnEol = document.getElementById('btn-eol');
  var labelEol = document.getElementById('label-eol');
  var menuEol = document.getElementById('menu-eol');

  var btnEncoding = document.getElementById('btn-encoding');
  var labelEncoding = document.getElementById('label-encoding');
  var menuEncoding = document.getElementById('menu-encoding');
  var reopenSection = document.getElementById('reopen-section');

  var dropOverlay = document.getElementById('drop-overlay');
  var toastEl = document.getElementById('toast');

  // --- Constants for Large File Optimization (#12, #14) ---
  var MEDIUM_DOC_CHARS = 35000;
  var LARGE_DOC_CHARS = 160000;
  var VIRTUAL_GUTTER_LINE_THRESHOLD = 3500;
  var BACKDROP_HIGHLIGHT_MAX_CHARS = 250000;
  var MENU_ORDER = ['file', 'edit', 'insert', 'view'];

  // --- Application & Multi-Tab State ---
  var tabs = [];
  var tabMap = new Map();
  var activeTabId = null;
  var currentRenderTabId = null;
  var contextMenuTabId = null;
  var draggedTabId = null;
  var openMenuName = null;
  var openMenuFocusIdx = -1;

  var uiPrefs = {
    syncScroll: true,
    wordWrap: true,
    viewMode: 'split',
    theme: localStorage.getItem('mdev_theme') || 'dark'
  };

  var findState = {
    isOpen: false,
    isReplaceVisible: false,
    matchCase: false,
    useRegex: false,
    matches: [],
    activeIndex: -1
  };

  var isComposing = false;
  var renderRafId = null;
  var metricsRafId = null;
  var renderDebounceTimer = null;
  var syncHostTimers = new Map();
  var toastTimer = null;
  var scrollLockSource = null;
  var scrollLockTimer = null;
  var lastProgrammaticPreviewTop = -1;

  // Line wrap measurement cache
  var wrapMeasureEl = null;
  var wrapRowCache = new Map();
  var lastMeasuredWidth = 0;
  var lastGutterPx = 0;
  var lineVisualOffsets = [0];
  var totalVisualRows = 1;
  var isGutterVirtualized = false;

  function getActiveTab() {
    return activeTabId ? (tabMap.get(activeTabId) || null) : null;
  }

  function getActiveEditor() {
    var tab = getActiveTab();
    return tab ? tab.textarea : null;
  }

  // #6: Accurate dirty check comparing content + encoding + lineEnding against saved baseline
  function computeTabDirty(tab) {
    if (!tab) return false;
    if (tab.savedContent === null) return true;
    return tab.textarea.value !== tab.savedContent ||
           tab.encoding !== tab.savedEncoding ||
           tab.lineEnding !== tab.savedLineEnding;
  }

  // --- Host Messaging ---
  function postToHost(payload) {
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.postMessage(payload);
    }
  }

  function buildTabSnapshot(tab, type, extra) {
    var payload = {
      type: type || 'syncTab',
      tabId: tab ? tab.id : null,
      content: tab ? tab.textarea.value : '',
      encoding: tab ? tab.encoding : 'UTF-8',
      lineEnding: tab ? tab.lineEnding : 'CRLF',
      isDirty: tab ? tab.isDirty : false
    };
    if (extra) {
      Object.keys(extra).forEach(function (k) {
        payload[k] = extra[k];
      });
    }
    return payload;
  }

  function scheduleTabSync(tab) {
    if (!tab) return;
    var prev = syncHostTimers.get(tab.id);
    if (prev) clearTimeout(prev);
    var delay = tab.textarea.value.length > LARGE_DOC_CHARS ? 450 : 100;
    var timer = setTimeout(function () {
      syncHostTimers.delete(tab.id);
      postToHost(buildTabSnapshot(tab, 'syncTab'));
    }, delay);
    syncHostTimers.set(tab.id, timer);
  }

  // --- Theme & View Mode Management ---
  function applyTheme(theme) {
    uiPrefs.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', uiPrefs.theme);
    localStorage.setItem('mdev_theme', uiPrefs.theme);

    if (uiPrefs.theme === 'light') {
      hljsLight.disabled = false;
      hljsDark.disabled = true;
      themeIcon.textContent = '🌙 ダーク';
    } else {
      hljsLight.disabled = true;
      hljsDark.disabled = false;
      themeIcon.textContent = '☀️ ライト';
    }
  }

  function setViewMode(mode) {
    var prevMode = uiPrefs.viewMode;
    if (prevMode === mode) return;

    var tab = getActiveTab();
    var editor = getActiveEditor();
    if (tab) {
      if (prevMode !== 'preview' && editor && editor.clientHeight > 0) {
        updateLineNumbersAndMetrics();
        tab._savedLogicalLine = getEditorTopLogicalLine(editor);
      } else if (prevMode === 'preview') {
        tab._savedLogicalLine = getPreviewTopLogicalLine();
      }
    }

    uiPrefs.viewMode = mode;
    workspace.className = 'workspace view-' + mode;
    Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === mode);
    });
    updateViewMenuCheckmarks();

    if (mode === 'preview') {
      renderNow(false);
      if (tab && typeof tab._savedLogicalLine === 'number') {
        syncPreviewToTargetLine(tab._savedLogicalLine);
      }
    } else if (mode === 'split') {
      if (prevMode === 'preview' && editor && tab && typeof tab._savedLogicalLine === 'number') {
        updateLineNumbersAndMetrics();
        var lhSplit = getExactLineHeight(editor);
        var maxEdSplit = Math.max(0, editor.scrollHeight - editor.clientHeight);
        lockScroll('restore');
        editor.scrollTop = Math.min(maxEdSplit, Math.max(0, logicalLineToVisualRow(tab._savedLogicalLine) * lhSplit));
        updateGutterScrollOnly();
      }
      renderNow(false);
      if (uiPrefs.syncScroll && editor) {
        syncPreviewToTargetLine(getEditorTopLogicalLine(editor));
      }
    } else {
      updateLineNumbersAndMetrics();
      if (prevMode === 'preview' && editor && tab && typeof tab._savedLogicalLine === 'number') {
        var lhEd = getExactLineHeight(editor);
        var maxEdOnly = Math.max(0, editor.scrollHeight - editor.clientHeight);
        lockScroll('restore');
        editor.scrollTop = Math.min(maxEdOnly, Math.max(0, logicalLineToVisualRow(tab._savedLogicalLine) * lhEd));
        updateGutterScrollOnly();
      }
    }
  }

  function setWordWrap(enabled) {
    uiPrefs.wordWrap = !!enabled;
    chkWrap.checked = uiPrefs.wordWrap;
    editorBackdrop.classList.toggle('nowrap', !uiPrefs.wordWrap);
    tabs.forEach(function (t) {
      t.textarea.classList.toggle('nowrap', !uiPrefs.wordWrap);
    });
    updateViewMenuCheckmarks();
    updateLineNumbersAndMetrics();
  }

  function setSyncScroll(enabled) {
    uiPrefs.syncScroll = !!enabled;
    btnSyncScroll.classList.toggle('active-toggle', uiPrefs.syncScroll);
    updateViewMenuCheckmarks();
  }

  function updateViewMenuCheckmarks() {
    chkMenuSplit.textContent = (uiPrefs.viewMode === 'split' ? '✓ ' : '　') + '左右分割表示';
    chkMenuEditor.textContent = (uiPrefs.viewMode === 'editor' ? '✓ ' : '　') + 'エディタのみ表示';
    chkMenuPreview.textContent = (uiPrefs.viewMode === 'preview' ? '✓ ' : '　') + 'ビューアーのみ表示';
    chkMenuWrap.textContent = (uiPrefs.wordWrap ? '✓ ' : '　') + '右端で折り返す';
    chkMenuSync.textContent = (uiPrefs.syncScroll ? '✓ ' : '　') + 'スクロール同期';
  }

  // --- Top Menu Bar Handling & Arrow Key Navigation ---
  function getEnabledDropdownItems(menuName) {
    var container = menubar.querySelector('.menubar-item[data-menu="' + menuName + '"] .menubar-dropdown');
    if (!container) return [];
    return Array.prototype.slice.call(container.querySelectorAll('.menu-item:not(:disabled)'));
  }

  // Bug A fix: negative index clears keyboard focus instead of wrapping to last item ("終了")!
  function setDropdownKeyboardFocus(index) {
    Array.prototype.forEach.call(menubar.querySelectorAll('.menu-item.kb-focus'), function (el) {
      el.classList.remove('kb-focus');
    });
    if (!openMenuName || index < 0) {
      openMenuFocusIdx = -1;
      return;
    }
    var items = getEnabledDropdownItems(openMenuName);
    if (items.length === 0) {
      openMenuFocusIdx = -1;
      return;
    }
    openMenuFocusIdx = index % items.length;
    items[openMenuFocusIdx].classList.add('kb-focus');
  }

  function openTopMenu(menuName, focusFirstItem) {
    var tab = getActiveTab();
    var editor = getActiveEditor();
    var hasEditorSel = !!(editor && editor.selectionEnd > editor.selectionStart);
    var winSel = window.getSelection ? String(window.getSelection()) : '';
    if (menuCmdCut) menuCmdCut.disabled = !hasEditorSel;
    if (menuCmdCopy) menuCmdCopy.disabled = !(hasEditorSel || winSel.length > 0);
    if (menuCmdReload) menuCmdReload.disabled = !(tab && tab.hasDiskFile);
    updateViewMenuCheckmarks();

    menuEol.classList.add('hidden');
    menuEncoding.classList.add('hidden');
    tabContextMenu.classList.add('hidden');

    openMenuName = menuName;
    Array.prototype.forEach.call(menubar.querySelectorAll('.menubar-item'), function (item) {
      var isTarget = item.getAttribute('data-menu') === menuName;
      item.classList.toggle('open', isTarget);
      var dd = item.querySelector('.menubar-dropdown');
      if (dd) dd.classList.toggle('hidden', !isTarget);
    });

    if (focusFirstItem) {
      setDropdownKeyboardFocus(0);
    } else {
      setDropdownKeyboardFocus(-1);
    }
  }

  function closeTopMenus() {
    if (!openMenuName) return;
    openMenuName = null;
    openMenuFocusIdx = -1;
    Array.prototype.forEach.call(menubar.querySelectorAll('.menu-item.kb-focus'), function (el) {
      el.classList.remove('kb-focus');
    });
    Array.prototype.forEach.call(menubar.querySelectorAll('.menubar-item'), function (item) {
      item.classList.remove('open');
      var dd = item.querySelector('.menubar-dropdown');
      if (dd) dd.classList.add('hidden');
    });
  }

  function closeAllPopups() {
    var closedAny = false;
    if (openMenuName) {
      closeTopMenus();
      closedAny = true;
    }
    if (!menuEol.classList.contains('hidden')) {
      menuEol.classList.add('hidden');
      closedAny = true;
    }
    if (!menuEncoding.classList.contains('hidden')) {
      menuEncoding.classList.add('hidden');
      closedAny = true;
    }
    if (!tabContextMenu.classList.contains('hidden')) {
      tabContextMenu.classList.add('hidden');
      closedAny = true;
    }
    return closedAny;
  }

  function triggerMenuButtonElement(btn) {
    if (!btn || btn.disabled) return;
    closeTopMenus();
    if (btn.hasAttribute('data-menu-view')) {
      setViewMode(btn.getAttribute('data-menu-view'));
    } else if (btn.hasAttribute('data-menu-cmd')) {
      executeMenuCommand(btn.getAttribute('data-menu-cmd'));
    } else if (btn.hasAttribute('data-insert')) {
      executeInsertCommand(btn.getAttribute('data-insert'));
    }
  }

  menubar.addEventListener('mousedown', function (e) {
    e.preventDefault();
  });

  menubar.addEventListener('click', function (e) {
    var trigger = e.target.closest('.menubar-trigger');
    if (trigger) {
      e.stopPropagation();
      var parentItem = trigger.closest('.menubar-item');
      var name = parentItem.getAttribute('data-menu');
      if (openMenuName === name) {
        closeTopMenus();
      } else {
        openTopMenu(name, false);
      }
      return;
    }

    var itemBtn = e.target.closest('.menubar-dropdown .menu-item');
    if (itemBtn && !itemBtn.disabled) {
      e.stopPropagation();
      triggerMenuButtonElement(itemBtn);
    }
  });

  menubar.addEventListener('mouseover', function (e) {
    if (!openMenuName) return;
    var item = e.target.closest('.menubar-item');
    if (item) {
      var name = item.getAttribute('data-menu');
      if (name && name !== openMenuName) {
        openTopMenu(name, false);
      }
    }
  });

  // --- Notepad-Style Edit & File Commands ---
  function prepareForPrint() {
    var tab = getActiveTab();
    if (tab) {
      document.title = tab.fileName || 'MDev Markdown Editor';
    }
    // Always switch highlight.js to crisp light colors during print (#11) & force full render (#10, #14)
    hljsLight.disabled = false;
    hljsDark.disabled = true;
    renderNow(true);
  }

  function restoreAfterPrint() {
    applyTheme(uiPrefs.theme);
  }

  window.addEventListener('beforeprint', prepareForPrint);
  window.addEventListener('afterprint', restoreAfterPrint);

  function executeMenuCommand(cmd) {
    var activeTab = getActiveTab();
    var editor = getActiveEditor();

    switch (cmd) {
      case 'newTab':
        postToHost(buildTabSnapshot(activeTab, 'newTab'));
        break;
      case 'openFile':
        postToHost(buildTabSnapshot(activeTab, 'openFile'));
        break;
      case 'reloadFromDisk':
        if (activeTab) postToHost(buildTabSnapshot(activeTab, 'reloadFromDisk'));
        break;
      case 'saveFile':
        if (activeTab) postToHost(buildTabSnapshot(activeTab, 'saveFile'));
        break;
      case 'saveFileAs':
        if (activeTab) postToHost(buildTabSnapshot(activeTab, 'saveFileAs'));
        break;
      case 'print':
        prepareForPrint();
        setTimeout(function () {
          postToHost({ type: 'print' });
          setTimeout(restoreAfterPrint, 1000);
        }, 40);
        break;
      case 'closeTab':
        if (activeTab) requestCloseTabs([activeTab.id]);
        break;
      case 'exitApp':
        postToHost(buildTabSnapshot(activeTab, 'exitApp'));
        break;

      case 'undo':
        if (editor) {
          if (uiPrefs.viewMode === 'preview') setViewMode('split');
          editor.focus();
          document.execCommand('undo');
          handleActiveEditorInput();
        }
        break;

      case 'redo':
        if (editor) {
          if (uiPrefs.viewMode === 'preview') setViewMode('split');
          editor.focus();
          document.execCommand('redo');
          handleActiveEditorInput();
        }
        break;

      case 'cut':
        if (editor && editor.selectionEnd > editor.selectionStart) {
          var cutStart = editor.selectionStart;
          var cutEnd = editor.selectionEnd;
          var cutText = editor.value.slice(cutStart, cutEnd);
          postToHost({ type: 'setClipboard', text: cutText });
          replaceEditorRange('', cutStart, cutEnd, 0, 0);
        }
        break;

      case 'copy': {
        var winSelection = window.getSelection ? String(window.getSelection()) : '';
        if (winSelection.length > 0) {
          postToHost({ type: 'setClipboard', text: winSelection });
        } else if (editor && editor.selectionEnd > editor.selectionStart) {
          var copied = editor.value.slice(editor.selectionStart, editor.selectionEnd);
          postToHost({ type: 'setClipboard', text: copied });
        }
        break;
      }

      case 'paste':
        if (activeTab) {
          if (uiPrefs.viewMode === 'preview') setViewMode('split');
          postToHost({ type: 'requestPaste', tabId: activeTab.id });
        }
        break;

      case 'deleteSelection':
        if (editor) {
          var dStart = editor.selectionStart;
          var dEnd = editor.selectionEnd;
          if (dEnd > dStart) {
            replaceEditorRange('', dStart, dEnd, 0, 0);
          } else if (dStart < editor.value.length) {
            var cCode = editor.value.charCodeAt(dStart);
            var stepLen = (cCode >= 0xD800 && cCode <= 0xDBFF && dStart + 1 < editor.value.length) ? 2 : 1;
            replaceEditorRange('', dStart, dStart + stepLen, 0, 0);
          }
        }
        break;

      case 'selectAll':
        if (editor) {
          if (uiPrefs.viewMode === 'preview') setViewMode('split');
          editor.focus();
          editor.setSelectionRange(0, editor.value.length);
          refreshActiveSelectionStats();
        }
        break;

      case 'insertDateTime':
        if (editor) {
          if (uiPrefs.viewMode === 'preview') setViewMode('split');
          var now = new Date();
          var pad2 = function (n) { return n < 10 ? ('0' + n) : String(n); };
          var stamp = now.getFullYear() + '/' +
                      pad2(now.getMonth() + 1) + '/' +
                      pad2(now.getDate()) + ' ' +
                      pad2(now.getHours()) + ':' +
                      pad2(now.getMinutes());
          var pStart = editor.selectionStart;
          var pEnd = editor.selectionEnd;
          replaceEditorRange(stamp, pStart, pEnd, stamp.length, stamp.length);
        }
        break;

      case 'openFind':
        openFindPanel(false);
        break;

      case 'openReplace':
        openFindPanel(true);
        break;

      case 'findNext':
        if (!findState.isOpen && !findInput.value) {
          openFindPanel(false);
        } else {
          stepFindMatch(1, true);
        }
        break;

      case 'findPrev':
        if (!findState.isOpen && !findInput.value) {
          openFindPanel(false);
        } else {
          stepFindMatch(-1, true);
        }
        break;

      case 'openGotoLine':
        openGotoLinePanel();
        break;

      case 'toggleWrap':
        setWordWrap(!uiPrefs.wordWrap);
        break;

      case 'toggleSync':
        setSyncScroll(!uiPrefs.syncScroll);
        showToast(uiPrefs.syncScroll ? 'スクロール同期をオンにしました' : 'スクロール同期をオフにしました');
        break;

      case 'toggleTheme':
        applyTheme(uiPrefs.theme === 'dark' ? 'light' : 'dark');
        break;
    }
  }

  // --- Find & Replace Engine (#9, #15, #16) ---
  function openFindPanel(showReplace) {
    if (uiPrefs.viewMode === 'preview') {
      setViewMode('split');
    }
    gotoPanel.classList.add('hidden');
    findPanel.classList.remove('hidden');
    findState.isOpen = true;
    setReplaceRowVisible(!!showReplace);

    var editor = getActiveEditor();
    if (editor && editor.selectionEnd > editor.selectionStart) {
      var selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
      if (selected.indexOf('\n') === -1 && selected.length <= 160) {
        findInput.value = selected;
      }
    }

    recomputeFindMatches(true);
    findInput.focus();
    findInput.select();
  }

  function setReplaceRowVisible(visible) {
    findState.isReplaceVisible = !!visible;
    replaceRow.classList.toggle('hidden', !findState.isReplaceVisible);
    btnToggleReplace.textContent = findState.isReplaceVisible ? '▾' : '▸';
  }

  function closeFindPanel() {
    findPanel.classList.add('hidden');
    findState.isOpen = false;
    clearSearchVisualHighlights();
    var editor = getActiveEditor();
    if (editor) editor.focus();
  }

  function getEscapedOrRawPattern(query) {
    return findState.useRegex
      ? query
      : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // #15a: Includes 'm' (multiline) flag so ^ and $ match line start/end!
  // #16b: Explicitly reports invalidRegex separately from 0 matches!
  function buildSearchRegex(query, modeFlags) {
    if (!query) {
      return { rx: null, invalidRegex: false };
    }
    var flags = (findState.matchCase ? '' : 'i') + 'm' + (modeFlags !== undefined ? modeFlags : 'g');
    var pattern = getEscapedOrRawPattern(query);
    try {
      return { rx: new RegExp(pattern, flags), invalidRegex: false };
    } catch (_) {
      return { rx: null, invalidRegex: true };
    }
  }

  function recomputeFindMatches(jumpToNearest) {
    var editor = getActiveEditor();
    var query = findInput.value;
    findState.matches = [];
    findState.activeIndex = -1;

    if (!editor || !query) {
      findCountEl.textContent = '0 件';
      findCountEl.classList.remove('no-match');
      clearSearchVisualHighlights();
      return;
    }

    var built = buildSearchRegex(query, 'g');
    if (built.invalidRegex || !built.rx) {
      findCountEl.textContent = '正規表現エラー';
      findCountEl.classList.add('no-match');
      clearSearchVisualHighlights();
      return;
    }

    var rx = built.rx;
    var text = editor.value;
    var m;
    while ((m = rx.exec(text)) !== null) {
      findState.matches.push({
        start: m.index,
        end: m.index + m[0].length
      });
      if (findState.matches.length >= 250000) break;
      if (m[0].length === 0) {
        if (rx.lastIndex >= text.length) break;
        var cp = text.charCodeAt(rx.lastIndex);
        rx.lastIndex += (cp >= 0xD800 && cp <= 0xDBFF) ? 2 : 1;
      }
    }

    if (findState.matches.length === 0) {
      findCountEl.textContent = '一致なし (0 件)';
      findCountEl.classList.add('no-match');
      clearSearchVisualHighlights();
      return;
    }

    findCountEl.classList.remove('no-match');
    var cursor = editor.selectionStart || 0;
    var idx = 0;
    for (var i = 0; i < findState.matches.length; i++) {
      if (findState.matches[i].start >= cursor) {
        idx = i;
        break;
      }
    }
    findState.activeIndex = idx;
    updateFindCountLabel();

    if (jumpToNearest) {
      selectAndRevealMatch(findState.matches[idx], false);
    } else {
      updateSearchVisualHighlights();
    }
  }

  function updateFindCountLabel() {
    var total = findState.matches.length;
    if (total === 0) {
      findCountEl.textContent = findInput.value ? '一致なし (0 件)' : '0 件';
      return;
    }
    var current = findState.activeIndex >= 0 ? (findState.activeIndex + 1) : 1;
    findCountEl.textContent = current.toLocaleString() + ' / ' + total.toLocaleString() + ' 件';
  }

  // #9: Visible search highlight in BOTH left editor backdrop AND right viewer even when #find-input has focus!
  function clearSearchVisualHighlights() {
    editorBackdrop.classList.add('hidden');
    editorBackdrop.innerHTML = '';
    clearPreviewSearchMarks();
  }

  function clearPreviewSearchMarks() {
    var marks = previewContent.querySelectorAll('mark.preview-find-mark');
    if (marks.length === 0) return;
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      var parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent), mark);
        parent.normalize();
      }
    }
  }

  function updateSearchVisualHighlights() {
    var editor = getActiveEditor();
    if (!findState.isOpen || !editor || findState.matches.length === 0) {
      clearSearchVisualHighlights();
      return;
    }

    var text = editor.value;
    if (text.length <= BACKDROP_HIGHLIGHT_MAX_CHARS && findState.matches.length <= 5000) {
      var parts = [];
      var lastIdx = 0;
      for (var i = 0; i < findState.matches.length; i++) {
        var hit = findState.matches[i];
        if (hit.start > lastIdx) {
          parts.push(escapeHtml(text.slice(lastIdx, hit.start)));
        }
        if (hit.end > hit.start) {
          var cls = i === findState.activeIndex ? 'find-mark active' : 'find-mark';
          parts.push('<mark class="' + cls + '">' + escapeHtml(text.slice(hit.start, hit.end)) + '</mark>');
        }
        lastIdx = hit.end;
      }
      if (lastIdx < text.length) {
        parts.push(escapeHtml(text.slice(lastIdx)));
      }
      if (text.charCodeAt(text.length - 1) === 10) {
        parts.push(' ');
      }
      editorBackdrop.innerHTML = parts.join('');
      editorBackdrop.classList.remove('hidden');
      editorBackdrop.scrollTop = editor.scrollTop;
      editorBackdrop.scrollLeft = editor.scrollLeft;
    } else {
      editorBackdrop.classList.add('hidden');
      editorBackdrop.innerHTML = '';
    }

    highlightPreviewSearchMatches();
  }

  function highlightPreviewSearchMatches() {
    clearPreviewSearchMarks();
    if (!findState.isOpen || !findInput.value) return;
    var built = buildSearchRegex(findInput.value, 'g');
    if (!built.rx) return;

    var walker = document.createTreeWalker(previewContent, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.katex-mathml, script, style, .code-copy-btn')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    var textNodes = [];
    var cur;
    while ((cur = walker.nextNode()) !== null) {
      textNodes.push(cur);
      if (textNodes.length >= 1500) break;
    }

    var totalMarks = 0;
    for (var i = 0; i < textNodes.length && totalMarks < 1000; i++) {
      var tNode = textNodes[i];
      var val = tNode.nodeValue;
      built.rx.lastIndex = 0;
      var m = built.rx.exec(val);
      if (!m || m[0].length === 0) continue;

      var frag = document.createDocumentFragment();
      var lastPos = 0;
      while (m !== null && totalMarks < 1000) {
        if (m[0].length === 0) {
          built.rx.lastIndex++;
          m = built.rx.exec(val);
          continue;
        }
        if (m.index > lastPos) {
          frag.appendChild(document.createTextNode(val.slice(lastPos, m.index)));
        }
        var mk = document.createElement('mark');
        mk.className = 'preview-find-mark';
        mk.textContent = m[0];
        frag.appendChild(mk);
        totalMarks++;
        lastPos = m.index + m[0].length;
        m = built.rx.exec(val);
      }
      if (lastPos < val.length) {
        frag.appendChild(document.createTextNode(val.slice(lastPos)));
      }
      if (tNode.parentNode) {
        tNode.parentNode.replaceChild(frag, tNode);
      }
    }
  }

  function countNewlinesBefore(str, limitIndex) {
    var count = 0;
    var end = Math.min(str.length, limitIndex);
    for (var i = 0; i < end; i++) {
      if (str.charCodeAt(i) === 10) count++;
    }
    return count;
  }

  function countLogicalLineAtChar(tab, text, charIndex) {
    if (charIndex <= 0) return 0;
    if (tab && tab._gutterTextRef === text && tab._lineCharOffsets) {
      var co = tab._lineCharOffsets;
      var lineCount = co.length - 1;
      var low = 0;
      var high = lineCount - 1;
      while (low <= high) {
        var mid = (low + high) >> 1;
        if (co[mid] <= charIndex) {
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      return Math.max(0, high);
    }
    return countNewlinesBefore(text, charIndex);
  }

  function scrollEditorToIndex(editor, charIndex) {
    var tab = getActiveTab();
    updateLineNumbersAndMetrics();
    var logicalLine = countLogicalLineAtChar(tab, editor.value, charIndex);
    var lineHeight = getExactLineHeight(editor);

    // S3 & T2: If progressive exact wrap is still in flight, synchronously measure up to logicalLine + 60
    // AND recompute tail scale so logicalLine uses 100% unscaled exact DOM offsets immediately!
    if (tab && tab._usedHeuristicWrap && tab._gutterRowCounts &&
        tab._gutterRowCounts.length <= PROGRESSIVE_EXACT_MAX_LINES &&
        uiPrefs.viewMode !== 'preview' && lastMeasuredWidth > 40) {
      var curProg = tab._progCursor || 0;
      var neededEnd = Math.min(tab._gutterRowCounts.length, logicalLine + 60);
      if (curProg < neededEnd) {
        for (var c = curProg; c < neededEnd; c += 3000) {
          measureTabLineRangeExact(tab, editor.value, c, Math.min(neededEnd, c + 3000), lastMeasuredWidth, lineHeight);
        }
        tab._progCursor = neededEnd;
        recomputeOffsetsFromRowCounts(tab);
        if (neededEnd >= tab._gutterRowCounts.length) {
          tab._usedHeuristicWrap = false;
        }
        recomputeTailWrapScale(tab, editor, lineHeight);
      }
    }

    var visualRow = logicalLineToVisualRow(logicalLine);
    var targetTop = Math.max(0, visualRow * lineHeight - editor.clientHeight * 0.35);
    var maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
    editor.scrollTop = Math.min(maxScroll, targetTop);
    if (tab && uiPrefs.viewMode !== 'preview') {
      tab._savedLogicalLine = getEditorTopLogicalLine(editor);
    }
    editorBackdrop.scrollTop = editor.scrollTop;
    updateGutterScrollOnly();
    updateCursorPosition(editor);
  }

  function selectAndRevealMatch(match, focusEditor) {
    var editor = getActiveEditor();
    if (!editor || !match) return;
    if (focusEditor) {
      editor.focus();
    }
    editor.setSelectionRange(match.start, match.end);
    scrollEditorToIndex(editor, match.start);
    updateSearchVisualHighlights();
    refreshActiveSelectionStats();
  }

  function stepFindMatch(delta, focusEditor) {
    var editor = getActiveEditor();
    if (!editor) return;

    recomputeFindMatches(false);
    var total = findState.matches.length;
    if (total === 0) return;

    var curSelStart = editor.selectionStart;
    var curSelEnd = editor.selectionEnd;
    var nextIdx = 0;

    if (delta > 0) {
      nextIdx = 0;
      for (var i = 0; i < total; i++) {
        var m = findState.matches[i];
        if (m.start > curSelStart || (m.start === curSelStart && m.end !== curSelEnd)) {
          nextIdx = i;
          break;
        }
      }
    } else {
      nextIdx = total - 1;
      for (var j = total - 1; j >= 0; j--) {
        if (findState.matches[j].start < curSelStart) {
          nextIdx = j;
          break;
        }
      }
    }

    findState.activeIndex = nextIdx;
    updateFindCountLabel();
    selectAndRevealMatch(findState.matches[nextIdx], focusEditor);
  }

  // #15b & Bug E: Expand $&, $$, $`, $', $1..$99, and $<name> named capture groups!
  function expandRegexReplacement(template, matchObj, fullString) {
    return template.replace(/\$([$&`']|\d{1,2}|<([^>]+)>)/g, function (fullToken, spec, groupName) {
      if (spec === '$') return '$';
      if (spec === '&') return matchObj[0];
      if (spec === '`') return fullString.slice(0, matchObj.index);
      if (spec === '\'') return fullString.slice(matchObj.index + matchObj[0].length);
      if (groupName !== undefined) {
        if (matchObj.groups && Object.prototype.hasOwnProperty.call(matchObj.groups, groupName)) {
          return matchObj.groups[groupName] !== undefined ? matchObj.groups[groupName] : '';
        }
        return '';
      }
      var num = parseInt(spec, 10);
      if (!isNaN(num) && num >= 1 && num < matchObj.length) {
        return matchObj[num] !== undefined ? matchObj[num] : '';
      }
      if (spec.length === 2) {
        var singleDigit = parseInt(spec.charAt(0), 10);
        if (!isNaN(singleDigit) && singleDigit >= 1 && singleDigit < matchObj.length) {
          return (matchObj[singleDigit] !== undefined ? matchObj[singleDigit] : '') + spec.charAt(1);
        }
      }
      return fullToken;
    });
  }

  function replaceCurrentMatch() {
    var editor = getActiveEditor();
    if (!editor || !findInput.value) return;

    var checkBuilt = buildSearchRegex(findInput.value, 'g');
    if (checkBuilt.invalidRegex) {
      showToast('無効な正規表現です', 'error');
      return;
    }

    recomputeFindMatches(false);
    if (findState.matches.length === 0) return;

    var selStart = editor.selectionStart;
    var selEnd = editor.selectionEnd;
    var currentMatchIndex = -1;

    for (var i = 0; i < findState.matches.length; i++) {
      if (findState.matches[i].start === selStart && findState.matches[i].end === selEnd) {
        currentMatchIndex = i;
        break;
      }
    }

    if (currentMatchIndex === -1) {
      stepFindMatch(1, true);
      return;
    }

    var target = findState.matches[currentMatchIndex];
    var fullText = editor.value;
    var replacement = replaceInput.value;

    if (findState.useRegex) {
      var stickyBuilt = buildSearchRegex(findInput.value, 'y');
      if (stickyBuilt.rx) {
        stickyBuilt.rx.lastIndex = target.start;
        var execMatch = stickyBuilt.rx.exec(fullText);
        if (execMatch) {
          replacement = expandRegexReplacement(replaceInput.value, execMatch, fullText);
        }
      }
    }

    replaceEditorRange(replacement, target.start, target.end, replacement.length, replacement.length);
    recomputeFindMatches(false);

    if (findState.matches.length > 0) {
      var afterPos = target.start + replacement.length;
      var nextIdx = 0;
      for (var k = 0; k < findState.matches.length; k++) {
        if (findState.matches[k].start >= afterPos) {
          nextIdx = k;
          break;
        }
      }
      findState.activeIndex = nextIdx;
      updateFindCountLabel();
      selectAndRevealMatch(findState.matches[nextIdx], true);
    } else {
      updateFindCountLabel();
      clearSearchVisualHighlights();
    }
  }

  // #16a, #16b & Bug E: Uses native String.prototype.replace for 100% ECMAScript $<name>/$1..$99 compliance!
  function replaceAllMatches() {
    var editor = getActiveEditor();
    if (!editor || !findInput.value) return;

    var built = buildSearchRegex(findInput.value, 'g');
    if (built.invalidRegex || !built.rx) {
      showToast('無効な正規表現のため置換できません', 'error');
      return;
    }

    var fullText = editor.value;
    var countRx = buildSearchRegex(findInput.value, 'g').rx;
    var actualCount = 0;
    var cm;
    while ((cm = countRx.exec(fullText)) !== null) {
      actualCount++;
      if (cm[0].length === 0) {
        if (countRx.lastIndex >= fullText.length) break;
        var cp = fullText.charCodeAt(countRx.lastIndex);
        countRx.lastIndex += (cp >= 0xD800 && cp <= 0xDBFF) ? 2 : 1;
      }
    }

    if (actualCount === 0) {
      showToast('一致する文字列が見つかりませんでした');
      return;
    }

    var rawTpl = replaceInput.value;
    var updatedText = findState.useRegex
      ? fullText.replace(built.rx, rawTpl)
      : fullText.replace(built.rx, function () { return rawTpl; });

    replaceEditorRange(updatedText, 0, fullText.length, 0, 0);
    recomputeFindMatches(false);
    showToast(actualCount.toLocaleString() + ' 件をすべて置換しました');
  }

  btnToggleReplace.addEventListener('click', function () {
    setReplaceRowVisible(!findState.isReplaceVisible);
  });

  btnMatchCase.addEventListener('click', function () {
    findState.matchCase = !findState.matchCase;
    btnMatchCase.classList.toggle('active', findState.matchCase);
    recomputeFindMatches(true);
  });

  btnMatchRegex.addEventListener('click', function () {
    findState.useRegex = !findState.useRegex;
    btnMatchRegex.classList.toggle('active', findState.useRegex);
    recomputeFindMatches(true);
  });

  findInput.addEventListener('input', function () {
    recomputeFindMatches(true);
  });

  findInput.addEventListener('keydown', function (e) {
    if (isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      stepFindMatch(e.shiftKey ? -1 : 1, false);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindPanel();
    }
  });

  replaceInput.addEventListener('keydown', function (e) {
    if (isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      replaceCurrentMatch();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindPanel();
    }
  });

  btnFindNext.addEventListener('click', function () { stepFindMatch(1, true); });
  btnFindPrev.addEventListener('click', function () { stepFindMatch(-1, true); });
  btnFindClose.addEventListener('click', closeFindPanel);
  btnReplaceOne.addEventListener('click', replaceCurrentMatch);
  btnReplaceAll.addEventListener('click', replaceAllMatches);

  // --- Go To Line Panel ---
  function openGotoLinePanel() {
    var editor = getActiveEditor();
    var tab = getActiveTab();
    if (!editor || !tab) return;
    if (uiPrefs.viewMode === 'preview') setViewMode('split');

    if (findState.isOpen) {
      findPanel.classList.add('hidden');
      findState.isOpen = false;
      clearSearchVisualHighlights();
    }
    gotoPanel.classList.remove('hidden');

    var stats = getFastDocStats(tab);
    var totalLines = stats.lineCount;
    var curLine = countNewlinesBefore(editor.value, editor.selectionStart || 0) + 1;
    gotoInput.max = String(totalLines);
    gotoInput.value = String(curLine);
    gotoRangeEl.textContent = '(1 〜 ' + totalLines.toLocaleString() + ')';
    gotoInput.focus();
    gotoInput.select();
  }

  function closeGotoLinePanel() {
    gotoPanel.classList.add('hidden');
    var editor = getActiveEditor();
    if (editor) editor.focus();
  }

  function findCharOffsetOfLine(text, targetOneBasedLine, tab) {
    if (targetOneBasedLine <= 1) return 0;
    if (tab && tab._gutterTextRef === text && tab._lineCharOffsets) {
      var zeroIdx = Math.min(tab._lineCharOffsets.length - 1, targetOneBasedLine - 1);
      return tab._lineCharOffsets[zeroIdx];
    }
    var currentLine = 1;
    for (var i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        currentLine++;
        if (currentLine === targetOneBasedLine) {
          return i + 1;
        }
      }
    }
    return text.length;
  }

  function executeGotoLine() {
    var editor = getActiveEditor();
    var tab = getActiveTab();
    if (!editor || !tab) return;
    var requested = parseInt(gotoInput.value, 10);
    if (isNaN(requested)) return;

    updateLineNumbersAndMetrics();
    var totalLines = getFastDocStats(tab).lineCount;
    var targetLine = Math.min(totalLines, Math.max(1, requested));
    var charOffset = findCharOffsetOfLine(editor.value, targetLine, tab);

    gotoPanel.classList.add('hidden');
    editor.focus();
    editor.setSelectionRange(charOffset, charOffset);
    scrollEditorToIndex(editor, charOffset);
    refreshActiveSelectionStats();
  }

  btnGotoGo.addEventListener('click', executeGotoLine);
  btnGotoClose.addEventListener('click', closeGotoLinePanel);
  gotoInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      executeGotoLine();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeGotoLinePanel();
    }
  });

  // --- Tab Lifecycle & Rendering ---
  function createTextareaForTab(initialContent) {
    var ta = document.createElement('textarea');
    ta.className = 'editor-textarea hidden' + (uiPrefs.wordWrap ? '' : ' nowrap');
    ta.spellcheck = false;
    ta.autocomplete = 'off';
    ta.setAttribute('autocapitalize', 'off');
    ta.placeholder = 'ここに Markdown テキスト・コード・数式（$...$ / $$...$$）・表を入力してください...';
    ta.value = initialContent || '';
    ta.setSelectionRange(0, 0);
    editorStack.appendChild(ta);
    return ta;
  }

  function createOrOpenTab(data) {
    if (tabMap.has(data.tabId)) {
      replaceTabContent(data);
      return;
    }

    var contentStr = data.content || '';
    var enc = data.encoding || 'UTF-8';
    var eol = data.lineEnding || 'CRLF';
    var dirty = !!data.isDirty;

    var ta = createTextareaForTab(contentStr);
    var tab = {
      id: data.tabId,
      filePath: data.filePath || null,
      fileName: data.fileName || '無題.md',
      encoding: enc,
      lineEnding: eol,
      isDirty: dirty,
      hasDiskFile: !!data.hasDiskFile,
      savedContent: dirty ? null : contentStr,
      savedEncoding: dirty ? null : enc,
      savedLineEnding: dirty ? null : eol,
      forceFullPreview: false,
      previewScrollTop: 0,
      _statsCache: null,
      textarea: ta
    };

    tabs.push(tab);
    tabMap.set(tab.id, tab);
    renderTabBar();

    if (data.activate !== false || !activeTabId) {
      activateTab(tab.id, false, true);
    }
  }

  function replaceTabContent(data) {
    var tab = tabMap.get(data.tabId);
    if (!tab) return;

    var contentStr = data.content || '';
    var enc = data.encoding || 'UTF-8';
    var eol = data.lineEnding || 'CRLF';
    var dirty = !!data.isDirty;

    var oldTa = tab.textarea;
    var newTa = createTextareaForTab(contentStr);
    if (oldTa && oldTa.parentNode) {
      oldTa.parentNode.removeChild(oldTa);
    }

    tab.textarea = newTa;
    tab.filePath = data.filePath || null;
    tab.fileName = data.fileName || '無題.md';
    tab.encoding = enc;
    tab.lineEnding = eol;
    tab.isDirty = dirty;
    tab.hasDiskFile = !!data.hasDiskFile;
    tab.savedContent = dirty ? null : contentStr;
    tab.savedEncoding = dirty ? null : enc;
    tab.savedLineEnding = dirty ? null : eol;
    tab.forceFullPreview = false;
    tab.previewScrollTop = 0;
    tab._statsCache = null;

    renderTabBar();
    if (data.activate !== false || activeTabId === tab.id) {
      activateTab(tab.id, false, true);
    }
  }

  function activateTab(tabId, notifyHost, focusEditor) {
    var nextTab = tabMap.get(tabId);
    if (!nextTab) return;

    var prevTab = getActiveTab();
    if (prevTab && prevTab.id !== nextTab.id) {
      if (uiPrefs.viewMode !== 'editor') {
        prevTab.previewScrollTop = previewScroll.scrollTop;
      }
      prevTab.textarea.classList.add('hidden');
    }

    activeTabId = nextTab.id;
    nextTab.textarea.classList.remove('hidden');

    renderTabBar();
    scrollActiveTabIntoView();
    updateActiveTabMetadataUI();
    renderNow(false);

    if (findState.isOpen) {
      recomputeFindMatches(false);
    } else {
      clearSearchVisualHighlights();
    }

    lockScroll('restore');
    previewScroll.scrollTop = nextTab.previewScrollTop || 0;
    updateGutterScrollOnly();

    if (focusEditor && uiPrefs.viewMode !== 'preview' && !findState.isOpen) {
      nextTab.textarea.focus();
    }

    if (notifyHost) {
      postToHost({ type: 'activateTab', tabId: nextTab.id });
    }
  }

  function removeTabsLocally(tabIds) {
    if (!Array.isArray(tabIds) || tabIds.length === 0) return;

    var closedActive = false;
    var lastClosedIndex = 0;

    tabIds.forEach(function (id) {
      var idx = tabs.findIndex(function (t) { return t.id === id; });
      if (idx === -1) return;
      if (id === activeTabId) {
        closedActive = true;
        lastClosedIndex = idx;
      }
      var tab = tabs[idx];
      var pending = syncHostTimers.get(id);
      if (pending) {
        clearTimeout(pending);
        syncHostTimers.delete(id);
      }
      if (tab.textarea && tab.textarea.parentNode) {
        tab.textarea.parentNode.removeChild(tab.textarea);
      }
      tabs.splice(idx, 1);
      tabMap.delete(id);
    });

    renderTabBar();

    if (tabs.length === 0) {
      activeTabId = null;
      previewContent.innerHTML = '';
      lineGutterInner.textContent = '1';
      return;
    }

    if (closedActive || !activeTabId || !tabMap.has(activeTabId)) {
      var nextIdx = Math.min(tabs.length - 1, Math.max(0, lastClosedIndex));
      activateTab(tabs[nextIdx].id, true, true);
    }
  }

  function requestCloseTabs(tabIds) {
    if (!tabIds || tabIds.length === 0) return;
    var snapshots = tabIds.map(function (id) {
      var t = tabMap.get(id);
      return t ? buildTabSnapshot(t, 'snapshot') : null;
    }).filter(Boolean);

    postToHost({
      type: 'requestCloseTabs',
      tabIds: tabIds,
      tabSnapshots: snapshots
    });
  }

  function cycleTab(offset) {
    if (tabs.length <= 1) return;
    var curIdx = tabs.findIndex(function (t) { return t.id === activeTabId; });
    if (curIdx === -1) curIdx = 0;
    var nextIdx = (curIdx + offset + tabs.length) % tabs.length;
    activateTab(tabs[nextIdx].id, true, true);
  }

  function renderTabBar() {
    tabListEl.innerHTML = '';

    tabs.forEach(function (tab) {
      var item = document.createElement('div');
      item.className = 'tab-item' + (tab.id === activeTabId ? ' active' : '');
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', tab.id === activeTabId ? 'true' : 'false');
      item.setAttribute('data-tab-id', tab.id);
      item.draggable = true;

      var pathInfo = tab.filePath ? tab.filePath : '未保存のドキュメント';
      item.title = tab.fileName + '\n' + pathInfo + '\n[' + tab.encoding + ' / ' + tab.lineEnding + ']';

      var icon = document.createElement('span');
      icon.className = 'tab-icon';
      icon.textContent = 'M↓';
      item.appendChild(icon);

      if (tab.isDirty) {
        var dot = document.createElement('span');
        dot.className = 'tab-dirty';
        dot.textContent = '●';
        dot.title = '未保存の変更があります';
        item.appendChild(dot);
      }

      var label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = tab.fileName;
      item.appendChild(label);

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'tab-close';
      closeBtn.setAttribute('data-close-tab', tab.id);
      closeBtn.title = 'タブを閉じる (Ctrl+W)';
      closeBtn.textContent = '×';
      item.appendChild(closeBtn);

      tabListEl.appendChild(item);
    });
  }

  function scrollActiveTabIntoView() {
    var activeEl = tabListEl.querySelector('.tab-item.active');
    if (activeEl && activeEl.scrollIntoView) {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // --- Markdown + KaTeX + Highlight.js + Heading IDs (#7, #8, #13) ---
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMathSafe(tex, displayMode) {
    if (typeof window.katex === 'undefined') {
      return '<code class="math-error">' + escapeHtml(tex) + '</code>';
    }
    try {
      return window.katex.renderToString(tex.trim(), {
        displayMode: !!displayMode,
        throwOnError: false,
        strict: 'ignore',
        trust: false
      });
    } catch (_) {
      return '<span class="math-error">' + escapeHtml(tex) + '</span>';
    }
  }

  function findUnescapedDelimiter(str, delim, fromIndex) {
    var idx = fromIndex || 0;
    while ((idx = str.indexOf(delim, idx)) !== -1) {
      var bs = 0;
      var k = idx - 1;
      while (k >= 0 && str.charCodeAt(k) === 0x5C) {
        bs++;
        k--;
      }
      if (bs % 2 === 0) return idx;
      idx += delim.length;
    }
    return -1;
  }

  function registerMathPlugin(md) {
    md.inline.ruler.before('escape', 'math_inline', function (stateInline, silent) {
      var src = stateInline.src;
      var pos = stateInline.pos;
      var max = stateInline.posMax;

      if (src.charCodeAt(pos) === 0x5C && pos + 1 < max && src.charCodeAt(pos + 1) === 0x24) {
        if (!silent) {
          stateInline.pending += '$';
        }
        stateInline.pos += 2;
        return true;
      }

      if (src.charCodeAt(pos) === 0x5C && pos + 1 < max && src.charCodeAt(pos + 1) === 0x28) {
        var endParen = src.indexOf('\\)', pos + 2);
        if (endParen !== -1) {
          if (!silent) {
            var tokenParen = stateInline.push('math_inline', 'math', 0);
            tokenParen.content = src.slice(pos + 2, endParen);
          }
          stateInline.pos = endParen + 2;
          return true;
        }
      }

      if (src.charCodeAt(pos) !== 0x24) {
        return false;
      }

      // Inline $$...$$ (e.g. "$$x$$ です" on a paragraph line - #8)
      if (pos + 1 < max && src.charCodeAt(pos + 1) === 0x24) {
        var endDouble = findUnescapedDelimiter(src, '$$', pos + 2);
        if (endDouble !== -1 && endDouble > pos + 2 && endDouble < max) {
          if (!silent) {
            var tokenDisp = stateInline.push('math_inline_display', 'math', 0);
            tokenDisp.content = src.slice(pos + 2, endDouble);
          }
          stateInline.pos = endDouble + 2;
          return true;
        }
        return false;
      }

      var start = pos + 1;
      if (start >= max) return false;

      var firstChar = src.charCodeAt(start);
      if (firstChar === 0x20 || firstChar === 0x09 || firstChar === 0x0A) {
        return false;
      }

      var match = findUnescapedDelimiter(src, '$', start);
      if (match === -1 || match === start || match >= max) {
        return false;
      }

      if (match - start > 1) {
        var prevChar = src.charCodeAt(match - 1);
        if (prevChar === 0x20 || prevChar === 0x09) {
          return false;
        }
      }

      if (match + 1 < max) {
        var nextChar = src.charCodeAt(match + 1);
        if (nextChar >= 0x30 && nextChar <= 0x39) {
          return false;
        }
      }

      if (!silent) {
        var token = stateInline.push('math_inline', 'math', 0);
        token.content = src.slice(start, match);
      }
      stateInline.pos = match + 1;
      return true;
    });

    // #8: Strict block math parser - never swallows trailing text ("$$x$$ です") or unclosed "$$"!
    md.block.ruler.after('blockquote', 'math_block', function (stateBlock, startLine, endLine, silent) {
      var pos = stateBlock.bMarks[startLine] + stateBlock.tShift[startLine];
      var max = stateBlock.eMarks[startLine];
      if (pos + 2 > max) return false;

      var lineText = stateBlock.src.slice(pos, max).trim();
      var closeDelim = null;

      if (lineText.slice(0, 2) === '$$') {
        closeDelim = '$$';
      } else if (lineText.slice(0, 2) === '\\[') {
        closeDelim = '\\]';
      } else {
        return false;
      }

      var firstLineRest = lineText.slice(2);
      var sameLineClose = findUnescapedDelimiter(firstLineRest, closeDelim, 0);

      // Case 1: Closing delimiter appears on the opening line
      if (sameLineClose !== -1) {
        var mathInner = firstLineRest.slice(0, sameLineClose);
        var trailingAfterClose = firstLineRest.slice(sameLineClose + 2).trim();
        // If there is ANY text after closing $$ (e.g. "$$x$$ です") or empty $$$$, let paragraph inline rule handle it!
        if (trailingAfterClose.length > 0 || mathInner.trim().length === 0) {
          return false;
        }
        if (silent) return true;
        stateBlock.line = startLine + 1;
        var singleToken = stateBlock.push('math_block', 'div', 0);
        singleToken.block = true;
        singleToken.content = mathInner;
        singleToken.map = [startLine, startLine + 1];
        return true;
      }

      // Case 2: Multi-line block math - MUST find a valid closing delimiter line, otherwise abort!
      var lines = [];
      if (firstLineRest.trim().length > 0) {
        lines.push(firstLineRest);
      }

      var nextLine;
      var foundClose = false;
      for (nextLine = startLine + 1; nextLine < endLine; nextLine++) {
        var lPos = stateBlock.bMarks[nextLine] + stateBlock.tShift[nextLine];
        var lMax = stateBlock.eMarks[nextLine];
        var rawLine = stateBlock.src.slice(lPos, lMax);
        var trimmedLine = rawLine.trim();

        if (trimmedLine === closeDelim) {
          foundClose = true;
          break;
        }
        var lineCloseIdx = findUnescapedDelimiter(trimmedLine, closeDelim, 0);
        if (lineCloseIdx !== -1 && trimmedLine.slice(lineCloseIdx + 2).trim().length === 0) {
          var rawCloseIdx = rawLine.lastIndexOf(closeDelim);
          lines.push(rawLine.slice(0, rawCloseIdx));
          foundClose = true;
          break;
        }
        lines.push(rawLine);
      }

      if (!foundClose) {
        return false;
      }
      if (silent) return true;

      stateBlock.line = nextLine + 1;
      var token = stateBlock.push('math_block', 'div', 0);
      token.block = true;
      token.content = lines.join('\n');
      token.map = [startLine, stateBlock.line];
      return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

    md.renderer.rules.math_inline = function (tokens, idx) {
      return renderMathSafe(tokens[idx].content, false);
    };
    md.renderer.rules.math_inline_display = function (tokens, idx) {
      return '<span class="math-inline-block">' + renderMathSafe(tokens[idx].content, true) + '</span>';
    };
    md.renderer.rules.math_block = function (tokens, idx) {
      var lineAttr = tokens[idx].map ? ' data-line="' + tokens[idx].map[0] + '"' : '';
      return '<div class="math-block"' + lineAttr + '>' + renderMathSafe(tokens[idx].content, true) + '</div>\n';
    };
  }

  // #13: Generate GitHub-compatible Unicode heading slugs (preserves Café -> café, Japanese, numbers, hyphens)
  function slugifyHeading(rawText, slugCounts) {
    var base = String(rawText || '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
      .replace(/[\s\u3000]+/g, '-')
      .replace(/^-+|-+$/g, '');

    if (!base) base = 'section';
    var count = slugCounts.get(base) || 0;
    slugCounts.set(base, count + 1);
    return count === 0 ? base : (base + '-' + count);
  }

  function extractInlinePlainText(inlineToken) {
    if (!inlineToken || !inlineToken.children) return inlineToken ? inlineToken.content : '';
    var out = '';
    for (var i = 0; i < inlineToken.children.length; i++) {
      var ch = inlineToken.children[i];
      if (ch.type === 'text' || ch.type === 'code_inline' || ch.type === 'math_inline') {
        out += ch.content;
      }
    }
    return out;
  }

  function registerTaskListAndLineMap(md) {
    md.core.ruler.push('source_line_and_heading_id', function (stateCore) {
      var tokens = stateCore.tokens;
      var slugCounts = new Map();
      var lineOffset = (stateCore.env && stateCore.env.lineOffset) || 0;

      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        if (token.map) {
          token.map = [token.map[0] + lineOffset, token.map[1] + lineOffset];
          if (token.level === 0 && (token.type.slice(-5) === '_open' || token.type === 'hr')) {
            token.attrSet('data-line', String(token.map[0]));
          }
        }

        // Heading IDs (#13)
        if (token.type === 'heading_open' && i + 1 < tokens.length && tokens[i + 1].type === 'inline') {
          var plain = extractInlinePlainText(tokens[i + 1]);
          var slug = slugifyHeading(plain, slugCounts);
          token.attrSet('id', slug);
        }

        // Task list item transformation
        if (token.type === 'inline' &&
            i >= 2 &&
            tokens[i - 1].type === 'paragraph_open' &&
            tokens[i - 2].type === 'list_item_open') {
          var match = token.content.match(/^\[([ xX])\]\s+([\s\S]*)$/);
          if (match) {
            var checked = match[1].toLowerCase() === 'x';
            tokens[i - 2].attrJoin('class', 'task-list-item');
            if (tokens[i - 2].map) {
              tokens[i - 2].attrSet('data-line', String(tokens[i - 2].map[0]));
            }
            token.content = match[2];
            if (token.children && token.children.length > 0) {
              token.children[0].content = token.children[0].content.replace(/^\[([ xX])\]\s+/, '');
              var checkboxToken = new stateCore.Token('html_inline', '', 0);
              checkboxToken.content = '<input type="checkbox" class="task-checkbox" disabled' + (checked ? ' checked' : '') + ' />';
              token.children.unshift(checkboxToken);
            }
          }
        }
      }
    });

    var defaultTableOpen = md.renderer.rules.table_open || function (tokens, idx, options, env, self) {
      return self.renderToken(tokens, idx, options);
    };
    md.renderer.rules.table_open = function (tokens, idx, options, env, self) {
      var line = tokens[idx].attrGet('data-line');
      var lineAttr = line !== null ? ' data-line="' + line + '"' : '';
      return '<div class="table-wrap"' + lineAttr + '>' + defaultTableOpen(tokens, idx, options, env, self);
    };
    var defaultTableClose = md.renderer.rules.table_close || function (tokens, idx, options, env, self) {
      return self.renderToken(tokens, idx, options);
    };
    md.renderer.rules.table_close = function (tokens, idx, options, env, self) {
      return defaultTableClose(tokens, idx, options, env, self) + '</div>';
    };

    md.renderer.rules.fence = function (tokens, idx) {
      var token = tokens[idx];
      var info = token.info ? token.info.trim() : '';
      var langName = info.split(/\s+/g)[0].toLowerCase();
      var lineAttr = token.map ? ' data-line="' + token.map[0] + '"' : '';

      if (langName === 'math' || langName === 'latex' || langName === 'katex') {
        return '<div class="math-block"' + lineAttr + '>' + renderMathSafe(token.content, true) + '</div>\n';
      }

      var highlighted = '';
      var displayLang = langName || 'text';
      if (window.hljs && langName && window.hljs.getLanguage(langName)) {
        try {
          highlighted = window.hljs.highlight(token.content, { language: langName, ignoreIllegals: true }).value;
        } catch (_) {
          highlighted = escapeHtml(token.content);
        }
      } else {
        highlighted = escapeHtml(token.content);
      }

      return (
        '<div class="code-block-wrapper"' + lineAttr + '>' +
          '<div class="code-block-header no-print">' +
            '<span>' + escapeHtml(displayLang) + '</span>' +
            '<button type="button" class="code-copy-btn">コピー</button>' +
          '</div>' +
          '<pre><code class="hljs language-' + escapeHtml(displayLang) + '">' + highlighted + '</code></pre>' +
        '</div>\n'
      );
    };

    // P1 & P2: Decode markdown-it's percent-encoded path once so Japanese/spaces/'#' never double-encode,
    // AND strictly reject '//server/share' / '\\server\share' UNC paths so no NTLM/SMB or external leak occurs!
    function safeDecodeAssetPath(raw) {
      try {
        return decodeURIComponent(raw);
      } catch (_) {
        return raw.replace(/(?:%[0-9A-Fa-f]{2})+/g, function (seq) {
          try { return decodeURIComponent(seq); } catch (__) { return seq; }
        });
      }
    }

    function isUnsafeUncOrRemoteFileUrl(src) {
      if (!src) return false;
      var s = src.trim();
      // Block //, \\, \/, /\ and \??\ network/device prefixes
      if (/^[\/\\]{2}/.test(s) || /^\\\?\?\\/.test(s)) return true;
      if (/^file:/i.test(s)) {
        var rest = s.slice(5).replace(/\//g, '\\');
        // Allow only local drive file:///C:\... (3 slashes + drive letter + colon) or file://localhost is NOT allowed if UNC
        if (/^\\\\/.test(rest) && !/^\\\\\\[a-zA-Z]:/.test(rest)) return true;
      }
      return false;
    }

    var defaultImage = md.renderer.rules.image || function (tokens, idx, options, env, self) {
      return self.renderToken(tokens, idx, options);
    };
    md.renderer.rules.image = function (tokens, idx, options, env, self) {
      var token = tokens[idx];
      var srcIndex = token.attrIndex('src');
      if (srcIndex >= 0) {
        var rawSrc = (token.attrs[srcIndex][1] || '').trim();
        if (rawSrc) {
          var decodedSrc = safeDecodeAssetPath(rawSrc).trim();
          // P2 & Q2: Block //, \\, \/, /\, and non-local file://host/share before issuing any request
          if (isUnsafeUncOrRemoteFileUrl(rawSrc) || isUnsafeUncOrRemoteFileUrl(decodedSrc)) {
            token.attrs[srcIndex][1] = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
            token.attrSet('data-blocked-unc', 'true');
          } else if (!/^(https?:|data:|blob:)/i.test(rawSrc)) {
            var tabKey = encodeURIComponent(currentRenderTabId || activeTabId || 'active');
            token.attrs[srcIndex][1] = 'https://doc.mdev.local/__asset__?tab=' + tabKey + '&path=' + encodeURIComponent(decodedSrc);
          }
        }
      }
      return defaultImage(tokens, idx, options, env, self);
    };
  }

  var mdParser = window.markdownit({
    html: false,
    xhtmlOut: false,
    breaks: true,
    linkify: true,
    typographer: false
  });
  // Disable bare fuzzy domains (so "foo.md" isn't linked to Moldova TLD), while keeping email & explicit "www." links!
  if (mdParser.linkify) {
    if (mdParser.linkify.set) {
      mdParser.linkify.set({ fuzzyLink: false, fuzzyEmail: true, fuzzyIP: false });
    }
    if (mdParser.linkify.add) {
      mdParser.linkify.add('www.', {
        validate: function (text, pos, self) {
          var tail = text.slice(pos);
          if (!self.re.www) {
            self.re.www = new RegExp('^([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}(?:/[^\\s<>]*)?');
          }
          if (self.re.www.test(tail)) {
            return tail.match(self.re.www)[0].replace(/[.,;:!?)]+$/, '').length;
          }
          return 0;
        },
        normalize: function (match) {
          match.schema = 'http:';
          match.url = 'http://' + match.url;
        }
      });
    }
  }
  registerMathPlugin(mdParser);
  registerTaskListAndLineMap(mdParser);

  // --- Adaptive Preview Rendering & Fast Metrics (#12, #14) ---
  function scheduleMetricsUpdate() {
    if (metricsRafId) return;
    metricsRafId = requestAnimationFrame(function () {
      metricsRafId = null;
      updateLineNumbersAndMetrics();
    });
  }

  function scheduleRender() {
    var editor = getActiveEditor();
    if (!editor) return;

    var len = editor.value.length;
    if (len < MEDIUM_DOC_CHARS) {
      updateLineNumbersAndMetrics();
    } else {
      // Coalesce DOM layout reads with animation frame on large documents to avoid forced synchronous reflow
      scheduleMetricsUpdate();
    }

    if (uiPrefs.viewMode === 'editor') {
      return;
    }

    if (renderRafId) {
      cancelAnimationFrame(renderRafId);
      renderRafId = null;
    }
    if (renderDebounceTimer) {
      clearTimeout(renderDebounceTimer);
      renderDebounceTimer = null;
    }

    if (len < MEDIUM_DOC_CHARS) {
      renderRafId = requestAnimationFrame(function () {
        renderRafId = null;
        renderNow(false);
      });
    } else {
      var delay = len > LARGE_DOC_CHARS ? 220 : 120;
      renderDebounceTimer = setTimeout(function () {
        renderDebounceTimer = null;
        renderNow(false);
      }, delay);
    }
  }

  function extractLineSlice(text, startZeroLine, endZeroLine, tab) {
    if (tab && tab._gutterTextRef === text && tab._lineCharOffsets) {
      var co = tab._lineCharOffsets;
      var maxLine = co.length - 1;
      var sLine = Math.max(0, Math.min(maxLine, startZeroLine));
      var eLine = Math.max(sLine, Math.min(maxLine, endZeroLine));
      var sChar = co[sLine];
      var eChar = Math.max(sChar, co[eLine] - 1);
      return text.slice(sChar, eChar);
    }

    var startChar = 0;
    var curLine = 0;
    var len = text.length;

    if (startZeroLine > 0) {
      for (var i = 0; i < len; i++) {
        if (text.charCodeAt(i) === 10) {
          curLine++;
          if (curLine === startZeroLine) {
            startChar = i + 1;
            break;
          }
        }
      }
    }

    var endChar = len;
    for (var j = startChar; j < len; j++) {
      if (text.charCodeAt(j) === 10) {
        curLine++;
        if (curLine >= endZeroLine) {
          endChar = j;
          break;
        }
      }
    }
    return text.slice(startChar, endChar);
  }

  // P3 & R3: Exact calibrated line height & script-specific glyph widths (Greek, Cyrillic, Symbols, Emoji, CJK)
  var cachedLineHeight = 24;
  var cachedLineHeightDpr = 0;
  var cachedAsciiWidth = 8.4;
  var cachedGreekWidth = 8.4;
  var cachedCyrillicWidth = 8.4;
  var cachedPunctSymWidth = 10.5;
  var cachedCjkWidth = 14.0;
  var cachedEmojiWidth = 18.0;
  var cachedMaxGlyphWidth = 18.0;
  var batchMeasureEl = null;

  function ensureMeasureElement() {
    if (wrapMeasureEl) return wrapMeasureEl;
    wrapMeasureEl = document.createElement('div');
    wrapMeasureEl.style.position = 'absolute';
    wrapMeasureEl.style.visibility = 'hidden';
    wrapMeasureEl.style.pointerEvents = 'none';
    wrapMeasureEl.style.top = '-99999px';
    wrapMeasureEl.style.left = '-99999px';
    wrapMeasureEl.style.whiteSpace = 'pre-wrap';
    wrapMeasureEl.style.wordBreak = 'break-word';
    wrapMeasureEl.style.fontFamily = '"Cascadia Mono", "Consolas", "BIZ UDGothic", "Yu Gothic UI", monospace';
    wrapMeasureEl.style.fontSize = '14px';
    wrapMeasureEl.style.lineHeight = '24px';
    wrapMeasureEl.style.tabSize = '4';
    wrapMeasureEl.style.padding = '0';
    document.body.appendChild(wrapMeasureEl);
    return wrapMeasureEl;
  }

  function ensureBatchMeasureElement() {
    if (batchMeasureEl) return batchMeasureEl;
    batchMeasureEl = document.createElement('div');
    batchMeasureEl.style.position = 'absolute';
    batchMeasureEl.style.visibility = 'hidden';
    batchMeasureEl.style.pointerEvents = 'none';
    batchMeasureEl.style.top = '-99999px';
    batchMeasureEl.style.left = '-99999px';
    batchMeasureEl.style.whiteSpace = 'pre-wrap';
    batchMeasureEl.style.wordBreak = 'break-word';
    batchMeasureEl.style.fontFamily = '"Cascadia Mono", "Consolas", "BIZ UDGothic", "Yu Gothic UI", monospace';
    batchMeasureEl.style.fontSize = '14px';
    batchMeasureEl.style.lineHeight = '24px';
    batchMeasureEl.style.tabSize = '4';
    batchMeasureEl.style.padding = '0';
    batchMeasureEl.style.margin = '0';
    document.body.appendChild(batchMeasureEl);
    return batchMeasureEl;
  }

  function getExactLineHeight(editor) {
    var dpr = window.devicePixelRatio || 1;
    if (Math.abs(dpr - cachedLineHeightDpr) > 0.001) {
      var el = ensureMeasureElement();
      el.style.width = '2000px';
      el.style.whiteSpace = 'pre';
      el.textContent = 'M\n'.repeat(199) + 'M';
      var h = el.offsetHeight;
      if (h > 100) {
        cachedLineHeight = h / 200;
      } else if (editor) {
        cachedLineHeight = parseFloat(window.getComputedStyle(editor).lineHeight) || 24;
      }

      // Measure exact glyph widths across scripts for >6,000-unique-line fallback estimation (P5 & R3)
      var span = document.createElement('span');
      span.style.fontFamily = '"Cascadia Mono", "Consolas", "BIZ UDGothic", "Yu Gothic UI", monospace';
      span.style.fontSize = '14px';
      span.style.whiteSpace = 'pre';
      el.innerHTML = '';
      el.appendChild(span);

      span.textContent = 'M'.repeat(200);
      var wAscii = span.getBoundingClientRect().width;
      if (wAscii > 10) cachedAsciiWidth = wAscii / 200;

      span.textContent = 'α'.repeat(100);
      var wGreek = span.getBoundingClientRect().width;
      if (wGreek > 5) cachedGreekWidth = wGreek / 100;

      span.textContent = 'Б'.repeat(100);
      var wCyr = span.getBoundingClientRect().width;
      if (wCyr > 5) cachedCyrillicWidth = wCyr / 100;

      span.textContent = '—…€'.repeat(60);
      var wSym = span.getBoundingClientRect().width;
      if (wSym > 5) cachedPunctSymWidth = wSym / 180;

      span.textContent = 'あ'.repeat(200);
      var wCjk = span.getBoundingClientRect().width;
      if (wCjk > 10) cachedCjkWidth = wCjk / 200;

      span.textContent = '\uD83D\uDE00'.repeat(100);
      var wEmoji = span.getBoundingClientRect().width;
      if (wEmoji > 10) cachedEmojiWidth = wEmoji / 100;

      cachedMaxGlyphWidth = Math.max(cachedAsciiWidth, cachedGreekWidth, cachedCyrillicWidth, cachedPunctSymWidth, cachedCjkWidth, cachedEmojiWidth);

      el.innerHTML = '';
      el.style.whiteSpace = 'pre-wrap';
      cachedLineHeightDpr = dpr;
    }
    return cachedLineHeight;
  }

  // P4 & Bug C: Large document windowed preview following editor or preview-only viewport seamlessly!
  var LARGE_WINDOW_HALF_LINES = 400;
  var LARGE_WINDOW_SPAN_LINES = 800;
  var largeWindowFollowTimer = null;
  var previewOnlyFollowTimer = null;

  function getEditorTopLogicalLine(editor) {
    var lh = getExactLineHeight(editor);
    var topVisRow = Math.max(0, (editor.scrollTop - 14) / lh);
    return visualRowToLogicalLine(topVisRow);
  }

  function computeViewportCenterLine(editor) {
    var tab = getActiveTab();
    if (uiPrefs.viewMode === 'preview' || !editor || editor.clientHeight <= 0) {
      var baseLine = (tab && typeof tab._savedLogicalLine === 'number') ? tab._savedLogicalLine : 0;
      return Math.floor(baseLine + 12);
    }
    var lh = getExactLineHeight(editor);
    var topVisRow = Math.max(0, (editor.scrollTop - 14) / lh);
    var visRows = Math.max(1, editor.clientHeight / lh);
    return Math.floor(visualRowToLogicalLine(topVisRow + visRows * 0.35));
  }

  function renderLargeWindowWithStart(tab, editor, stats, winStart) {
    var clampedStart = Math.max(0, Math.min(Math.max(0, stats.lineCount - LARGE_WINDOW_SPAN_LINES), winStart));
    var winEnd = Math.min(stats.lineCount, clampedStart + LARGE_WINDOW_SPAN_LINES);

    tab._isWindowed = true;
    tab._winStart = clampedStart;
    tab._winEnd = winEnd;

    var slice = extractLineSlice(editor.value, clampedStart, winEnd, tab);
    var renderedSliceHtml = mdParser.render(slice, { lineOffset: clampedStart });

    // In preview-only ('表示') mode, add proportional virtual top/bottom spacers so dragging the scrollbar reaches lines 1..N!
    if (uiPrefs.viewMode === 'preview') {
      var unitPx = Math.min(24, 6000000 / Math.max(1, stats.lineCount));
      var topSpacerPx = Math.round(clampedStart * unitPx);
      var botSpacerPx = Math.round(Math.max(0, stats.lineCount - winEnd) * unitPx);
      previewContent.innerHTML =
        (topSpacerPx > 0 ? '<div id="pv-win-top" style="height:' + topSpacerPx + 'px"></div>' : '') +
        renderedSliceHtml +
        (botSpacerPx > 0 ? '<div id="pv-win-bot" style="height:' + botSpacerPx + 'px"></div>' : '');
    } else {
      previewContent.innerHTML = renderedSliceHtml;
    }

    largeDocLabel.textContent =
      '大容量高速表示モード（全 ' + stats.lineCount.toLocaleString() +
      ' 行中 ' + (clampedStart + 1).toLocaleString() + '〜' + winEnd.toLocaleString() + ' 行を表示）';
    btnRenderFull.textContent = '全文を描画';
    largeDocBanner.classList.remove('hidden');

    if (uiPrefs.syncScroll && uiPrefs.viewMode === 'split') {
      syncPreviewToTargetLine(getEditorTopLogicalLine(editor));
    } else if (uiPrefs.viewMode === 'preview' && typeof tab._savedLogicalLine === 'number') {
      syncPreviewToTargetLine(tab._savedLogicalLine);
    }
  }

  function maybeFollowLargeDocWindow() {
    var tab = getActiveTab();
    var editor = getActiveEditor();
    if (!tab || !editor || tab.forceFullPreview || uiPrefs.viewMode === 'editor') return;
    if (editor.value.length <= LARGE_DOC_CHARS || !tab._isWindowed) return;

    var stats = getFastDocStats(tab);
    var targetLine = computeViewportCenterLine(editor);
    var margin = 120;
    var atStart = tab._winStart === 0 && targetLine < tab._winEnd - margin;
    var atEnd = tab._winEnd >= stats.lineCount && targetLine >= tab._winStart + margin;
    var safelyInside = (targetLine >= tab._winStart + margin && targetLine <= tab._winEnd - margin) || atStart || atEnd;

    if (safelyInside) return;

    if (largeWindowFollowTimer) clearTimeout(largeWindowFollowTimer);
    largeWindowFollowTimer = setTimeout(function () {
      largeWindowFollowTimer = null;
      var curTab = getActiveTab();
      var curEd = getActiveEditor();
      if (!curTab || !curEd || curTab.forceFullPreview) return;
      var curStats = getFastDocStats(curTab);
      var newCenter = computeViewportCenterLine(curEd);
      currentRenderTabId = curTab.id;
      renderLargeWindowWithStart(curTab, curEd, curStats, newCenter - LARGE_WINDOW_HALF_LINES);
      if (findState.isOpen && findInput.value) {
        highlightPreviewSearchMatches();
      }
    }, 50);
  }

  function renderNow(forceFull) {
    var tab = getActiveTab();
    var editor = getActiveEditor();
    if (!tab || !editor) return;

    // Ensure line map is updated BEFORE computing viewport target lines!
    updateLineNumbersAndMetrics();

    currentRenderTabId = tab.id;
    var text = editor.value;
    var stats = getFastDocStats(tab);

    if (!forceFull && !tab.forceFullPreview && text.length > LARGE_DOC_CHARS) {
      var centerLine = computeViewportCenterLine(editor);
      // P4-3: Keep existing winStart stable while typing if viewport is already comfortably inside [winStart..winEnd]!
      var desiredStart = centerLine - LARGE_WINDOW_HALF_LINES;
      if (tab._isWindowed && typeof tab._winStart === 'number') {
        var margin = 110;
        var atStart = tab._winStart === 0 && centerLine < tab._winEnd - margin;
        var atEnd = tab._winEnd >= stats.lineCount && centerLine >= tab._winStart + margin;
        if ((centerLine >= tab._winStart + margin && centerLine <= tab._winEnd - margin) || atStart || atEnd) {
          desiredStart = tab._winStart;
        }
      }
      renderLargeWindowWithStart(tab, editor, stats, desiredStart);
    } else {
      tab._isWindowed = false;
      tab._winStart = 0;
      tab._winEnd = stats.lineCount;
      previewContent.innerHTML = mdParser.render(text, { lineOffset: 0 });

      if (text.length > LARGE_DOC_CHARS && tab.forceFullPreview && !forceFull) {
        largeDocLabel.textContent =
          '全文表示モード（全 ' + stats.lineCount.toLocaleString() + ' 行 — 入力が重い場合は高速モードへ戻せます）';
        btnRenderFull.textContent = '高速モードに戻す';
        largeDocBanner.classList.remove('hidden');
      } else {
        largeDocBanner.classList.add('hidden');
      }
    }

    if (findState.isOpen && findInput.value) {
      highlightPreviewSearchMatches();
    }
  }

  btnRenderFull.addEventListener('click', function () {
    var tab = getActiveTab();
    if (!tab) return;
    if (uiPrefs.viewMode === 'preview') {
      tab._savedLogicalLine = getPreviewTopLogicalLine();
    }
    tab.forceFullPreview = !tab.forceFullPreview;
    renderNow(false);
    if (uiPrefs.viewMode === 'preview' && typeof tab._savedLogicalLine === 'number') {
      syncPreviewToTargetLine(tab._savedLogicalLine);
    }
  });

  // Bug F + #14: Exact UAX #29 grapheme counting + incremental O(edit_size) delta updates on huge documents!
  var graphemeSegmenter = (typeof Intl !== 'undefined' && Intl.Segmenter)
    ? new Intl.Segmenter('ja', { granularity: 'grapheme' })
    : null;
  var COMPLEX_GRAPHEME_RX = /[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u200D\u20D0-\u20FF\u3099\u309A\uFE00-\uFE0F\uFE20-\uFE2F\uD800-\uDFFF]/;

  function computeStringCountsFast(str) {
    var len = str.length;
    if (len === 0) {
      return { lineCount: 1, totalChars: 0, nonSpaceChars: 0 };
    }

    if (graphemeSegmenter && COMPLEX_GRAPHEME_RX.test(str) && len <= 200000) {
      var gNewlines = 0;
      var gSpaces = 0;
      var gNonSpaces = 0;
      var iter = graphemeSegmenter.segment(str)[Symbol.iterator]();
      var step;
      while (!(step = iter.next()).done) {
        var seg = step.value.segment;
        if (seg === '\n' || seg === '\r\n' || seg === '\r') {
          gNewlines++;
        } else if (seg.length === 1 && (seg === ' ' || seg === '\t' || seg === '\u3000' || seg === '\u00A0')) {
          gSpaces++;
        } else if (/^[\s\u3000\u00A0]+$/.test(seg)) {
          gSpaces++;
        } else {
          gNonSpaces++;
        }
      }
      return {
        lineCount: gNewlines + 1,
        totalChars: gSpaces + gNonSpaces,
        nonSpaceChars: gNonSpaces
      };
    }

    var newlines = 0;
    var spaces = 0;
    var surrogatePairs = 0;

    for (var i = 0; i < len; i++) {
      var c = str.charCodeAt(i);
      if (c === 10) {
        newlines++;
      } else if (c === 32 || c === 9 || c === 13 || c === 0x3000 || c === 0x00A0) {
        spaces++;
      } else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < len) {
        var next = str.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          surrogatePairs++;
          i++;
        }
      }
    }

    var totalChars = len - newlines - surrogatePairs;
    var nonSpaceChars = totalChars - spaces;
    return {
      lineCount: newlines + 1,
      totalChars: totalChars,
      nonSpaceChars: nonSpaceChars
    };
  }

  function findCommonDiffBounds(oldStr, newStr) {
    var oldLen = oldStr.length;
    var newLen = newStr.length;
    var minLen = Math.min(oldLen, newLen);
    var p = 0;
    while (p < minLen && oldStr.charCodeAt(p) === newStr.charCodeAt(p)) {
      p++;
    }
    var oldEnd = oldLen;
    var newEnd = newLen;
    while (oldEnd > p && newEnd > p && oldStr.charCodeAt(oldEnd - 1) === newStr.charCodeAt(newEnd - 1)) {
      oldEnd--;
      newEnd--;
    }
    return { start: p, oldEnd: oldEnd, newEnd: newEnd };
  }

  function getFastDocStats(tab) {
    var text = tab.textarea.value;
    var prev = tab._statsCache;
    if (prev && prev.textRef === text) {
      return prev;
    }

    // Incremental O(edit_size) stats update for large files (#14: < 0.1ms on 80k-150k lines!)
    if (prev && prev.textRef && text.length > MEDIUM_DOC_CHARS && Math.abs(text.length - prev.textRef.length) <= 8192) {
      var diff = findCommonDiffBounds(prev.textRef, text);
      var padStart = Math.max(0, diff.start - 2);
      var oldSlice = prev.textRef.slice(padStart, Math.min(prev.textRef.length, diff.oldEnd + 2));
      var newSlice = text.slice(padStart, Math.min(text.length, diff.newEnd + 2));
      if (!COMPLEX_GRAPHEME_RX.test(oldSlice) && !COMPLEX_GRAPHEME_RX.test(newSlice)) {
        var sOld = computeStringCountsFast(oldSlice);
        var sNew = computeStringCountsFast(newSlice);
        tab._statsCache = {
          textRef: text,
          lineCount: prev.lineCount + (sNew.lineCount - sOld.lineCount),
          totalChars: prev.totalChars + (sNew.totalChars - sOld.totalChars),
          nonSpaceChars: prev.nonSpaceChars + (sNew.nonSpaceChars - sOld.nonSpaceChars)
        };
        return tab._statsCache;
      }
    }

    var computed = computeStringCountsFast(text);
    tab._statsCache = {
      textRef: text,
      lineCount: computed.lineCount,
      totalChars: computed.totalChars,
      nonSpaceChars: computed.nonSpaceChars
    };
    return tab._statsCache;
  }

  function findLineStartIndex(str, pos) {
    return pos > 0 ? (str.lastIndexOf('\n', pos - 1) + 1) : 0;
  }

  function isCombiningZeroWidth(code) {
    return (code >= 0x0300 && code <= 0x036F) ||
           (code >= 0x1AB0 && code <= 0x1AFF) ||
           (code >= 0x1DC0 && code <= 0x1DFF) ||
           (code >= 0x20D0 && code <= 0x20FF) ||
           code === 0x200B || code === 0x200C || code === 0x200D ||
           code === 0x3099 || code === 0x309A ||
           (code >= 0xFE00 && code <= 0xFE0F) ||
           (code >= 0xFE20 && code <= 0xFE2F);
  }

  function isCjkClosingPunctuation(code) {
    return code === 0x3001 || code === 0x3002 || code === 0xFF0C || code === 0xFF0E ||
           code === 0x30FB || code === 0xFF1A || code === 0xFF1B || code === 0xFF1F ||
           code === 0xFF01 || code === 0x3009 || code === 0x300B || code === 0x300D ||
           code === 0x300F || code === 0x3011 || code === 0x3015 || code === 0xFF09 ||
           code === 0xFF3D || code === 0xFF5D || code === 0x30FC;
  }

  var WRAP_CACHE_LIMIT = 20000;
  var BATCH_DOM_MAX_UNIQUE_LINES = 12000;
  var PROGRESSIVE_EXACT_MAX_LINES = 75000;
  var progressiveWrapTimer = null;
  var progressiveWrapTabId = null;

  function measureSingleLineWrappedRows(lineStr, measureEl, lineHeight) {
    if (!lineStr || lineStr.length === 0) return 1;
    var cached = wrapRowCache.get(lineStr);
    if (cached !== undefined) return cached;
    measureEl.textContent = lineStr;
    var rows = Math.max(1, Math.round(measureEl.offsetHeight / lineHeight));
    // P5 fix: Bounded cache (never triggers infinite background re-measurement!)
    if (wrapRowCache.size >= WRAP_CACHE_LIMIT) {
      wrapRowCache.clear();
    }
    wrapRowCache.set(lineStr, rows);
    return rows;
  }

  // R3 & S3 fix: Measure unique wrapped lines in chunks of 3,000 (1 reflow per chunk, exact for Code/URLs/Emoji/Cyrillic/Greek!)
  function measureUniqueLinesBatch(uniqueLines, innerWidth, lineHeight) {
    if (!uniqueLines || uniqueLines.length === 0) return;
    var container = ensureBatchMeasureElement();
    container.style.width = innerWidth + 'px';
    var total = uniqueLines.length;

    if (wrapRowCache.size + total > WRAP_CACHE_LIMIT) {
      wrapRowCache.clear();
    }

    var CHUNK = 3000;
    for (var start = 0; start < total; start += CHUNK) {
      var end = Math.min(total, start + CHUNK);
      var len = end - start;
      var frag = document.createDocumentFragment();
      var nodes = new Array(len);
      for (var i = 0; i < len; i++) {
        var d = document.createElement('div');
        d.textContent = uniqueLines[start + i];
        nodes[i] = d;
        frag.appendChild(d);
      }
      container.textContent = '';
      container.appendChild(frag);

      for (var j = 0; j < len; j++) {
        var r = Math.max(1, Math.round(nodes[j].offsetHeight / lineHeight));
        wrapRowCache.set(uniqueLines[start + j], r);
      }
    }
    container.textContent = '';
  }

  // S3: Measure a contiguous line index slice [fromLine..toLine) directly into tab._gutterRowCounts (zero Map growth!)
  function measureTabLineRangeExact(tab, text, fromLine, toLine, innerWidth, lineHeight) {
    var co = tab._lineCharOffsets;
    var rc = tab._gutterRowCounts;
    if (!co || !rc) return;
    var endL = Math.min(rc.length, toLine);
    var startL = Math.max(0, fromLine);
    if (endL <= startL) return;

    var container = ensureBatchMeasureElement();
    container.style.width = innerWidth + 'px';
    var indices = [];
    var nodes = [];
    var frag = document.createDocumentFragment();

    for (var i = startL; i < endL; i++) {
      var cs = co[i];
      var ce = co[i + 1] - 1;
      if ((ce - cs) * cachedMaxGlyphWidth > innerWidth - 1) {
        var d = document.createElement('div');
        d.textContent = text.slice(cs, ce);
        indices.push(i);
        nodes.push(d);
        frag.appendChild(d);
      } else {
        rc[i] = 1;
      }
    }

    if (nodes.length > 0) {
      container.textContent = '';
      container.appendChild(frag);
      for (var k = 0; k < nodes.length; k++) {
        rc[indices[k]] = Math.max(1, Math.round(nodes[k].offsetHeight / lineHeight));
      }
      container.textContent = '';
    }
  }

  function recomputeOffsetsFromRowCounts(tab) {
    var rc = tab._gutterRowCounts;
    var off = tab._gutterOffsets;
    if (!rc || !off || rc.length !== off.length) return;
    var cum = 0;
    for (var i = 0; i < rc.length; i++) {
      off[i] = cum;
      cum += rc[i];
    }
    tab._gutterTotalRows = Math.max(1, cum);
  }

  function recomputeTailWrapScale(tab, editor, lineHeight) {
    if (!tab || !tab._gutterOffsets) return;
    var lineCount = tab._gutterOffsets.length;
    if (uiPrefs.wordWrap && tab._usedHeuristicWrap && editor && editor.scrollHeight > 100 && lineCount > 0) {
      var p = Math.min(lineCount, Math.max(0, tab._progCursor || 0));
      if (p >= lineCount) {
        tab._usedHeuristicWrap = false;
        tab._tailWrapScale = 1.0;
        totalVisualRows = tab._gutterTotalRows;
        return;
      }
      var exactPrefixRows = p === 0 ? 0 : tab._gutterOffsets[p];
      var remLines = lineCount - p;
      var estTailRows = Math.max(remLines, tab._gutterTotalRows - exactPrefixRows);
      var estTailExtra = Math.max(0, estTailRows - remLines);
      var actualTotalRows = Math.max(lineCount, Math.round((editor.scrollHeight - 62) / lineHeight));
      var actualTailRows = Math.max(remLines, actualTotalRows - exactPrefixRows);
      var actualTailExtra = Math.max(0, actualTailRows - remLines);
      tab._tailWrapScale = estTailExtra > 0 ? (actualTailExtra / estTailExtra) : 1.0;
      totalVisualRows = exactPrefixRows + remLines + Math.round(estTailExtra * tab._tailWrapScale);
    } else {
      tab._tailWrapScale = 1.0;
      totalVisualRows = tab._gutterTotalRows;
    }
  }

  // S3 & T2: Strictly finite one-pass progressive measurer that resumes cleanly after tab switches, edits, or view switches!
  function scheduleProgressiveExactWrap(tab, innerWidth, lineHeight) {
    if (!tab || !tab._usedHeuristicWrap || !tab._gutterRowCounts) return;
    var candLimitCount = tab._candidateWrapLines !== undefined ? tab._candidateWrapLines : tab._gutterRowCounts.length;
    if (candLimitCount > PROGRESSIVE_EXACT_MAX_LINES) return;

    // Keep an already-pending timer for this exact active tab alive so rapid events don't starve measurement
    if (progressiveWrapTimer && progressiveWrapTabId === tab.id) {
      return;
    }
    if (progressiveWrapTimer) {
      clearTimeout(progressiveWrapTimer);
      progressiveWrapTimer = null;
      progressiveWrapTabId = null;
    }

    progressiveWrapTabId = tab.id;
    progressiveWrapTimer = setTimeout(function step() {
      progressiveWrapTimer = null;
      progressiveWrapTabId = null;
      var active = getActiveTab();
      var editor = getActiveEditor();
      if (!active || active !== tab || !editor || !tab._usedHeuristicWrap || !uiPrefs.wordWrap || uiPrefs.viewMode === 'preview') {
        return;
      }

      // T2 fix: If an edit occurred before rAF updated _gutterTextRef, sync metrics first and continue measuring!
      if (tab._gutterTextRef !== editor.value) {
        updateLineNumbersAndMetrics();
        return;
      }

      var styleNow = window.getComputedStyle(editor);
      var widthNow = editor.clientWidth - parseFloat(styleNow.paddingLeft) - parseFloat(styleNow.paddingRight);
      if (widthNow <= 40) return;
      var lhNow = getExactLineHeight(editor);

      var totalLines = tab._gutterRowCounts.length;
      var cur = tab._progCursor || 0;
      if (cur >= totalLines) {
        tab._usedHeuristicWrap = false;
        recomputeTailWrapScale(tab, editor, lhNow);
        renderVirtualizedGutterFromOffsets(tab, editor, lhNow);
        return;
      }

      // Advance up to 3,500 candidate wrapped lines (or up to 20,000 short lines) per tick!
      var co = tab._lineCharOffsets;
      var nextCur = cur;
      var candSeen = 0;
      var maxEnd = Math.min(totalLines, cur + 20000);
      while (nextCur < maxEnd && candSeen < 3500) {
        if (co && (co[nextCur + 1] - 1 - co[nextCur]) * cachedMaxGlyphWidth > widthNow - 1) {
          candSeen++;
        }
        nextCur++;
      }
      measureTabLineRangeExact(tab, editor.value, cur, nextCur, widthNow, lhNow);
      tab._progCursor = nextCur;
      recomputeOffsetsFromRowCounts(tab);

      if (nextCur >= totalLines) {
        tab._usedHeuristicWrap = false;
        recomputeTailWrapScale(tab, editor, lhNow);
        renderVirtualizedGutterFromOffsets(tab, editor, lhNow);
      } else {
        recomputeTailWrapScale(tab, editor, lhNow);
        renderVirtualizedGutterFromOffsets(tab, editor, lhNow);
        progressiveWrapTabId = tab.id;
        progressiveWrapTimer = setTimeout(step, 12);
      }
    }, 12);
  }

  function estimateGlyphAdvance(code, isSurrogatePair) {
    if (isSurrogatePair) return cachedEmojiWidth;
    if (code < 0x0370) return cachedAsciiWidth;
    if (code <= 0x03FF) return cachedGreekWidth;
    if (code <= 0x052F) return cachedCyrillicWidth;
    if (code < 0x1100) return cachedAsciiWidth;
    if (code >= 0x2000 && code <= 0x2BFF) return cachedPunctSymWidth;
    return cachedCjkWidth;
  }

  function isSoftBreakAfterAsciiPunct(c, nextC) {
    // Match Blink UAX #14: break after '-' (non-negative-number) and single '/' (NOT ',', ';', ')', ']', '}'!)
    if (c === 45) return !(nextC >= 48 && nextC <= 57);
    if (c === 47) return nextC !== 47;
    return false;
  }

  // Q1 & R3 fallback: Script-calibrated word-wrap calculation for >6,000-unique-wrapped-line massive files
  function computeWordWrappedRowsForRange(str, startIdx, endIdx, innerWidth) {
    if (endIdx <= startIdx || innerWidth <= 40) return 1;
    if ((endIdx - startIdx) * cachedMaxGlyphWidth <= innerWidth - 1) return 1;

    var rows = 1;
    var linePx = 0;
    var tabStop = cachedAsciiWidth * 4;
    var limitPx = innerWidth + 0.35;
    var i = startIdx;

    while (i < endIdx) {
      var code = str.charCodeAt(i);

      // 1. Space
      if (code === 32) {
        if (i + 1 < endIdx && str.charCodeAt(i + 1) === 32) {
          if (linePx + cachedAsciiWidth > limitPx && linePx > 0) {
            rows++;
            linePx = cachedAsciiWidth;
          } else {
            linePx += cachedAsciiWidth;
          }
        } else {
          linePx += cachedAsciiWidth;
        }
        i++;
        continue;
      }

      // 2. Tab
      if (code === 9) {
        var rem = linePx % tabStop;
        var adv = rem < 0.01 ? tabStop : (tabStop - rem);
        if (i + 1 < endIdx && str.charCodeAt(i + 1) === 9 && linePx + adv > limitPx && linePx > 0) {
          rows++;
          linePx = tabStop;
        } else {
          linePx += adv;
        }
        i++;
        continue;
      }

      // 3. CJK / Fullwidth / General Punctuation (— … €) / Emoji (code >= 0x1100)
      if (code >= 0x1100) {
        var isPair = (code >= 0xD800 && code <= 0xDBFF && i + 1 < endIdx);
        var chunkPx = estimateGlyphAdvance(code, isPair);
        i += isPair ? 2 : 1;

        while (i < endIdx && isCombiningZeroWidth(str.charCodeAt(i))) {
          if (str.charCodeAt(i) === 0x200D && i + 1 < endIdx) {
            i++;
            var zwjNext = str.charCodeAt(i);
            if (zwjNext >= 0xD800 && zwjNext <= 0xDBFF && i + 1 < endIdx) i += 2;
            else i++;
          } else {
            i++;
          }
        }
        while (i < endIdx && isCjkClosingPunctuation(str.charCodeAt(i))) {
          chunkPx += cachedCjkWidth;
          i++;
        }
        if (linePx > 0 && linePx + chunkPx > limitPx) {
          rows++;
          linePx = chunkPx;
        } else {
          linePx += chunkPx;
        }
        continue;
      }

      // 4. Word token (ASCII / Accented Latin / Greek / Cyrillic / Code & URL tokens < 0x1100)
      var wordPx = 0;
      var wordGlyphs = 0;
      while (i < endIdx) {
        var c = str.charCodeAt(i);
        if (c === 32 || c === 9 || c >= 0x1100) break;
        if (!isCombiningZeroWidth(c)) {
          wordPx += estimateGlyphAdvance(c, false);
          wordGlyphs++;
        }
        i++;
        if (i < endIdx && isSoftBreakAfterAsciiPunct(c, str.charCodeAt(i))) {
          break;
        }
      }

      if (linePx > 0 && linePx + wordPx <= limitPx) {
        linePx += wordPx;
      } else if (wordPx <= limitPx) {
        if (linePx > 0) {
          rows++;
        }
        linePx = wordPx;
      } else {
        // Giant unbroken token wider than innerWidth (overflow-wrap: break-word)
        if (linePx > 0) {
          rows++;
          linePx = 0;
        }
        var avgGlyphW = wordGlyphs > 0 ? (wordPx / wordGlyphs) : cachedAsciiWidth;
        var glyphsPerRow = Math.max(1, Math.floor(limitPx / avgGlyphW));
        var extraFullRows = Math.floor((wordGlyphs - 1) / glyphsPerRow);
        rows += extraFullRows;
        linePx = (wordGlyphs - extraFullRows * glyphsPerRow) * avgGlyphW;
      }
    }

    return rows;
  }

  // P3, Q1, R3, P5 & #14: Batched single-reflow DOM measurement up to 6,000 unique wrapped lines + fast incremental delta!
  var DOM_MEASURE_MAX_LINES = 6000;

  function computeSingleLineRows(text, lineStart, lineEnd, useExactDom, measureEl, lineHeight, innerWidth) {
    if (!uiPrefs.wordWrap || innerWidth <= 40 || lineEnd <= lineStart) return 1;
    if ((lineEnd - lineStart) * cachedMaxGlyphWidth <= innerWidth - 1) return 1;
    var slice = null;
    if (useExactDom) {
      slice = text.slice(lineStart, lineEnd);
      var hit = wrapRowCache.get(slice);
      if (hit !== undefined) return hit;
      if (measureEl) {
        return measureSingleLineWrappedRows(slice, measureEl, lineHeight);
      }
    }
    return computeWordWrappedRowsForRange(text, lineStart, lineEnd, innerWidth);
  }

  // Q1 & T2 fix: Already-measured lines [0.._progCursor) use exact unscaled offsets (1.0);
  // ONLY unmeasured tail lines after _progCursor are calibrated by _tailWrapScale!
  function getEffectiveVisualRowAtLine(tab, offsets, lineIdx) {
    var rawOff = offsets[lineIdx];
    if (!tab || !tab._usedHeuristicWrap) return rawOff;
    var p = Math.min(offsets.length, Math.max(0, tab._progCursor || 0));
    if (lineIdx <= p) return rawOff;

    var exactPrefixRows = p === 0 ? 0 : offsets[p];
    var tailLinesBefore = lineIdx - p;
    var tailEstExtra = Math.max(0, (rawOff - exactPrefixRows) - tailLinesBefore);
    var wScale = (tab._tailWrapScale !== undefined) ? tab._tailWrapScale : 1.0;
    return exactPrefixRows + tailLinesBefore + tailEstExtra * wScale;
  }

  function updateLineNumbersAndMetrics() {
    var tab = getActiveTab();
    var editor = getActiveEditor();
    if (!tab || !editor) return;

    var text = editor.value;
    var stats = getFastDocStats(tab);
    var lineCount = stats.lineCount;

    // Do NOT overwrite gutter wrap metrics with 0px width while editor-pane is hidden in 'preview' mode!
    if (uiPrefs.viewMode === 'preview' || editor.clientWidth <= 0) {
      if (tab._gutterOffsets) {
        lineVisualOffsets = tab._gutterOffsets;
      }
      updateStatusCounts(tab, editor, stats);
      return;
    }

    // Update gutter width for 4-digit vs 5-digit+ line counts BEFORE reading editor.clientWidth & checking wrapRowCache!
    var digits = Math.max(3, String(lineCount).length);
    var gutterPx = Math.max(54, 20 + digits * 9);
    if (gutterPx !== lastGutterPx) {
      lastGutterPx = gutterPx;
      lineGutter.style.width = gutterPx + 'px';
      lineGutter.style.flexBasis = gutterPx + 'px';
    }

    var lineHeight = getExactLineHeight(editor);
    var style = window.getComputedStyle(editor);
    var innerWidth = editor.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);

    if (Math.abs(innerWidth - lastMeasuredWidth) > 0.5) {
      wrapRowCache.clear();
      lastMeasuredWidth = innerWidth;
    }

    var cacheKey = (uiPrefs.wordWrap ? 'W:' : 'N:') + innerWidth.toFixed(1) + ':' + lineHeight.toFixed(3);
    var prevText = tab._gutterTextRef;

    if (prevText !== text || tab._gutterCacheKey !== cacheKey || !tab._gutterOffsets) {
      var handledIncrementally = false;

      // Fast incremental path when editing lines without changing total line count (#14: < 1ms at 80k-150k lines!)
      if (prevText !== undefined &&
          tab._gutterCacheKey === cacheKey &&
          tab._gutterOffsets &&
          tab._gutterOffsets.length === lineCount &&
          Math.abs(text.length - prevText.length) <= 4096) {
        var diff = findCommonDiffBounds(prevText, text);
        // Fix line-0 wrap deletion bug: guard diff.start === 0 so lastIndexOf('\n', -1) never matches index 0!
        var editLineStartChar = findLineStartIndex(text, diff.start);
        var editLineEndChar = text.indexOf('\n', diff.newEnd);
        if (editLineEndChar === -1) editLineEndChar = text.length;
        var prevLineEndChar = prevText.indexOf('\n', diff.oldEnd);
        if (prevLineEndChar === -1) prevLineEndChar = prevText.length;

        // Single-line edit (no newline inserted or deleted in modified span)
        if (text.slice(editLineStartChar, editLineEndChar).indexOf('\n') === -1 &&
            prevText.slice(editLineStartChar, prevLineEndChar).indexOf('\n') === -1) {
          var editedLineIdx = countLogicalLineAtChar(tab, prevText, editLineStartChar);
          // Measure with exact DOM if either whole doc is exact OR editedLineIdx is inside the already-measured [0.._progCursor) prefix!
          var useExactInc = !tab._usedHeuristicWrap || editedLineIdx < (tab._progCursor || 0);
          var measureElInc = (uiPrefs.wordWrap && useExactInc) ? ensureMeasureElement() : null;
          if (measureElInc) measureElInc.style.width = innerWidth + 'px';

          var newRows = computeSingleLineRows(text, editLineStartChar, editLineEndChar, useExactInc, measureElInc, lineHeight, innerWidth);
          var oldRows = tab._gutterRowCounts[editedLineIdx];
          var rowDelta = newRows - oldRows;
          var charDelta = text.length - prevText.length;

          if (rowDelta !== 0) {
            tab._gutterRowCounts[editedLineIdx] = newRows;
            var offArr = tab._gutterOffsets;
            for (var u = editedLineIdx + 1; u < lineCount; u++) {
              offArr[u] += rowDelta;
            }
            tab._gutterTotalRows = Math.max(1, tab._gutterTotalRows + rowDelta);
          }
          if (charDelta !== 0 && tab._lineCharOffsets && tab._lineCharOffsets.length === lineCount + 1) {
            var charArr = tab._lineCharOffsets;
            for (var cIdx = editedLineIdx + 1; cIdx <= lineCount; cIdx++) {
              charArr[cIdx] += charDelta;
            }
          }
          tab._gutterTextRef = text;
          handledIncrementally = true;
        }
      }

      if (!handledIncrementally) {
        var offsets = new Int32Array(lineCount);
        var rowCounts = new Uint16Array(lineCount);
        var lineCharOffsets = new Int32Array(lineCount + 1);

        var lineIdx = 0;
        var segStart = 0;
        var tLen = text.length;
        for (var pos = 0; pos <= tLen; pos++) {
          if (pos === tLen || text.charCodeAt(pos) === 10) {
            lineCharOffsets[lineIdx] = segStart;
            lineIdx++;
            segStart = pos + 1;
          }
        }
        lineCharOffsets[lineCount] = tLen + 1;

        var useExactDom = false;
        if (uiPrefs.wordWrap && innerWidth > 40) {
          // R3 fix: Collect unique uncached candidate wrapped lines up to BATCH_DOM_MAX_UNIQUE_LINES (6,000)
          // and measure them in ONE SINGLE browser reflow!
          var uncachedSet = new Set();
          var uncachedList = [];
          var withinBatchLimit = true;

          for (var m = 0; m < lineCount; m++) {
            var cs = lineCharOffsets[m];
            var ce = lineCharOffsets[m + 1] - 1;
            if ((ce - cs) * cachedMaxGlyphWidth > innerWidth - 1) {
              var sLine = text.slice(cs, ce);
              if (!wrapRowCache.has(sLine) && !uncachedSet.has(sLine)) {
                uncachedSet.add(sLine);
                uncachedList.push(sLine);
                if (uncachedList.length > BATCH_DOM_MAX_UNIQUE_LINES) {
                  withinBatchLimit = false;
                  break;
                }
              }
            }
          }

          if (withinBatchLimit) {
            if (uncachedList.length > 0) {
              measureUniqueLinesBatch(uncachedList, innerWidth, lineHeight);
            }
            useExactDom = true;
          }
        }

        var cumulativeRows = 0;
        var candidateWrapLines = 0;
        var fallbackMeasureEl = useExactDom ? ensureMeasureElement() : null;
        if (fallbackMeasureEl) fallbackMeasureEl.style.width = innerWidth + 'px';

        for (var k = 0; k < lineCount; k++) {
          offsets[k] = cumulativeRows;
          var kStart = lineCharOffsets[k];
          var kEnd = lineCharOffsets[k + 1] - 1;
          if ((kEnd - kStart) * cachedMaxGlyphWidth > innerWidth - 1) {
            candidateWrapLines++;
          }
          var r = (uiPrefs.wordWrap && innerWidth > 40)
            ? computeSingleLineRows(text, kStart, kEnd, useExactDom, fallbackMeasureEl, lineHeight, innerWidth)
            : 1;
          rowCounts[k] = r;
          cumulativeRows += r;
        }

        tab._gutterTextRef = text;
        tab._gutterCacheKey = cacheKey;
        tab._gutterOffsets = offsets;
        tab._gutterRowCounts = rowCounts;
        tab._lineCharOffsets = lineCharOffsets;
        tab._gutterTotalRows = Math.max(1, cumulativeRows);
        tab._candidateWrapLines = candidateWrapLines;
        tab._usedHeuristicWrap = !!(uiPrefs.wordWrap && innerWidth > 40 && !useExactDom);
        tab._progCursor = 0;
      }
    }

    // T2 fix: Calibrate ONLY unmeasured tail rows, AND always resume progressive wrap from _progCursor
    // whenever returning to a tab, finishing an edit, or switching back from 'preview' to 'split'/'editor'!
    recomputeTailWrapScale(tab, editor, lineHeight);
    var candCheck = tab._candidateWrapLines !== undefined ? tab._candidateWrapLines : lineCount;
    if (uiPrefs.wordWrap && tab._usedHeuristicWrap && candCheck <= PROGRESSIVE_EXACT_MAX_LINES && innerWidth > 40) {
      scheduleProgressiveExactWrap(tab, innerWidth, lineHeight);
    }

    lineVisualOffsets = tab._gutterOffsets;
    isGutterVirtualized = true;
    renderVirtualizedGutterFromOffsets(tab, editor, lineHeight);
    updateStatusCounts(tab, editor, stats);
  }

  function renderVirtualizedGutterFromOffsets(tab, editor, lineHeight) {
    var offsets = tab._gutterOffsets;
    var rowCounts = tab._gutterRowCounts;
    if (!offsets || !rowCounts || offsets.length === 0) return;

    var lineCount = offsets.length;
    var rawTopVisualRow = Math.max(0, (editor.scrollTop - 14) / lineHeight);
    var targetEffRow = Math.max(0, rawTopVisualRow - 8);

    var low = 0;
    var high = lineCount - 1;
    while (low <= high) {
      var mid = (low + high) >> 1;
      if (getEffectiveVisualRowAtLine(tab, offsets, mid) <= targetEffRow) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    var startLine = Math.max(0, high);
    var neededVisualRows = Math.ceil((editor.clientHeight || 800) / lineHeight) + 24;
    var emittedRows = 0;
    var pieces = [];

    // On heuristic-wrapped docs, measure ONLY visible lines that haven't been exact-measured yet (i >= _progCursor)!
    var progDone = tab._progCursor || 0;
    var canMeasureViewport = uiPrefs.wordWrap &&
                             tab._usedHeuristicWrap &&
                             lastMeasuredWidth > 40 &&
                             tab._gutterTextRef === editor.value &&
                             tab._lineCharOffsets &&
                             tab._lineCharOffsets.length === lineCount + 1;
    var vpMeasureEl = null;

    // Use '\n ' (newline + space) on continuation rows so trailing blank rows are NEVER collapsed by HTML!
    for (var i = startLine; i < lineCount && emittedRows < neededVisualRows; i++) {
      var r = rowCounts[i] || 1;
      if (canMeasureViewport && i >= progDone) {
        var cStart = tab._lineCharOffsets[i];
        var cEnd = tab._lineCharOffsets[i + 1] - 1;
        if ((cEnd - cStart) * cachedMaxGlyphWidth > lastMeasuredWidth - 1) {
          if (!vpMeasureEl) {
            vpMeasureEl = ensureMeasureElement();
            vpMeasureEl.style.width = lastMeasuredWidth + 'px';
          }
          r = measureSingleLineWrappedRows(editor.value.slice(cStart, cEnd), vpMeasureEl, lineHeight);
        }
      }
      pieces.push(r <= 1 ? String(i + 1) : (String(i + 1) + '\n '.repeat(r - 1)));
      emittedRows += r;
    }

    var offsetTop = getEffectiveVisualRowAtLine(tab, offsets, startLine) * lineHeight - editor.scrollTop;
    lineGutter.scrollTop = 0;
    lineGutterInner.style.transform = 'translateY(' + offsetTop.toFixed(2) + 'px)';
    lineGutterInner.textContent = pieces.join('\n');
  }

  function updateGutterScrollOnly() {
    var tab = getActiveTab();
    var editor = getActiveEditor();
    if (!tab || !editor || uiPrefs.viewMode === 'preview') return;
    var lineHeight = getExactLineHeight(editor);
    renderVirtualizedGutterFromOffsets(tab, editor, lineHeight);
  }

  function updateStatusCounts(tab, editor, stats) {
    if (!editor || !stats) return;
    statusLines.textContent = '行数: ' + stats.lineCount.toLocaleString() + ' 行';

    var selStart = editor.selectionStart || 0;
    var selEnd = editor.selectionEnd || 0;
    if (selEnd > selStart) {
      var selected = editor.value.slice(selStart, selEnd);
      var selStats = computeStringCountsFast(selected);
      statusChars.textContent =
        '選択: ' + selStats.totalChars.toLocaleString() + ' 文字（' + selStats.lineCount.toLocaleString() + ' 行） / 全体: ' +
        stats.totalChars.toLocaleString() + ' 文字（空白除く: ' + stats.nonSpaceChars.toLocaleString() + '）';
    } else {
      statusChars.textContent =
        '文字数: ' + stats.totalChars.toLocaleString() + ' 文字（空白・改行除く: ' + stats.nonSpaceChars.toLocaleString() + '）';
    }

    updateCursorPosition(editor);
  }

  function updateCursorPosition(editor) {
    if (!editor) return;
    var tab = getActiveTab();
    var pos = editor.selectionEnd || 0;
    var text = editor.value;
    var lineNum = 1;
    var lastNl = -1;

    // Incremental O(|pos - prevPos|) cursor line lookup for huge files (#14: 0.002ms at line 80,000!)
    if (tab && tab._cursorCache && tab._cursorCache.textRef === text) {
      var prevPos = tab._cursorCache.pos;
      lineNum = tab._cursorCache.lineNum;
      if (pos >= prevPos) {
        for (var f = prevPos; f < pos; f++) {
          if (text.charCodeAt(f) === 10) lineNum++;
        }
      } else {
        for (var b = pos; b < prevPos; b++) {
          if (text.charCodeAt(b) === 10) lineNum--;
        }
      }
      lastNl = pos > 0 ? text.lastIndexOf('\n', pos - 1) : -1;
    } else {
      for (var i = 0; i < pos; i++) {
        if (text.charCodeAt(i) === 10) {
          lineNum++;
          lastNl = i;
        }
      }
    }

    if (tab) {
      tab._cursorCache = { textRef: text, pos: pos, lineNum: lineNum };
    }
    var colSlice = text.slice(lastNl + 1, pos);
    var colStats = computeStringCountsFast(colSlice);
    statusCursor.textContent = '行 ' + lineNum.toLocaleString() + ', 列 ' + (colStats.totalChars + 1).toLocaleString();
  }

  function updateActiveTabMetadataUI() {
    var tab = getActiveTab();
    if (!tab) return;

    if (tab.isDirty) {
      dirtyDot.classList.remove('hidden');
      statusFileState.textContent = '未保存の変更あり';
      statusFileState.className = 'status-item status-dirty';
    } else {
      dirtyDot.classList.add('hidden');
      statusFileState.textContent = '保存済み';
      statusFileState.className = 'status-item status-saved';
    }

    editorFilename.textContent = tab.fileName || '無題.md';
    editorFilepath.textContent = tab.filePath ? ('— ' + tab.filePath) : '';
    labelEncoding.textContent = tab.encoding;
    labelEol.textContent = tab.lineEnding;

    Array.prototype.forEach.call(menuEol.querySelectorAll('[data-eol]'), function (btn) {
      btn.classList.toggle('selected', btn.getAttribute('data-eol') === tab.lineEnding);
    });
    Array.prototype.forEach.call(menuEncoding.querySelectorAll('[data-set-enc]'), function (btn) {
      btn.classList.toggle('selected', btn.getAttribute('data-set-enc') === tab.encoding);
    });
    Array.prototype.forEach.call(reopenSection.querySelectorAll('[data-reopen-enc]'), function (btn) {
      btn.disabled = !tab.hasDiskFile;
    });
  }

  // --- Bidirectional Scroll Synchronization ---
  function lockScroll(source) {
    scrollLockSource = source;
    if (scrollLockTimer) clearTimeout(scrollLockTimer);
    scrollLockTimer = setTimeout(function () {
      scrollLockSource = null;
    }, 90);
  }

  function visualRowToLogicalLine(targetVisualRow) {
    var tab = getActiveTab();
    if (!lineVisualOffsets) {
      var lc = tab ? getFastDocStats(tab).lineCount : 1;
      return (targetVisualRow / Math.max(1, totalVisualRows)) * lc;
    }
    var count = lineVisualOffsets.length;
    if (count <= 1) return 0;

    var low = 0;
    var high = count - 1;
    while (low <= high) {
      var mid = (low + high) >> 1;
      if (getEffectiveVisualRowAtLine(tab, lineVisualOffsets, mid) <= targetVisualRow) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    var lineIdx = Math.max(0, high);
    var startRow = getEffectiveVisualRowAtLine(tab, lineVisualOffsets, lineIdx);
    var endRow = (lineIdx + 1 < count)
      ? getEffectiveVisualRowAtLine(tab, lineVisualOffsets, lineIdx + 1)
      : totalVisualRows;
    var span = Math.max(1, endRow - startRow);
    var frac = Math.min(1, Math.max(0, (targetVisualRow - startRow) / span));
    return lineIdx + frac;
  }

  function logicalLineToVisualRow(logicalLine) {
    var tab = getActiveTab();
    if (!lineVisualOffsets) {
      var lc = tab ? Math.max(1, getFastDocStats(tab).lineCount) : 1;
      return (logicalLine / lc) * totalVisualRows;
    }
    var count = lineVisualOffsets.length;
    if (count === 0) return 0;
    var idx = Math.min(count - 1, Math.max(0, Math.floor(logicalLine)));
    var frac = logicalLine - idx;
    var startRow = getEffectiveVisualRowAtLine(tab, lineVisualOffsets, idx);
    var endRow = (idx + 1 < count)
      ? getEffectiveVisualRowAtLine(tab, lineVisualOffsets, idx + 1)
      : totalVisualRows;
    return startRow + frac * Math.max(1, endRow - startRow);
  }

  function getPreviewAnchors() {
    var tab = getActiveTab();
    var totalLines = tab ? Math.max(1, getFastDocStats(tab).lineCount) : 1;
    var maxScroll = Math.max(0, previewScroll.scrollHeight - previewScroll.clientHeight);
    var isWindowed = !!(tab && tab._isWindowed);
    var winStart = isWindowed ? (tab._winStart || 0) : 0;
    var winEnd = isWindowed ? (tab._winEnd || totalLines) : totalLines;
    var containerRect = previewScroll.getBoundingClientRect();
    var scrollTop = previewScroll.scrollTop;

    var topSpacerEl = (isWindowed && uiPrefs.viewMode === 'preview') ? document.getElementById('pv-win-top') : null;
    var botSpacerEl = (isWindowed && uiPrefs.viewMode === 'preview') ? document.getElementById('pv-win-bot') : null;

    var anchors = [];
    if (topSpacerEl && winStart > 0) {
      anchors.push({ line: 0, top: 0 });
      var topEndRect = topSpacerEl.getBoundingClientRect();
      var contentStartTop = Math.max(0, topEndRect.bottom - containerRect.top + scrollTop);
      anchors.push({ line: winStart, top: contentStartTop });
    } else {
      anchors.push({ line: winStart, top: 0 });
    }

    var nodes = previewContent.querySelectorAll('[data-line]');
    for (var i = 0; i < nodes.length; i++) {
      var line = parseInt(nodes[i].getAttribute('data-line'), 10);
      if (!isNaN(line)) {
        var rect = nodes[i].getBoundingClientRect();
        var top = Math.max(0, rect.top - containerRect.top + scrollTop - 16);
        var prevAnchor = anchors[anchors.length - 1];
        if (line <= prevAnchor.line) continue;
        anchors.push({ line: line, top: Math.max(prevAnchor.top, top) });
      }
    }

    if (botSpacerEl && winEnd < totalLines) {
      var botStartRect = botSpacerEl.getBoundingClientRect();
      var contentEndTop = Math.max(anchors[anchors.length - 1].top, botStartRect.top - containerRect.top + scrollTop);
      if (winEnd > anchors[anchors.length - 1].line) {
        anchors.push({ line: winEnd, top: Math.min(maxScroll, contentEndTop) });
      }
      anchors.push({ line: totalLines, top: maxScroll });
    } else {
      if (winEnd > anchors[anchors.length - 1].line) {
        anchors.push({ line: winEnd, top: maxScroll });
      } else {
        anchors[anchors.length - 1].top = maxScroll;
      }
    }
    return anchors;
  }

  function getPreviewTopLogicalLine() {
    var anchors = getPreviewAnchors();
    var currentTop = previewScroll.scrollTop;
    var prev = anchors[0];
    var next = anchors[anchors.length - 1];
    for (var i = 0; i < anchors.length - 1; i++) {
      if (anchors[i].top <= currentTop && currentTop <= anchors[i + 1].top) {
        prev = anchors[i];
        next = anchors[i + 1];
        break;
      }
    }
    var topSpan = Math.max(1, next.top - prev.top);
    var ratio = Math.min(1, Math.max(0, (currentTop - prev.top) / topSpan));
    return prev.line + ratio * (next.line - prev.line);
  }

  function maybeFollowLargeDocPreviewOnly(tab, currentLine) {
    if (!tab || !tab._isWindowed || tab.forceFullPreview || uiPrefs.viewMode !== 'preview') return;
    var stats = getFastDocStats(tab);
    var nearBottom = tab._winEnd < stats.lineCount && currentLine >= tab._winEnd - 120;
    var nearTop = tab._winStart > 0 && currentLine <= tab._winStart + 120;
    if (!nearBottom && !nearTop) return;

    if (previewOnlyFollowTimer) clearTimeout(previewOnlyFollowTimer);
    previewOnlyFollowTimer = setTimeout(function () {
      previewOnlyFollowTimer = null;
      var curTab = getActiveTab();
      var curEd = getActiveEditor();
      if (!curTab || !curEd || !curTab._isWindowed || curTab.forceFullPreview || uiPrefs.viewMode !== 'preview') return;
      var curStats = getFastDocStats(curTab);
      var anchorLine = getPreviewTopLogicalLine();
      curTab._savedLogicalLine = anchorLine;
      currentRenderTabId = curTab.id;
      renderLargeWindowWithStart(curTab, curEd, curStats, Math.round(anchorLine) - LARGE_WINDOW_HALF_LINES);
      if (findState.isOpen && findInput.value) {
        highlightPreviewSearchMatches();
      }
    }, 45);
  }

  function syncPreviewToTargetLine(targetLine) {
    var maxPreviewScroll = previewScroll.scrollHeight - previewScroll.clientHeight;
    if (maxPreviewScroll <= 0) return;
    var anchors = getPreviewAnchors();
    var prev = anchors[0];
    var next = anchors[anchors.length - 1];

    for (var i = 0; i < anchors.length - 1; i++) {
      if (anchors[i].line <= targetLine && targetLine <= anchors[i + 1].line) {
        prev = anchors[i];
        next = anchors[i + 1];
        break;
      }
    }

    var lineSpan = Math.max(0.001, next.line - prev.line);
    var ratio = Math.min(1, Math.max(0, (targetLine - prev.line) / lineSpan));
    lockScroll('editor');
    previewScroll.scrollTop = prev.top + ratio * (next.top - prev.top);
    lastProgrammaticPreviewTop = previewScroll.scrollTop;
  }

  editorStack.addEventListener('scroll', function (e) {
    var editor = getActiveEditor();
    if (!editor || e.target !== editor) return;

    var tabForSave = getActiveTab();
    if (tabForSave && uiPrefs.viewMode !== 'preview' && editor.clientHeight > 0 && scrollLockSource !== 'restore') {
      tabForSave._savedLogicalLine = getEditorTopLogicalLine(editor);
    }

    updateGutterScrollOnly();
    if (!editorBackdrop.classList.contains('hidden')) {
      editorBackdrop.scrollTop = editor.scrollTop;
      editorBackdrop.scrollLeft = editor.scrollLeft;
    }

    maybeFollowLargeDocWindow();

    if (!uiPrefs.syncScroll || uiPrefs.viewMode !== 'split' || scrollLockSource === 'preview' || scrollLockSource === 'restore') {
      return;
    }

    lockScroll('editor');
    var tab = getActiveTab();
    var maxEditorScroll = editor.scrollHeight - editor.clientHeight;
    var maxPreviewScroll = previewScroll.scrollHeight - previewScroll.clientHeight;
    if (maxEditorScroll <= 0 || maxPreviewScroll <= 0) return;

    if (editor.scrollTop <= 1 && (!tab || !tab._isWindowed || tab._winStart === 0)) {
      previewScroll.scrollTop = 0;
      return;
    }
    var totalLinesEd = tab ? getFastDocStats(tab).lineCount : 1;
    if (editor.scrollTop >= maxEditorScroll - 2 && (!tab || !tab._isWindowed || tab._winEnd >= totalLinesEd)) {
      previewScroll.scrollTop = maxPreviewScroll;
      return;
    }

    var lineHeight = getExactLineHeight(editor);
    var topVisualRow = Math.max(0, (editor.scrollTop - 14) / lineHeight);
    var targetLine = visualRowToLogicalLine(topVisualRow);
    syncPreviewToTargetLine(targetLine);
  }, true);

  previewScroll.addEventListener('scroll', function () {
    var tab = getActiveTab();
    if (tab && uiPrefs.viewMode !== 'editor') {
      tab.previewScrollTop = previewScroll.scrollTop;
    }

    if (uiPrefs.viewMode === 'preview') {
      if ((scrollLockSource === 'editor' || scrollLockSource === 'restore') &&
          Math.abs(previewScroll.scrollTop - lastProgrammaticPreviewTop) < 2) {
        return;
      }
      if (tab) {
        var pvOnlyLine = getPreviewTopLogicalLine();
        tab._savedLogicalLine = pvOnlyLine;
        maybeFollowLargeDocPreviewOnly(tab, pvOnlyLine);
      }
      return;
    }

    if (scrollLockSource === 'editor' || scrollLockSource === 'restore') {
      return;
    }

    var editor = getActiveEditor();
    if (!editor || !uiPrefs.syncScroll || uiPrefs.viewMode !== 'split') {
      return;
    }

    lockScroll('preview');
    var maxPreviewScroll = previewScroll.scrollHeight - previewScroll.clientHeight;
    var maxEditorScroll = editor.scrollHeight - editor.clientHeight;
    if (maxPreviewScroll <= 0 || maxEditorScroll <= 0) return;

    var totalLinesPv = tab ? getFastDocStats(tab).lineCount : 1;
    // P4-1 fix: Do NOT jump editor to line 0 or end of file when preview is showing a mid-document window!
    if (previewScroll.scrollTop <= 1 && (!tab || !tab._isWindowed || tab._winStart === 0)) {
      editor.scrollTop = 0;
      return;
    }
    if (previewScroll.scrollTop >= maxPreviewScroll - 2 && (!tab || !tab._isWindowed || tab._winEnd >= totalLinesPv)) {
      editor.scrollTop = maxEditorScroll;
      return;
    }

    var targetLine = getPreviewTopLogicalLine();
    if (tab) {
      tab._savedLogicalLine = targetLine;
    }

    var lineHeight = getExactLineHeight(editor);
    var visualRow = logicalLineToVisualRow(targetLine);
    editor.scrollTop = Math.min(maxEditorScroll, Math.max(0, visualRow * lineHeight));
  });

  // #13: Scoped exclusively inside previewContent so "# app" or "# workspace" NEVER hits UI shell IDs!
  function findElementByIdInPreview(targetId) {
    if (!targetId) return null;
    var candidates = previewContent.querySelectorAll('[id]');
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i].id === targetId) return candidates[i];
    }
    var lower = targetId.toLowerCase();
    for (var j = 0; j < candidates.length; j++) {
      if (candidates[j].id.toLowerCase() === lower) return candidates[j];
    }
    return null;
  }

  function scrollToPreviewAnchor(rawAnchor) {
    if (!rawAnchor) return;
    var decoded = rawAnchor;
    try { decoded = decodeURIComponent(rawAnchor); } catch (_) {}
    var targetEl = findElementByIdInPreview(decoded);
    if (!targetEl) {
      var slug = slugifyHeading(decoded, new Map());
      targetEl = findElementByIdInPreview(slug);
    }
    if (targetEl) {
      var containerRect = previewScroll.getBoundingClientRect();
      var elRect = targetEl.getBoundingClientRect();
      var dest = Math.max(0, elRect.top - containerRect.top + previewScroll.scrollTop - 12);
      previewScroll.scrollTop = dest;
    }
  }

  // --- Delegated Editor Input & IME Handling ---
  editorStack.addEventListener('compositionstart', function () {
    isComposing = true;
  });

  editorStack.addEventListener('compositionend', function () {
    isComposing = false;
    handleActiveEditorInput();
  });

  function refreshTabDirtyState(tab) {
    if (!tab) return;
    var nowDirty = computeTabDirty(tab);
    if (tab.isDirty !== nowDirty) {
      tab.isDirty = nowDirty;
      renderTabBar();
      updateActiveTabMetadataUI();
    }
  }

  function handleActiveEditorInput() {
    var tab = getActiveTab();
    if (!tab) return;
    // Keep tab._statsCache intact so getFastDocStats() can compute O(edit_size) incremental delta!
    refreshTabDirtyState(tab);

    if (findState.isOpen) {
      recomputeFindMatches(false);
    }
    scheduleRender();
    scheduleTabSync(tab);
  }

  editorStack.addEventListener('input', handleActiveEditorInput);

  function refreshActiveSelectionStats() {
    var tab = getActiveTab();
    var editor = getActiveEditor();
    if (tab && editor) {
      updateStatusCounts(tab, editor, getFastDocStats(tab));
      // P4-2 fix: Do NOT jump preview to cursor on keyup (e.g. pressing Ctrl while viewing distant lines)!
    }
  }

  editorStack.addEventListener('keyup', refreshActiveSelectionStats);
  editorStack.addEventListener('mouseup', refreshActiveSelectionStats);
  editorStack.addEventListener('select', refreshActiveSelectionStats, true);

  // --- Insertion & Toggleable Formatting Helpers (Bug D fixed!) ---
  function replaceEditorRange(text, start, end, selectOffsetStart, selectOffsetEnd) {
    var editor = getActiveEditor();
    if (!editor) return;
    editor.focus();
    editor.setSelectionRange(start, end);
    var ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch (_) {
      ok = false;
    }
    if (!ok) {
      editor.setRangeText(text, start, end, 'end');
      handleActiveEditorInput();
    }
    if (typeof selectOffsetStart === 'number' && typeof selectOffsetEnd === 'number') {
      editor.setSelectionRange(start + selectOffsetStart, start + selectOffsetEnd);
    }
    updateCursorPosition(editor);
  }

  function countCharRunBackward(str, pos, ch) {
    var n = 0;
    var i = pos - 1;
    while (i >= 0 && str.charAt(i) === ch) {
      n++;
      i--;
    }
    return n;
  }

  function countCharRunForward(str, pos, ch) {
    var n = 0;
    var i = pos;
    while (i < str.length && str.charAt(i) === ch) {
      n++;
      i++;
    }
    return n;
  }

  function isMatchingSingleCharRun(ch, runLen) {
    if (ch === '*') {
      // 1 (*italic*) or 3 (***bold+italic***) has italic; 2 (**bold**) does NOT!
      return runLen >= 1 && (runLen % 2 === 1);
    }
    // For '$', '`', '~': only exact single-char run (1) matches, NOT '$$' (2) or '```' (3)!
    return runLen === 1;
  }

  // Check if inner text contains an unescaped standalone closing delimiter of the same kind
  // (Prevents "*a* and *b*" from unwrapping into broken "a* and *b"!)
  function innerContainsMatchingDelimiter(inner, prefix) {
    if (prefix.length > 1) {
      return inner.indexOf(prefix) !== -1;
    }
    var ch = prefix.charAt(0);
    var i = 0;
    while (i < inner.length) {
      if (inner.charAt(i) === ch) {
        var run = 1;
        while (i + run < inner.length && inner.charAt(i + run) === ch) {
          run++;
        }
        if (isMatchingSingleCharRun(ch, run)) {
          return true;
        }
        i += run;
      } else {
        i++;
      }
    }
    return false;
  }

  // R1 fix: Use markdown-it AST token analysis to detect true full-span emphasis and NEVER delete literal characters inside user text!
  function getEmphasisTagType(prefix, suffix) {
    if (prefix !== suffix) return null;
    if (prefix === '*') return 'em';
    if (prefix === '**') return 'strong';
    if (prefix === '~~') return 's';
    return null;
  }

  function hasFullSpanEmphasisTag(str, tagType) {
    if (!str || !tagType || !mdParser) return null;
    var parsed = mdParser.parseInline(str, {});
    if (!parsed || !parsed[0] || !parsed[0].children) return null;
    var rawCh = parsed[0].children;
    var ch = [];
    for (var ti = 0; ti < rawCh.length; ti++) {
      if (rawCh[ti].type === 'text' && rawCh[ti].content === '') continue;
      ch.push(rawCh[ti]);
    }
    if (ch.length < 2) return null;

    var openType = tagType + '_open';
    var closeType = tagType + '_close';

    // Check outer token pair (openIdx = 0) and nested bold+italic pair (openIdx = 1 inside '***abc***')
    for (var openIdx = 0; openIdx <= 1; openIdx++) {
      if (openIdx === 1) {
        if (ch.length < 4) break;
        if (ch[0].type !== 'em_open' && ch[0].type !== 'strong_open') break;
        var outerCloseType = ch[0].type.replace('_open', '_close');
        if (ch[ch.length - 1].type !== outerCloseType || ch[ch.length - 1].markup !== ch[0].markup) break;
      }

      var closeIdx = ch.length - 1 - openIdx;
      if (closeIdx <= openIdx) break;
      if (ch[openIdx].type !== openType || ch[closeIdx].type !== closeType) continue;

      var markup = ch[openIdx].markup;
      if (!markup || ch[closeIdx].markup !== markup) continue;

      // Verify depth of this exact (tagType, markup) stays > 0 until closeIdx (rejects '*a* and *b*'!)
      var depth = 0;
      var closedEarly = false;
      for (var k = openIdx; k <= closeIdx; k++) {
        if (ch[k].type === openType && ch[k].markup === markup) {
          depth++;
        } else if (ch[k].type === closeType && ch[k].markup === markup) {
          depth--;
          if (depth === 0 && k < closeIdx) {
            closedEarly = true;
            break;
          }
        }
      }
      if (closedEarly || depth !== 0) continue;

      if (openIdx === 0) {
        if (str.slice(0, markup.length) === markup && str.slice(str.length - markup.length) === markup) {
          return {
            markup: markup,
            len: markup.length,
            unwrapped: str.slice(markup.length, str.length - markup.length)
          };
        }
      } else {
        var outerM = ch[0].markup;
        var combinedLead = outerM + markup;
        var combinedTrail = markup + outerM;
        if (str.slice(0, combinedLead.length) === combinedLead &&
            str.slice(str.length - combinedTrail.length) === combinedTrail) {
          return {
            markup: markup,
            len: markup.length,
            unwrapped: outerM + str.slice(combinedLead.length, str.length - combinedTrail.length) + outerM
          };
        }
      }
    }
    return null;
  }

  function isBalancedTagSubstring(htmlFragment, openTag, closeTag) {
    var depth = 0;
    var pos = 0;
    while (pos < htmlFragment.length) {
      var nextOpen = htmlFragment.indexOf(openTag, pos);
      var nextClose = htmlFragment.indexOf(closeTag, pos);
      if (nextOpen === -1 && nextClose === -1) break;
      if (nextOpen !== -1 && (nextClose === -1 || nextOpen < nextClose)) {
        depth++;
        pos = nextOpen + openTag.length;
      } else {
        depth--;
        if (depth < 0) return false;
        pos = nextClose + closeTag.length;
      }
    }
    return depth === 0;
  }

  // S1 & Nested-List fix: Verify on the FULL line that removing [openPos..relStart) and [relEnd..closePos)
  // drops ONE exact balanced <tag>...</tag> and alters nothing else!
  function doesPairFormExactTagInFullLine(lineText, openPos, relStart, relEnd, closePos, tagType) {
    if (!mdParser || !tagType) return false;
    // Strip leading indentation on nested list items ('    * item') so isolated single-line parse doesn't see an indented code block!
    var listIndentMatch = /^[ \t]+(?=(?:[-*+]|\d+[.)])\s+)/.exec(lineText);
    if (listIndentMatch && openPos >= listIndentMatch[0].length) {
      var shift = listIndentMatch[0].length;
      lineText = lineText.slice(shift);
      openPos -= shift;
      relStart -= shift;
      relEnd -= shift;
      closePos -= shift;
    }

    if (openPos < 0 || closePos > lineText.length || relStart <= openPos || relEnd < relStart || closePos <= relEnd) {
      return false;
    }
    var openTag = '<' + tagType + '>';
    var closeTag = '</' + tagType + '>';
    var strippedLine = lineText.slice(0, openPos) + lineText.slice(relStart, relEnd) + lineText.slice(closePos);
    var htmlOrig = mdParser.render(lineText);
    var htmlStripped = mdParser.render(strippedLine);

    if (htmlOrig.length - htmlStripped.length !== openTag.length + closeTag.length) {
      return false;
    }

    var pre = 0;
    var minL = htmlStripped.length;
    while (pre < minL && htmlOrig.charCodeAt(pre) === htmlStripped.charCodeAt(pre)) {
      pre++;
    }

    for (var bOpen = 0; bOpen <= openTag.length; bOpen++) {
      var p = pre - bOpen;
      if (p < 0) break;
      if (htmlOrig.slice(p, p + openTag.length) !== openTag) continue;

      var restAfterOpen = htmlOrig.slice(p + openTag.length);
      var tailStripped = htmlStripped.slice(p);
      var mid = 0;
      while (mid < tailStripped.length && restAfterOpen.charCodeAt(mid) === tailStripped.charCodeAt(mid)) {
        mid++;
      }

      for (var bClose = 0; bClose <= closeTag.length; bClose++) {
        var q = mid - bClose;
        if (q < 0) break;
        if (restAfterOpen.slice(q, q + closeTag.length) === closeTag &&
            restAfterOpen.slice(0, q) + restAfterOpen.slice(q + closeTag.length) === tailStripped &&
            isBalancedTagSubstring(restAfterOpen.slice(0, q), openTag, closeTag)) {
          return true;
        }
      }
    }
    return false;
  }

  function wouldCreateLineLeadingFence(lineStr) {
    return /^\s{0,3}(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|(?:>\s*)+)*(`{3,}|~{3,})/.test(lineStr);
  }

  function wrapSingleInlineEmphasis(inner, prefix, suffix, tagType, prevChar, nextChar) {
    var candPrimary = prefix + inner + suffix;
    if (!tagType) return { text: candPrimary, dLen: prefix.length };

    // Avoid turning '*a* and *b*' into '**a* and *b**' or '**a** x **b**' into '****a** x **b****';
    // while keeping '**abc**' + '*' -> '***abc***' and '*abc*' + '**' -> '***abc***'!
    var otherTag = prefix === '*' ? 'strong' : (prefix === '**' ? 'em' : null);
    var boundaryAsteriskCollision =
      (prefix === '*' || prefix === '**') &&
      (inner.charAt(0) === '*' || inner.charAt(inner.length - 1) === '*') &&
      !(otherTag && hasFullSpanEmphasisTag(inner, otherTag));

    if (!boundaryAsteriskCollision && hasFullSpanEmphasisTag(candPrimary, tagType)) {
      return { text: candPrimary, dLen: prefix.length };
    }

    // When primary '*' or '**' collides with inner '*'/'**' (e.g. '*a* and *b*', '**a** x **b**', '2**3 と 2**4'),
    // wrap with CommonMark '_' or '__' WITHOUT deleting any character inside inner!
    var altDelim = prefix === '*' ? '_' : (prefix === '**' ? '__' : null);
    if (altDelim) {
      var candAlt = altDelim + inner + altDelim;
      var notIntraword = !(/[0-9A-Za-z\u00C0-\u024F\u0370-\u052F\u3040-\u9FFF]/.test(prevChar || '') ||
                           /[0-9A-Za-z\u00C0-\u024F\u0370-\u052F\u3040-\u9FFF]/.test(nextChar || ''));
      if (notIntraword && hasFullSpanEmphasisTag(candAlt, tagType)) {
        return { text: candAlt, dLen: altDelim.length };
      }
    }
    return { text: candPrimary, dLen: prefix.length };
  }

  var GFM_TABLE_SEP_RX = /^\s*(?:\|\s*:?-+:?\s*\|?\s*|\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*)$/;

  function hasUnescapedPipe(s) {
    return /(?:^|[^\\])\|/.test(s);
  }

  // U1 fix: Only treat leading '---' at line 0 as YAML frontmatter when it contains YAML key:value metadata
  // AND has an explicit closing '---' or '...' line (so a document starting with a horizontal rule '---' never disables formatting unwrap!).
  function getValidYamlFrontmatterEndLine(fullText) {
    if (!fullText || !/^---[ \t]*\r?\n/.test(fullText)) return -1;
    var headLines = fullText.slice(0, 16384).split('\n');
    if (headLines.length < 3) return -1;
    var maxScan = Math.min(headLines.length - 1, 200);
    var hasYamlKey = false;
    for (var i = 1; i <= maxScan; i++) {
      var ln = headLines[i].replace(/\r$/, '');
      if (/^(?:---|\.\.\.)[ \t]*$/.test(ln)) {
        return hasYamlKey ? i : -1;
      }
      if (ln.trim() === '') {
        if (!hasYamlKey) return -1;
        continue;
      }
      if (/^[ \t]*[A-Za-z0-9_"'\u0080-\uFFFF.-]+[ \t]*:(?:[ \t]|$)/.test(ln)) {
        hasYamlKey = true;
        continue;
      }
      if (/^[ \t]*(?:#|-(?:[ \t]|$))/.test(ln) || (hasYamlKey && /^[ \t]+\S/.test(ln))) {
        continue;
      }
      return -1;
    }
    return -1;
  }

  // S4 + T3 + U1: Track fenced code blocks, closed $$ / \[ math blocks, and validated YAML frontmatter from line 0!
  function computeInitialBlockFenceState(fullText, targetLineStartChar) {
    var yamlEndLine = getValidYamlFrontmatterEndLine(fullText);
    if (!fullText || targetLineStartChar <= 0) {
      return {
        fence: null,
        inMath: null,
        inYaml: yamlEndLine >= 2,
        yamlEndLine: yamlEndLine,
        lineIndex: 0
      };
    }
    var fence = null;
    var inMath = null;
    var prevLines = fullText.slice(0, targetLineStartChar).split('\n');
    // prevLines ends with '' because fullText.charAt(targetLineStartChar - 1) === '\n'; lines 0 .. prevLines.length - 2 precede target line
    var targetLineIdx = prevLines.length - 1;
    var charPos = 0;
    for (var i = 0; i < targetLineIdx; i++) {
      var rawLn = prevLines[i];
      var nextCharPos = charPos + rawLn.length + 1;
      if (yamlEndLine >= 2 && i <= yamlEndLine) {
        charPos = nextCharPos;
        continue;
      }

      var stripped = rawLn.replace(/^\s*(?:>\s*)*/, '');
      if (fence) {
        var closeRe = new RegExp('^\\s*' + fence.ch + '{' + fence.len + ',}\\s*$');
        if (closeRe.test(stripped)) fence = null;
        charPos = nextCharPos;
        continue;
      }
      var mFence = /^\s*(`{3,}|~{3,})/.exec(stripped);
      if (mFence) {
        var fStr = mFence[1];
        if (fStr.charAt(0) !== '`' || stripped.slice(stripped.indexOf(fStr) + fStr.length).indexOf('`') === -1) {
          fence = { ch: fStr.charAt(0), len: fStr.length };
          charPos = nextCharPos;
          continue;
        }
      }
      var trimMath = stripped.trim();
      if (!inMath && (trimMath.slice(0, 2) === '$$' || trimMath.slice(0, 2) === '\\[')) {
        var cSym = trimMath.slice(0, 2) === '$$' ? '$$' : '\\]';
        var restM = trimMath.slice(2);
        if (restM.indexOf(cSym) === -1 && fullText.indexOf(cSym, nextCharPos) !== -1) {
          inMath = cSym;
        }
      } else if (inMath && trimMath.indexOf(inMath) !== -1) {
        inMath = null;
      }
      charPos = nextCharPos;
    }
    return {
      fence: fence,
      inMath: inMath,
      inYaml: (yamlEndLine >= 2 && targetLineIdx <= yamlEndLine),
      yamlEndLine: yamlEndLine,
      lineIndex: targetLineIdx
    };
  }

  function isLineFenceOrMathDelimiter(rawLn) {
    var stripped = rawLn.replace(/^\s*(?:>\s*)*/, '');
    var mFence = /^\s*(`{3,}|~{3,})/.exec(stripped);
    if (mFence) {
      var fStr = mFence[1];
      if (fStr.charAt(0) !== '`' || stripped.slice(stripped.indexOf(fStr) + fStr.length).indexOf('`') === -1) {
        return true;
      }
    }
    var trimMath = stripped.trim();
    if (trimMath.slice(0, 2) === '$$' || trimMath.slice(0, 2) === '\\[') {
      var cSym = trimMath.slice(0, 2) === '$$' ? '$$' : '\\]';
      var idx = trimMath.slice(2).indexOf(cSym);
      if (idx === -1 || trimMath.slice(2 + idx + 2).trim().length === 0) {
        return true;
      }
    }
    return false;
  }

  // Detect GFM table lines (both '| a | b |' AND outer-pipeless 'a | b' when part of a table block containing a '|---|' separator row)
  function computeTableSkipFlags(fullText, selLineStartChar, rawLines) {
    var flags = new Array(rawLines.length);
    var anyPipe = false;
    for (var i = 0; i < rawLines.length; i++) {
      flags[i] = false;
      if (hasUnescapedPipe(rawLines[i])) anyPipe = true;
    }
    if (!anyPipe) return flags;

    // Include up to 5 contiguous lines before and after selection to detect outer-pipeless table separator rows
    var beforeSlice = fullText.slice(Math.max(0, selLineStartChar - 2000), selLineStartChar);
    var preContext = beforeSlice.length > 0 ? beforeSlice.replace(/\n$/, '').split('\n').slice(-5) : [];
    var selEndLineEnd = fullText.indexOf('\n', selLineStartChar + rawLines.join('\n').length);
    var afterSlice = selEndLineEnd === -1 ? '' : fullText.slice(selEndLineEnd + 1, selEndLineEnd + 2000);
    var postContext = afterSlice.length > 0 ? afterSlice.split('\n').slice(0, 5) : [];

    var combined = preContext.concat(rawLines, postContext);
    var offset = preContext.length;
    var idx = 0;
    while (idx < combined.length) {
      var bq = combined[idx].replace(/^\s*(?:>\s*)*/, '');
      if (!hasUnescapedPipe(bq)) {
        idx++;
        continue;
      }
      var runStart = idx;
      var hasSep = false;
      while (idx < combined.length) {
        var bqCur = combined[idx].replace(/^\s*(?:>\s*)*/, '');
        if (!hasUnescapedPipe(bqCur)) break;
        if (GFM_TABLE_SEP_RX.test(bqCur) || /^\s*\|.*\|\s*$/.test(bqCur)) {
          hasSep = true;
        }
        idx++;
      }
      if (hasSep) {
        for (var r = runStart; r < idx; r++) {
          var localIdx = r - offset;
          if (localIdx >= 0 && localIdx < rawLines.length) {
            flags[localIdx] = true;
          }
        }
      }
    }
    return flags;
  }

  function toggleWrapSelection(prefix, suffix, placeholder) {
    var editor = getActiveEditor();
    if (!editor) return;
    if (uiPrefs.viewMode === 'preview') setViewMode('split');

    var val = editor.value;
    var start = editor.selectionStart;
    var end = editor.selectionEnd;
    var pLen = prefix.length;
    var sLen = suffix.length;
    var isSingleRepeatedDelim = (pLen === 1 && prefix === suffix);
    var tagType = getEmphasisTagType(prefix, suffix);

    // Bug D fix: Prevent inline '$' math button from turning '$$abc$$' into invalid '$$$abc$$$' or '$abc$'!
    if (prefix === '$' && suffix === '$') {
      var bDollar = countCharRunBackward(val, start, '$');
      var aDollar = countCharRunForward(val, end, '$');
      var selStr = val.slice(start, end);
      var leadDollar = countCharRunForward(selStr, 0, '$');
      var trailDollar = countCharRunBackward(selStr, selStr.length, '$');
      if ((bDollar >= 2 && aDollar >= 2) ||
          (selStr.length >= 4 && leadDollar >= 2 && trailDollar >= 2 && selStr.slice(2, -2).indexOf('$$') === -1)) {
        showToast('既にブロック数式（$$...$$）が設定されています');
        return;
      }
    }

    var selected = val.slice(start, end);

    // Multi-line emphasis (R1 + S4 + S2 + U1 + YAML/Setext/Pipeless-table/Nested-list):
    if (tagType && selected.indexOf('\n') !== -1) {
      var selLineStart = findLineStartIndex(val, start);
      var state = computeInitialBlockFenceState(val, selLineStart);
      var curFence = state.fence;
      var curMath = state.inMath;
      var yamlEndLine = state.yamlEndLine;
      var baseLineIdx = state.lineIndex;
      var curLineCharCursor = selLineStart;

      var rawLines = selected.split('\n');
      var tableFlags = computeTableSkipFlags(val, selLineStart, rawLines);
      var blockMarkerRx = /^(\s*(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|(?:>\s*)+|#{1,6}\s+))(.*)$/;
      var hrOrSetextRx = /^\s*(?:(-\s*){3,}|(\*\s*){3,}|(_\s*){3,}|=+|-+)\s*$/;

      var parsedLines = rawLines.map(function (ln, lineIdx) {
        var docLineIdx = baseLineIdx + lineIdx;
        var fullLnEnd = val.indexOf('\n', curLineCharCursor);
        var nextLineCharStart = fullLnEnd === -1 ? val.length : fullLnEnd + 1;
        curLineCharCursor = nextLineCharStart;

        // 0. Validated YAML frontmatter at very top of document ('---' .. '---' / '...')
        if (yamlEndLine >= 2 && docLineIdx <= yamlEndLine) {
          return { skip: true, raw: ln };
        }

        var bqStripped = ln.replace(/^\s*(?:>\s*)*/, '');

        // 1. Inside or closing a fenced code block
        if (curFence) {
          var closeFenceRe = new RegExp('^\\s*' + curFence.ch + '{' + curFence.len + ',}\\s*$');
          if (closeFenceRe.test(bqStripped)) curFence = null;
          return { skip: true, raw: ln };
        }
        var openFenceMatch = /^\s*(`{3,}|~{3,})/.exec(bqStripped);
        if (openFenceMatch) {
          var fTok = openFenceMatch[1];
          if (fTok.charAt(0) !== '`' || bqStripped.slice(bqStripped.indexOf(fTok) + fTok.length).indexOf('`') === -1) {
            curFence = { ch: fTok.charAt(0), len: fTok.length };
            return { skip: true, raw: ln };
          }
        }

        // 2. Inside or opening/closing a closed $$ / \[ math block
        var trimBq = bqStripped.trim();
        if (curMath) {
          if (trimBq.indexOf(curMath) !== -1) curMath = null;
          return { skip: true, raw: ln };
        }
        if (trimBq.slice(0, 2) === '$$' || trimBq.slice(0, 2) === '\\[') {
          var closeSym = trimBq.slice(0, 2) === '$$' ? '$$' : '\\]';
          var sameClose = trimBq.slice(2).indexOf(closeSym);
          if (sameClose === -1) {
            if (val.indexOf(closeSym, nextLineCharStart) !== -1) {
              curMath = closeSym;
              return { skip: true, raw: ln };
            }
          } else if (trimBq.slice(2 + sameClose + 2).trim().length === 0) {
            return { skip: true, raw: ln };
          }
        }

        // 3. Horizontal rules (---, ***, ___), Setext underlines (===), & GFM tables (both '| a | b |' and 'a | b')
        if (hrOrSetextRx.test(bqStripped) || tableFlags[lineIdx]) {
          return { skip: true, raw: ln };
        }

        var lead = '';
        var rest = ln;
        var m = blockMarkerRx.exec(ln);
        if (m) {
          lead = m[1];
          rest = m[2];
        } else {
          var leadWs = /^(\s*)(.*)$/.exec(ln);
          if (leadWs) {
            lead = leadWs[1];
            rest = leadWs[2];
          }
        }
        // Preserve trailing spaces (e.g. 2-space Markdown hard break!) outside emphasis markers
        var trailMatch = /^(.*?)([ \t]+)$/.exec(rest);
        var body = trailMatch ? trailMatch[1] : rest;
        var trail = trailMatch ? trailMatch[2] : '';
        return { skip: false, lead: lead, body: body, trail: trail, raw: ln };
      });

      var nonEmptyLines = parsedLines.filter(function (p) { return !p.skip && p.body.length > 0; });
      if (nonEmptyLines.length === 0) {
        if (parsedLines.some(function (p) { return p.skip; })) {
          showToast('コードブロック・数式ブロック・表・見出し線・フロントマターは変更せず保護しました');
        }
        return;
      }

      var allWrapped = nonEmptyLines.every(function (p) {
        var hit = hasFullSpanEmphasisTag(p.body, tagType);
        return !!(hit && doesPairFormExactTagInFullLine(p.lead + p.body + p.trail, p.lead.length, p.lead.length + hit.len, p.lead.length + p.body.length - hit.len, p.lead.length + p.body.length, tagType));
      });

      var blockedTildeMulti = false;
      var transformed = parsedLines.map(function (p) {
        if (p.skip) return p.raw;
        if (p.body.length === 0) return p.lead + p.trail;
        var hit = hasFullSpanEmphasisTag(p.body, tagType);
        var isExact = hit && doesPairFormExactTagInFullLine(
          p.lead + p.body + p.trail,
          p.lead.length,
          p.lead.length + hit.len,
          p.lead.length + p.body.length - hit.len,
          p.lead.length + p.body.length,
          tagType
        );
        if (allWrapped && isExact) {
          return p.lead + hit.unwrapped + p.trail;
        }
        if (!allWrapped && !isExact) {
          var w = wrapSingleInlineEmphasis(p.body, prefix, suffix, tagType, ' ', ' ');
          var candLine = p.lead + w.text + p.trail;
          if (!wouldCreateLineLeadingFence(p.raw) && wouldCreateLineLeadingFence(candLine)) {
            blockedTildeMulti = true;
            return p.raw;
          }
          return candLine;
        }
        return p.lead + p.body + p.trail;
      }).join('\n');

      if (transformed === selected && blockedTildeMulti) {
        showToast('行頭に ~~~（コードブロック記号）が並ぶため打ち消し線を適用できません');
        return;
      }
      replaceEditorRange(transformed, start, end, 0, transformed.length);
      return;
    }

    // Single-line full context [curLineStart .. curLineEnd] for S1, S2, T1 & T3 checks!
    var curLineStart = findLineStartIndex(val, start);
    var curLineEnd = val.indexOf('\n', end);
    if (curLineEnd === -1) curLineEnd = val.length;
    var curLineText = val.slice(curLineStart, curLineEnd);
    var relStart = start - curLineStart;
    var relEnd = end - curLineStart;

    // T3 + U1 fix: Check if this single line sits inside a fenced code block, closed $$ / \[ math block, or validated YAML frontmatter!
    var singleLineState = computeInitialBlockFenceState(val, curLineStart);
    var isUnclosedSingleMathFence = false;
    var strippedSingle = curLineText.replace(/^\s*(?:>\s*)*/, '').trim();
    if ((strippedSingle.slice(0, 2) === '$$' || strippedSingle.slice(0, 2) === '\\[') &&
        strippedSingle.slice(2).indexOf(strippedSingle.slice(0, 2) === '$$' ? '$$' : '\\]') === -1 &&
        !singleLineState.inMath &&
        val.indexOf(strippedSingle.slice(0, 2) === '$$' ? '$$' : '\\]', curLineEnd) === -1) {
      isUnclosedSingleMathFence = true;
    }
    var insideVerbatimBlock = !!(
      singleLineState.fence ||
      singleLineState.inMath ||
      singleLineState.inYaml ||
      (!isUnclosedSingleMathFence && isLineFenceOrMathDelimiter(curLineText))
    );
    if (insideVerbatimBlock) {
      showToast('コードブロック・数式ブロック・フロントマター内では書式を変更できません');
      return;
    }

    // Case 1: Surrounding text immediately outside [start, end] on the FULL line is a genuine matching tag!
    if (!insideVerbatimBlock && tagType) {
      if (relStart >= pLen && relEnd + pLen <= curLineText.length && selected.indexOf('\n') === -1) {
        var openPos1 = relStart - pLen;
        var closePos1 = relEnd + pLen;
        var leadDelim1 = curLineText.slice(openPos1, relStart);
        var trailDelim1 = curLineText.slice(relEnd, closePos1);
        var validDelim1 = (leadDelim1 === trailDelim1) &&
          ((prefix === '*' && (leadDelim1 === '*' || leadDelim1 === '_')) ||
           (prefix === '**' && (leadDelim1 === '**' || leadDelim1 === '__')) ||
           (prefix === '~~' && leadDelim1 === '~~'));

        if (validDelim1) {
          var outerCh = leadDelim1.charAt(0);
          var bOuterRun = countCharRunBackward(curLineText, relStart, outerCh);
          var aOuterRun = countCharRunForward(curLineText, relEnd, outerCh);
          var runMatches = pLen > 1 || isMatchingSingleCharRun(outerCh, Math.min(bOuterRun, aOuterRun));

          // T1 & S1 fix: Allow English intraword emphasis ('foo*bar*baz' / 'foo**bar**baz') to unwrap cleanly on 2nd click,
          // while still protecting numeric multiplication expressions like '2*3*4' when '3' is selected!
          var numericMultiplicationStar =
            pLen === 1 &&
            outerCh === '*' &&
            openPos1 > 0 &&
            closePos1 < curLineText.length &&
            /^[0-9]+$/.test(selected) &&
            /[0-9]/.test(curLineText.charAt(openPos1 - 1)) &&
            /[0-9]/.test(curLineText.charAt(closePos1));

          if (runMatches &&
              !numericMultiplicationStar &&
              doesPairFormExactTagInFullLine(curLineText, openPos1, relStart, relEnd, closePos1, tagType)) {
            replaceEditorRange(selected, start - pLen, end + pLen, 0, selected.length);
            return;
          }
        }
      }
    } else if (!insideVerbatimBlock &&
               relStart >= pLen && relEnd + sLen <= curLineText.length &&
               curLineText.slice(relStart - pLen, relStart) === prefix &&
               curLineText.slice(relEnd, relEnd + sLen) === suffix) {
      var canUnwrapOuter = true;
      if (isSingleRepeatedDelim) {
        var ch1 = prefix.charAt(0);
        var bRun = countCharRunBackward(curLineText, relStart, ch1);
        var aRun = countCharRunForward(curLineText, relEnd, ch1);
        canUnwrapOuter = isMatchingSingleCharRun(ch1, Math.min(bRun, aRun));
      }
      if (canUnwrapOuter && prefix === '`' && suffix === '`') {
        canUnwrapOuter = doesPairFormExactTagInFullLine(curLineText, relStart - 1, relStart, relEnd, relEnd + 1, 'code');
      } else if (canUnwrapOuter && prefix === '$' && suffix === '$') {
        var strippedMathOuter = curLineText.slice(0, relStart - 1) + selected + curLineText.slice(relEnd + 1);
        var katexBefore = (mdParser.render(curLineText).match(/class="katex"/g) || []).length;
        var katexAfter = (mdParser.render(strippedMathOuter).match(/class="katex"/g) || []).length;
        canUnwrapOuter = katexBefore === katexAfter + 1;
      } else if (canUnwrapOuter && prefix === suffix && innerContainsMatchingDelimiter(selected, prefix)) {
        canUnwrapOuter = false;
      }
      if (canUnwrapOuter) {
        replaceEditorRange(selected, start - pLen, end + sLen, 0, selected.length);
        return;
      }
    }

    // Case 2: Selection itself is a single full-span formatted element IN THIS LINE'S CONTEXT!
    if (!insideVerbatimBlock && tagType && selected.length >= pLen * 2 && selected.indexOf('\n') === -1) {
      var selHit = hasFullSpanEmphasisTag(selected, tagType);
      if (selHit) {
        var outerLeadLen = (selected.length - selHit.unwrapped.length - selHit.len * 2) / 2;
        var openPos2 = relStart + outerLeadLen;
        var innerStart2 = openPos2 + selHit.len;
        var innerEnd2 = relEnd - outerLeadLen - selHit.len;
        var closePos2 = relEnd - outerLeadLen;
        if (doesPairFormExactTagInFullLine(curLineText, openPos2, innerStart2, innerEnd2, closePos2, tagType)) {
          replaceEditorRange(selHit.unwrapped, start, end, 0, selHit.unwrapped.length);
          return;
        }
      }
    } else if (!insideVerbatimBlock &&
               !tagType &&
               selected.length >= pLen + sLen &&
               selected.slice(0, pLen) === prefix &&
               selected.slice(selected.length - sLen) === suffix) {
      var canUnwrapInner = true;
      var innerCandidate = selected.slice(pLen, selected.length - sLen);
      if (isSingleRepeatedDelim) {
        var ch2 = prefix.charAt(0);
        var leadRun = countCharRunForward(selected, 0, ch2);
        var trailRun = countCharRunBackward(selected, selected.length, ch2);
        canUnwrapInner = leadRun < selected.length && isMatchingSingleCharRun(ch2, Math.min(leadRun, trailRun));
      }
      if (canUnwrapInner && prefix === '`' && suffix === '`') {
        canUnwrapInner = doesPairFormExactTagInFullLine(curLineText, relStart, relStart + 1, relEnd - 1, relEnd, 'code');
      } else if (canUnwrapInner && prefix === '$' && suffix === '$') {
        var strippedMathInner = curLineText.slice(0, relStart) + innerCandidate + curLineText.slice(relEnd);
        var kBefore2 = (mdParser.render(curLineText).match(/class="katex"/g) || []).length;
        var kAfter2 = (mdParser.render(strippedMathInner).match(/class="katex"/g) || []).length;
        canUnwrapInner = kBefore2 === kAfter2 + 1;
      } else if (canUnwrapInner && prefix === suffix && innerContainsMatchingDelimiter(innerCandidate, prefix)) {
        canUnwrapInner = false;
      }
      if (canUnwrapInner) {
        replaceEditorRange(innerCandidate, start, end, 0, innerCandidate.length);
        return;
      }
    }

    // Minor polish: When wrapping non-empty emphasis selection that has leading/trailing spaces (e.g. ' abc '),
    // keep spaces outside emphasis markers (' *abc* ') so '* abc *' never turns into a bullet list!
    if (tagType && selected.length > 0 && selected.indexOf('\n') === -1) {
      var trimWsMatch = /^([ \t]*)(.*?)([ \t]*)$/.exec(selected);
      if (trimWsMatch && trimWsMatch[2].length > 0 && (trimWsMatch[1].length > 0 || trimWsMatch[3].length > 0)) {
        start += trimWsMatch[1].length;
        end -= trimWsMatch[3].length;
        relStart = start - curLineStart;
        relEnd = end - curLineStart;
        selected = trimWsMatch[2];
      }
    }

    var inner = selected.length > 0 ? selected : placeholder;

    // S2 + mid-line 'x ~~a~~' fix: Block strikethrough ('~~') or inline code ('`') ONLY when the resulting line
    // would turn into a line-leading '~~~' or '```' fenced code block!
    if (prefix === '~~' && suffix === '~~') {
      var nextLineForTilde = curLineText.slice(0, relStart) + prefix + inner + suffix + curLineText.slice(relEnd);
      if (!wouldCreateLineLeadingFence(curLineText) && wouldCreateLineLeadingFence(nextLineForTilde)) {
        showToast('行頭に ~~~（コードブロック記号）が並ぶため打ち消し線を適用できません');
        return;
      }
    } else if (prefix === '`' && suffix === '`') {
      var nextLineForTick = curLineText.slice(0, relStart) + prefix + inner + suffix + curLineText.slice(relEnd);
      if (!wouldCreateLineLeadingFence(curLineText) && wouldCreateLineLeadingFence(nextLineForTick)) {
        showToast('行頭に ```（コードブロック記号）が並ぶため行内コードを適用できません');
        return;
      }
    }

    if (tagType && selected.length > 0) {
      var prevCh = start > 0 ? val.charAt(start - 1) : '';
      var nextCh = end < val.length ? val.charAt(end) : '';
      var wrapped = wrapSingleInlineEmphasis(inner, prefix, suffix, tagType, prevCh, nextCh);
      replaceEditorRange(wrapped.text, start, end, wrapped.dLen, wrapped.dLen + inner.length);
      return;
    }

    var full = prefix + inner + suffix;
    replaceEditorRange(full, start, end, pLen, pLen + inner.length);
  }

  function toggleLinePrefix(prefix, replacePattern) {
    var editor = getActiveEditor();
    if (!editor) return;
    if (uiPrefs.viewMode === 'preview') setViewMode('split');

    var val = editor.value;
    var start = editor.selectionStart;
    var end = editor.selectionEnd;
    var lineStart = findLineStartIndex(val, start);
    var lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;

    var lines = val.slice(lineStart, lineEnd).split('\n');
    var allAlreadyHavePrefix = lines.every(function (l) {
      return l.slice(0, prefix.length) === prefix;
    });

    var replaced = lines.map(function (line) {
      if (allAlreadyHavePrefix) {
        return line.slice(prefix.length);
      }
      if (replacePattern) {
        return prefix + line.replace(replacePattern, '');
      }
      return prefix + line;
    }).join('\n');

    replaceEditorRange(replaced, lineStart, lineEnd, 0, replaced.length);
  }

  function toggleBulletList() {
    var editor = getActiveEditor();
    if (!editor) return;
    if (uiPrefs.viewMode === 'preview') setViewMode('split');

    var val = editor.value;
    var start = editor.selectionStart;
    var end = editor.selectionEnd;
    var lineStart = findLineStartIndex(val, start);
    var lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;

    var lines = val.slice(lineStart, lineEnd).split('\n');
    var plainBulletRx = /^-\s+(?!\[[ xX]\]\s)/;
    var allPlainBullets = lines.every(function (l) { return plainBulletRx.test(l); });

    var replaced = lines.map(function (l) {
      if (allPlainBullets) {
        return l.replace(/^-\s+/, '');
      }
      if (plainBulletRx.test(l)) {
        return l;
      }
      return '- ' + l.replace(/^(?:-\s+\[[ xX]\]\s+|-\s+)/, '');
    }).join('\n');

    replaceEditorRange(replaced, lineStart, lineEnd, 0, replaced.length);
  }

  function toggleTaskList() {
    var editor = getActiveEditor();
    if (!editor) return;
    if (uiPrefs.viewMode === 'preview') setViewMode('split');

    var val = editor.value;
    var start = editor.selectionStart;
    var end = editor.selectionEnd;
    var lineStart = findLineStartIndex(val, start);
    var lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;

    var lines = val.slice(lineStart, lineEnd).split('\n');
    var taskRx = /^-\s+\[[ xX]\]\s+/;
    var allTasks = lines.every(function (l) { return taskRx.test(l); });

    var replaced = lines.map(function (l) {
      if (allTasks) {
        return l.replace(taskRx, '');
      }
      // Preserve existing task lines ('- [x] a' or '- [ ] a') when mixed with plain lines!
      if (taskRx.test(l)) {
        return l;
      }
      return '- [ ] ' + l.replace(/^-\s+/, '');
    }).join('\n');

    replaceEditorRange(replaced, lineStart, lineEnd, 0, replaced.length);
  }

  function insertBlockTemplate(template, cursorInsideOffset, cursorInsideLength) {
    var editor = getActiveEditor();
    if (!editor) return;
    if (uiPrefs.viewMode === 'preview') setViewMode('split');
    var val = editor.value;
    var start = editor.selectionStart;
    var end = editor.selectionEnd;
    var needLeadingNewline = start > 0 && val.charAt(start - 1) !== '\n'
      ? '\n\n'
      : (start >= 2 && val.slice(start - 2, start) !== '\n\n' ? '\n' : '');
    var needTrailingNewline = end < val.length && val.charAt(end) !== '\n' ? '\n\n' : '\n';
    var full = needLeadingNewline + template + needTrailingNewline;
    var offsetStart = needLeadingNewline.length + cursorInsideOffset;
    replaceEditorRange(full, start, end, offsetStart, offsetStart + cursorInsideLength);
  }

  function executeInsertCommand(kind) {
    switch (kind) {
      case 'h1': toggleLinePrefix('# ', /^#{1,6}\s+/); break;
      case 'h2': toggleLinePrefix('## ', /^#{1,6}\s+/); break;
      case 'h3': toggleLinePrefix('### ', /^#{1,6}\s+/); break;
      case 'bold': toggleWrapSelection('**', '**', '太字テキスト'); break;
      case 'italic': toggleWrapSelection('*', '*', '斜体テキスト'); break;
      case 'strike': toggleWrapSelection('~~', '~~', '打ち消し'); break;
      case 'ul': toggleBulletList(); break;
      case 'task': toggleTaskList(); break;
      case 'quote': toggleLinePrefix('> ', /^>\s*/); break;
      case 'link': toggleWrapSelection('[', '](https://example.com)', 'リンクテキスト'); break;
      case 'inlineCode': toggleWrapSelection('`', '`', 'code'); break;
      case 'inlineMath': toggleWrapSelection('$', '$', 'x^2 + y^2 = r^2'); break;
      case 'codeBlock': {
        var codeTpl = '```python\n# ここにコードを入力\nprint("Hello, Markdown!")\n```';
        insertBlockTemplate(codeTpl, 3, 6);
        break;
      }
      case 'blockMath': {
        var mathTpl = '$$\n\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}\n$$';
        insertBlockTemplate(mathTpl, 3, mathTpl.length - 6);
        break;
      }
      case 'table': {
        var tableTpl = [
          '| 項目 | 内容 | 数値 |',
          '| :--- | :---: | ---: |',
          '| サンプルA | 説明テキスト | 100 |',
          '| サンプルB | 日本語データ | 250 |'
        ].join('\n');
        insertBlockTemplate(tableTpl, 2, 2);
        break;
      }
    }
  }

  // --- Global Keyboard Shortcuts ---
  window.addEventListener('keydown', function (e) {
    if (isComposing || e.keyCode === 229) return;

    var ctrl = e.ctrlKey || e.metaKey;
    var alt = e.altKey && !ctrl;
    var key = e.key.toLowerCase();
    var activeTab = getActiveTab();
    var activeEditor = getActiveEditor();

    // #2: Explicitly block browser reload/back/forward shortcuts (Ctrl+R, Ctrl+Shift+R, Ctrl+F5, Alt+Left/Right)
    if ((ctrl && key === 'r') || (ctrl && e.key === 'F5') || (alt && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) {
      e.preventDefault();
      return;
    }

    // Arrow key navigation when Top Menu Bar is open (Bug A safe)
    if (openMenuName) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        var itemsD = getEnabledDropdownItems(openMenuName);
        if (itemsD.length > 0) {
          setDropdownKeyboardFocus(openMenuFocusIdx < 0 ? 0 : (openMenuFocusIdx + 1) % itemsD.length);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        var itemsU = getEnabledDropdownItems(openMenuName);
        if (itemsU.length > 0) {
          setDropdownKeyboardFocus(openMenuFocusIdx <= 0 ? (itemsU.length - 1) : (openMenuFocusIdx - 1));
        }
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        var mIdx = MENU_ORDER.indexOf(openMenuName);
        var nextMIdx = (mIdx + (e.key === 'ArrowRight' ? 1 : -1) + MENU_ORDER.length) % MENU_ORDER.length;
        openTopMenu(MENU_ORDER[nextMIdx], true);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (openMenuFocusIdx >= 0) {
          var focusedItems = getEnabledDropdownItems(openMenuName);
          if (focusedItems[openMenuFocusIdx]) {
            triggerMenuButtonElement(focusedItems[openMenuFocusIdx]);
          }
        } else {
          closeTopMenus();
        }
        return;
      }
    }

    // Escape closes ALL popups / menus / panels (including EOL & Encoding menus!)
    if (e.key === 'Escape') {
      if (closeAllPopups()) {
        e.preventDefault();
        if (activeEditor) activeEditor.focus();
        return;
      }
      if (!gotoPanel.classList.contains('hidden')) {
        e.preventDefault();
        closeGotoLinePanel();
        return;
      }
      if (findState.isOpen) {
        e.preventDefault();
        closeFindPanel();
        return;
      }
    }

    // Alt+F / Alt+E / Alt+I / Alt+V Notepad menu mnemonics
    if (alt && !e.shiftKey) {
      if (key === 'f') { e.preventDefault(); openTopMenu('file', true); return; }
      if (key === 'e') { e.preventDefault(); openTopMenu('edit', true); return; }
      if (key === 'i') { e.preventDefault(); openTopMenu('insert', true); return; }
      if (key === 'v') { e.preventDefault(); openTopMenu('view', true); return; }
    }

    // F3 / Shift+F3: Find Next / Previous
    if (e.key === 'F3') {
      e.preventDefault();
      executeMenuCommand(e.shiftKey ? 'findPrev' : 'findNext');
      return;
    }

    // F5: Insert Date & Time (prevents WebView reload)
    if (e.key === 'F5' && !ctrl && !alt) {
      e.preventDefault();
      executeMenuCommand('insertDateTime');
      return;
    }

    // Ctrl+F (Find), Ctrl+H (Replace), Ctrl+G (Go to Line)
    if (ctrl && !e.shiftKey && key === 'f') {
      e.preventDefault();
      openFindPanel(false);
      return;
    }
    if (ctrl && !e.shiftKey && key === 'h') {
      e.preventDefault();
      openFindPanel(true);
      return;
    }
    if (ctrl && !e.shiftKey && key === 'g') {
      e.preventDefault();
      openGotoLinePanel();
      return;
    }

    // Tab switching: Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+PageDown / Ctrl+PageUp
    if (ctrl && e.key === 'Tab') {
      e.preventDefault();
      cycleTab(e.shiftKey ? -1 : 1);
      return;
    }
    if (ctrl && e.key === 'PageDown') {
      e.preventDefault();
      cycleTab(1);
      return;
    }
    if (ctrl && e.key === 'PageUp') {
      e.preventDefault();
      cycleTab(-1);
      return;
    }

    // Close active tab: Ctrl+W
    if (ctrl && !e.shiftKey && key === 'w') {
      e.preventDefault();
      if (activeTab) requestCloseTabs([activeTab.id]);
      return;
    }

    // New tab: Ctrl+T or Ctrl+N
    if (ctrl && !e.shiftKey && (key === 't' || key === 'n')) {
      e.preventDefault();
      postToHost(buildTabSnapshot(activeTab, 'newTab'));
      return;
    }

    // Open file(s): Ctrl+O
    if (ctrl && !e.shiftKey && key === 'o') {
      e.preventDefault();
      postToHost(buildTabSnapshot(activeTab, 'openFile'));
      return;
    }

    // Save: Ctrl+S / Save As: Ctrl+Shift+S
    if (ctrl && !e.shiftKey && key === 's') {
      e.preventDefault();
      if (activeTab) postToHost(buildTabSnapshot(activeTab, 'saveFile'));
      return;
    }
    if (ctrl && e.shiftKey && key === 's') {
      e.preventDefault();
      if (activeTab) postToHost(buildTabSnapshot(activeTab, 'saveFileAs'));
      return;
    }

    // Print: Ctrl+P
    if (ctrl && !e.shiftKey && key === 'p') {
      e.preventDefault();
      executeMenuCommand('print');
      return;
    }

    if (activeEditor && document.activeElement === activeEditor) {
      if (ctrl && !e.shiftKey && key === 'b') {
        e.preventDefault();
        executeInsertCommand('bold');
        return;
      }
      if (ctrl && !e.shiftKey && key === 'i') {
        e.preventDefault();
        executeInsertCommand('italic');
        return;
      }
      if (ctrl && !e.shiftKey && key === 'k') {
        e.preventDefault();
        executeInsertCommand('link');
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        var start = activeEditor.selectionStart;
        var end = activeEditor.selectionEnd;
        var val = activeEditor.value;

        if (start === end && !e.shiftKey) {
          replaceEditorRange('    ', start, end, 4, 4);
        } else {
          var lineStart = findLineStartIndex(val, start);
          var lineEnd = val.indexOf('\n', end);
          if (lineEnd === -1) lineEnd = val.length;
          var lines = val.slice(lineStart, lineEnd).split('\n');
          var updated = lines.map(function (l) {
            if (e.shiftKey) return l.replace(/^( {1,4}|\t)/, '');
            return '    ' + l;
          }).join('\n');
          replaceEditorRange(updated, lineStart, lineEnd, 0, updated.length);
        }
      }
    }
  });

  // --- Tab Bar Mouse / Wheel / Drag / Context Menu Events ---
  btnAddTab.addEventListener('click', function () {
    postToHost(buildTabSnapshot(getActiveTab(), 'newTab'));
  });

  tabbar.addEventListener('dblclick', function (e) {
    if (e.target === tabbar || e.target === tabListEl) {
      postToHost(buildTabSnapshot(getActiveTab(), 'newTab'));
    }
  });

  tabListEl.addEventListener('wheel', function (e) {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      tabListEl.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  tabListEl.addEventListener('click', function (e) {
    var closeBtn = e.target.closest('[data-close-tab]');
    if (closeBtn) {
      e.stopPropagation();
      requestCloseTabs([closeBtn.getAttribute('data-close-tab')]);
      return;
    }

    var tabItem = e.target.closest('[data-tab-id]');
    if (tabItem) {
      var id = tabItem.getAttribute('data-tab-id');
      if (id !== activeTabId) {
        activateTab(id, true, true);
      } else {
        var ed = getActiveEditor();
        if (ed) ed.focus();
      }
    }
  });

  tabListEl.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return;
    var tabItem = e.target.closest('[data-tab-id]');
    if (tabItem) {
      e.preventDefault();
      requestCloseTabs([tabItem.getAttribute('data-tab-id')]);
    }
  });

  tabListEl.addEventListener('contextmenu', function (e) {
    var tabItem = e.target.closest('[data-tab-id]');
    if (!tabItem) return;
    e.preventDefault();
    closeAllPopups();

    contextMenuTabId = tabItem.getAttribute('data-tab-id');
    var targetTab = tabMap.get(contextMenuTabId);
    ctxCopyPath.disabled = !(targetTab && targetTab.hasDiskFile);

    tabContextMenu.classList.remove('hidden');
    var menuWidth = 225;
    var left = Math.min(window.innerWidth - menuWidth - 8, e.clientX);
    var top = Math.min(window.innerHeight - 160, e.clientY);
    tabContextMenu.style.left = left + 'px';
    tabContextMenu.style.top = top + 'px';
  });

  tabContextMenu.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-tab-ctx]');
    if (!btn || btn.disabled || !contextMenuTabId) return;
    var action = btn.getAttribute('data-tab-ctx');
    var targetId = contextMenuTabId;
    tabContextMenu.classList.add('hidden');

    if (action === 'close') {
      requestCloseTabs([targetId]);
    } else if (action === 'closeOthers') {
      var others = tabs.filter(function (t) { return t.id !== targetId; }).map(function (t) { return t.id; });
      requestCloseTabs(others);
    } else if (action === 'closeSaved') {
      var saved = tabs.filter(function (t) { return !t.isDirty; }).map(function (t) { return t.id; });
      if (saved.length === 0) {
        showToast('閉じられる保存済みタブはありません');
      } else {
        requestCloseTabs(saved);
      }
    } else if (action === 'copyPath') {
      postToHost({ type: 'copyFilePath', tabId: targetId });
    }
  });

  tabListEl.addEventListener('dragstart', function (e) {
    var tabItem = e.target.closest('[data-tab-id]');
    if (!tabItem) return;
    draggedTabId = tabItem.getAttribute('data-tab-id');
    tabItem.classList.add('dragging-tab');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', draggedTabId); } catch (_) {}
  });

  function clearTabDragState() {
    draggedTabId = null;
    Array.prototype.forEach.call(tabListEl.querySelectorAll('.dragging-tab'), function (el) {
      el.classList.remove('dragging-tab');
    });
  }

  tabListEl.addEventListener('dragend', clearTabDragState);
  window.addEventListener('dragend', clearTabDragState, true);

  tabListEl.addEventListener('dragover', function (e) {
    if (!draggedTabId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    var overItem = e.target.closest('[data-tab-id]');
    if (!overItem) return;
    var overId = overItem.getAttribute('data-tab-id');
    if (overId === draggedTabId) return;

    var fromIdx = tabs.findIndex(function (t) { return t.id === draggedTabId; });
    var toIdx = tabs.findIndex(function (t) { return t.id === overId; });
    if (fromIdx === -1 || toIdx === -1) return;

    var moved = tabs.splice(fromIdx, 1)[0];
    tabs.splice(toIdx, 0, moved);

    // Move live DOM element instead of recreating innerHTML so dragend ALWAYS fires on the dragged node!
    var draggedEl = tabListEl.querySelector('[data-tab-id="' + draggedTabId + '"]');
    if (draggedEl && overItem.parentNode === tabListEl) {
      if (fromIdx < toIdx) {
        tabListEl.insertBefore(draggedEl, overItem.nextSibling);
      } else {
        tabListEl.insertBefore(draggedEl, overItem);
      }
    }
  });

  tabListEl.addEventListener('drop', function (e) {
    if (draggedTabId) {
      e.preventDefault();
      clearTabDragState();
    }
  });

  // --- Toolbar, View Modes, Preview Links (#1, #13) & Menus ---
  document.querySelector('.toolbar').addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    var viewSegBtn = e.target.closest('[data-view]');
    if (viewSegBtn) {
      // Switch view mode immediately on primary-button mousedown so even the first click after cancelling Print registers!
      e.preventDefault();
      setViewMode(viewSegBtn.getAttribute('data-view'));
      return;
    }
    if (e.target.closest('[data-menu-cmd]') || e.target.closest('[data-insert]')) {
      e.preventDefault();
    }
  });

  document.addEventListener('click', function (e) {
    if (!e.target.closest('#menubar')) {
      closeTopMenus();
    }
    if (!e.target.closest('#tab-context-menu')) {
      tabContextMenu.classList.add('hidden');
    }

    var toolbarCmdBtn = e.target.closest('.toolbar [data-menu-cmd]');
    if (toolbarCmdBtn) {
      executeMenuCommand(toolbarCmdBtn.getAttribute('data-menu-cmd'));
      return;
    }

    var actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      var action = actionBtn.getAttribute('data-action');
      postToHost(buildTabSnapshot(getActiveTab(), action));
      return;
    }

    var insertBtn = e.target.closest('.toolbar [data-insert]');
    if (insertBtn) {
      executeInsertCommand(insertBtn.getAttribute('data-insert'));
      return;
    }

    var viewBtn = e.target.closest('[data-view]');
    if (viewBtn) {
      setViewMode(viewBtn.getAttribute('data-view'));
      return;
    }

    var copyBtn = e.target.closest('.code-copy-btn');
    if (copyBtn) {
      var wrapper = copyBtn.closest('.code-block-wrapper');
      var codeEl = wrapper ? wrapper.querySelector('code') : null;
      if (codeEl) {
        postToHost({ type: 'setClipboard', text: codeEl.textContent || '' });
        copyBtn.textContent = 'コピー完了!';
        setTimeout(function () { copyBtn.textContent = 'コピー'; }, 1400);
      }
      return;
    }

    // #1 & #13: Intercept ALL links inside preview so relative links never navigate WebView to 404!
    var linkEl = e.target.closest('.markdown-body a');
    if (linkEl) {
      e.preventDefault();
      var href = (linkEl.getAttribute('href') || '').trim();
      if (!href) return;

      if (href.charAt(0) === '#') {
        scrollToPreviewAnchor(href.slice(1));
      } else if (/^(https?:|mailto:)/i.test(href)) {
        postToHost({ type: 'openExternal', url: href });
      } else if (!/^(javascript:|vbscript:|data:)/i.test(href)) {
        postToHost({
          type: 'openRelativeLink',
          tabId: activeTabId,
          href: href
        });
      }
      return;
    }

    if (!e.target.closest('.status-dropdown-wrap')) {
      menuEol.classList.add('hidden');
      menuEncoding.classList.add('hidden');
    }
  });

  btnSyncScroll.addEventListener('click', function () {
    setSyncScroll(!uiPrefs.syncScroll);
    showToast(uiPrefs.syncScroll ? 'スクロール同期をオンにしました' : 'スクロール同期をオフにしました');
  });

  btnTheme.addEventListener('click', function () {
    applyTheme(uiPrefs.theme === 'dark' ? 'light' : 'dark');
  });

  chkWrap.addEventListener('change', function () {
    setWordWrap(chkWrap.checked);
  });

  // Status Bar Popover Menus (#6)
  btnEol.addEventListener('click', function (e) {
    e.stopPropagation();
    closeTopMenus();
    menuEncoding.classList.add('hidden');
    menuEol.classList.toggle('hidden');
  });

  btnEncoding.addEventListener('click', function (e) {
    e.stopPropagation();
    closeTopMenus();
    menuEol.classList.add('hidden');
    menuEncoding.classList.toggle('hidden');
  });

  menuEol.addEventListener('click', function (e) {
    var item = e.target.closest('[data-eol]');
    var tab = getActiveTab();
    if (!item || !tab) return;
    var nextEol = item.getAttribute('data-eol');
    if (tab.lineEnding !== nextEol) {
      tab.lineEnding = nextEol;
      tab.isDirty = computeTabDirty(tab);
      renderTabBar();
      updateActiveTabMetadataUI();
      scheduleTabSync(tab);
      showToast('保存時の改行コードを ' + nextEol + ' に設定しました');
    }
    menuEol.classList.add('hidden');
  });

  menuEncoding.addEventListener('click', function (e) {
    var tab = getActiveTab();
    if (!tab) return;

    var setBtn = e.target.closest('[data-set-enc]');
    if (setBtn) {
      var nextEnc = setBtn.getAttribute('data-set-enc');
      if (tab.encoding !== nextEnc) {
        tab.encoding = nextEnc;
        tab.isDirty = computeTabDirty(tab);
        renderTabBar();
        updateActiveTabMetadataUI();
        scheduleTabSync(tab);
        showToast('保存時の文字コードを ' + nextEnc + ' に設定しました');
      }
      menuEncoding.classList.add('hidden');
      return;
    }

    var reopenBtn = e.target.closest('[data-reopen-enc]');
    if (reopenBtn && !reopenBtn.disabled) {
      var targetEnc = reopenBtn.getAttribute('data-reopen-enc');
      menuEncoding.classList.add('hidden');
      postToHost(buildTabSnapshot(tab, 'reopenWithEncoding', { targetEncoding: targetEnc }));
    }
  });

  // --- Draggable Split Divider ---
  var isDraggingSplitter = false;
  splitter.addEventListener('mousedown', function (e) {
    e.preventDefault();
    isDraggingSplitter = true;
    splitter.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
  });

  window.addEventListener('mousemove', function (e) {
    if (!isDraggingSplitter) return;
    var rect = workspace.getBoundingClientRect();
    var pct = ((e.clientX - rect.left) / rect.width) * 100;
    pct = Math.min(82, Math.max(18, pct));
    editorPane.style.width = pct.toFixed(2) + '%';
    updateLineNumbersAndMetrics();
  });

  window.addEventListener('mouseup', function () {
    if (isDraggingSplitter) {
      isDraggingSplitter = false;
      splitter.classList.remove('dragging');
      document.body.style.cursor = '';
      updateLineNumbersAndMetrics();
    }
  });

  splitter.addEventListener('dblclick', function () {
    editorPane.style.width = '50%';
    updateLineNumbersAndMetrics();
  });

  window.addEventListener('resize', function () {
    updateLineNumbersAndMetrics();
  });

  // --- External File Drag & Drop ---
  var dragDepth = 0;
  function hasExternalFiles(e) {
    if (!e.dataTransfer || !e.dataTransfer.types) return false;
    var hasFiles = Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') !== -1;
    if (hasFiles && draggedTabId) {
      // External OS file drag never originates from an internal tab drag; clear any stale state
      clearTabDragState();
    }
    return hasFiles && !draggedTabId;
  }

  window.addEventListener('dragenter', function (e) {
    if (hasExternalFiles(e)) {
      e.preventDefault();
      dragDepth++;
      dropOverlay.classList.remove('hidden');
    }
  });

  window.addEventListener('dragover', function (e) {
    if (hasExternalFiles(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });

  window.addEventListener('dragleave', function (e) {
    if (hasExternalFiles(e)) {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        dropOverlay.classList.add('hidden');
      }
    }
  });

  window.addEventListener('drop', function (e) {
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    if (draggedTabId) return;

    if (!e.dataTransfer || !e.dataTransfer.files || e.dataTransfer.files.length === 0) {
      return;
    }
    e.preventDefault();
    var fileList = Array.prototype.slice.call(e.dataTransfer.files);

    if (window.chrome && window.chrome.webview && window.chrome.webview.postMessageWithAdditionalObjects) {
      window.chrome.webview.postMessageWithAdditionalObjects(
        buildTabSnapshot(getActiveTab(), 'openDroppedFile', { fileName: fileList[0].name }),
        fileList
      );
    } else {
      fileList.forEach(function (file) {
        var reader = new FileReader();
        reader.onload = function () {
          var bytes = new Uint8Array(reader.result);
          var binary = '';
          for (var i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          postToHost(buildTabSnapshot(getActiveTab(), 'openDroppedFile', {
            fileName: file.name,
            base64: window.btoa(binary)
          }));
        };
        reader.readAsArrayBuffer(file);
      });
    }
  });

  // --- Toast Helper ---
  function showToast(message, level) {
    toastEl.textContent = message;
    toastEl.classList.toggle('toast-error', level === 'error');
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    var duration = level === 'error' ? 5000 : 2600;
    toastTimer = setTimeout(function () {
      toastEl.classList.add('hidden');
    }, duration);
  }

  // --- Receive Messages from C# Host ---
  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.addEventListener('message', function (event) {
      var data = event.data;
      if (!data || !data.type) return;

      switch (data.type) {
        case 'openTab':
          createOrOpenTab(data);
          break;

        case 'replaceTabDocument':
          replaceTabContent(data);
          break;

        case 'focusTab':
          if (data.tabId && tabMap.has(data.tabId)) {
            activateTab(data.tabId, false, true);
          }
          break;

        case 'tabSaved': {
          var savedTab = tabMap.get(data.tabId);
          if (savedTab) {
            savedTab.filePath = data.filePath || savedTab.filePath;
            savedTab.fileName = data.fileName || savedTab.fileName;
            savedTab.encoding = data.encoding || savedTab.encoding;
            savedTab.lineEnding = data.lineEnding || savedTab.lineEnding;
            savedTab.isDirty = false;
            savedTab.hasDiskFile = true;
            savedTab.savedContent = savedTab.textarea.value;
            savedTab.savedEncoding = savedTab.encoding;
            savedTab.savedLineEnding = savedTab.lineEnding;
            renderTabBar();
            if (savedTab.id === activeTabId) {
              updateActiveTabMetadataUI();
              // Re-render so relative local images resolve against the newly saved folder (#7)
              renderNow(false);
            }
          }
          break;
        }

        case 'pasteText': {
          var targetTab = data.tabId ? tabMap.get(data.tabId) : getActiveTab();
          if (targetTab && targetTab.id === activeTabId && typeof data.text === 'string') {
            var ed = targetTab.textarea;
            var s = ed.selectionStart;
            var ePos = ed.selectionEnd;
            replaceEditorRange(data.text, s, ePos, data.text.length, data.text.length);
          }
          break;
        }

        case 'scrollToAnchor':
          if (data.anchor) {
            setTimeout(function () { scrollToPreviewAnchor(data.anchor); }, 60);
          }
          break;

        case 'confirmCloseTabs':
          removeTabsLocally(data.tabIds || []);
          break;

        case 'toast':
          if (data.message) showToast(data.message, data.level);
          break;

        case 'fallbackPrint':
          window.print();
          break;
      }
    });
  }

  // --- Boot ---
  applyTheme(uiPrefs.theme);
  updateViewMenuCheckmarks();
  postToHost({ type: 'ready' });
})();
