(() => {
  const activationEventName = "english-to-chinese-translator:activate";
  const overlayAttribute = "data-english-to-chinese-translator";
  const floatingPanelAttribute = "data-english-to-chinese-translator-mode-float";
  const floatingPanelToastAttribute = "data-english-to-chinese-translator-mode-toast";
  const contentScriptMarkerAttribute = "data-daily-translate-content-script";
  const pageTranslationExcludedSelector = "script, style, noscript, input, textarea, select, option, code, kbd, samp, svg, canvas, iframe";
  const pageTranslationScanDelay = 300;
  const fullPageParagraphMaxItems = 128;
  const fullPageParagraphMaxCharacters = 12000;
  const pageTranslationRequestMaxUnits = 40;
  const pageTranslationChunkRampCharacters = [1500, 3000, 6000, 12000, 16000];
  const pageTranslationSegmentThreshold = 1200;
  const pageTranslationMultiFragmentSplitThreshold = 3000;
  const pageTranslationSegmentTarget = 900;
  const pageTranslationSegmentMax = 1300;
  const explanationContextMaxCharacters = 1200;
  const explanationTitleMaxCharacters = 200;
  const englishWordPattern = /^[A-Za-z]+(?:['’\-][A-Za-z]+)*$/;
  const phoneticMaxCharacters = 240;
  const defaultTranslationMode = "selection";
  const defaultFloatingPanelOffset = 0.4;
  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const instancePrefix = `${chrome.runtime?.id || "unknown"}:`;
  const instanceKey = `${instancePrefix}${instanceId}`;
  setContentScriptMarker();
  let active = true;
  let overlayHost = null;
  let shadowRoot = null;
  let translationCard = null;
  let brandIcon = null;
  let translationTitle = null;
  let loadingIndicator = null;
  let translationPhoneticElement = null;
  let translationText = null;
  let interruptionMessage = null;
  let overlayView = null;
  let conversationMessagesElement = null;
  let conversationDraftElements = null;
  let conversationInput = null;
  let conversationSendButton = null;
  let conversationStatus = null;
  let conversationRetryButton = null;
  let requestId = 0;
  let anchorRange = null;
  let translationPort = null;
  let translationContent = "";
  let translationPhonetic = "";
  let translationEnabled;
  let translationMode = defaultTranslationMode;
  let conversation = null;
  let overlayPosition = null;
  let translationPlacement = null;
  let pageTranslationEnabled = false;
  let pageTranslationSessionId = 0;
  let pageTranslationItemId = 0;
  let pageTranslationScanTimer = null;
  let pageTranslationObserver = null;
  let pageTranslationProcessing = false;
  let pageTranslationPaused = false;
  let pageTranslationView = "translation";
  let pageTranslationPriorParagraphs = [];
  let pageTranslationContextUrl = location.href;
  let pageTranslationHighlights = null;
  let pageTranslationStatus = null;
  let pageTranslationCompletionAnnounced = false;
  let pageTranslationPauseAutoExpanded = false;
  let pageTranslationCompletionTimer = null;
  let pageTranslationHighlightFrame = null;
  let pageTranslationHighlightedRecords = [];
  const pageTranslationRecords = new Map();
  const pageTranslationQueue = [];
  const pageTranslationChangedRoots = new Set();
  const pageTranslationRequests = new Map();
  const pageTranslationParagraphIds = new WeakMap();
  let pageTranslationParagraphId = 0;
  let floatingPanelEnabled = true;
  let floatingPanelOffset = defaultFloatingPanelOffset;
  let floatingPanel = null;
  let floatingPanelExpanded = false;
  let floatingPanelCollapseTimer = null;
  let floatingPanelDrag = null;
  let floatingPanelSuppressClick = false;
  let floatingPanelAutoExpanded = false;
  let floatingPanelToastHost = null;
  let floatingPanelToastTimer = null;
  let floatingPanelEnsureTimers = [];
  const staleOverlayObserver = new MutationObserver(handleOverlayMutations);

  document.addEventListener(activationEventName, handleContentScriptActivate, true);
  document.dispatchEvent(new CustomEvent(activationEventName, { detail: instanceKey }));
  removeStaleOverlayHosts();
  staleOverlayObserver.observe(document.documentElement, { childList: true });
  document.addEventListener("mousedown", handleMouseDown, true);
  document.addEventListener("mouseup", handleMouseUp, true);
  document.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("scroll", handleViewportChange, true);
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("pageshow", handlePageShow);
  window.addEventListener("pagehide", handlePageHide);
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.storage.onChanged.addListener(handleStorageChange);

  loadTranslationSettings();

  function handleMouseDown(event) {
    if (floatingPanelExpanded && !isEventInsideFloatingPanel(event)) {
      collapseFloatingPanel();
    }
    if (!overlayHost || overlayHost.contains(event.target)) {
      return;
    }
    if (overlayView === "conversation") {
      return;
    }

    const selection = window.getSelection();
    if (selection?.rangeCount && selection.toString().trim()) {
      const range = selection.getRangeAt(0);
      const inSelection = Array.from(range.getClientRects()).some((rect) => (
        event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom
      ));
      if (inSelection) {
        return;
      }
    }
    closeOverlay();
  }

  function handleKeyDown(event) {
    if (event.key === "Escape" && floatingPanelExpanded) {
      event.stopPropagation();
      collapseFloatingPanel({ focusTab: true });
      return;
    }
    if (event.key === "Escape" && overlayHost) {
      closeOverlay();
    }
  }

  function handleMouseUp(event) {
    if (
      translationEnabled !== true ||
      translationMode !== "selection" ||
      event.button !== 0 ||
      (overlayHost && overlayHost.contains(event.target)) ||
      isEventInsideFloatingPanel(event)
    ) {
      return;
    }

    const selection = window.getSelection();
    const text = selection?.toString().trim() || "";
    if (!text || !/\p{L}/u.test(text) || !selection?.rangeCount) {
      return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      return;
    }

    const explanationContext = getSelectionExplanationContext(range);
    closeOverlay();
    anchorRange = range.cloneRange();
    showSelectionActions(text, explanationContext);
  }

  function startSelectionTranslation(text) {
    translationContent = "";
    translationPhonetic = "";
    const currentRequestId = ++requestId;
    showOverlay("翻译中…");

    let port;
    try {
      port = chrome.runtime.connect({ name: "translation" });
    } catch (error) {
      console.error("Failed to connect to translation service", error);
      reportRuntimeLog("service_connection_error");
      showTranslationError("翻译服务请求失败，请重新加载插件和当前页面");
      return;
    }
    translationPort = port;

    port.onMessage.addListener((message) => {
      if (
        currentRequestId !== requestId ||
        translationPort !== port ||
        !overlayHost
      ) {
        return;
      }

      if (message?.type === "chunk" && typeof message.content === "string") {
        translationContent += message.content;
        showOverlay(translationContent);
      } else if (
        message?.type === "phonetic" &&
        typeof message.content === "string" &&
        isEnglishWord(text)
      ) {
        translationPhonetic = message.content.trim().slice(0, phoneticMaxCharacters);
        updateTranslationPhonetic(translationCard?.dataset.state !== "error");
        repositionOverlay();
      } else if (message?.type === "done") {
        translationPort = null;
        disconnectPort(port);
      } else if (message?.type === "error") {
        const error = message.error || "翻译服务请求失败，请稍后重试";
        translationPort = null;
        disconnectPort(port);
        showTranslationError(error);
      }
    });

    port.onDisconnect.addListener(() => {
      try {
        void chrome.runtime.lastError;
      } catch (error) {
        console.debug("Failed to read translation disconnect error", error);
      }
      if (currentRequestId !== requestId || translationPort !== port) {
        return;
      }
      translationPort = null;
      reportRuntimeLog("service_connection_error");
      showTranslationError("翻译服务连接已中断");
    });

    try {
      port.postMessage({
        type: "translate",
        text
      });
    } catch (error) {
      console.error("Failed to request translation", error);
      reportRuntimeLog("service_connection_error");
      translationPort = null;
      disconnectPort(port);
      showTranslationError("翻译服务请求失败，请重新加载插件和当前页面");
    }
  }

  function isEnglishWord(text) {
    if (typeof text !== "string") {
      return false;
    }
    const candidate = text.trim()
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .replace(/[^\p{L}\p{N}]+$/u, "");
    return englishWordPattern.test(candidate);
  }

  function startExplanationConversation(text, explanationContext) {
    conversation = {
      sourceText: text,
      messages: [{
        role: "user",
        content: JSON.stringify({
          text,
          pageTitle: explanationContext.pageTitle,
          surroundingText: explanationContext.surroundingText
        })
      }],
      inFlight: false,
      pendingQuestion: "",
      draftAnswer: "",
      draftThinking: "",
      draftThinkingState: { open: false, follow: true, scrollTop: 0 },
      thinkingStates: new WeakMap(),
      error: ""
    };
    showConversationDialog();
    requestConversationAnswer();
  }

  function submitConversationQuestion() {
    if (!conversation || conversation.inFlight || conversation.messages.length === 1) {
      return;
    }
    const question = conversationInput.value.trim();
    if (question) {
      requestConversationAnswer(question);
    }
  }

  function requestConversationAnswer(question = "") {
    if (!conversation || conversation.inFlight) {
      return;
    }
    const initialRequest = conversation.messages.length === 1;
    const pendingQuestion = initialRequest ? "" : question.trim();
    if (!initialRequest && !pendingQuestion) {
      return;
    }
    const messages = pendingQuestion
      ? [...conversation.messages, { role: "user", content: pendingQuestion }]
      : [...conversation.messages];
    const currentRequestId = ++requestId;
    conversation.inFlight = true;
    conversation.pendingQuestion = pendingQuestion;
    conversation.draftAnswer = "";
    conversation.draftThinking = "";
    conversation.draftThinkingState = { open: false, follow: true, scrollTop: 0 };
    conversation.error = "";
    renderConversation();

    let port;
    try {
      port = chrome.runtime.connect({ name: "translation" });
    } catch (error) {
      console.error("Failed to connect to explanation service", error);
      reportRuntimeLog("service_connection_error");
      failConversationRequest("解读服务请求失败，请重新加载插件和当前页面");
      return;
    }
    translationPort = port;

    port.onMessage.addListener((message) => {
      if (
        currentRequestId !== requestId ||
        translationPort !== port ||
        !conversation
      ) {
        return;
      }
      if (message?.type === "chunk" && typeof message.content === "string") {
        conversation.draftAnswer += message.content;
        updateDraftMessage();
      } else if (message?.type === "thinking" && typeof message.content === "string") {
        conversation.draftThinking += message.content;
        updateDraftMessage();
      } else if (message?.type === "done") {
        const answer = conversation.draftAnswer.trim();
        if (conversation.pendingQuestion) {
          conversation.messages.push({ role: "user", content: conversation.pendingQuestion });
          conversationInput.value = "";
        }
        const assistantMessage = {
          role: "assistant",
          content: answer,
          thinking: conversation.draftThinking.trim()
        };
        conversation.messages.push(assistantMessage);
        conversation.thinkingStates.set(assistantMessage, conversation.draftThinkingState);
        conversation.pendingQuestion = "";
        conversation.draftAnswer = "";
        conversation.draftThinking = "";
        conversation.draftThinkingState = { open: false, follow: true, scrollTop: 0 };
        conversation.inFlight = false;
        translationPort = null;
        disconnectPort(port);
        renderConversation();
        conversationInput.focus();
      } else if (message?.type === "error") {
        translationPort = null;
        disconnectPort(port);
        failConversationRequest(message.error || "解读服务请求失败，请稍后重试");
      }
    });

    port.onDisconnect.addListener(() => {
      try {
        void chrome.runtime.lastError;
      } catch (error) {
        console.debug("Failed to read explanation disconnect error", error);
      }
      if (currentRequestId !== requestId || translationPort !== port || !conversation) {
        return;
      }
      translationPort = null;
      reportRuntimeLog("service_connection_error");
      failConversationRequest("解读服务连接已中断");
    });

    try {
      port.postMessage({ type: "explain-conversation", messages });
    } catch (error) {
      console.error("Failed to request explanation", error);
      reportRuntimeLog("service_connection_error");
      translationPort = null;
      disconnectPort(port);
      failConversationRequest("解读服务请求失败，请重新加载插件和当前页面");
    }
  }

  function failConversationRequest(error) {
    if (!conversation) {
      return;
    }
    conversation.inFlight = false;
    conversation.error = error;
    renderConversation();
  }

  function getSelectionExplanationContext(range) {
    const paragraphRoot = getPageTranslationParagraphRoot(range.startContainer);
    const paragraphText = paragraphRoot?.textContent || "";
    const prefixRange = document.createRange();
    prefixRange.selectNodeContents(paragraphRoot);
    prefixRange.setEnd(range.startContainer, range.startOffset);
    const selectionOffset = prefixRange.toString().length;
    let start = Math.max(0, selectionOffset - Math.floor(explanationContextMaxCharacters / 2));
    let end = Math.min(paragraphText.length, start + explanationContextMaxCharacters);
    if (end - start < explanationContextMaxCharacters) {
      start = Math.max(0, end - explanationContextMaxCharacters);
    }
    return {
      pageTitle: document.title.trim().slice(0, explanationTitleMaxCharacters),
      surroundingText: paragraphText.slice(start, end).trim()
    };
  }

  function startPageTranslation() {
    if (pageTranslationEnabled) {
      return;
    }

    pageTranslationEnabled = true;
    pageTranslationPaused = false;
    pageTranslationView = "translation";
    pageTranslationStatus = { state: "translating", message: "正在准备整页翻译…" };
    pageTranslationCompletionAnnounced = false;
    pageTranslationPauseAutoExpanded = false;
    pageTranslationPriorParagraphs = [];
    pageTranslationContextUrl = location.href;
    floatingPanelAutoExpanded = true;
    clearTimeout(pageTranslationCompletionTimer);
    pageTranslationCompletionTimer = null;
    pageTranslationSessionId += 1;
    pageTranslationItemId = 0;
    closeOverlay();
    removePageTranslationHighlights();
    pageTranslationObserver = new MutationObserver(handlePageTranslationMutations);
    const observerOptions = {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "open", "contenteditable"]
    };
    pageTranslationObserver.observe(document.documentElement, observerOptions);
    scanPageTranslationSubtree(document.body || document.documentElement);
    if (pageTranslationQueue.length > 0) {
      processPageTranslationQueue();
    } else {
      showPageTranslationIdleState();
    }
    syncFloatingPanelVisibility();
    if (floatingPanel) {
      if (floatingPanelExpanded) {
        floatingPanelAutoExpanded = true;
        syncFloatingPanel();
      } else {
        expandFloatingPanel({ focus: false, auto: true });
      }
    }
  }

  function stopPageTranslation() {
    if (
      !pageTranslationEnabled &&
      pageTranslationRecords.size === 0 &&
      !pageTranslationHighlights &&
      !pageTranslationStatus
    ) {
      return;
    }

    clearTimeout(pageTranslationCompletionTimer);
    pageTranslationCompletionTimer = null;
    pageTranslationEnabled = false;
    pageTranslationPaused = false;
    pageTranslationSessionId += 1;
    pageTranslationProcessing = false;
    clearTimeout(pageTranslationScanTimer);
    pageTranslationScanTimer = null;
    pageTranslationChangedRoots.clear();
    if (pageTranslationObserver) {
      pageTranslationObserver.disconnect();
      pageTranslationObserver = null;
    }
    for (const cancelRequest of pageTranslationRequests.values()) {
      cancelRequest();
    }
    pageTranslationQueue.length = 0;
    for (const [node, record] of pageTranslationRecords) {
      if (
        node.isConnected &&
        node.nodeValue !== record.originalValue &&
        node.nodeValue === getPageTranslationDisplayedValue(record)
      ) {
        node.nodeValue = record.originalValue;
      }
    }
    pageTranslationRecords.clear();
    pageTranslationView = "translation";
    pageTranslationPriorParagraphs = [];
    pageTranslationStatus = null;
    pageTranslationCompletionAnnounced = false;
    pageTranslationPauseAutoExpanded = false;
    floatingPanelAutoExpanded = false;
    removePageTranslationHighlights();
    syncFloatingPanel();
  }

  function cancelPageTranslation() {
    translationMode = defaultTranslationMode;
    stopPageTranslation();
    syncFloatingPanelVisibility();
    scheduleFloatingPanelCollapse();
  }

  function getPageTranslationDisplayedValue(record, view = pageTranslationView) {
    const hasTranslation = typeof record.translatedValue === "string" &&
      (record.status === "translated" || record.status === "translating");
    return view === "translation" && hasTranslation
      ? record.translatedValue
      : record.originalValue;
  }

  function setPageTranslationView(view) {
    const nextView = view === "original" ? "original" : "translation";
    if (!pageTranslationEnabled || nextView === pageTranslationView) {
      return;
    }

    const anchor = capturePageTranslationScrollAnchor();
    const previousView = pageTranslationView;
    pageTranslationView = nextView;
    floatingPanelAutoExpanded = false;
    for (const [node, record] of pageTranslationRecords) {
      if (
        !node.isConnected ||
        node.nodeValue !== getPageTranslationDisplayedValue(record, previousView)
      ) {
        continue;
      }
      const nextValue = getPageTranslationDisplayedValue(record, nextView);
      if (node.nodeValue !== nextValue) {
        node.nodeValue = nextValue;
      }
    }
    syncFloatingPanel();
    announceFloatingPanel(`当前显示${pageTranslationView === "original" ? "原文" : "译文"}`);
    updatePageTranslationHighlights();
    restorePageTranslationScrollAnchor(anchor);
  }

  function capturePageTranslationScrollAnchor() {
    const viewportTop = 8;
    let anchor = null;
    const seen = new Set();
    for (const record of pageTranslationRecords.values()) {
      const element = record.paragraphRoot;
      if (!element?.isConnected || seen.has(element)) {
        continue;
      }
      seen.add(element);
      const rect = element.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) {
        continue;
      }
      const style = getComputedStyle(element);
      if (style.position === "fixed" || style.position === "sticky") {
        continue;
      }
      const distance = Math.abs(rect.top - viewportTop);
      if (!anchor || distance < anchor.distance) {
        anchor = { element, top: rect.top, distance };
      }
    }
    return anchor;
  }

  function restorePageTranslationScrollAnchor(anchor) {
    if (!anchor || !anchor.element.isConnected) {
      return;
    }
    const top = anchor.element.getBoundingClientRect().top;
    const delta = top - anchor.top;
    if (Math.abs(delta) < 1) {
      return;
    }
    window.scrollBy({ top: delta, left: 0, behavior: "instant" });
  }

  function handleViewportChange() {
    repositionOverlay();
    positionFloatingPanel();
    if (pageTranslationHighlights && pageTranslationHighlightFrame === null) {
      pageTranslationHighlightFrame = requestAnimationFrame(() => {
        pageTranslationHighlightFrame = null;
        updatePageTranslationHighlights();
      });
    }
  }

  function handlePageHide() {
    translationMode = defaultTranslationMode;
    closeOverlay();
    stopPageTranslation();
    syncFloatingPanelVisibility();
  }

  function handlePageShow(event) {
    if (!active || !event.persisted) {
      return;
    }
    syncFloatingPanelVisibility();
    scheduleFloatingPanelEnsure();
  }

  function scanPageTranslationSubtree(root) {
    if (
      !pageTranslationEnabled ||
      !root.isConnected
    ) {
      return;
    }

    if (root.nodeType === Node.TEXT_NODE) {
      collectPageTranslationNode(root, isRenderedTranslatableNode);
    } else {
      if (root.nodeType !== Node.ELEMENT_NODE || root.closest(`[${overlayAttribute}], ${pageTranslationExcludedSelector}`)) {
        return;
      }
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            if (node.nodeType === Node.TEXT_NODE) {
              return NodeFilter.FILTER_ACCEPT;
            }
            return node.matches(`[${overlayAttribute}], ${pageTranslationExcludedSelector}`)
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_SKIP;
          }
        }
      );
      let node;
      while ((node = walker.nextNode())) {
        collectPageTranslationNode(node, isRenderedTranslatableNode);
      }
    }
  }

  function flushPageTranslationChanges() {
    pageTranslationScanTimer = null;
    if (!pageTranslationEnabled) {
      return;
    }
    const roots = new Set(pageTranslationChangedRoots);
    pageTranslationChangedRoots.clear();
    for (const root of roots) {
      let ancestor = root.parentElement;
      while (ancestor && !roots.has(ancestor)) {
        ancestor = ancestor.parentElement;
      }
      if (!ancestor) {
        scanPageTranslationSubtree(root);
      }
    }
    if (pageTranslationPaused) {
      showPageTranslationIdleState();
    } else if (pageTranslationQueue.length > 0) {
      processPageTranslationQueue();
    } else if (!pageTranslationProcessing) {
      showPageTranslationIdleState();
    }
  }

  function collectPageTranslationNode(node, isTranslatableNode) {
    if (pageTranslationRecords.has(node) || !isTranslatableNode(node)) {
      return;
    }

    const originalValue = node.nodeValue;
    const sourceText = originalValue.trim();
    const record = {
      id: String(++pageTranslationItemId),
      node,
      originalValue,
      sourceText,
      status: "waiting"
    };
    record.paragraphRoot = getPageTranslationParagraphRoot(node);
    if (!pageTranslationParagraphIds.has(record.paragraphRoot)) {
      pageTranslationParagraphIds.set(record.paragraphRoot, String(++pageTranslationParagraphId));
    }
    record.paragraphId = pageTranslationParagraphIds.get(record.paragraphRoot);
    pageTranslationRecords.set(node, record);
    pageTranslationQueue.push(record);
  }

  function getPageTranslationParagraphRoot(node) {
    let parent = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (parent.parentElement && parent !== document.body) {
      if (!["inline", "contents"].includes(getComputedStyle(parent).display)) {
        break;
      }
      parent = parent.parentElement;
    }
    return parent;
  }

  function getPageTranslationParagraphContext(paragraphRoot) {
    const walker = document.createTreeWalker(paragraphRoot, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) {
          return NodeFilter.FILTER_ACCEPT;
        }
        return node.matches(`${pageTranslationExcludedSelector}, [${overlayAttribute}]`) ||
          !["inline", "contents"].includes(getComputedStyle(node).display)
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
    });
    const fragments = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!isRenderedTranslatableNode(node, false)) {
        continue;
      }
      const record = pageTranslationRecords.get(node);
      fragments.push({
        node,
        text: record && node.nodeValue === record.translatedValue ? record.originalValue : node.nodeValue
      });
    }
    return fragments;
  }

  function isRenderedTranslatableNode(node, requireLetters = true) {
    const parent = node.parentElement;
    const text = node.nodeValue.trim();
    const pre = parent.closest("pre");
    if (
      !node.isConnected ||
      !parent ||
      (requireLetters && (!text || !/\p{L}/u.test(text))) ||
      (pre && !isProsePreElement(pre)) ||
      parent.closest(pageTranslationExcludedSelector) ||
      parent.closest(`[${overlayAttribute}]`) ||
      parent.closest('[aria-hidden="true"]') ||
      parent.isContentEditable
    ) {
      return false;
    }

    const style = getComputedStyle(parent);
    if (
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }

    for (let ancestor = parent; ancestor; ancestor = ancestor.parentElement) {
      const ancestorStyle = ancestor === parent ? style : getComputedStyle(ancestor);
      if (
        ancestorStyle.display === "none" ||
        ancestorStyle.contentVisibility === "hidden" ||
        Number.parseFloat(ancestorStyle.opacity) === 0
      ) {
        return false;
      }
      if (ancestor.tagName === "DETAILS" && !ancestor.open) {
        const summary = ancestor.querySelector(":scope > summary");
        if (!summary?.contains(parent)) {
          return false;
        }
      }
    }

    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).some((rect) => (
      rect.width > 0 && rect.height > 0
    ));
  }

  function isProsePreElement(pre) {
    if (pre.querySelector("code")) {
      return false;
    }
    const className = typeof pre.className === "string" ? pre.className : "";
    if (/(language-|highlight|hljs|syntaxhighlight|codehilite)/i.test(className)) {
      return false;
    }
    const text = (pre.textContent || "").slice(0, 6000);
    if (!text.trim()) {
      return false;
    }
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters / text.length < 0.5) {
      return false;
    }
    const symbols = (text.match(/[{}[\]<>=;|\\^~`$%#@*&]/gu) || []).length;
    if (symbols / text.length > 0.02) {
      return false;
    }
    return /\.\s|\n\s*\n|[。！？]/.test(text);
  }

  function handlePageTranslationMutations(mutations) {
    if (!pageTranslationEnabled) {
      return;
    }

    for (const mutation of mutations) {
      if (mutation.type === "characterData") {
        const record = pageTranslationRecords.get(mutation.target);
        if (record && mutation.target.nodeValue === getPageTranslationDisplayedValue(record)) {
          continue;
        }
        pageTranslationRecords.delete(mutation.target);
        pageTranslationChangedRoots.add(mutation.target);
      } else if (mutation.type === "childList") {
        for (const node of mutation.removedNodes) {
          removePageTranslationSubtreeRecords(node);
        }
        for (const node of mutation.addedNodes) {
          pageTranslationChangedRoots.add(node);
        }
      } else if (mutation.type === "attributes") {
        pageTranslationChangedRoots.add(mutation.target);
      }
    }
    if (pageTranslationChangedRoots.size > 0 && pageTranslationScanTimer === null) {
      pageTranslationScanTimer = setTimeout(flushPageTranslationChanges, pageTranslationScanDelay);
    }
  }

  function removePageTranslationSubtreeRecords(root) {
    if (root.isConnected) {
      return;
    }

    if (root.nodeType === Node.TEXT_NODE) {
      const record = pageTranslationRecords.get(root);
      if (record && root.nodeValue === record.translatedValue) {
        root.nodeValue = record.originalValue;
      }
      pageTranslationRecords.delete(root);
      return;
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.isConnected) {
        continue;
      }
      const record = pageTranslationRecords.get(node);
      if (record && node.nodeValue === record.translatedValue) {
        node.nodeValue = record.originalValue;
      }
      pageTranslationRecords.delete(node);
    }
  }

  async function processPageTranslationQueue() {
    if (pageTranslationProcessing || !pageTranslationEnabled || pageTranslationPaused) {
      return;
    }

    pageTranslationProcessing = true;
    const sessionId = pageTranslationSessionId;
    try {
      while (
        pageTranslationEnabled && !pageTranslationPaused &&
        sessionId === pageTranslationSessionId
      ) {
        const units = buildPageTranslationUnits();
        const pendingUnits = units.filter((unit) => unit.pending);
        if (pendingUnits.length === 0) {
          break;
        }

        const documentPayload = buildPageTranslationDocument(units);
        const unitById = new Map(units.map((unit) => [unit.id, unit]));
        const chunks = planPageTranslationChunks(pendingUnits);
        let batchStatus = "正在请求";
        let activeRecords = new Set();
        const showProgress = () => {
          const progress = getPageTranslationParagraphProgress();
          const remaining = Math.max(0, progress.total - progress.translated - progress.failed);
          const failedText = progress.failed > 0 ? ` · 失败 ${progress.failed} 段` : "";
          showPageTranslationFeedback(
            "translating",
            `${batchStatus} · 已翻译 ${progress.translated}/${progress.total} 段 · 待处理 ${remaining} 段${failedText}`,
            Array.from(activeRecords)
          );
        };

        for (const chunk of chunks) {
          if (
            !pageTranslationEnabled || pageTranslationPaused ||
            sessionId !== pageTranslationSessionId
          ) {
            return;
          }

          activeRecords = new Set(chunk.flatMap((unit) => unit.records));
          for (const unit of chunk) {
            for (const record of unit.records) {
              if (pageTranslationRecords.get(record.node) === record) {
                record.status = "translating";
              }
            }
          }
          batchStatus = "正在请求";
          showProgress();

          await translatePageUnits(
            documentPayload,
            chunk,
            unitById,
            sessionId,
            () => {
              showProgress();
            },
            () => {
              batchStatus = "正在补译";
              showProgress();
            }
          );
        }

        activeRecords = new Set();
        if (!hasPageTranslationPendingUnits()) {
          break;
        }
      }
    } catch (error) {
      if (
        pageTranslationEnabled && sessionId === pageTranslationSessionId &&
        error.message !== "CANCELED"
      ) {
        pageTranslationPaused = true;
        markPendingPageTranslationUnitsFailed();
        console.error("Failed to translate page content", error);
        const errorCode = error.code || error.message;
        const logEvent = errorCode === "PAGE_MISSING_UNITS"
          ? "page_translation_missing"
          : errorCode === "PAGE_CONTENT_CHANGED"
            ? "page_translation_content_changed"
            : ["INVALID_PAGE_RESPONSE", "PAGE_RESPONSE_INVALID"].includes(errorCode)
              ? "page_translation_format_invalid"
              : "page_translation_failed";
        try {
          sessionStorage.setItem("dailyTranslateLastPageError", JSON.stringify({
            code: errorCode,
            message: String(error.message || "").slice(0, 500),
            at: new Date().toISOString()
          }));
        } catch {
          // Diagnostics only.
        }
        reportRuntimeLog(logEvent, {
          code: errorCode,
          detail: String(error.details?.providerError || error.message || "").slice(0, 200)
        });
      }
    } finally {
      if (sessionId === pageTranslationSessionId) {
        pageTranslationProcessing = false;
        showPageTranslationIdleState();
      }
    }
  }

  function comparePageTranslationRecords(left, right) {
    const position = left.node.compareDocumentPosition(right.node);
    if (position & Node.DOCUMENT_POSITION_PRECEDING) {
      return 1;
    }
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
      return -1;
    }
    return 0;
  }

  function getPageTranslationUnitKind(root) {
    const tag = root?.tagName?.toLowerCase() || "";
    if (/^h[1-6]$/.test(tag)) {
      return "heading";
    }
    if (tag === "li" || tag === "dt" || tag === "dd") {
      return "list-item";
    }
    if (tag === "td" || tag === "th") {
      return "table-cell";
    }
    if (tag === "figcaption" || tag === "caption") {
      return "caption";
    }
    return "paragraph";
  }

  function getPageTranslationRegion(root) {
    const region = root?.closest?.(
      "main, article, aside, nav, header, footer, [role='main'], [role='navigation'], [role='complementary'], [role='contentinfo']"
    );
    if (!region) {
      return "main";
    }
    return (region.getAttribute("role") || region.tagName || "main").toLowerCase();
  }

  function buildPageTranslationUnits() {
    const groups = new Map();
    for (const [node, record] of pageTranslationRecords) {
      if (
        !node.isConnected ||
        !record.paragraphRoot?.isConnected ||
        node.nodeValue !== getPageTranslationDisplayedValue(record) ||
        !isRenderedTranslatableNode(node, false)
      ) {
        continue;
      }
      let group = groups.get(record.paragraphRoot);
      if (!group) {
        group = {
          root: record.paragraphRoot,
          paragraphId: record.paragraphId || record.id,
          records: []
        };
        groups.set(record.paragraphRoot, group);
      }
      group.records.push(record);
    }

    const units = [];
    for (const group of groups.values()) {
      group.records.sort(comparePageTranslationRecords);
      const kind = getPageTranslationUnitKind(group.root);
      const sourceText = group.records.map((record) => record.originalValue).join("").trim();
      const splitThreshold = group.records.length > 1
        ? pageTranslationMultiFragmentSplitThreshold
        : pageTranslationSegmentThreshold;
      if (sourceText.length <= splitThreshold) {
        units.push(makePageTranslationWindowUnit(group, kind, group.records.map((record) => ({
          id: `f${record.id}`,
          text: record.sourceText,
          record
        })), null));
        continue;
      }

      const pieces = [];
      for (const record of group.records) {
        if (record.sourceText.length > pageTranslationSegmentMax) {
          getPageTranslationWindows(record).forEach((segment, index) => {
            pieces.push({
              id: `f${record.id}:${index + 1}`,
              text: segment.text,
              record,
              segmentIndex: index
            });
          });
        } else {
          pieces.push({ id: `f${record.id}`, text: record.sourceText, record });
        }
      }
      const windows = packPageTranslationPieces(pieces);
      const groupUnits = windows.map((window, index) => makePageTranslationWindowUnit(
        group,
        kind,
        window,
        { index: index + 1, total: windows.length }
      ));
      for (let index = 1; index < groupUnits.length; index += 1) {
        groupUnits[index].previousId = groupUnits[index - 1].id;
      }
      units.push(...groupUnits);
    }
    units.sort((left, right) => comparePageTranslationRecords(left.records[0], right.records[0]));
    return units;
  }

  function packPageTranslationPieces(pieces) {
    const windows = [];
    let current = [];
    let characters = 0;
    for (const piece of pieces) {
      if (current.length > 0 && characters + piece.text.length > pageTranslationSegmentMax) {
        windows.push(current);
        current = [];
        characters = 0;
      }
      current.push(piece);
      characters += piece.text.length;
    }
    if (current.length > 0) {
      windows.push(current);
    }
    return windows;
  }

  function getPageTranslationPieceStatus(piece) {
    if (piece.segmentIndex !== undefined) {
      return piece.record.segments?.[piece.segmentIndex]?.status || "waiting";
    }
    return piece.record.status;
  }

  function makePageTranslationWindowUnit(group, kind, pieces, part) {
    const records = [];
    for (const piece of pieces) {
      if (!records.includes(piece.record)) {
        records.push(piece.record);
      }
    }
    const statuses = pieces.map(getPageTranslationPieceStatus);
    return {
      id: part ? `u${group.paragraphId}:${part.index}` : `u${group.paragraphId}`,
      paragraphId: group.paragraphId,
      kind,
      root: group.root,
      records,
      pieces,
      fragments: pieces,
      part,
      sourceText: pieces.map((piece) => piece.text).join(""),
      pending: statuses.some((status) => status === "waiting" || status === "translating"),
      translated: statuses.every((status) => status === "translated"),
      failed: statuses.some((status) => status === "failed")
    };
  }

  function getPageTranslationWindowText(unit) {
    let text = "";
    for (const piece of unit.pieces) {
      if (piece.segmentIndex !== undefined) {
        const segment = piece.record.segments?.[piece.segmentIndex];
        if (segment?.status !== "translated" || typeof segment.translation !== "string") {
          return null;
        }
        text += segment.translation;
      } else {
        if (piece.record.status !== "translated" || typeof piece.record.translatedValue !== "string") {
          return null;
        }
        text += piece.record.translatedValue;
      }
    }
    return text;
  }

  function buildPageTranslationDocument(units) {
    const title = document.title.trim().slice(0, 200);
    const sections = [];
    let current = null;
    for (const unit of units) {
      const region = getPageTranslationRegion(unit.root);
      if (!current || (unit.kind === "heading" && current.units.length > 0)) {
        current = {
          id: `s${sections.length + 1}`,
          path: [title, unit.kind === "heading" ? unit.sourceText : ""].filter(Boolean).slice(0, 8),
          region,
          units: []
        };
        sections.push(current);
      }
      if (unit.kind === "heading" && current.units.length === 0) {
        current.path = [title, unit.sourceText].filter(Boolean).slice(0, 8);
        current.region = region;
      }
      current.units.push(unit);
    }

    return {
      title,
      sections: sections.map((section) => ({
        id: section.id,
        path: section.path,
        region: section.region,
        units: section.units.map((unit) => {
          const payload = { id: unit.id, kind: unit.kind };
          if (unit.part) {
            payload.part = unit.part;
          }
          if (unit.fragments.length === 1) {
            payload.text = unit.fragments[0].text;
          } else {
            payload.fragments = unit.fragments.map((fragment) => ({
              id: fragment.id,
              text: fragment.text
            }));
          }
          return payload;
        })
      }))
    };
  }

  function planPageTranslationChunks(units) {
    const pending = units.filter((unit) => unit.pending);
    if (pending.length === 0) {
      return [];
    }
    const nearViewport = new Set();
    for (const unit of pending) {
      if (isPageTranslationUnitNearViewport(unit)) {
        nearViewport.add(unit.paragraphId);
      }
    }
    const queues = [[], []];
    for (const unit of pending) {
      queues[nearViewport.has(unit.paragraphId) ? 0 : 1].push(unit);
    }
    const chunks = [];
    for (const queue of queues) {
      let index = 0;
      while (index < queue.length) {
        const budget = pageTranslationChunkRampCharacters[
          Math.min(chunks.length, pageTranslationChunkRampCharacters.length - 1)
        ];
        const chunk = [];
        let characters = 0;
        while (index < queue.length && chunk.length < pageTranslationRequestMaxUnits) {
          const unit = queue[index];
          const unitCharacters = unit.fragments.reduce(
            (total, fragment) => total + fragment.text.length,
            0
          );
          if (chunk.length > 0 && characters + unitCharacters > budget) {
            break;
          }
          chunk.push(unit);
          characters += unitCharacters;
          index += 1;
        }
        if (chunk.length > 0) {
          chunks.push(chunk);
        }
      }
    }
    return chunks;
  }

  function isPageTranslationUnitNearViewport(unit) {
    const root = unit.root;
    if (!root?.isConnected) {
      return false;
    }
    const rect = root.getBoundingClientRect();
    return rect.bottom > -240 && rect.top < window.innerHeight + 240;
  }

  function hasPageTranslationPendingUnits() {
    return buildPageTranslationUnits().some((unit) => unit.pending);
  }

  function getPageTranslationParagraphProgress() {
    const groups = new Map();
    for (const [node, record] of pageTranslationRecords) {
      if (!node.isConnected) {
        continue;
      }
      const key = record.paragraphId || record.id;
      const entry = groups.get(key) || { total: 0, done: 0, failed: 0 };
      entry.total += 1;
      if (record.status === "translated") {
        entry.done += 1;
      } else if (record.status === "failed" || record.segmentFailures > 0) {
        entry.failed += 1;
      }
      groups.set(key, entry);
    }
    let translated = 0;
    let failed = 0;
    for (const entry of groups.values()) {
      if (entry.done === entry.total) {
        translated += 1;
      } else if (entry.done + entry.failed === entry.total && entry.failed > 0) {
        failed += 1;
      }
    }
    return { total: groups.size, translated, failed };
  }

  function getPageTranslationWindows(record) {
    if (Array.isArray(record.segments) && record.segments.length > 0) {
      return record.segments;
    }
    record.segments = splitPageTranslationText(record.sourceText).map((range) => ({
      start: range.start,
      end: range.end,
      text: record.sourceText.slice(range.start, range.end),
      status: "waiting",
      translation: null
    }));
    return record.segments;
  }

  function splitPageTranslationText(text) {
    const length = text.length;
    const ranges = [];
    const breaks = getPageTranslationBreaks(text);
    let cursor = 0;
    let start = 0;
    while (length - start > pageTranslationSegmentMax) {
      const limit = start + pageTranslationSegmentMax;
      const minimum = start + pageTranslationSegmentTarget;
      while (cursor < breaks.length && breaks[cursor].index <= start) {
        cursor += 1;
      }
      let chosen = -1;
      let bestWeight = -1;
      for (let probe = cursor; probe < breaks.length && breaks[probe].index <= limit; probe += 1) {
        const entry = breaks[probe];
        if (entry.index > minimum && entry.weight >= bestWeight) {
          bestWeight = entry.weight;
          chosen = entry.index;
        }
      }
      if (chosen <= minimum) {
        chosen = limit;
      }
      ranges.push({ start, end: chosen });
      start = chosen;
    }
    if (start < length) {
      ranges.push({ start, end: length });
    }
    if (ranges.length > 1) {
      const tail = ranges[ranges.length - 1];
      if (tail.end - tail.start < pageTranslationSegmentTarget / 3) {
        ranges[ranges.length - 2].end = tail.end;
        ranges.pop();
      }
    }
    return ranges;
  }

  function getPageTranslationBreaks(text) {
    const breaks = [];
    const length = text.length;
    for (let index = 0; index < length; index += 1) {
      const char = text[index];
      if (char === "\n") {
        let end = index + 1;
        while (end < length && /\s/.test(text[end])) {
          end += 1;
        }
        const blank = /\n[ \t\r]*\n/.test(text.slice(index, end + 1));
        breaks.push({ index: Math.min(end, length), weight: blank ? 3 : 1 });
        index = end - 1;
        continue;
      }
      if (char === "." || char === "!" || char === "?" || char === "。" || char === "！" || char === "？") {
        let end = index + 1;
        while (end < length && /["'”’)\]】」』]/.test(text[end])) {
          end += 1;
        }
        if (end >= length || /\s/.test(text[end])) {
          let tail = end;
          while (tail < length && /[ \t]/.test(text[tail])) {
            tail += 1;
          }
          breaks.push({ index: Math.min(tail, length), weight: 2 });
          index = tail - 1;
        }
      }
    }
    return breaks;
  }

  function buildSegmentedValue(record) {
    const offset = record.originalValue.indexOf(record.sourceText);
    const start = offset >= 0 ? offset : 0;
    const end = start + record.sourceText.length;
    let body = "";
    for (const segment of record.segments || []) {
      body += segment.status === "translated" && typeof segment.translation === "string"
        ? segment.translation
        : record.sourceText.slice(segment.start, segment.end);
    }
    return `${record.originalValue.slice(0, start)}${body}${record.originalValue.slice(end)}`;
  }

  function refreshSegmentRecordStatus(record) {
    const segments = record.segments || [];
    if (segments.length === 0) {
      return;
    }
    record.translatedValue = buildSegmentedValue(record);
    const done = segments.filter((segment) => segment.status === "translated").length;
    const failed = segments.filter((segment) => segment.status === "failed").length;
    record.segmentFailures = failed;
    if (done === segments.length) {
      record.status = "translated";
    } else if (done > 0) {
      record.status = "translating";
    } else if (failed > 0) {
      record.status = "failed";
    } else {
      record.status = "waiting";
    }
  }

  function markPageTranslationUnitFailed(unit) {
    for (const piece of unit.pieces) {
      const record = piece.record;
      if (piece.segmentIndex !== undefined) {
        const segment = record.segments?.[piece.segmentIndex];
        if (segment && segment.status !== "translated") {
          segment.status = "failed";
          refreshSegmentRecordStatus(record);
        }
        continue;
      }
      if (pageTranslationRecords.get(record.node) === record && record.status !== "translated") {
        record.status = "failed";
      }
    }
  }

  const pageTranslationFatalErrorCodes = new Set([
    "CONFIG_MISSING",
    "INVALID_PROVIDER",
    "INVALID_MODEL_PARAMETERS",
    "INVALID_URL",
    "SETTINGS_READ_FAILED"
  ]);

  function markPendingPageTranslationUnitsFailed() {
    let failed = 0;
    for (const unit of buildPageTranslationUnits()) {
      if (unit.translated) {
        continue;
      }
      failed += 1;
      markPageTranslationUnitFailed(unit);
    }
    return failed;
  }

  async function translatePageUnits(
    documentPayload,
    units,
    unitById,
    sessionId,
    onApplied,
    onRetry,
    depth = 0
  ) {
    let remaining = units;
    for (let attempt = 0; attempt < 2 && remaining.length > 0; attempt += 1) {
      if (attempt > 0 || depth > 0) {
        onRetry();
      }
      try {
        const result = await requestPageTranslationChunk(
          documentPayload,
          remaining,
          unitById,
          sessionId,
          onApplied
        );
        remaining = remaining.filter((unit) => result.missing.includes(unit.id));
      } catch (error) {
        const errorCode = error.code || error.message;
        if (errorCode === "CANCELED" || pageTranslationFatalErrorCodes.has(errorCode)) {
          throw error;
        }
        const appliedIds = new Set(error.appliedIds || []);
        remaining = remaining.filter((unit) => !appliedIds.has(unit.id));
        if (remaining.length === 0) {
          return;
        }
        break;
      }
    }
    if (remaining.length === 0) {
      return;
    }
    if (depth >= 4 || remaining.length === 1) {
      for (const unit of remaining) {
        markPageTranslationUnitFailed(unit);
      }
      return;
    }
    onRetry();
    const midpoint = Math.ceil(remaining.length / 2);
    await translatePageUnits(
      documentPayload,
      remaining.slice(0, midpoint),
      unitById,
      sessionId,
      onApplied,
      onRetry,
      depth + 1
    );
    await translatePageUnits(
      documentPayload,
      remaining.slice(midpoint),
      unitById,
      sessionId,
      onApplied,
      onRetry,
      depth + 1
    );
  }

  function parsePageResponseItems(content) {
    const lines = content.split("\n").filter((line) => !line.trim().startsWith("```"));
    const normalized = lines.join("\n").trim();
    if (!normalized) {
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(normalized);
    } catch {
      return null;
    }
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (parsed && typeof parsed === "object") {
      for (const key of ["items", "translations", "units", "results"]) {
        if (Array.isArray(parsed[key])) {
          return parsed[key];
        }
      }
      if (typeof parsed.id === "string") {
        return [parsed];
      }
    }
    return null;
  }

  function requestPageTranslationChunk(documentPayload, units, unitById, sessionId, onProgress) {
    return new Promise((resolve, reject) => {
      let port;
      let fullContent = "";
      let settled = false;
      let appliedCount = 0;
      const requestedIds = new Set(units.map((unit) => unit.id));
      const appliedIds = new Set();

      const finish = (error, result) => {
        if (settled) {
          return;
        }
        settled = true;
        pageTranslationRequests.delete(port);
        disconnectPort(port);
        if (error) {
          error.appliedIds = Array.from(appliedIds);
          error.appliedCount = appliedCount;
          reject(error);
        } else {
          resolve(result);
        }
      };

      const applyPageResponseValue = (raw) => {
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new Error("INVALID_PAGE_RESPONSE");
        }
        let items = null;
        if (Array.isArray(parsed)) {
          items = parsed;
        } else if (parsed && typeof parsed === "object") {
          for (const key of ["items", "translations", "units", "results"]) {
            if (Array.isArray(parsed[key])) {
              items = parsed[key];
              break;
            }
          }
          if (!items && typeof parsed.id === "string") {
            items = [parsed];
          }
        }
        if (!items) {
          return;
        }
        for (const item of items) {
          if (
            !item ||
            typeof item !== "object" ||
            Array.isArray(item) ||
            typeof item.id !== "string" ||
            appliedIds.has(item.id)
          ) {
            continue;
          }
          const count = applyPageTranslationItem(item, unitById, requestedIds, appliedIds);
          if (count > 0) {
            appliedCount += count;
            onProgress(count);
          }
        }
      };

      const extractPageJsonValues = (content) => {
        const values = [];
        let start = -1;
        let depth = 0;
        let inString = false;
        let escape = false;
        for (let index = 0; index < content.length; index += 1) {
          const char = content[index];
          if (start < 0) {
            if (char !== "{" && char !== "[") {
              continue;
            }
            start = index;
            depth = 0;
            inString = false;
            escape = false;
          }
          if (inString) {
            if (escape) {
              escape = false;
            } else if (char === "\\") {
              escape = true;
            } else if (char === '"') {
              inString = false;
            }
          } else if (char === '"') {
            inString = true;
          } else if (char === "{" || char === "[") {
            depth += 1;
          } else if (char === "}" || char === "]") {
            depth -= 1;
            if (depth === 0) {
              values.push(content.slice(start, index + 1));
              start = -1;
            }
          }
        }
        return { values, incomplete: start >= 0 };
      };

      const applyPageContent = (content) => {
        const { values, incomplete } = extractPageJsonValues(content);
        for (const value of values) {
          applyPageResponseValue(value);
        }
        return incomplete;
      };

      const handleDone = () => {
        let incomplete;
        try {
          incomplete = applyPageContent(fullContent);
        } catch (error) {
          finish(error);
          return;
        }
        if (incomplete) {
          finish(new Error("INVALID_PAGE_RESPONSE"));
          return;
        }
        finish(null, {
          appliedIds: Array.from(appliedIds),
          appliedCount,
          missing: units.map((unit) => unit.id).filter((id) => !appliedIds.has(id))
        });
      };

      try {
        port = chrome.runtime.connect({ name: "translation" });
      } catch (error) {
        reportRuntimeLog("service_connection_error");
        reject(error);
        return;
      }
      pageTranslationRequests.set(port, () => finish(new Error("CANCELED")));

      port.onMessage.addListener((message) => {
        if (settled || sessionId !== pageTranslationSessionId) {
          return;
        }
        if (message?.type === "page-chunk" && typeof message.content === "string") {
          fullContent += message.content;
          try {
            applyPageContent(fullContent);
          } catch (error) {
            finish(error);
          }
        } else if (message?.type === "page-done") {
          handleDone();
        } else if (message?.type === "error") {
          const error = new Error(message.error || "翻译服务请求失败");
          error.code = message.code || "";
          finish(error);
        }
      });

      port.onDisconnect.addListener(() => {
        try {
          void chrome.runtime.lastError;
        } catch (error) {
          console.debug("Failed to read page translation disconnect error", error);
        }
        if (!settled) {
          finish(new Error("翻译服务连接已中断"));
        }
      });

      try {
        const carry = {};
        for (const unit of units) {
          if (!unit.part || !unit.previousId) {
            continue;
          }
          const previous = unitById.get(unit.previousId);
          const previousText = previous ? getPageTranslationWindowText(previous) : null;
          if (typeof previousText !== "string" || !previousText) {
            continue;
          }
          carry[unit.id] = {
            previousSource: previous.sourceText.slice(-400),
            previousTranslation: previousText.slice(-400)
          };
        }
        port.postMessage({
          type: "translate-page",
          document: documentPayload,
          translate: units.map((unit) => unit.id),
          ...(Object.keys(carry).length > 0 ? { carry } : {})
        });
      } catch (error) {
        reportRuntimeLog("service_connection_error");
        finish(error);
      }
    });
  }

  function applyPageTranslationItem(item, unitById, requestedIds, appliedIds) {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof item.id !== "string"
    ) {
      throw new Error("INVALID_PAGE_RESPONSE");
    }
    if (!requestedIds.has(item.id)) {
      return 0;
    }
    if (appliedIds.has(item.id)) {
      throw new Error("INVALID_PAGE_RESPONSE");
    }
    const unit = unitById.get(item.id);
    if (!unit) {
      throw new Error("INVALID_PAGE_RESPONSE");
    }

    const getText = (value) => {
      if (typeof value === "string" && value.trim()) {
        return value;
      }
      if (value && typeof value === "object") {
        const text = typeof value.text === "string" ? value.text : value.translation;
        if (typeof text === "string" && text.trim()) {
          return text;
        }
      }
      return null;
    };

    const translations = new Map();
    if (unit.pieces.length === 1) {
      let text = getText(item.text) || getText(item.translation);
      if (!text && Array.isArray(item.fragments) && item.fragments.length === 1) {
        const fragment = item.fragments[0];
        if (!fragment || (typeof fragment.id === "string" && fragment.id !== unit.pieces[0].id)) {
          throw new Error("INVALID_PAGE_RESPONSE");
        }
        text = getText(fragment);
      }
      if (!text && item.fragments && typeof item.fragments === "object" && !Array.isArray(item.fragments)) {
        text = getText(item.fragments[unit.pieces[0].id]);
      }
      if (!text) {
        throw new Error("INVALID_PAGE_RESPONSE");
      }
      translations.set(unit.pieces[0].id, text);
    } else {
      let values = null;
      if (Array.isArray(item.fragments)) {
        if (item.fragments.length !== unit.pieces.length) {
          throw new Error("INVALID_PAGE_RESPONSE");
        }
        values = item.fragments.map((fragment, index) => {
          if (
            fragment &&
            typeof fragment === "object" &&
            typeof fragment.id === "string" &&
            fragment.id !== unit.pieces[index].id
          ) {
            return null;
          }
          return getText(fragment);
        });
      } else if (item.fragments && typeof item.fragments === "object") {
        values = unit.pieces.map((piece) => getText(item.fragments[piece.id]));
      } else {
        throw new Error("INVALID_PAGE_RESPONSE");
      }
      if (values.some((value) => !value)) {
        throw new Error("INVALID_PAGE_RESPONSE");
      }
      for (let index = 0; index < unit.pieces.length; index += 1) {
        translations.set(unit.pieces[index].id, values[index]);
      }
    }

    for (const piece of unit.pieces) {
      const record = piece.record;
      if (
        pageTranslationRecords.get(record.node) !== record ||
        !record.node.isConnected ||
        record.node.nodeValue !== getPageTranslationDisplayedValue(record)
      ) {
        throw new Error("PAGE_CONTENT_CHANGED");
      }
      if (piece.segmentIndex !== undefined) {
        const segment = record.segments?.[piece.segmentIndex];
        if (!segment || segment.status === "translated") {
          throw new Error("INVALID_PAGE_RESPONSE");
        }
      }
    }

    const writes = [];
    for (const piece of unit.pieces) {
      const record = piece.record;
      const translation = translations.get(piece.id).trim();
      if (piece.segmentIndex !== undefined) {
        writes.push({ piece, translation });
        continue;
      }
      const start = record.originalValue.indexOf(record.sourceText);
      const translatedValue = start >= 0
        ? `${record.originalValue.slice(0, start)}${translation}${record.originalValue.slice(start + record.sourceText.length)}`
        : translation;
      writes.push({ piece, translatedValue });
    }
    for (const write of writes) {
      const record = write.piece.record;
      if (write.piece.segmentIndex !== undefined) {
        const segment = record.segments[write.piece.segmentIndex];
        segment.translation = write.translation;
        segment.status = "translated";
        refreshSegmentRecordStatus(record);
      } else {
        record.translatedValue = write.translatedValue;
        record.status = "translated";
      }
      record.node.nodeValue = getPageTranslationDisplayedValue(record);
    }
    appliedIds.add(item.id);
    return 1;
  }

  function takePageTranslationBatch() {
    const batch = [];
    let paragraphId = null;
    while (pageTranslationQueue.length > 0) {
      const record = pageTranslationQueue[0];
      if (
        pageTranslationRecords.get(record.node) !== record || record.status !== "waiting" ||
        record.node.nodeValue !== record.originalValue || !isRenderedTranslatableNode(record.node)
      ) {
        pageTranslationQueue.shift();
        if (pageTranslationRecords.get(record.node) === record) {
          pageTranslationRecords.delete(record.node);
        }
        continue;
      }
      if (paragraphId !== null && record.paragraphId !== paragraphId) {
        break;
      }
      paragraphId = record.paragraphId;
      pageTranslationQueue.shift();
      batch.push(record);
    }
    batch.sort((left, right) => {
      const position = left.node.compareDocumentPosition(right.node);
      return position & Node.DOCUMENT_POSITION_PRECEDING
        ? 1
        : position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 0;
    });
    return batch;
  }

  function getPageTranslationPriorContext() {
    if (location.href !== pageTranslationContextUrl) {
      pageTranslationContextUrl = location.href;
      pageTranslationPriorParagraphs = [];
    }
    const title = document.title.trim().slice(0, 200);
    const parts = [];
    if (title) {
      parts.push(`Page title: ${title}`);
    }
    if (pageTranslationPriorParagraphs.length > 0) {
      parts.push(`Preceding source paragraphs:\n${pageTranslationPriorParagraphs.join("\n\n")}`);
    }
    return parts.join("\n\n");
  }

  function rememberPageTranslationSource(batch) {
    const source = batch.map((record) => record.originalValue).join("").trim();
    if (!source) {
      return;
    }
    pageTranslationPriorParagraphs.push(source);
    while (pageTranslationPriorParagraphs.length > 2) {
      pageTranslationPriorParagraphs.shift();
    }
    const combined = pageTranslationPriorParagraphs.join("\n\n");
    if (combined.length > 4000) {
      pageTranslationPriorParagraphs = [combined.slice(-4000)];
    }
  }

  function requestPageTranslationBatch(batch, sessionId, onProgress) {
    return new Promise((resolve, reject) => {
      let port;
      let responseItems = null;
      let settled = false;
      const appliedIds = new Set();
      const restorePreviews = () => {
        let restoredCount = 0;
        for (const record of batch) {
          if (!appliedIds.has(record.id)) {
            continue;
          }
          if (
            pageTranslationRecords.get(record.node) === record &&
            record.node.nodeValue === getPageTranslationDisplayedValue(record)
          ) {
            record.status = "translating";
            record.node.nodeValue = record.originalValue;
            delete record.translatedValue;
          }
          appliedIds.delete(record.id);
          restoredCount += 1;
        }
        if (restoredCount > 0) {
          onProgress(-restoredCount);
        }
      };

      const finish = (error) => {
        if (settled) {
          return;
        }
        settled = true;
        pageTranslationRequests.delete(port);
        disconnectPort(port);
        if (error) {
          restorePreviews();
          reject(error);
        } else {
          resolve(responseItems);
        }
      };

      try {
        port = chrome.runtime.connect({ name: "translation" });
      } catch (error) {
        reportRuntimeLog("service_connection_error");
        reject(error);
        return;
      }
      pageTranslationRequests.set(port, () => finish(new Error("CANCELED")));

      port.onMessage.addListener((message) => {
        if (settled || sessionId !== pageTranslationSessionId) {
          return;
        }
        if (message?.type === "batch-chunk" && Array.isArray(message.items)) {
          try {
            if (batch.length !== 1 || message.items.length !== 1) {
              throw new Error("INVALID_RESPONSE");
            }
            const count = applyPageTranslations(batch, message.items);
            if (batch[0].status === "translated") {
              appliedIds.add(batch[0].id);
            }
            onProgress(count);
          } catch (error) {
            finish(error);
          }
        } else if (message?.type === "batch" && Array.isArray(message.items)) {
          try {
            if (message.items.length !== batch.length) {
              throw new Error("INVALID_RESPONSE");
            }
            const count = applyPageTranslations(batch, message.items);
            for (const record of batch) {
              if (record.status === "translated") {
                appliedIds.add(record.id);
              }
            }
            responseItems = message.items;
            onProgress(count);
          } catch (error) {
            finish(error);
          }
        } else if (message?.type === "batch-status" && message.stage === "retry") {
          onProgress(0, `正在补译 ${message.current}/${message.total}`);
        } else if (message?.type === "done") {
          finish(responseItems ? null : new Error("INVALID_RESPONSE"));
        } else if (message?.type === "error") {
          finish(new Error(message.error || "翻译服务请求失败"));
        }
      });

      port.onDisconnect.addListener(() => {
        try {
          void chrome.runtime.lastError;
        } catch (error) {
          console.debug("Failed to read page translation disconnect error", error);
        }
        if (!settled) {
          finish(new Error("翻译服务连接已中断"));
        }
      });

      try {
        const paragraphs = [];
        let contextCharacters = 0;
        for (const paragraphRoot of new Set(batch.map((record) => record.paragraphRoot))) {
          const records = batch.filter((record) => record.paragraphRoot === paragraphRoot);
          const requestedNodes = new Set(records.map((record) => record.node));
          const fragments = getPageTranslationParagraphContext(paragraphRoot);
          if (fragments.some((fragment) => fragment.text.trim() && !requestedNodes.has(fragment.node))) {
            const context = fragments.map((fragment) => fragment.text).join("");
            if (contextCharacters + context.length <= fullPageParagraphMaxCharacters) {
              paragraphs.push({ id: records[0].paragraphId, text: context });
              contextCharacters += context.length;
            }
          }
        }
        port.postMessage({
          type: "translate-batch",
          items: batch.map((record) => ({
            id: record.id,
            text: record.sourceText,
            ...(record.paragraphId ? { paragraphId: record.paragraphId } : {})
          })),
          paragraphs,
          priorContext: getPageTranslationPriorContext()
        });
      } catch (error) {
        reportRuntimeLog("service_connection_error");
        finish(error);
      }
    });
  }

  function applyPageTranslations(batch, items) {
    if (!Array.isArray(items) || items.length > batch.length) {
      throw new Error("INVALID_RESPONSE");
    }

    const translations = new Map();
    const requestedIds = new Set(batch.map((record) => record.id));
    for (const item of items) {
      if (
        !item ||
        typeof item.id !== "string" ||
        !requestedIds.has(item.id) ||
        translations.has(item.id) ||
        typeof item.translation !== "string" ||
        !item.translation.trim()
      ) {
        throw new Error("INVALID_RESPONSE");
      }
      translations.set(item.id, item.translation.trim());
    }

    const records = batch.filter((record) => translations.has(record.id));
    for (const record of records) {
      if (
        pageTranslationRecords.get(record.node) !== record ||
        !record.node.isConnected ||
        record.node.nodeValue !== getPageTranslationDisplayedValue(record)
      ) {
        throw new Error("PAGE_CONTENT_CHANGED");
      }
    }

    let translatedCount = 0;
    for (const record of records) {
      const wasTranslated = record.status === "translated";
      const textStart = record.originalValue.indexOf(record.sourceText);
      record.translatedValue = `${record.originalValue.slice(0, textStart)}${translations.get(record.id)}${record.originalValue.slice(textStart + record.sourceText.length)}`;
      record.status = "translated";
      record.node.nodeValue = getPageTranslationDisplayedValue(record);
      translatedCount += wasTranslated ? 0 : 1;
    }
    return translatedCount;
  }

  function showPageTranslationIdleState() {
    if (!pageTranslationEnabled || pageTranslationProcessing || pageTranslationRequests.size > 0) {
      return;
    }
    const progress = getPageTranslationParagraphProgress();
    const pending = Math.max(0, progress.total - progress.translated - progress.failed);
    if (pageTranslationPaused) {
      showPageTranslationFeedback(
        "error",
        `已翻译 ${progress.translated} 段 · 剩余 ${pending} 段 · 切换模式可重试`
      );
      return;
    }
    const pendingChanges = pending > 0 || pageTranslationChangedRoots.size > 0;
    const status = pendingChanges ? "等待页面更新处理" : "当前无请求 · 监听页面变化";
    showPageTranslationFeedback(
      pendingChanges ? "translating" : "completed",
      `${status} · 已翻译 ${progress.translated} 段${progress.failed > 0 ? ` · 失败 ${progress.failed} 段，可查看日志` : ""}`
    );
  }

  function showPageTranslationFeedback(state, message, records = []) {
    pageTranslationHighlightedRecords = records;
    pageTranslationStatus = { state, message };
    updatePageTranslationHighlights();

    if (state === "error" && pageTranslationPaused && !pageTranslationPauseAutoExpanded) {
      pageTranslationPauseAutoExpanded = true;
      if (!floatingPanel) {
        syncFloatingPanelVisibility();
      }
      if (floatingPanel && !floatingPanelExpanded) {
        floatingPanelAutoExpanded = true;
        expandFloatingPanel({ focus: false, auto: true });
      }
      announceFloatingPanel("整页翻译已暂停");
    }

    if (state === "completed" && !pageTranslationCompletionAnnounced) {
      pageTranslationCompletionAnnounced = true;
      const translatedParagraphs = getTranslatedPageParagraphCount();
      if (translatedParagraphs > 0) {
        showFloatingPanelToast(`整页翻译完成 · 已翻译 ${translatedParagraphs} 段`);
      }
      schedulePageTranslationCompletionCollapse();
    }

    syncFloatingPanel();
  }

  function schedulePageTranslationCompletionCollapse() {
    clearTimeout(pageTranslationCompletionTimer);
    pageTranslationCompletionTimer = setTimeout(() => {
      pageTranslationCompletionTimer = null;
      if (!floatingPanel || !floatingPanelExpanded || !floatingPanelAutoExpanded) {
        return;
      }
      collapseFloatingPanel();
    }, 1500);
  }

  function ensurePageTranslationHighlightOverlay() {
    if (pageTranslationHighlights) {
      return pageTranslationHighlights;
    }

    const host = document.createElement("div");
    host.setAttribute(overlayAttribute, instanceKey);
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483645";
    host.style.pointerEvents = "none";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .highlights {
          position: fixed;
          inset: 0;
          overflow: hidden;
          pointer-events: none;
        }
        .highlight {
          position: absolute;
          border: 1px solid rgba(37, 99, 235, 0.34);
          border-radius: 3px;
          background: rgba(59, 130, 246, 0.15);
          animation: translator-highlight-pulse 1.2s ease-in-out infinite alternate;
        }
        @keyframes translator-highlight-pulse {
          from { opacity: 0.55; }
          to { opacity: 1; }
        }
        @media (prefers-color-scheme: dark) {
          .highlight {
            border-color: rgba(96, 165, 250, 0.5);
            background: rgba(59, 130, 246, 0.24);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .highlight { animation: none; }
        }
        @media print {
          .highlights { display: none !important; }
        }
      </style>
      <div class="highlights" aria-hidden="true"></div>
    `;
    pageTranslationHighlights = {
      host,
      highlights: root.querySelector(".highlights")
    };
    document.documentElement.appendChild(host);
    return pageTranslationHighlights;
  }

  function updatePageTranslationHighlights() {
    if (!pageTranslationHighlights && pageTranslationHighlightedRecords.length === 0) {
      return;
    }
    const overlay = ensurePageTranslationHighlightOverlay();
    overlay.highlights.replaceChildren();
    for (const record of pageTranslationHighlightedRecords) {
      if (
        pageTranslationRecords.get(record.node) !== record ||
        !record.node.isConnected ||
        record.node.nodeValue !== record.originalValue
      ) {
        continue;
      }

      const range = document.createRange();
      range.selectNodeContents(record.node);
      for (const rect of range.getClientRects()) {
        const left = Math.max(0, rect.left);
        const top = Math.max(0, rect.top);
        const right = Math.min(window.innerWidth, rect.right);
        const bottom = Math.min(window.innerHeight, rect.bottom);
        if (right <= left || bottom <= top) {
          continue;
        }

        const highlight = document.createElement("span");
        highlight.className = "highlight";
        highlight.style.left = `${left}px`;
        highlight.style.top = `${top}px`;
        highlight.style.width = `${right - left}px`;
        highlight.style.height = `${bottom - top}px`;
        overlay.highlights.appendChild(highlight);
      }
    }
  }

  function removePageTranslationHighlights() {
    if (pageTranslationHighlightFrame !== null) {
      cancelAnimationFrame(pageTranslationHighlightFrame);
      pageTranslationHighlightFrame = null;
    }
    pageTranslationHighlightedRecords = [];
    if (pageTranslationHighlights) {
      pageTranslationHighlights.host.remove();
      pageTranslationHighlights = null;
    }
  }

  function normalizeFloatingPanelOffset(value) {
    return typeof value === "number" && Number.isFinite(value)
      ? Math.min(0.92, Math.max(0.08, value))
      : defaultFloatingPanelOffset;
  }

  function isEventInsideFloatingPanel(event) {
    if (!floatingPanel) {
      return false;
    }
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    return path.includes(floatingPanel.host) || floatingPanel.host.contains(event.target);
  }

  function syncFloatingPanelVisibility() {
    if (floatingPanel && !floatingPanel.host.isConnected) {
      floatingPanel = null;
    }
    const visible = translationEnabled === true &&
      (floatingPanelEnabled === true || translationMode === "page");
    if (!visible) {
      removeFloatingPanel();
      return;
    }
    if (!floatingPanel) {
      createFloatingPanel();
    }
    syncFloatingPanel();
  }

  function setContentScriptMarker() {
    try {
      document.documentElement?.setAttribute(contentScriptMarkerAttribute, instanceKey);
    } catch {
      // The marker is diagnostic only.
    }
  }

  function scheduleFloatingPanelEnsure() {
    for (const timer of floatingPanelEnsureTimers) {
      clearTimeout(timer);
    }
    floatingPanelEnsureTimers = [800, 2000, 4000].map((delay) => setTimeout(() => {
      if (!active) {
        return;
      }
      setContentScriptMarker();
      syncFloatingPanelVisibility();
    }, delay));
  }

  function createFloatingPanel() {
    if (floatingPanel) {
      return;
    }

    const host = document.createElement("div");
    host.setAttribute(overlayAttribute, instanceKey);
    host.setAttribute(floatingPanelAttribute, instanceKey);
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483646";
    host.style.pointerEvents = "none";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host {
          all: initial;
          --float-background: rgba(255, 255, 255, 0.98);
          --float-panel: #f8fafc;
          --float-border: rgba(148, 163, 184, 0.42);
          --float-text: #172033;
          --float-muted: #64748b;
          --float-accent: #2563eb;
          --float-accent-soft: #eff6ff;
          --float-shadow: 0 16px 40px rgba(15, 23, 42, 0.18), 0 3px 10px rgba(15, 23, 42, 0.08);
        }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        .floating-root {
          position: fixed;
          top: 0;
          right: 0;
          display: flex;
          align-items: center;
          gap: 8px;
          pointer-events: none;
          font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .mode-card {
          width: min(240px, calc(100vw - 64px));
          max-height: calc(100vh - 16px);
          overflow: auto;
          padding: 12px;
          border: 1px solid var(--float-border);
          border-radius: 12px;
          background: var(--float-background);
          color: var(--float-text);
          box-shadow: var(--float-shadow);
          pointer-events: auto;
          scrollbar-color: var(--float-border) transparent;
          scrollbar-width: thin;
          animation: translator-float-enter 140ms ease-out;
        }
        .mode-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 8px;
        }
        .mode-title {
          margin: 0;
          color: var(--float-text);
          font-size: 14px;
          font-weight: 700;
          line-height: 1.4;
        }
        .mode-subtitle {
          margin: 2px 0 0;
          color: var(--float-muted);
          font-size: 11px;
        }
        .icon-button {
          display: inline-flex;
          width: 24px;
          height: 24px;
          flex: 0 0 auto;
          align-items: center;
          justify-content: center;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--float-muted);
          cursor: pointer;
          font: 18px/1 sans-serif;
        }
        .icon-button:hover, .icon-button:focus-visible {
          background: var(--float-panel);
          color: var(--float-text);
          outline: none;
        }
        .mode-options {
          display: flex;
          margin-top: 10px;
          flex-direction: column;
          gap: 8px;
        }
        .mode-option {
          display: grid;
          width: 100%;
          padding: 9px 10px;
          border: 1px solid var(--float-border);
          border-radius: 9px;
          background: transparent;
          color: var(--float-text);
          cursor: pointer;
          font: inherit;
          grid-template-columns: 16px minmax(0, 1fr) auto;
          gap: 8px;
          text-align: left;
        }
        .mode-option:hover {
          border-color: rgba(37, 99, 235, 0.45);
          background: rgba(239, 246, 255, 0.5);
        }
        .mode-option[aria-pressed="true"] {
          border-color: var(--float-accent);
          background: var(--float-accent-soft);
        }
        .mode-option-marker {
          display: inline-flex;
          width: 16px;
          height: 16px;
          align-items: center;
          justify-content: center;
          margin-top: 1px;
          border: 1px solid var(--float-border);
          border-radius: 50%;
          color: transparent;
          font-size: 10px;
          line-height: 1;
        }
        .mode-option[aria-pressed="true"] .mode-option-marker {
          border-color: var(--float-accent);
          background: var(--float-accent);
          color: #ffffff;
        }
        .mode-option-body {
          display: flex;
          min-width: 0;
          flex-direction: column;
        }
        .mode-option-title {
          font-size: 13px;
          font-weight: 650;
          line-height: 1.4;
        }
        .mode-option-description {
          margin-top: 1px;
          color: var(--float-muted);
          font-size: 11px;
          line-height: 1.45;
        }
        .mode-option-note {
          margin-top: 2px;
          color: #b45309;
          font-size: 10px;
          line-height: 1.4;
        }
        .mode-option-current {
          align-self: center;
          display: none;
          padding: 1px 5px;
          border-radius: 4px;
          background: var(--float-accent);
          color: #ffffff;
          font-size: 10px;
          line-height: 1.4;
        }
        .mode-option[aria-pressed="true"] .mode-option-current {
          display: inline-block;
        }
        .page-section {
          margin-top: 10px;
          padding-top: 10px;
          border-top: 1px solid var(--float-border);
        }
        .page-section-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .page-section-title {
          color: var(--float-text);
          font-size: 11px;
          font-weight: 650;
        }
        .page-state {
          padding: 1px 5px;
          border-radius: 4px;
          background: var(--float-accent-soft);
          color: var(--float-accent);
          font-size: 10px;
          line-height: 1.4;
        }
        .page-section[data-state="completed"] .page-state {
          background: rgba(22, 163, 74, 0.12);
          color: #15803d;
        }
        .page-section[data-state="error"] .page-state {
          background: rgba(220, 38, 38, 0.12);
          color: #b91c1c;
        }
        .page-status {
          margin: 5px 0 0;
          color: var(--float-muted);
          font-size: 11px;
          line-height: 1.45;
        }
        .page-actions {
          display: flex;
          margin-top: 8px;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }
        .page-view-control {
          display: inline-flex;
          min-width: 0;
          align-items: center;
          gap: 5px;
        }
        .page-view-label {
          font-size: 11px;
          opacity: 0.72;
        }
        .page-view-toggle {
          display: inline-flex;
          padding: 2px;
          border-radius: 6px;
          background: rgba(148, 163, 184, 0.18);
        }
        .page-view-button {
          min-width: 34px;
          padding: 2px 7px;
          border: 0;
          border-radius: 4px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font: inherit;
          font-size: 11px;
          line-height: 1.4;
          opacity: 0.72;
        }
        .page-view-button[aria-pressed="true"] {
          background: rgba(255, 255, 255, 0.82);
          font-weight: 650;
          opacity: 1;
        }
        .page-view-button:hover, .page-view-button:focus-visible {
          outline: none;
          opacity: 1;
        }
        .page-view-button:focus-visible {
          outline: 2px solid var(--float-accent);
          outline-offset: 1px;
        }
        .page-cancel {
          flex: 0 0 auto;
          padding: 4px 8px;
          border: 1px solid currentColor;
          border-radius: 6px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font: inherit;
          font-size: 11px;
          line-height: 1.4;
          opacity: 0.78;
        }
        .page-cancel:hover, .page-cancel:focus-visible {
          outline: none;
          background: rgba(255, 255, 255, 0.55);
          opacity: 1;
        }
        .mode-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-top: 10px;
          padding-top: 8px;
          border-top: 1px solid var(--float-border);
        }
        .text-button {
          padding: 2px 0;
          border: 0;
          background: transparent;
          color: var(--float-muted);
          cursor: pointer;
          font: inherit;
          font-size: 11px;
        }
        .text-button:hover, .text-button:focus-visible {
          color: var(--float-accent);
        }
        .text-button:disabled {
          cursor: not-allowed;
          opacity: 0.45;
        }
        .text-button:disabled:hover {
          color: var(--float-muted);
        }
        .mode-tab {
          display: flex;
          width: 40px;
          padding: 6px 0;
          flex: 0 0 auto;
          align-items: center;
          flex-direction: column;
          gap: 1px;
          border: 1px solid var(--float-border);
          border-right: 0;
          border-radius: 10px 0 0 10px;
          background: var(--float-background);
          color: var(--float-text);
          box-shadow: 0 4px 14px rgba(15, 23, 42, 0.14);
          cursor: grab;
          pointer-events: auto;
          touch-action: none;
          user-select: none;
        }
        .mode-tab:hover {
          background: var(--float-panel);
        }
        .mode-tab.dragging {
          cursor: grabbing;
        }
        .mode-tab-label {
          font-size: 16px;
          font-weight: 700;
          line-height: 1.35;
        }
        .mode-badge {
          padding: 0 4px;
          border-radius: 4px;
          background: var(--float-accent-soft);
          color: var(--float-accent);
          font-size: 10px;
          font-weight: 650;
          line-height: 1.45;
        }
        .status-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #94a3b8;
        }
        .status-dot[data-state="translating"] {
          background: var(--float-accent);
          animation: translator-float-pulse 1.2s ease-in-out infinite alternate;
        }
        .status-dot[data-state="paused"] {
          background: #dc2626;
        }
        .status-dot[data-state="completed"] {
          background: #16a34a;
        }
        .mode-tab:focus-visible, .mode-option:focus-visible, .text-button:focus-visible {
          outline: 2px solid var(--float-accent);
          outline-offset: 2px;
        }
        .mode-announcement {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        @keyframes translator-float-enter {
          from { opacity: 0; transform: translateX(4px); }
          to { opacity: 1; transform: translateX(0); }
        }
        @keyframes translator-float-pulse {
          from { opacity: 0.4; }
          to { opacity: 1; }
        }
        @media (prefers-color-scheme: dark) {
          :host {
            --float-background: rgba(17, 24, 39, 0.98);
            --float-panel: #1f2937;
            --float-border: rgba(100, 116, 139, 0.58);
            --float-text: #f1f5f9;
            --float-muted: #a8b3c5;
            --float-accent: #60a5fa;
            --float-accent-soft: rgba(37, 99, 235, 0.22);
            --float-shadow: 0 18px 44px rgba(0, 0, 0, 0.42), 0 3px 12px rgba(0, 0, 0, 0.28);
          }
          .mode-option:hover {
            background: rgba(37, 99, 235, 0.12);
          }
          .mode-option-note {
            color: #fbbf24;
          }
          .mode-option[aria-pressed="true"] .mode-option-marker,
          .mode-option-current {
            color: #0f172a;
          }
          .page-section[data-state="completed"] .page-state {
            background: rgba(74, 222, 128, 0.16);
            color: #bbf7d0;
          }
          .page-section[data-state="error"] .page-state {
            background: rgba(248, 113, 113, 0.16);
            color: #fecaca;
          }
          .page-view-toggle {
            background: rgba(255, 255, 255, 0.08);
          }
          .page-view-button[aria-pressed="true"] {
            background: rgba(255, 255, 255, 0.16);
          }
          .page-cancel:hover, .page-cancel:focus-visible {
            background: rgba(148, 163, 184, 0.18);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .mode-card,
          .status-dot[data-state="translating"] { animation: none; }
        }
        @media print {
          .floating-root { display: none !important; }
        }
      </style>
      <div class="floating-root">
        <section class="mode-card" id="translator-mode-card" role="region" aria-label="翻译模式" hidden>
          <header class="mode-header">
            <div>
              <h2 class="mode-title">翻译模式</h2>
              <p class="mode-subtitle">仅对当前页面生效</p>
            </div>
            <button class="icon-button mode-close" type="button" aria-label="收起翻译模式浮窗">×</button>
          </header>
          <div class="mode-options" role="group" aria-label="当前页面翻译模式">
            <button class="mode-option" type="button" data-translation-mode="selection" aria-pressed="false">
              <span class="mode-option-marker" aria-hidden="true">✓</span>
              <span class="mode-option-body">
                <span class="mode-option-title">划词工具</span>
                <span class="mode-option-description">选中文字后翻译或解读</span>
              </span>
              <span class="mode-option-current">当前</span>
            </button>
            <button class="mode-option" type="button" data-translation-mode="page" aria-pressed="false">
              <span class="mode-option-marker" aria-hidden="true">✓</span>
              <span class="mode-option-body">
                <span class="mode-option-title">整页翻译</span>
                <span class="mode-option-description">翻译全部已加载文本</span>
                <span class="mode-option-note">会消耗 API Token</span>
              </span>
              <span class="mode-option-current">当前</span>
            </button>
          </div>
          <section class="page-section" data-state="translating" hidden>
            <div class="page-section-header">
              <span class="page-section-title">页面翻译</span>
              <span class="page-state">翻译中</span>
            </div>
            <p class="page-status"></p>
            <div class="page-actions">
              <div class="page-view-control">
                <span class="page-view-label" aria-hidden="true">显示</span>
                <div class="page-view-toggle" role="group" aria-label="切换显示原文或译文">
                  <button class="page-view-button" type="button" data-page-view="original" aria-pressed="false">原文</button>
                  <button class="page-view-button" type="button" data-page-view="translation" aria-pressed="true">译文</button>
                </div>
              </div>
              <button class="page-cancel" type="button">取消整页翻译</button>
            </div>
          </section>
          <footer class="mode-footer">
            <button class="text-button mode-hide" type="button">隐藏浮窗</button>
            <button class="text-button mode-collapse" type="button">收起</button>
          </footer>
        </section>
        <button class="mode-tab" type="button" aria-expanded="false" aria-controls="translator-mode-card">
          <span class="mode-tab-label" aria-hidden="true">译</span>
          <span class="mode-badge" aria-hidden="true">划</span>
          <span class="status-dot" aria-hidden="true" data-state="selection"></span>
        </button>
        <span class="mode-announcement" role="status" aria-live="polite"></span>
      </div>
    `;

    const panel = {
      host,
      root,
      card: root.querySelector(".mode-card"),
      tab: root.querySelector(".mode-tab"),
      badge: root.querySelector(".mode-badge"),
      dot: root.querySelector(".status-dot"),
      announcement: root.querySelector(".mode-announcement"),
      modeButtons: Array.from(root.querySelectorAll(".mode-option")),
      pageSection: root.querySelector(".page-section"),
      pageState: root.querySelector(".page-state"),
      pageStatus: root.querySelector(".page-status"),
      pageViewButtons: Array.from(root.querySelectorAll(".page-view-button")),
      pageCancelButton: root.querySelector(".page-cancel"),
      hideButton: root.querySelector(".mode-hide"),
      collapseButton: root.querySelector(".mode-collapse"),
      closeButton: root.querySelector(".mode-close")
    };

    panel.tab.addEventListener("click", handleFloatingPanelTabClick);
    panel.tab.addEventListener("pointerdown", startFloatingPanelDrag);
    panel.closeButton.addEventListener("click", () => collapseFloatingPanel({ focusTab: true }));
    panel.collapseButton.addEventListener("click", () => collapseFloatingPanel({ focusTab: true }));
    panel.hideButton.addEventListener("click", hideFloatingPanel);
    for (const button of panel.modeButtons) {
      button.addEventListener("click", () => {
        handleFloatingPanelModeClick(button.dataset.translationMode);
      });
    }
    for (const button of panel.pageViewButtons) {
      button.addEventListener("click", () => {
        setPageTranslationView(button.dataset.pageView);
      });
    }
    panel.pageCancelButton.addEventListener("click", cancelPageTranslation);

    floatingPanel = panel;
    document.documentElement.appendChild(host);
    syncFloatingPanel();
    positionFloatingPanel();
  }

  function removeFloatingPanel() {
    clearTimeout(floatingPanelCollapseTimer);
    floatingPanelCollapseTimer = null;
    stopFloatingPanelDrag();
    if (floatingPanel) {
      floatingPanel.host.remove();
      floatingPanel = null;
    }
    floatingPanelExpanded = false;
  }

  function positionFloatingPanel() {
    if (!floatingPanel) {
      return;
    }
    const root = floatingPanel.root.querySelector(".floating-root");
    if (!root) {
      return;
    }
    const expanded = floatingPanelExpanded && !floatingPanel.card.hidden;
    const height = expanded ? floatingPanel.card.offsetHeight : floatingPanel.tab.offsetHeight;
    const viewportHeight = window.innerHeight;
    const center = viewportHeight * floatingPanelOffset;
    const maxTop = Math.max(8, viewportHeight - height - 8);
    const top = Math.max(8, Math.min(center - height / 2, maxTop));
    root.style.top = `${Math.round(top)}px`;
  }

  function syncFloatingPanel() {
    if (!floatingPanel) {
      return;
    }
    const modeLabel = translationMode === "page" ? "整页翻译" : "划词工具";
    const state = getFloatingPanelStatus();
    const badge = translationMode === "page" ? "页" : "划";
    if (floatingPanel.badge.textContent !== badge) {
      floatingPanel.badge.textContent = badge;
    }
    if (floatingPanel.dot.dataset.state !== state.state) {
      floatingPanel.dot.dataset.state = state.state;
    }
    const pageSection = floatingPanel.pageSection;
    if (pageSection) {
      pageSection.hidden = translationMode !== "page";
      const pageState = pageTranslationStatus?.state === "error"
        ? "error"
        : pageTranslationStatus?.state === "completed"
          ? "completed"
          : "translating";
      if (pageSection.dataset.state !== pageState) {
        pageSection.dataset.state = pageState;
      }
      const stateLabel = pageState === "error"
        ? "已暂停"
        : pageState === "completed" ? "已完成" : "翻译中";
      if (floatingPanel.pageState.textContent !== stateLabel) {
        floatingPanel.pageState.textContent = stateLabel;
      }
      const statusMessage = pageTranslationStatus?.message || "正在准备整页翻译…";
      if (floatingPanel.pageStatus.textContent !== statusMessage) {
        floatingPanel.pageStatus.textContent = statusMessage;
      }
      for (const button of floatingPanel.pageViewButtons) {
        const pressed = String(button.dataset.pageView === pageTranslationView);
        if (button.getAttribute("aria-pressed") !== pressed) {
          button.setAttribute("aria-pressed", pressed);
        }
      }
      const cancelLabel = pageTranslationStatus?.state === "completed"
        ? "恢复原文"
        : "取消整页翻译";
      if (floatingPanel.pageCancelButton.textContent !== cancelLabel) {
        floatingPanel.pageCancelButton.textContent = cancelLabel;
      }
      const hideDisabled = pageSection.hidden === false;
      if (floatingPanel.hideButton.disabled !== hideDisabled) {
        floatingPanel.hideButton.disabled = hideDisabled;
      }
      const hideTitle = hideDisabled
        ? "整页翻译进行中，切换为划词工具后可隐藏"
        : "隐藏页面右侧浮窗";
      if (floatingPanel.hideButton.title !== hideTitle) {
        floatingPanel.hideButton.title = hideTitle;
      }
    }
    for (const button of floatingPanel.modeButtons) {
      const pressed = String(button.dataset.translationMode === translationMode);
      if (button.getAttribute("aria-pressed") !== pressed) {
        button.setAttribute("aria-pressed", pressed);
      }
    }
    const expanded = String(floatingPanelExpanded);
    if (floatingPanel.tab.getAttribute("aria-expanded") !== expanded) {
      floatingPanel.tab.setAttribute("aria-expanded", expanded);
    }
    const action = floatingPanelExpanded ? "点击收起" : "点击展开";
    const statusLabel = translationMode === "page"
      ? `，${state.label}`
      : "";
    const label = `翻译模式：${modeLabel}${statusLabel}，${action}`;
    const title = `翻译模式：${modeLabel}，${action}`;
    if (floatingPanel.tab.getAttribute("aria-label") !== label) {
      floatingPanel.tab.setAttribute("aria-label", label);
    }
    if (floatingPanel.tab.title !== title) {
      floatingPanel.tab.title = title;
    }
    if (floatingPanelExpanded) {
      positionFloatingPanel();
    }
  }

  function getFloatingPanelStatus() {
    if (translationMode !== "page") {
      return { state: "selection", label: "划词工具" };
    }
    if (pageTranslationStatus?.state === "error") {
      return { state: "paused", label: "整页翻译已暂停" };
    }
    if (pageTranslationStatus?.state === "completed") {
      return { state: "completed", label: "整页翻译已完成" };
    }
    return { state: "translating", label: "整页翻译中" };
  }

  function getTranslatedPageParagraphCount() {
    const paragraphs = new Set();
    for (const [node, record] of pageTranslationRecords) {
      if (node.isConnected && record.status === "translated") {
        paragraphs.add(record.paragraphId || record.id);
      }
    }
    return paragraphs.size;
  }

  function handleFloatingPanelTabClick() {
    if (floatingPanelSuppressClick) {
      floatingPanelSuppressClick = false;
      return;
    }
    if (floatingPanelExpanded) {
      collapseFloatingPanel({ focusTab: true });
    } else {
      expandFloatingPanel({ focus: true, auto: false });
    }
  }

  function expandFloatingPanel({ focus = true, auto = false } = {}) {
    if (!floatingPanel) {
      return;
    }
    if (floatingPanelExpanded) {
      if (auto) {
        floatingPanelAutoExpanded = true;
      }
      return;
    }
    clearTimeout(floatingPanelCollapseTimer);
    floatingPanelCollapseTimer = null;
    floatingPanelExpanded = true;
    floatingPanelAutoExpanded = auto;
    floatingPanel.card.hidden = false;
    syncFloatingPanel();
    positionFloatingPanel();
    if (focus) {
      const activeButton = floatingPanel.modeButtons.find(
        (button) => button.getAttribute("aria-pressed") === "true"
      ) || floatingPanel.modeButtons[0];
      activeButton?.focus({ preventScroll: true });
    }
  }

  function collapseFloatingPanel({ focusTab = false } = {}) {
    if (!floatingPanel || !floatingPanelExpanded) {
      return;
    }
    clearTimeout(floatingPanelCollapseTimer);
    clearTimeout(pageTranslationCompletionTimer);
    floatingPanelCollapseTimer = null;
    pageTranslationCompletionTimer = null;
    floatingPanelExpanded = false;
    floatingPanelAutoExpanded = false;
    floatingPanel.card.hidden = true;
    syncFloatingPanel();
    positionFloatingPanel();
    if (focusTab) {
      floatingPanel.tab.focus({ preventScroll: true });
    }
  }

  function scheduleFloatingPanelCollapse() {
    clearTimeout(floatingPanelCollapseTimer);
    floatingPanelCollapseTimer = setTimeout(() => {
      floatingPanelCollapseTimer = null;
      collapseFloatingPanel({ focusTab: true });
    }, 220);
  }

  function handleFloatingPanelModeClick(mode) {
    const previousMode = translationMode;
    const nextMode = getTranslationMode(mode);
    if (nextMode === previousMode) {
      collapseFloatingPanel({ focusTab: true });
      return;
    }
    const changedPreviousMode = setTranslationMode(nextMode);
    const message = changedPreviousMode === "page"
      ? "已切换为划词工具，整页翻译已停止并恢复原文"
      : "已切换为整页翻译";
    announceFloatingPanel(message);
    showFloatingPanelToast(message);
    if (nextMode !== "page") {
      scheduleFloatingPanelCollapse();
    }
  }

  function setTranslationMode(value) {
    const previousMode = translationMode;
    const nextMode = getTranslationMode(value);
    if (nextMode === previousMode) {
      return previousMode;
    }
    if (pageTranslationEnabled) {
      stopPageTranslation();
    } else {
      closeOverlay();
    }
    translationMode = nextMode;
    syncTranslationBehavior();
    syncFloatingPanel();
    syncFloatingPanelVisibility();
    return previousMode;
  }

  function announceFloatingPanel(message) {
    if (!floatingPanel) {
      return;
    }
    floatingPanel.announcement.textContent = "";
    floatingPanel.announcement.textContent = message;
  }

  function startFloatingPanelDrag(event) {
    if (event.button !== 0 || !floatingPanel) {
      return;
    }
    stopFloatingPanelDrag();
    const tabRect = floatingPanel.tab.getBoundingClientRect();
    const drag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      grabOffset: event.clientY - (tabRect.top + tabRect.height / 2),
      moved: false,
      move: null,
      end: null,
      cancel: null
    };
    drag.move = (moveEvent) => {
      if (moveEvent.pointerId !== drag.pointerId) {
        return;
      }
      if (!drag.moved && Math.abs(moveEvent.clientY - drag.startY) < 4) {
        return;
      }
      drag.moved = true;
      moveEvent.preventDefault();
      floatingPanel?.tab.classList.add("dragging");
      floatingPanelOffset = normalizeFloatingPanelOffset(
        (moveEvent.clientY - drag.grabOffset) / window.innerHeight
      );
      positionFloatingPanel();
    };
    drag.end = (endEvent) => {
      if (endEvent.pointerId !== drag.pointerId) {
        return;
      }
      const moved = drag.moved;
      stopFloatingPanelDrag();
      if (moved) {
        floatingPanelSuppressClick = true;
        setTimeout(() => {
          floatingPanelSuppressClick = false;
        }, 300);
        persistFloatingPanelOffset();
      }
    };
    drag.cancel = (cancelEvent) => {
      if (cancelEvent.pointerId === drag.pointerId) {
        stopFloatingPanelDrag();
      }
    };
    floatingPanelDrag = drag;
    document.addEventListener("pointermove", drag.move, { passive: false });
    document.addEventListener("pointerup", drag.end);
    document.addEventListener("pointercancel", drag.cancel);
  }

  function stopFloatingPanelDrag() {
    if (!floatingPanelDrag) {
      return;
    }
    document.removeEventListener("pointermove", floatingPanelDrag.move);
    document.removeEventListener("pointerup", floatingPanelDrag.end);
    document.removeEventListener("pointercancel", floatingPanelDrag.cancel);
    floatingPanel?.tab.classList.remove("dragging");
    floatingPanelDrag = null;
  }

  function persistFloatingPanelOffset() {
    try {
      chrome.storage.local.set({ floatingPanelOffset })
        .catch((error) => console.debug("Failed to save floating panel position", error));
    } catch (error) {
      console.debug("Failed to save floating panel position", error);
    }
  }

  function hideFloatingPanel() {
    const previousEnabled = floatingPanelEnabled;
    floatingPanelEnabled = false;
    syncFloatingPanelVisibility();
    try {
      Promise.resolve(chrome.storage.local.set({ floatingPanelEnabled: false }))
        .then(() => {
          showFloatingPanelToast("已隐藏页面浮窗", {
            undo: () => {
              floatingPanelEnabled = true;
              syncFloatingPanelVisibility();
              try {
                chrome.storage.local.set({ floatingPanelEnabled: true })
                  .catch(() => {});
              } catch {
                // Ignore a failed preference restore; the Popup switch still works.
              }
            }
          });
        })
        .catch(() => {
          floatingPanelEnabled = previousEnabled;
          syncFloatingPanelVisibility();
          showFloatingPanelToast("隐藏浮窗失败，请重试");
        });
    } catch {
      floatingPanelEnabled = previousEnabled;
      syncFloatingPanelVisibility();
      showFloatingPanelToast("隐藏浮窗失败，请重试");
    }
  }

  function showFloatingPanelToast(message, { undo } = {}) {
    removeFloatingPanelToast();
    const host = document.createElement("div");
    host.setAttribute(overlayAttribute, instanceKey);
    host.setAttribute(floatingPanelToastAttribute, instanceKey);
    host.style.position = "fixed";
    host.style.left = "50%";
    host.style.bottom = "24px";
    host.style.transform = "translateX(-50%)";
    host.style.zIndex = "2147483647";
    host.style.pointerEvents = "none";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        .toast {
          display: flex;
          max-width: min(360px, calc(100vw - 32px));
          align-items: center;
          gap: 10px;
          padding: 9px 12px;
          border: 1px solid rgba(148, 163, 184, 0.42);
          border-radius: 9px;
          background: rgba(255, 255, 255, 0.98);
          color: #172033;
          box-shadow: 0 10px 28px rgba(15, 23, 42, 0.18);
          font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          pointer-events: auto;
          animation: translator-toast-enter 140ms ease-out;
        }
        .toast-text { min-width: 0; }
        .toast-action {
          padding: 0;
          border: 0;
          background: transparent;
          color: #2563eb;
          cursor: pointer;
          font: inherit;
          font-weight: 650;
        }
        .toast-action:hover, .toast-action:focus-visible {
          outline: none;
          text-decoration: underline;
        }
        @keyframes translator-toast-enter {
          from { opacity: 0; transform: translateY(4px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-color-scheme: dark) {
          .toast {
            border-color: rgba(100, 116, 139, 0.58);
            background: rgba(17, 24, 39, 0.98);
            color: #f1f5f9;
          }
          .toast-action { color: #60a5fa; }
        }
        @media (prefers-reduced-motion: reduce) {
          .toast { animation: none; }
        }
        @media print {
          .toast { display: none !important; }
        }
      </style>
      <div class="toast" role="status" aria-live="polite">
        <span class="toast-text"></span>
        <button class="toast-action" type="button" hidden>撤销</button>
      </div>
    `;
    const text = root.querySelector(".toast-text");
    const action = root.querySelector(".toast-action");
    text.textContent = message;
    if (typeof undo === "function") {
      action.hidden = false;
      action.addEventListener("click", () => {
        removeFloatingPanelToast();
        undo();
      });
    }
    document.documentElement.appendChild(host);
    floatingPanelToastHost = host;
    floatingPanelToastTimer = setTimeout(removeFloatingPanelToast, 3200);
  }

  function removeFloatingPanelToast() {
    clearTimeout(floatingPanelToastTimer);
    floatingPanelToastTimer = null;
    floatingPanelToastHost?.remove();
    floatingPanelToastHost = null;
  }

  function createOverlayHost() {
    overlayHost = document.createElement("div");
    overlayHost.setAttribute(overlayAttribute, instanceKey);
    overlayHost.style.position = "fixed";
    overlayHost.style.zIndex = "2147483647";
    overlayHost.style.pointerEvents = "auto";
    shadowRoot = overlayHost.attachShadow({ mode: "closed" });
    document.documentElement.appendChild(overlayHost);
  }

  function showSelectionActions(text, explanationContext) {
    createOverlayHost();
    overlayView = "actions";
    shadowRoot.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .selection-actions {
          display: flex;
          overflow: hidden;
          border: 1px solid rgba(148, 163, 184, 0.42);
          border-radius: 10px;
          background: rgba(255, 255, 255, 0.98);
          box-shadow: 0 10px 28px rgba(15, 23, 42, 0.18);
          font: 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          backdrop-filter: blur(8px);
          animation: translator-enter 120ms ease-out;
        }
        button {
          min-width: 62px;
          padding: 9px 13px;
          border: 0;
          background: transparent;
          color: #1e293b;
          cursor: pointer;
          font: inherit;
          font-weight: 600;
        }
        button + button { border-left: 1px solid #e2e8f0; }
        button:hover, button:focus-visible {
          background: #eff6ff;
          color: #1d4ed8;
          outline: none;
        }
        @keyframes translator-enter {
          from { opacity: 0; transform: translateY(3px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-color-scheme: dark) {
          .selection-actions {
            border-color: rgba(100, 116, 139, 0.58);
            background: rgba(17, 24, 39, 0.98);
          }
          button { color: #f1f5f9; }
          button + button { border-left-color: rgba(71, 85, 105, 0.8); }
          button:hover, button:focus-visible { background: #1e3a5f; color: #bfdbfe; }
        }
      </style>
      <div class="selection-actions" role="toolbar" aria-label="划词工具">
        <button type="button" data-action="translate">翻译</button>
        <button type="button" data-action="explain">解读</button>
      </div>
    `;
    translationCard = shadowRoot.querySelector(".selection-actions");
    shadowRoot.querySelector('[data-action="translate"]').addEventListener("click", () => {
      removeOverlayHost();
      startSelectionTranslation(text);
    });
    shadowRoot.querySelector('[data-action="explain"]').addEventListener("click", () => {
      removeOverlayHost();
      startExplanationConversation(text, explanationContext);
    });
    repositionOverlay();
  }

  function showConversationDialog() {
    createOverlayHost();
    overlayView = "conversation";
    shadowRoot.innerHTML = `
      <style>
        :host {
          all: initial;
          --conversation-background: rgba(255, 255, 255, 0.98);
          --conversation-panel: #f8fafc;
          --conversation-border: rgba(148, 163, 184, 0.4);
          --conversation-divider: #e2e8f0;
          --conversation-text: #172033;
          --conversation-muted: #64748b;
          --conversation-accent: #2563eb;
          --conversation-user: #2563eb;
          --conversation-assistant: #f1f5f9;
          --conversation-error: #b91c1c;
        }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
        .conversation-card {
          display: flex;
          width: min(440px, calc(100vw - 24px));
          max-height: min(560px, calc(100vh - 24px));
          overflow: hidden;
          flex-direction: column;
          border: 1px solid var(--conversation-border);
          border-radius: 14px;
          background: var(--conversation-background);
          color: var(--conversation-text);
          box-shadow: 0 18px 44px rgba(15, 23, 42, 0.2), 0 3px 12px rgba(15, 23, 42, 0.1);
          font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          backdrop-filter: blur(8px);
          animation: translator-enter 140ms ease-out;
        }
        .conversation-header {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr) auto;
          align-items: center;
          gap: 9px;
          padding: 10px 12px;
          border-bottom: 1px solid var(--conversation-divider);
          background: var(--conversation-panel);
          cursor: move;
          touch-action: none;
          user-select: none;
        }
        .conversation-icon {
          display: inline-flex;
          width: 24px;
          height: 24px;
          align-items: center;
          justify-content: center;
          border-radius: 7px;
          background: #dbeafe;
          color: var(--conversation-accent);
          font-size: 12px;
          font-weight: 700;
        }
        .conversation-heading { min-width: 0; }
        .conversation-title { font-size: 13px; font-weight: 700; }
        .conversation-source {
          overflow: hidden;
          margin-top: 1px;
          color: var(--conversation-muted);
          font-size: 12px;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .conversation-close {
          width: 28px;
          height: 28px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: var(--conversation-muted);
          cursor: pointer;
          font: 20px/1 sans-serif;
        }
        .conversation-close:hover, .conversation-close:focus-visible {
          background: #e2e8f0;
          color: var(--conversation-text);
          outline: none;
        }
        .conversation-messages {
          min-height: 120px;
          overflow: auto;
          padding: 14px;
          scrollbar-color: var(--conversation-border) transparent;
          scrollbar-width: thin;
        }
        .message { display: flex; margin-bottom: 12px; flex-direction: column; }
        .message:last-child { margin-bottom: 0; }
        .message-user { align-items: flex-end; }
        .message-label {
          margin-bottom: 4px;
          color: var(--conversation-muted);
          font-size: 11px;
          font-weight: 650;
        }
        .message-content {
          max-width: 88%;
          padding: 9px 11px;
          border-radius: 10px;
          background: var(--conversation-assistant);
          color: var(--conversation-text);
          white-space: pre-wrap;
          overflow-wrap: anywhere;
        }
        .message-user .message-content {
          background: var(--conversation-user);
          color: #fff;
        }
        .message-thinking {
          max-width: 88%;
          margin-bottom: 6px;
          padding: 8px 11px;
          border: 1px solid var(--conversation-border);
          border-radius: 10px;
          background: var(--conversation-panel);
          color: var(--conversation-muted);
          font-size: 12px;
          line-height: 1.55;
        }
        .message-thinking summary {
          cursor: pointer;
          font-weight: 650;
          user-select: none;
        }
        .message-thinking[open] summary { margin-bottom: 6px; }
        .thinking-content {
          max-height: 220px;
          overflow: auto;
          scrollbar-color: var(--conversation-border) transparent;
          scrollbar-width: thin;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
        }
        .message-error .message-content {
          border: 1px solid #fecaca;
          background: #fef2f2;
          color: var(--conversation-error);
        }
        .conversation-footer {
          padding: 10px 12px 12px;
          border-top: 1px solid var(--conversation-divider);
          background: var(--conversation-panel);
        }
        .conversation-status {
          min-height: 18px;
          margin-bottom: 6px;
          color: var(--conversation-muted);
          font-size: 12px;
        }
        .conversation-input-row { display: flex; align-items: flex-end; gap: 8px; }
        textarea {
          min-height: 40px;
          max-height: 112px;
          flex: 1;
          resize: vertical;
          padding: 9px 10px;
          border: 1px solid var(--conversation-border);
          border-radius: 9px;
          background: var(--conversation-background);
          color: var(--conversation-text);
          font: inherit;
          line-height: 1.45;
        }
        textarea:focus { border-color: #60a5fa; outline: 2px solid rgba(96, 165, 250, 0.2); }
        textarea:disabled { cursor: not-allowed; opacity: 0.65; }
        .conversation-send, .conversation-retry {
          min-height: 40px;
          padding: 0 13px;
          border: 0;
          border-radius: 9px;
          background: var(--conversation-accent);
          color: #fff;
          cursor: pointer;
          font: 13px/1 sans-serif;
          font-weight: 650;
        }
        .conversation-send:disabled { cursor: not-allowed; opacity: 0.48; }
        .conversation-retry { min-height: 28px; margin-left: 8px; padding: 0 9px; }
        @keyframes translator-enter {
          from { opacity: 0; transform: translateY(4px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-color-scheme: dark) {
          :host {
            --conversation-background: rgba(17, 24, 39, 0.98);
            --conversation-panel: #1f2937;
            --conversation-border: rgba(100, 116, 139, 0.58);
            --conversation-divider: rgba(71, 85, 105, 0.8);
            --conversation-text: #f1f5f9;
            --conversation-muted: #a8b3c5;
            --conversation-accent: #3b82f6;
            --conversation-user: #2563eb;
            --conversation-assistant: #263244;
            --conversation-error: #fca5a5;
          }
          .conversation-icon { background: #1e3a5f; color: #bfdbfe; }
          .conversation-close:hover, .conversation-close:focus-visible { background: #334155; }
          .message-error .message-content { border-color: rgba(248, 113, 113, 0.45); background: rgba(127, 29, 29, 0.3); }
        }
      </style>
      <section class="conversation-card" role="dialog" aria-label="AI 解读">
        <header class="conversation-header">
          <span class="conversation-icon" aria-hidden="true">释</span>
          <div class="conversation-heading">
            <div class="conversation-title">AI 解读</div>
            <div class="conversation-source"></div>
          </div>
          <button class="conversation-close" type="button" aria-label="关闭">×</button>
        </header>
        <div class="conversation-messages" aria-live="polite"></div>
        <footer class="conversation-footer">
          <div class="conversation-status"></div>
          <div class="conversation-input-row">
            <textarea rows="1" maxlength="12000" placeholder="继续追问…" aria-label="继续追问"></textarea>
            <button class="conversation-retry" type="button" hidden>重试</button>
            <button class="conversation-send" type="button">发送</button>
          </div>
        </footer>
      </section>
    `;
    translationCard = shadowRoot.querySelector(".conversation-card");
    conversationMessagesElement = shadowRoot.querySelector(".conversation-messages");
    conversationInput = shadowRoot.querySelector("textarea");
    conversationSendButton = shadowRoot.querySelector(".conversation-send");
    conversationStatus = shadowRoot.querySelector(".conversation-status");
    conversationRetryButton = shadowRoot.querySelector(".conversation-retry");
    shadowRoot.querySelector(".conversation-source").textContent = conversation.sourceText;
    shadowRoot.querySelector(".conversation-header").addEventListener("pointerdown", startOverlayDrag);
    shadowRoot.querySelector(".conversation-close").addEventListener("click", closeOverlay);
    conversationInput.addEventListener("input", renderConversation);
    conversationInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submitConversationQuestion();
      }
    });
    conversationSendButton.addEventListener("click", submitConversationQuestion);
    conversationRetryButton.addEventListener("click", () => {
      requestConversationAnswer(conversation.messages.length === 1 ? "" : conversationInput.value);
    });
    renderConversation();
    repositionOverlay();
  }

  function startOverlayDrag(event) {
    if (event.button !== 0 || event.target.closest(".conversation-close")) {
      return;
    }
    event.preventDefault();
    const header = event.currentTarget;
    const panelRect = translationCard.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = panelRect.left;
    const startTop = panelRect.top;
    const handleMove = (moveEvent) => {
      setOverlayPosition(
        startLeft + moveEvent.clientX - startX,
        startTop + moveEvent.clientY - startY
      );
    };
    const handleEnd = () => {
      header.removeEventListener("pointermove", handleMove);
      header.removeEventListener("pointerup", handleEnd);
      header.removeEventListener("pointercancel", handleEnd);
    };
    header.setPointerCapture(event.pointerId);
    header.addEventListener("pointermove", handleMove);
    header.addEventListener("pointerup", handleEnd);
    header.addEventListener("pointercancel", handleEnd);
  }

  function setOverlayPosition(left, top) {
    if (!overlayHost || !translationCard) {
      return;
    }
    const panelRect = translationCard.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - panelRect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - panelRect.height - 8);
    overlayPosition = {
      left: Math.round(Math.min(Math.max(left, 8), maxLeft)),
      top: Math.round(Math.min(Math.max(top, 8), maxTop))
    };
    overlayHost.style.left = `${overlayPosition.left}px`;
    overlayHost.style.top = `${overlayPosition.top}px`;
  }

  function renderConversation() {
    if (!conversation || !conversationMessagesElement) {
      return;
    }
    conversationMessagesElement.replaceChildren();
    conversationDraftElements = null;
    for (const message of conversation.messages.slice(1)) {
      let thinkingState = conversation.thinkingStates.get(message);
      if (!thinkingState) {
        thinkingState = { open: false, follow: false, scrollTop: 0 };
        conversation.thinkingStates.set(message, thinkingState);
      }
      appendConversationMessage({
        role: message.role,
        content: message.content,
        thinking: message.thinking,
        thinkingState
      });
    }
    if (conversation.pendingQuestion) {
      appendConversationMessage({ role: "user", content: conversation.pendingQuestion });
    }
    if (conversation.inFlight || conversation.draftAnswer || conversation.error) {
      let content = conversation.draftAnswer || (conversation.inFlight ? "正在回答…" : "");
      if (conversation.error) {
        content = content
          ? `${content}\n\n回答中断：${conversation.error}`
          : conversation.error;
      }
      conversationDraftElements = appendConversationMessage({
        role: "assistant",
        content,
        thinking: conversation.draftThinking.trim(),
        thinkingState: conversation.draftThinkingState,
        thinkingPending: conversation.inFlight && !conversation.draftAnswer,
        isError: Boolean(conversation.error)
      });
    }

    const initialRequestPending = conversation.messages.length === 1;
    const inputDisabled = conversation.inFlight || initialRequestPending;
    conversationInput.disabled = inputDisabled;
    conversationSendButton.disabled = inputDisabled || !conversationInput.value.trim();
    conversationRetryButton.hidden = !conversation.error;
    conversationStatus.textContent = conversation.inFlight
      ? "正在回答…"
      : conversation.error
        ? "本轮回答失败，可重试"
        : `已交互 ${Math.floor(conversation.messages.length / 2)} 轮`;
    if (overlayPosition) {
      setOverlayPosition(overlayPosition.left, overlayPosition.top);
    }
    conversationMessagesElement.scrollTop = conversationMessagesElement.scrollHeight;
  }

  function updateDraftMessage() {
    const elements = conversationDraftElements;
    if (!elements || (!elements.thinkingBody && conversation.draftThinking.trim())) {
      renderConversation();
      return;
    }
    if (elements.thinkingBody) {
      const thinkingBody = elements.thinkingBody;
      thinkingBody.textContent = conversation.draftThinking.trim();
      if (conversation.draftThinkingState.follow) {
        thinkingBody.scrollTop = thinkingBody.scrollHeight;
      }
      elements.thinkingSummary.textContent = conversation.draftAnswer ? "思考过程" : "思考中…";
    }
    elements.contentBody.textContent = conversation.draftAnswer || "正在回答…";
    if (overlayPosition) {
      setOverlayPosition(overlayPosition.left, overlayPosition.top);
    }
    conversationMessagesElement.scrollTop = conversationMessagesElement.scrollHeight;
  }

  function appendConversationMessage({
    role,
    content,
    isError = false,
    thinking = "",
    thinkingState,
    thinkingPending = false
  }) {
    const message = document.createElement("div");
    message.className = `message message-${role}${isError ? " message-error" : ""}`;
    const label = document.createElement("div");
    label.className = "message-label";
    label.textContent = role === "user" ? "你" : "AI";
    message.appendChild(label);
    let thinkingSummary;
    let thinkingBody;
    if (thinking) {
      const block = document.createElement("details");
      block.className = "message-thinking";
      block.open = thinkingState.open;
      thinkingSummary = document.createElement("summary");
      thinkingSummary.textContent = thinkingPending ? "思考中…" : "思考过程";
      thinkingBody = document.createElement("div");
      thinkingBody.className = "thinking-content";
      thinkingBody.textContent = thinking;
      block.append(thinkingSummary, thinkingBody);
      block.addEventListener("toggle", () => {
        thinkingState.open = block.open;
        if (block.open && thinkingState.follow) {
          thinkingBody.scrollTop = thinkingBody.scrollHeight;
        }
      });
      thinkingBody.addEventListener("scroll", () => {
        thinkingState.scrollTop = thinkingBody.scrollTop;
        thinkingState.follow = thinkingBody.scrollHeight - thinkingBody.scrollTop - thinkingBody.clientHeight < 24;
      });
      message.appendChild(block);
    }
    const body = document.createElement("div");
    body.className = "message-content";
    body.textContent = content;
    message.appendChild(body);
    conversationMessagesElement.appendChild(message);
    if (thinkingBody) {
      thinkingBody.scrollTop = thinkingState.follow ? thinkingBody.scrollHeight : thinkingState.scrollTop;
    }
    return { thinkingSummary, thinkingBody, contentBody: body };
  }

  function showOverlay(content, isError = false, interruption = "") {
    if (!overlayHost || overlayView !== "translation") {
      removeOverlayHost();
      createOverlayHost();
      overlayView = "translation";
      shadowRoot.innerHTML = `
        <style>
          :host {
            all: initial;
            --translator-background: rgba(255, 255, 255, 0.98);
            --translator-header-background: #f8fafc;
            --translator-border: rgba(148, 163, 184, 0.38);
            --translator-divider: rgba(226, 232, 240, 0.9);
            --translator-text: #172033;
            --translator-muted: #64748b;
            --translator-phonetic: #475569;
            --translator-accent: #2563eb;
            --translator-accent-soft: #dbeafe;
            --translator-error: #b91c1c;
            --translator-error-background: #fef2f2;
            --translator-error-border: #fecaca;
            --translator-shadow: 0 16px 40px rgba(15, 23, 42, 0.16), 0 3px 10px rgba(15, 23, 42, 0.08);
          }
          * { box-sizing: border-box; }
          [hidden] { display: none !important; }
          .translation-card {
            max-width: min(440px, calc(100vw - 24px));
            max-height: min(340px, calc(100vh - 24px));
            overflow: hidden;
            border: 1px solid var(--translator-border);
            border-radius: 12px;
            background: var(--translator-background);
            color: var(--translator-text);
            box-shadow: var(--translator-shadow);
            font: 14px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            animation: translator-enter 140ms ease-out;
            backdrop-filter: blur(8px);
          }
          .translation-header {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid var(--translator-divider);
            background: linear-gradient(135deg, var(--translator-header-background), transparent);
            cursor: move;
            touch-action: none;
            user-select: none;
          }
          .brand-icon {
            display: inline-flex;
            width: 22px;
            height: 22px;
            flex: 0 0 auto;
            align-items: center;
            justify-content: center;
            border-radius: 7px;
            background: var(--translator-accent-soft);
            color: var(--translator-accent);
            font-size: 12px;
            font-weight: 700;
          }
          .translation-title {
            color: var(--translator-text);
            font-size: 13px;
            font-weight: 650;
            letter-spacing: 0.01em;
          }
          .translation-body {
            max-height: min(294px, calc(100vh - 70px));
            overflow: auto;
            padding: 12px 14px 14px;
            scrollbar-color: var(--translator-border) transparent;
            scrollbar-width: thin;
          }
          .translation-content {
            color: var(--translator-text);
            white-space: pre-wrap;
            overflow-wrap: anywhere;
          }
          .translation-phonetic {
            margin-bottom: 5px;
            color: var(--translator-phonetic);
            font-family: "Lucida Sans Unicode", "Segoe UI", "Noto Sans", sans-serif;
            font-size: 13px;
            line-height: 1.5;
            letter-spacing: 0.01em;
            white-space: pre-wrap;
            overflow-wrap: anywhere;
          }
          .loading-indicator {
            display: flex;
            align-items: center;
            gap: 9px;
            padding: 3px 0;
            color: var(--translator-muted);
          }
          .loading-spinner {
            width: 15px;
            height: 15px;
            flex: 0 0 auto;
            border: 2px solid var(--translator-accent-soft);
            border-top-color: var(--translator-accent);
            border-radius: 50%;
            animation: translator-spin 750ms linear infinite;
          }
          .translation-card[data-state="error"] .brand-icon {
            background: var(--translator-error-background);
            color: var(--translator-error);
          }
          .translation-card[data-state="error"] .translation-title {
            color: var(--translator-error);
          }
          .translation-card[data-state="error"] .translation-content {
            padding: 9px 10px;
            border: 1px solid var(--translator-error-border);
            border-radius: 8px;
            background: var(--translator-error-background);
            color: var(--translator-error);
          }
          .interruption {
            margin-top: 10px;
            padding-top: 10px;
            border-top: 1px solid var(--translator-error-border);
            color: var(--translator-error);
            font-size: 13px;
            white-space: pre-wrap;
            overflow-wrap: anywhere;
          }
          @keyframes translator-enter {
            from { opacity: 0; transform: translateY(4px); }
            to { opacity: 1; transform: translateY(0); }
          }
          @keyframes translator-spin {
            to { transform: rotate(360deg); }
          }
          @media (prefers-color-scheme: dark) {
            :host {
              --translator-background: rgba(17, 24, 39, 0.98);
              --translator-header-background: #1f2937;
              --translator-border: rgba(100, 116, 139, 0.58);
              --translator-divider: rgba(71, 85, 105, 0.7);
              --translator-text: #f1f5f9;
              --translator-muted: #a8b3c5;
              --translator-phonetic: #cbd5e1;
              --translator-accent: #60a5fa;
              --translator-accent-soft: #1e3a5f;
              --translator-error: #fca5a5;
              --translator-error-background: rgba(127, 29, 29, 0.3);
              --translator-error-border: rgba(248, 113, 113, 0.45);
              --translator-shadow: 0 18px 44px rgba(0, 0, 0, 0.42), 0 3px 12px rgba(0, 0, 0, 0.28);
            }
          }
          @media (prefers-reduced-motion: reduce) {
            .translation-card,
            .loading-spinner { animation: none; }
          }
        </style>
        <section class="translation-card" data-state="loading" role="status" aria-live="polite">
          <header class="translation-header">
            <span class="brand-icon" aria-hidden="true">译</span>
            <span class="translation-title">AI 翻译</span>
          </header>
          <div class="translation-body">
            <div class="loading-indicator">
              <span class="loading-spinner" aria-hidden="true"></span>
              <span>正在翻译…</span>
            </div>
            <div class="translation-phonetic" hidden></div>
            <div class="translation-content" hidden></div>
            <div class="interruption" hidden></div>
          </div>
        </section>
      `;
      translationCard = shadowRoot.querySelector(".translation-card");
      shadowRoot.querySelector(".translation-header").addEventListener("pointerdown", startOverlayDrag);
      brandIcon = shadowRoot.querySelector(".brand-icon");
      translationTitle = shadowRoot.querySelector(".translation-title");
      loadingIndicator = shadowRoot.querySelector(".loading-indicator");
      translationPhoneticElement = shadowRoot.querySelector(".translation-phonetic");
      translationText = shadowRoot.querySelector(".translation-content");
      interruptionMessage = shadowRoot.querySelector(".interruption");
    }

    const actionName = "翻译";
    const isLoading = !isError && !interruption && content === `${actionName}中…`;
    translationCard.dataset.state = isError
      ? "error"
      : interruption
        ? "interrupted"
        : isLoading
          ? "loading"
          : "result";
    brandIcon.textContent = isError ? "!" : "译";
    translationTitle.textContent = isError ? `${actionName}失败` : `AI ${actionName}`;
    loadingIndicator.hidden = !isLoading;
    loadingIndicator.lastElementChild.textContent = `正在${actionName}…`;
    translationText.hidden = isLoading;
    translationText.textContent = isLoading ? "" : content;
    updateTranslationPhonetic(!isError);
    interruptionMessage.hidden = !interruption;
    interruptionMessage.textContent = interruption ? `${actionName}中断：${interruption}` : "";
    repositionOverlay();
  }

  function updateTranslationPhonetic(visible) {
    if (!translationPhoneticElement) {
      return;
    }
    const show = visible && Boolean(translationPhonetic);
    const text = show ? translationPhonetic : "";
    translationPhoneticElement.hidden = !show;
    if (translationPhoneticElement.textContent !== text) {
      translationPhoneticElement.textContent = text;
    }
  }

  function showTranslationError(error) {
    if (translationContent) {
      showOverlay(translationContent, false, error);
    } else {
      showOverlay(error, true);
    }
  }

  function repositionOverlay() {
    if (!overlayHost || !anchorRange) {
      return;
    }

    const panel = translationCard;
    if (!panel) {
      return;
    }

    const anchorRect = anchorRange.getBoundingClientRect();
    if (!anchorRect.width && !anchorRect.height) {
      closeOverlay();
      return;
    }

    const panelRect = panel.getBoundingClientRect();
    if (overlayPosition) {
      setOverlayPosition(overlayPosition.left, overlayPosition.top);
      return;
    }
    const gap = 8;
    const left = Math.max(
      12,
      Math.min(anchorRect.left, window.innerWidth - panelRect.width - 12)
    );
    if (!translationPlacement) {
      const roomBelow = window.innerHeight - 12 - anchorRect.bottom - gap;
      const roomAbove = anchorRect.top - gap - 12;
      translationPlacement = roomBelow >= roomAbove ? "below" : "above";
    }
    const anchoredTop = translationPlacement === "below"
      ? anchorRect.bottom + gap
      : anchorRect.top - panelRect.height - gap;
    overlayHost.style.left = `${Math.round(left)}px`;
    overlayHost.style.top = `${Math.max(
      12,
      Math.min(Math.round(anchoredTop), window.innerHeight - panelRect.height - 12)
    )}px`;
  }

  function closeOverlay() {
    requestId += 1;
    cancelTranslation();
    conversation = null;
    removeOverlayHost();
    anchorRange = null;
  }

  function removeOverlayHost() {
    overlayHost?.remove();
    overlayHost = null;
    shadowRoot = null;
    translationCard = null;
    overlayPosition = null;
    translationPlacement = null;
    brandIcon = null;
    translationTitle = null;
    loadingIndicator = null;
    translationPhoneticElement = null;
    translationText = null;
    interruptionMessage = null;
    conversationMessagesElement = null;
    conversationDraftElements = null;
    conversationInput = null;
    conversationSendButton = null;
    conversationStatus = null;
    conversationRetryButton = null;
    overlayView = null;
  }

  function cancelTranslation() {
    if (translationPort) {
      const port = translationPort;
      translationPort = null;
      disconnectPort(port);
    }
    translationContent = "";
    translationPhonetic = "";
  }

  function disconnectPort(port) {
    try {
      port.disconnect();
    } catch (error) {
      console.debug("Failed to disconnect translation service", error);
    }
  }

  function handleContentScriptActivate(event) {
    if (
      typeof event.detail === "string" &&
      event.detail.startsWith(instancePrefix) &&
      event.detail !== instanceKey
    ) {
      teardown();
    }
  }

  function handleOverlayMutations(mutations) {
    let panelWasRemoved = false;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (
          node.nodeType === 1 &&
          node.hasAttribute(overlayAttribute) &&
          node.getAttribute(overlayAttribute)?.startsWith(instancePrefix) &&
          node.getAttribute(overlayAttribute) !== instanceKey
        ) {
          node.remove();
        }
      }
      for (const node of mutation.removedNodes) {
        if (floatingPanel && node === floatingPanel.host) {
          panelWasRemoved = true;
        }
      }
    }
    if (panelWasRemoved && active && floatingPanel) {
      floatingPanel = null;
      if (!document.querySelector(`[${floatingPanelAttribute}]`)) {
        syncFloatingPanelVisibility();
      }
    }
  }

  function removeStaleOverlayHosts() {
    for (const child of document.documentElement.children) {
      if (
        child.hasAttribute(overlayAttribute) &&
        child.getAttribute(overlayAttribute)?.startsWith(instancePrefix) &&
        child.getAttribute(overlayAttribute) !== instanceKey
      ) {
        child.remove();
      }
    }
  }

  function teardown() {
    if (!active) {
      return;
    }
    active = false;
    document.removeEventListener(activationEventName, handleContentScriptActivate, true);
    document.removeEventListener("mousedown", handleMouseDown, true);
    document.removeEventListener("mouseup", handleMouseUp, true);
    document.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("scroll", handleViewportChange, true);
    window.removeEventListener("resize", handleViewportChange);
    window.removeEventListener("pageshow", handlePageShow);
    window.removeEventListener("pagehide", handlePageHide);
    for (const timer of floatingPanelEnsureTimers) {
      clearTimeout(timer);
    }
    floatingPanelEnsureTimers = [];
    if (document.documentElement?.getAttribute(contentScriptMarkerAttribute) === instanceKey) {
      document.documentElement.removeAttribute(contentScriptMarkerAttribute);
    }
    staleOverlayObserver.disconnect();
    try {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      chrome.storage.onChanged.removeListener(handleStorageChange);
    } catch (error) {
      console.debug("Failed to remove translation storage listener", error);
    }
    stopPageTranslation();
    closeOverlay();
    removeFloatingPanel();
    removeFloatingPanelToast();
  }

  function handleRuntimeMessage(message, sender, sendResponse) {
    if (message?.type === "ping") {
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "ensure-panel") {
      setContentScriptMarker();
      syncFloatingPanelVisibility();
      scheduleFloatingPanelEnsure();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "get-translation-mode") {
      sendResponse({ mode: translationMode });
      return false;
    }
    if (message?.type === "set-translation-mode") {
      setTranslationMode(message.mode);
      sendResponse({ mode: translationMode });
      return false;
    }
    return false;
  }

  function handleStorageChange(changes, areaName) {
    if (areaName !== "local") {
      return;
    }

    if (changes.translationEnabled) {
      translationEnabled = changes.translationEnabled.newValue !== false;
      if (!translationEnabled) {
        translationMode = defaultTranslationMode;
      }
      syncTranslationBehavior();
    }

    if (changes.targetLanguage) {
      if (pageTranslationEnabled) {
        translationMode = defaultTranslationMode;
        stopPageTranslation();
      }
      closeOverlay();
      syncFloatingPanel();
      syncFloatingPanelVisibility();
      scheduleFloatingPanelCollapse();
    }

    if (changes.floatingPanelEnabled) {
      floatingPanelEnabled = changes.floatingPanelEnabled.newValue !== false;
    }

    if (changes.floatingPanelOffset) {
      floatingPanelOffset = normalizeFloatingPanelOffset(changes.floatingPanelOffset.newValue);
      positionFloatingPanel();
    }

    if (changes.translationEnabled || changes.floatingPanelEnabled) {
      syncFloatingPanelVisibility();
    }
  }

  async function loadTranslationSettings() {
    try {
      const settings = await chrome.storage.local.get([
        "translationEnabled",
        "floatingPanelEnabled",
        "floatingPanelOffset"
      ]);
      if (!active) {
        return;
      }
      translationEnabled = settings.translationEnabled !== false;
      floatingPanelEnabled = settings.floatingPanelEnabled !== false;
      floatingPanelOffset = normalizeFloatingPanelOffset(settings.floatingPanelOffset);
      syncTranslationBehavior();
      syncFloatingPanelVisibility();
      scheduleFloatingPanelEnsure();
    } catch (error) {
      if (!active) {
        return;
      }
      translationEnabled = true;
      console.error("Failed to read translation status", error);
      reportRuntimeLog("translation_state_read_failed");
      syncTranslationBehavior();
      syncFloatingPanelVisibility();
      scheduleFloatingPanelEnsure();
    }
  }

  function syncTranslationBehavior() {
    if (!translationEnabled) {
      closeOverlay();
      stopPageTranslation();
    } else if (translationMode === "page") {
      closeOverlay();
      startPageTranslation();
    } else {
      stopPageTranslation();
    }
    syncFloatingPanel();
  }

  function getTranslationMode(value) {
    return value === "page" ? value : defaultTranslationMode;
  }

  function reportRuntimeLog(event, details) {
    try {
      chrome.runtime.sendMessage({ type: "runtime-log", event, details })
        .catch((error) => console.error("Failed to report runtime log", error));
    } catch (error) {
      console.error("Failed to report runtime log", error);
    }
  }

})();
