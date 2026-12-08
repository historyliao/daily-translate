(() => {
  const activationEventName = "english-to-chinese-translator:activate";
  const overlayAttribute = "data-english-to-chinese-translator";
  const pageTranslationExcludedSelector = "script, style, noscript, input, textarea, select, option, code, pre, kbd, samp, svg, canvas, iframe";
  const pageTranslationScanDelay = 300;
  const fullPageParagraphMaxItems = 128;
  const fullPageParagraphMaxCharacters = 12000;
  const explanationContextMaxCharacters = 1200;
  const explanationTitleMaxCharacters = 200;
  const defaultTranslationMode = "selection";
  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let active = true;
  let overlayHost = null;
  let shadowRoot = null;
  let translationCard = null;
  let brandIcon = null;
  let translationTitle = null;
  let loadingIndicator = null;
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
  let pageTranslationFeedback = null;
  let pageTranslationHighlightFrame = null;
  let pageTranslationHighlightedRecords = [];
  const pageTranslationRecords = new Map();
  const pageTranslationQueue = [];
  const pageTranslationChangedRoots = new Set();
  const pageTranslationRequests = new Map();
  const pageTranslationParagraphIds = new WeakMap();
  let pageTranslationParagraphId = 0;
  const staleOverlayObserver = new MutationObserver(handleOverlayMutations);

  document.addEventListener(activationEventName, handleContentScriptActivate, true);
  document.dispatchEvent(new CustomEvent(activationEventName, { detail: instanceId }));
  removeStaleOverlayHosts();
  staleOverlayObserver.observe(document.documentElement, { childList: true });
  document.addEventListener("mousedown", handleMouseDown, true);
  document.addEventListener("mouseup", handleMouseUp, true);
  document.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("scroll", handleViewportChange, true);
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("pagehide", handlePageHide);
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.storage.onChanged.addListener(handleStorageChange);

  loadTranslationSettings();

  function handleMouseDown(event) {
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
    if (event.key === "Escape" && overlayHost) {
      closeOverlay();
    }
  }

  function handleMouseUp(event) {
    if (
      translationEnabled !== true ||
      translationMode !== "selection" ||
      event.button !== 0 ||
      (overlayHost && overlayHost.contains(event.target))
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
    pageTranslationSessionId += 1;
    pageTranslationItemId = 0;
    closeOverlay();
    removePageTranslationFeedback();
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
  }

  function stopPageTranslation() {
    if (
      !pageTranslationEnabled &&
      pageTranslationRecords.size === 0 &&
      !pageTranslationFeedback
    ) {
      return;
    }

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
    removePageTranslationFeedback();
  }

  function cancelPageTranslation() {
    translationMode = defaultTranslationMode;
    stopPageTranslation();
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
    syncPageTranslationViewControl();
    announcePageTranslationView();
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
    if (pageTranslationFeedback && pageTranslationHighlightFrame === null) {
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
    if (
      !node.isConnected ||
      !parent ||
      (requireLetters && (!text || !/\p{L}/u.test(text))) ||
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
    if (
      pageTranslationProcessing || !pageTranslationEnabled || pageTranslationPaused
    ) {
      return;
    }

    pageTranslationProcessing = true;
    const sessionId = pageTranslationSessionId;
    let translatedCount = 0;
    let failedCount = 0;
    let totalCount = pageTranslationQueue.length;
    let batchStatus = "正在请求";
    const activeRecords = new Set();
    const showProgress = () => {
      totalCount = Math.max(
        totalCount,
        translatedCount + failedCount + activeRecords.size + pageTranslationQueue.length
      );
      const failedText = failedCount > 0 ? ` · 失败 ${failedCount} 段` : "";
      showPageTranslationFeedback(
        "translating",
        `正在翻译整个页面 · ${batchStatus} · 待处理 ${pageTranslationQueue.length} 段 · 已翻译 ${translatedCount}/${totalCount} 段${failedText}`,
        Array.from(activeRecords)
      );
    };

    const processBatches = async () => {
      while (
        pageTranslationEnabled && !pageTranslationPaused &&
        sessionId === pageTranslationSessionId
      ) {
        const batch = takePageTranslationBatch();
        if (batch.length === 0) {
          break;
        }
        if (
          batch.length > fullPageParagraphMaxItems ||
          batch.reduce((total, record) => total + record.sourceText.length, 0) > fullPageParagraphMaxCharacters
        ) {
          failedCount += batch.length;
          pageTranslationPaused = true;
          for (const record of batch) {
            if (pageTranslationRecords.get(record.node) === record) {
              record.status = "failed";
            }
          }
          reportRuntimeLog("page_text_too_long");
          break;
        }
        for (const record of batch) {
          record.status = "translating";
          activeRecords.add(record);
        }
        batchStatus = "正在请求";
        showProgress();

        try {
          const translations = await requestPageTranslationBatch(batch, sessionId, (count, status) => {
            if (
              !pageTranslationEnabled || sessionId !== pageTranslationSessionId
            ) {
              return;
            }
            translatedCount += count;
            if (status) {
              batchStatus = status;
            }
            for (const record of batch) {
              if (record.status === "translated") {
                activeRecords.delete(record);
              } else {
                activeRecords.add(record);
              }
            }
            showProgress();
          });
          if (
            !pageTranslationEnabled || sessionId !== pageTranslationSessionId
          ) {
            return;
          }
          if (translations.length !== batch.length) {
            throw new Error("INVALID_RESPONSE");
          }
        } catch (error) {
          if (
            !pageTranslationEnabled || sessionId !== pageTranslationSessionId
          ) {
            return;
          }
          failedCount += batch.length;
          console.error("Failed to translate page content", error);
          for (const record of batch) {
            if (pageTranslationRecords.get(record.node) === record) {
              record.status = "failed";
            }
          }
          pageTranslationPaused = true;
        } finally {
          for (const record of batch) {
            activeRecords.delete(record);
          }
          if (
            pageTranslationEnabled && !pageTranslationPaused &&
            sessionId === pageTranslationSessionId &&
            (activeRecords.size > 0 || pageTranslationQueue.length > 0)
          ) {
            showProgress();
          }
        }
        if (pageTranslationPaused) {
          break;
        }
      }
    };

    try {
      await processBatches();
    } finally {
      if (sessionId === pageTranslationSessionId) {
        pageTranslationProcessing = false;
        showPageTranslationIdleState();
      }
    }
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
          paragraphs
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
    const translatedParagraphs = new Set();
    const failedParagraphs = new Set();
    for (const [node, record] of pageTranslationRecords) {
      if (!node.isConnected) {
        continue;
      }
      const paragraphId = record.paragraphId || record.id;
      if (record.status === "translated") {
        translatedParagraphs.add(paragraphId);
      } else if (record.status === "failed") {
        failedParagraphs.add(paragraphId);
      }
    }
    if (pageTranslationPaused) {
      const remainingParagraphs = new Set(pageTranslationQueue.map((record) => record.paragraphId || record.id));
      showPageTranslationFeedback(
        "error",
        `翻译已暂停 · 当前段落失败 · 已翻译 ${translatedParagraphs.size} 段 · 剩余 ${remainingParagraphs.size} 段，关闭后重新开启可重试`
      );
      return;
    }
    const pendingChanges = pageTranslationQueue.length > 0 || pageTranslationChangedRoots.size > 0;
    const status = pendingChanges ? "等待页面更新处理" : "当前无请求 · 监听页面变化";
    showPageTranslationFeedback(
      pendingChanges ? "translating" : failedParagraphs.size > 0 ? "error" : "completed",
      `${status} · 已翻译 ${translatedParagraphs.size} 段${failedParagraphs.size > 0 ? ` · 失败 ${failedParagraphs.size} 段，可查看日志` : ""}`
    );
  }

  function showPageTranslationFeedback(state, message, records = []) {
    pageTranslationHighlightedRecords = records;

    if (!pageTranslationFeedback) {
      const host = document.createElement("div");
      host.setAttribute(overlayAttribute, instanceId);
      host.style.position = "fixed";
      host.style.inset = "0";
      host.style.zIndex = "2147483647";
      host.style.pointerEvents = "none";
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        [hidden] { display: none !important; }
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
        .feedback {
          position: fixed;
          right: 16px;
          bottom: 16px;
          display: flex;
          align-items: stretch;
          flex-direction: column;
          gap: 8px;
          max-width: min(380px, calc(100vw - 32px));
          padding: 10px 12px;
          border: 1px solid rgba(147, 197, 253, 0.8);
          border-radius: 10px;
          background: rgba(239, 246, 255, 0.96);
          color: #1e3a8a;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
          font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          backdrop-filter: blur(8px);
          pointer-events: auto;
        }
        .feedback-status {
          display: flex;
          align-items: center;
          gap: 9px;
          min-width: 0;
        }
        .feedback-actions {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }
        .feedback[data-state="completed"] {
          border-color: rgba(134, 239, 172, 0.8);
          background: rgba(240, 253, 244, 0.96);
          color: #166534;
        }
        .feedback[data-state="error"] {
          border-color: #fecaca;
          background: rgba(254, 242, 242, 0.96);
          color: #b91c1c;
        }
        .spinner {
          width: 14px;
          height: 14px;
          flex: 0 0 auto;
          border: 2px solid rgba(37, 99, 235, 0.2);
          border-top-color: #2563eb;
          border-radius: 50%;
          animation: translator-feedback-spin 750ms linear infinite;
        }
        .status-icon {
          width: 16px;
          flex: 0 0 auto;
          text-align: center;
          font-weight: 700;
        }
        .status-text {
          min-width: 0;
          flex: 1;
        }
        .view-toggle {
          display: inline-flex;
          flex: 0 0 auto;
          padding: 2px;
          border-radius: 7px;
          background: rgba(148, 163, 184, 0.18);
        }
        .view-control {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }
        .view-label {
          flex: 0 0 auto;
          font-size: 12px;
          opacity: 0.72;
        }
        .view-button {
          min-width: 38px;
          padding: 3px 8px;
          border: 0;
          border-radius: 5px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font: inherit;
          font-size: 12px;
          line-height: 1.4;
          opacity: 0.72;
        }
        .view-button[aria-pressed="true"] {
          background: rgba(255, 255, 255, 0.82);
          font-weight: 650;
          opacity: 1;
        }
        .view-button:hover, .view-button:focus-visible {
          outline: none;
          opacity: 1;
        }
        .view-button:focus-visible {
          outline: 2px solid currentColor;
          outline-offset: 1px;
        }
        .cancel-button {
          flex: 0 0 auto;
          margin-left: auto;
          padding: 4px 9px;
          border: 1px solid currentColor;
          border-radius: 6px;
          background: transparent;
          color: inherit;
          cursor: pointer;
          font: inherit;
          font-size: 12px;
          line-height: 1.4;
          opacity: 0.75;
        }
        .cancel-button:hover, .cancel-button:focus-visible {
          outline: none;
          background: rgba(255, 255, 255, 0.55);
          opacity: 1;
        }
        .view-announcement {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        @keyframes translator-feedback-spin {
          to { transform: rotate(360deg); }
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
          .feedback {
            border-color: rgba(96, 165, 250, 0.52);
            background: rgba(30, 58, 95, 0.96);
            color: #bfdbfe;
          }
          .feedback[data-state="completed"] {
            border-color: rgba(74, 222, 128, 0.52);
            background: rgba(20, 83, 45, 0.96);
            color: #bbf7d0;
          }
          .feedback[data-state="error"] {
            border-color: rgba(248, 113, 113, 0.52);
            background: rgba(127, 29, 29, 0.96);
            color: #fecaca;
          }
          .view-toggle {
            background: rgba(255, 255, 255, 0.08);
          }
          .view-button[aria-pressed="true"] {
            background: rgba(255, 255, 255, 0.16);
          }
          .cancel-button:hover, .cancel-button:focus-visible {
            background: rgba(148, 163, 184, 0.18);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .highlight,
          .spinner { animation: none; }
        }
      </style>
      <div class="highlights" aria-hidden="true"></div>
      <div class="feedback">
        <div class="feedback-status" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <span class="status-icon" aria-hidden="true" hidden></span>
          <span class="status-text"></span>
        </div>
        <div class="feedback-actions">
          <div class="view-control">
            <span class="view-label" aria-hidden="true">显示</span>
            <div class="view-toggle" role="group" aria-label="切换显示原文或译文">
              <button class="view-button" type="button" data-page-translation-view="original" aria-pressed="false">原文</button>
              <button class="view-button" type="button" data-page-translation-view="translation" aria-pressed="true">译文</button>
            </div>
          </div>
          <button class="cancel-button" type="button" title="停止整页翻译并恢复原文">取消翻译</button>
        </div>
        <span class="view-announcement" role="status" aria-live="polite"></span>
      </div>
    `;
      pageTranslationFeedback = {
        host,
        highlights: root.querySelector(".highlights"),
        panel: root.querySelector(".feedback"),
        spinner: root.querySelector(".spinner"),
        icon: root.querySelector(".status-icon"),
        text: root.querySelector(".status-text"),
        viewButtons: root.querySelectorAll(".view-button"),
        viewAnnouncement: root.querySelector(".view-announcement"),
        cancelButton: root.querySelector(".cancel-button")
      };
      for (const button of pageTranslationFeedback.viewButtons) {
        button.addEventListener("click", () => {
          setPageTranslationView(button.dataset.pageTranslationView);
        });
      }
      pageTranslationFeedback.cancelButton.addEventListener("click", cancelPageTranslation);
      document.documentElement.appendChild(host);
    }

    pageTranslationFeedback.panel.dataset.state = state;
    pageTranslationFeedback.spinner.hidden = state !== "translating";
    pageTranslationFeedback.icon.hidden = state === "translating";
    pageTranslationFeedback.icon.textContent = state === "completed" ? "✓" : "!";
    pageTranslationFeedback.text.textContent = message;
    syncPageTranslationViewControl();
    updatePageTranslationHighlights();
  }

  function syncPageTranslationViewControl() {
    if (!pageTranslationFeedback) {
      return;
    }
    for (const button of pageTranslationFeedback.viewButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.pageTranslationView === pageTranslationView)
      );
    }
  }

  function announcePageTranslationView() {
    if (!pageTranslationFeedback) {
      return;
    }
    pageTranslationFeedback.viewAnnouncement.textContent = `当前显示${
      pageTranslationView === "original" ? "原文" : "译文"
    }`;
  }

  function updatePageTranslationHighlights() {
    if (!pageTranslationFeedback) {
      return;
    }

    pageTranslationFeedback.highlights.replaceChildren();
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
        pageTranslationFeedback.highlights.appendChild(highlight);
      }
    }
  }

  function removePageTranslationFeedback() {
    if (pageTranslationHighlightFrame !== null) {
      cancelAnimationFrame(pageTranslationHighlightFrame);
      pageTranslationHighlightFrame = null;
    }
    pageTranslationHighlightedRecords = [];
    if (pageTranslationFeedback) {
      pageTranslationFeedback.host.remove();
      pageTranslationFeedback = null;
    }
  }

  function createOverlayHost() {
    overlayHost = document.createElement("div");
    overlayHost.setAttribute(overlayAttribute, instanceId);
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
    interruptionMessage.hidden = !interruption;
    interruptionMessage.textContent = interruption ? `${actionName}中断：${interruption}` : "";
    repositionOverlay();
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
  }

  function disconnectPort(port) {
    try {
      port.disconnect();
    } catch (error) {
      console.debug("Failed to disconnect translation service", error);
    }
  }

  function handleContentScriptActivate(event) {
    if (event.detail !== instanceId) {
      teardown();
    }
  }

  function handleOverlayMutations(mutations) {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (
          node.nodeType === 1 &&
          node.hasAttribute(overlayAttribute) &&
          node.getAttribute(overlayAttribute) !== instanceId
        ) {
          node.remove();
        }
      }
    }
  }

  function removeStaleOverlayHosts() {
    for (const child of document.documentElement.children) {
      if (
        child.hasAttribute(overlayAttribute) &&
        child.getAttribute(overlayAttribute) !== instanceId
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
    window.removeEventListener("pagehide", handlePageHide);
    staleOverlayObserver.disconnect();
    try {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      chrome.storage.onChanged.removeListener(handleStorageChange);
    } catch (error) {
      console.debug("Failed to remove translation storage listener", error);
    }
    stopPageTranslation();
    closeOverlay();
  }

  function handleRuntimeMessage(message, sender, sendResponse) {
    if (message?.type === "get-translation-mode") {
      sendResponse({ mode: translationMode });
      return false;
    }
    if (message?.type === "set-translation-mode") {
      const nextTranslationMode = getTranslationMode(message.mode);
      if (translationMode !== nextTranslationMode) {
        if (pageTranslationEnabled) {
          stopPageTranslation();
        } else {
          closeOverlay();
        }
      }
      translationMode = nextTranslationMode;
      syncTranslationBehavior();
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
    }

    if (changes.translationEnabled) {
      syncTranslationBehavior();
    } else if (changes.targetLanguage) {
      if (pageTranslationEnabled) {
        translationMode = defaultTranslationMode;
        stopPageTranslation();
      }
      closeOverlay();
    }
  }

  async function loadTranslationSettings() {
    try {
      const settings = await chrome.storage.local.get("translationEnabled");
      translationEnabled = settings.translationEnabled !== false;
      syncTranslationBehavior();
    } catch (error) {
      translationEnabled = true;
      console.error("Failed to read translation status", error);
      reportRuntimeLog("translation_state_read_failed");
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
  }

  function getTranslationMode(value) {
    return value === "page" ? value : defaultTranslationMode;
  }

  function reportRuntimeLog(event) {
    try {
      chrome.runtime.sendMessage({ type: "runtime-log", event })
        .catch((error) => console.error("Failed to report runtime log", error));
    } catch (error) {
      console.error("Failed to report runtime log", error);
    }
  }

})();
