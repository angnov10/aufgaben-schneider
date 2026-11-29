/**
 * Aufgaben-Schneider – Hauptanwendung
 * Präzises, hochauflösendes Ausschneiden von Aufgaben aus PDFs und Bildern.
 * Keine Build-Schritte, keine Server – 100% lokal im Browser.
 */

(() => {
  'use strict';

  // --- Konstanten & Konfiguration ---
  const PDF_SCALE_FACTOR = 3.0; // ~216 DPI für gestochen scharfen Text & Formeln
  const JPEG_EXPORT_QUALITY = 0.92;
  const MIN_BOX_SIZE = 15; // Minimale Größe eines Rahmens in Pixeln

  // --- Anwendungszustand ---
  const state = {
    docType: null,         // 'pdf' | 'image' | null
    pdfDoc: null,          // PDFDocumentProxy
    currentPage: 1,        // 1-basiert
    totalPages: 1,
    pageCanvases: new Map(), // pageNum -> rendered high-res HTMLCanvasElement (für PDF)
    originalImage: null,   // HTMLImageElement (für Bilder)
    nativeWidth: 0,        // Originalbreite in Pixeln
    nativeHeight: 0,       // Originalhöhe in Pixeln

    // Ausschnitte
    crops: [],             // Array von CropBox-Objekten
    nextCropIndex: 1,      // Zähler für Standardnamen ("Aufgabe 1", ...)
    selectedCropId: null,

    // Ansichtssteuerung (Zoom & Pan)
    scale: 1.0,
    panX: 0,
    panY: 0,
    currentTool: 'crop',   // 'crop' | 'pan'
    isSpacePressed: false,

    // Interaktionsstatus
    interaction: {
      type: null,          // 'draw' | 'move' | 'resize' | 'pan'
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0,
      boxId: null,
      handle: null,
      initialBox: null,
      initialPan: null
    },

    // Multi-Touch Tracking
    activePointers: new Map()
  };

  /**
   * Ein Zuschnittsrahmen-Objekt
   * @typedef {Object} CropBox
   * @property {string} id
   * @property {number} page
   * @property {number} x        - Native X-Koordinate
   * @property {number} y        - Native Y-Koordinate
   * @property {number} width    - Native Breite
   * @property {number} height   - Native Höhe
   * @property {string} label    - Bezeichnung (z.B. "Aufgabe 1")
   */

  // --- DOM-Elemente ---
  const dom = {
    fileInput: document.getElementById('file-input'),
    fileInputInline: document.getElementById('file-input-inline'),
    dropZone: document.getElementById('drop-zone'),
    loadingOverlay: document.getElementById('loading-overlay'),
    loadingText: document.getElementById('loading-text'),
    viewportWrapper: document.getElementById('viewport-wrapper'),
    canvasStage: document.getElementById('canvas-stage'),
    canvasTransformLayer: document.getElementById('canvas-transform-layer'),
    mainCanvas: document.getElementById('main-canvas'),
    selectionLayer: document.getElementById('selection-layer'),

    // Werkzeuge & Zoom
    toolCrop: document.getElementById('tool-crop'),
    toolPan: document.getElementById('tool-pan'),
    btnZoomIn: document.getElementById('btn-zoom-in'),
    btnZoomOut: document.getElementById('btn-zoom-out'),
    btnZoomReset: document.getElementById('btn-zoom-reset'),
    zoomValue: document.getElementById('zoom-value'),

    // Pagination
    pdfPagination: document.getElementById('pdf-pagination'),
    btnPrevPage: document.getElementById('btn-prev-page'),
    btnNextPage: document.getElementById('btn-next-page'),
    pageNumInput: document.getElementById('page-num-input'),
    pageCount: document.getElementById('page-count'),

    // Floating Buttons
    floatingControls: document.getElementById('floating-controls'),
    floatFitBtn: document.getElementById('float-fit-btn'),
    floatOrigBtn: document.getElementById('float-orig-btn'),
    floatClearBtn: document.getElementById('float-clear-btn'),

    // Seitenleiste
    appSidebar: document.getElementById('app-sidebar'),
    btnToggleSidebar: document.getElementById('btn-toggle-sidebar'),
    btnCloseSidebar: document.getElementById('btn-close-sidebar'),
    cropsList: document.getElementById('crops-list'),
    emptyCropsState: document.getElementById('empty-crops-state'),
    cropBadgeCount: document.getElementById('crop-badge-count'),
    totalCropsCount: document.getElementById('total-crops-count'),
    btnDownloadAllZip: document.getElementById('btn-download-all-zip'),

    // Toast
    toast: document.getElementById('toast')
  };

  // --- Initialisierung ---
  function init() {
    setupEventListeners();
    setupDropAndPaste();
  }

  // --- Event Listener Registrierung ---
  function setupEventListeners() {
    // Datei-Inputs
    dom.fileInput.addEventListener('change', handleFileInput);
    dom.fileInputInline.addEventListener('change', handleFileInput);

    // Werkzeug-Umschaltung
    dom.toolCrop.addEventListener('click', () => setTool('crop'));
    dom.toolPan.addEventListener('click', () => setTool('pan'));

    // Zoom-Schaltflächen
    dom.btnZoomIn.addEventListener('click', () => zoomBy(1.2));
    dom.btnZoomOut.addEventListener('click', () => zoomBy(1 / 1.2));
    dom.btnZoomReset.addEventListener('click', fitToScreen);
    dom.floatFitBtn.addEventListener('click', fitToScreen);
    dom.floatOrigBtn.addEventListener('click', () => setZoom(1.0));
    dom.floatClearBtn.addEventListener('click', clearCurrentPageBoxes);

    // PDF Blättern
    dom.btnPrevPage.addEventListener('click', () => goToPage(state.currentPage - 1));
    dom.btnNextPage.addEventListener('click', () => goToPage(state.currentPage + 1));
    dom.pageNumInput.addEventListener('change', (e) => {
      const page = parseInt(e.target.value, 10);
      if (!isNaN(page)) goToPage(page);
    });

    // Sidebar Mobile Toggle
    dom.btnToggleSidebar.addEventListener('click', () => {
      dom.appSidebar.classList.toggle('open');
    });
    dom.btnCloseSidebar.addEventListener('click', () => {
      dom.appSidebar.classList.remove('open');
    });

    // Download All ZIP
    dom.btnDownloadAllZip.addEventListener('click', downloadAllAsZip);

    // Pointer-Events auf der Zeichenfläche
    dom.viewportWrapper.addEventListener('pointerdown', onPointerDown);
    dom.viewportWrapper.addEventListener('pointermove', onPointerMove);
    dom.viewportWrapper.addEventListener('pointerup', onPointerUp);
    dom.viewportWrapper.addEventListener('pointercancel', onPointerUp);

    // Mausrad Zoom & Pan
    dom.viewportWrapper.addEventListener('wheel', onWheel, { passive: false });

    // Tastaturkürzel
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // Fenstergröße anpassen
    window.addEventListener('resize', () => {
      if (state.docType) updateTransform();
    });
  }

  // --- Drag & Drop sowie Zwischenablage ---
  function setupDropAndPaste() {
    // Drag & Drop
    const prevent = (e) => { e.preventDefault(); e.stopPropagation(); };
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(evt => {
      window.addEventListener(evt, prevent, false);
    });

    window.addEventListener('dragover', () => {
      dom.dropZone.classList.add('dragover');
    });

    window.addEventListener('dragleave', (e) => {
      if (e.clientX === 0 && e.clientY === 0) {
        dom.dropZone.classList.remove('dragover');
      }
    });

    window.addEventListener('drop', (e) => {
      dom.dropZone.classList.remove('dragover');
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        loadFile(files[0]);
      }
    });

    // Aus Zwischenablage einfügen (Strg+V / Cmd+V)
    window.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            loadFile(file);
            showToast('Bild aus Zwischenablage geladen!');
            break;
          }
        }
      }
    });
  }

  function handleFileInput(e) {
    const file = e.target.files?.[0];
    if (file) {
      loadFile(file);
    }
    // Zurücksetzen für erneute Auswahl derselben Datei
    e.target.value = '';
  }

  // --- Datei-Verarbeitung ---
  async function loadFile(file) {
    showLoading(true, 'Datei wird geladen...');

    // Vorherigen Dokumentenstatus bereinigen
    state.crops = [];
    state.nextCropIndex = 1;
    state.selectedCropId = null;
    state.pageCanvases.clear();

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    try {
      if (isPdf) {
        state.docType = 'pdf';
        const arrayBuffer = await file.arrayBuffer();
        state.pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        state.totalPages = state.pdfDoc.numPages;
        state.currentPage = 1;

        // UI für Pagination aktualisieren
        dom.pageCount.textContent = state.totalPages;
        dom.pageNumInput.max = state.totalPages;
        dom.pdfPagination.style.display = state.totalPages > 1 ? 'flex' : 'none';

        await renderPdfPage(1);
      } else {
        // Bild (JPG, PNG, WebP)
        state.docType = 'image';
        state.totalPages = 1;
        state.currentPage = 1;
        dom.pdfPagination.style.display = 'none';

        const image = await loadImageFromFile(file);
        state.originalImage = image;
        state.nativeWidth = image.naturalWidth;
        state.nativeHeight = image.naturalHeight;

        // Haupt-Canvas auf Bildgröße setzen und zeichnen
        dom.mainCanvas.width = image.naturalWidth;
        dom.mainCanvas.height = image.naturalHeight;
        const ctx = dom.mainCanvas.getContext('2d');
        ctx.clearRect(0, 0, image.naturalWidth, image.naturalHeight);
        ctx.drawImage(image, 0, 0);

        onPageReady();
      }

      dom.dropZone.style.display = 'none';
      dom.canvasStage.style.display = 'block';
      dom.floatingControls.style.display = 'flex';
      updateSidebar();
      fitToScreen();
      showToast(`Datei erfolgreich geladen: ${file.name}`);
    } catch (err) {
      console.error('Fehler beim Laden der Datei:', err);
      showToast(`Fehler beim Laden: ${err.message}`, 'error');
    } finally {
      showLoading(false);
    }
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Bild konnte nicht geladen werden'));
      };
      img.src = url;
    });
  }

  // --- PDF Rendering in hoher Auflösung (>= 200 DPI) ---
  async function renderPdfPage(pageNum) {
    showLoading(true, `Rendere Seite ${pageNum} in hoher Auflösung...`);

    try {
      let pageCanvas = state.pageCanvases.get(pageNum);

      if (!pageCanvas) {
        const page = await state.pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: PDF_SCALE_FACTOR });

        pageCanvas = document.createElement('canvas');
        pageCanvas.width = viewport.width;
        pageCanvas.height = viewport.height;

        const renderContext = {
          canvasContext: pageCanvas.getContext('2d'),
          viewport: viewport
        };
        await page.render(renderContext).promise;
        state.pageCanvases.set(pageNum, pageCanvas);
      }

      state.nativeWidth = pageCanvas.width;
      state.nativeHeight = pageCanvas.height;

      // Auf Haupt-Canvas übertragen
      dom.mainCanvas.width = pageCanvas.width;
      dom.mainCanvas.height = pageCanvas.height;
      const ctx = dom.mainCanvas.getContext('2d');
      ctx.clearRect(0, 0, pageCanvas.width, pageCanvas.height);
      ctx.drawImage(pageCanvas, 0, 0);

      dom.pageNumInput.value = pageNum;
      dom.btnPrevPage.disabled = pageNum <= 1;
      dom.btnNextPage.disabled = pageNum >= state.totalPages;

      onPageReady();
    } catch (err) {
      console.error(`Fehler beim Rendern von Seite ${pageNum}:`, err);
      showToast('Fehler beim Rendern der PDF-Seite', 'error');
    } finally {
      showLoading(false);
    }
  }

  async function goToPage(targetPage) {
    if (state.docType !== 'pdf') return;
    if (targetPage < 1 || targetPage > state.totalPages) return;
    if (targetPage === state.currentPage) return;

    state.currentPage = targetPage;
    await renderPdfPage(targetPage);
    renderSelectionBoxes();
    updateSidebar();
  }

  function onPageReady() {
    dom.selectionLayer.style.width = `${state.nativeWidth}px`;
    dom.selectionLayer.style.height = `${state.nativeHeight}px`;
    renderSelectionBoxes();
  }

  // --- Ansichtssteuerung (Zoom & Pan) ---
  function setTool(tool) {
    state.currentTool = tool;
    dom.toolCrop.classList.toggle('active', tool === 'crop');
    dom.toolPan.classList.toggle('active', tool === 'pan');
    dom.canvasStage.classList.toggle('pan-mode', tool === 'pan');
  }

  function fitToScreen() {
    if (!state.nativeWidth || !state.nativeHeight) return;

    const viewportRect = dom.viewportWrapper.getBoundingClientRect();
    const padding = 36;
    const availWidth = viewportRect.width - padding * 2;
    const availHeight = viewportRect.height - padding * 2;

    const scaleX = availWidth / state.nativeWidth;
    const scaleY = availHeight / state.nativeHeight;
    const newScale = Math.min(scaleX, scaleY, 1.5); // Nicht übermäßig vergrößern bei kleinen Bildern

    state.scale = newScale;
    state.panX = (viewportRect.width - state.nativeWidth * newScale) / 2;
    state.panY = (viewportRect.height - state.nativeHeight * newScale) / 2;

    updateTransform();
  }

  function setZoom(newScale) {
    const viewportRect = dom.viewportWrapper.getBoundingClientRect();
    const centerX = viewportRect.width / 2;
    const centerY = viewportRect.height / 2;

    zoomAroundPoint(newScale / state.scale, centerX, centerY);
  }

  function zoomBy(factor) {
    const viewportRect = dom.viewportWrapper.getBoundingClientRect();
    zoomAroundPoint(factor, viewportRect.width / 2, viewportRect.height / 2);
  }

  function zoomAroundPoint(factor, screenX, screenY) {
    const currentScale = state.scale;
    let newScale = currentScale * factor;
    newScale = Math.max(0.1, Math.min(newScale, 6.0)); // Zwischen 10% und 600%

    // Anpassen von panX und panY, sodass der Punkt unter dem Cursor stabil bleibt
    state.panX = screenX - (screenX - state.panX) * (newScale / currentScale);
    state.panY = screenY - (screenY - state.panY) * (newScale / currentScale);
    state.scale = newScale;

    updateTransform();
  }

  function updateTransform() {
    dom.canvasTransformLayer.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
    dom.zoomValue.textContent = `${Math.round(state.scale * 100)}%`;
  }

  function onWheel(e) {
    if (!state.docType) return;
    e.preventDefault();

    const rect = dom.viewportWrapper.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    if (e.ctrlKey || e.metaKey || !e.shiftKey) {
      // Zoom
      const zoomFactor = e.deltaY < 0 ? 1.15 : (1 / 1.15);
      zoomAroundPoint(zoomFactor, mouseX, mouseY);
    } else {
      // Horizontales/Vertikales Scrollen
      state.panX -= e.deltaX;
      state.panY -= e.deltaY;
      updateTransform();
    }
  }

  // --- Koordinatenumrechnung ---
  function clientToNativeCoords(clientX, clientY) {
    const layerRect = dom.canvasTransformLayer.getBoundingClientRect();
    const x = (clientX - layerRect.left) / state.scale;
    const y = (clientY - layerRect.top) / state.scale;

    return {
      x: Math.max(0, Math.min(state.nativeWidth, x)),
      y: Math.max(0, Math.min(state.nativeHeight, y))
    };
  }

  // --- Pointer & Touch Interaktion ---
  function onPointerDown(e) {
    if (!state.docType) return;

    // Pointer merken (für Multi-Touch Pinch & Pan)
    state.activePointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    // Wenn 2 Pointer aktiv sind: Multi-Touch Gestensteuerung
    if (state.activePointers.size === 2) {
      state.interaction.type = 'multitouch';
      return;
    }

    // Wenn mittlere Maustaste gedrückt oder Leertaste aktiv oder Pan-Tool gewählt
    const isPanMode = state.currentTool === 'pan' || state.isSpacePressed || e.button === 1;

    if (isPanMode) {
      state.interaction = {
        type: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        initialPan: { x: state.panX, y: state.panY }
      };
      dom.viewportWrapper.setPointerCapture(e.pointerId);
      return;
    }

    // Klick auf ein UI-Element innerhalb der Boxen (z.B. Griff, Lösch-Button)
    const target = e.target;
    if (target.classList.contains('handle')) {
      const boxId = target.dataset.boxId;
      const handle = target.dataset.handle;
      const box = state.crops.find(c => c.id === boxId);
      if (box) {
        state.selectedCropId = boxId;
        const nativePt = clientToNativeCoords(e.clientX, e.clientY);
        state.interaction = {
          type: 'resize',
          boxId,
          handle,
          startX: nativePt.x,
          startY: nativePt.y,
          initialBox: { ...box }
        };
        dom.viewportWrapper.setPointerCapture(e.pointerId);
        renderSelectionBoxes();
        return;
      }
    }

    if (target.closest('.box-delete-btn')) {
      const boxId = target.closest('.crop-box').dataset.boxId;
      deleteCropBox(boxId);
      return;
    }

    const boxEl = target.closest('.crop-box');
    if (boxEl) {
      const boxId = boxEl.dataset.boxId;
      const box = state.crops.find(c => c.id === boxId);
      if (box) {
        state.selectedCropId = boxId;
        const nativePt = clientToNativeCoords(e.clientX, e.clientY);
        state.interaction = {
          type: 'move',
          boxId,
          startX: nativePt.x,
          startY: nativePt.y,
          initialBox: { ...box }
        };
        dom.viewportWrapper.setPointerCapture(e.pointerId);
        renderSelectionBoxes();
        updateSidebarActive();
        return;
      }
    }

    // Neuer Rahmen wird gezeichnet
    if (state.currentTool === 'crop' && e.button === 0) {
      const nativePt = clientToNativeCoords(e.clientX, e.clientY);
      state.interaction = {
        type: 'draw',
        startX: nativePt.x,
        startY: nativePt.y,
        currentX: nativePt.x,
        currentY: nativePt.y
      };
      state.selectedCropId = null;
      dom.viewportWrapper.setPointerCapture(e.pointerId);
      updateDrawingBox();
    }
  }

  function onPointerMove(e) {
    if (!state.activePointers.has(e.pointerId)) return;
    state.activePointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    // Multi-Touch (2 Finger Pinch-to-Zoom & Pan)
    if (state.activePointers.size === 2 && state.interaction.type === 'multitouch') {
      handlePinchZoom();
      return;
    }

    const inter = state.interaction;
    if (!inter.type) return;

    if (inter.type === 'pan') {
      const dx = e.clientX - inter.startX;
      const dy = e.clientY - inter.startY;
      state.panX = inter.initialPan.x + dx;
      state.panY = inter.initialPan.y + dy;
      updateTransform();
      return;
    }

    const nativePt = clientToNativeCoords(e.clientX, e.clientY);

    if (inter.type === 'draw') {
      inter.currentX = nativePt.x;
      inter.currentY = nativePt.y;
      updateDrawingBox();
      return;
    }

    if (inter.type === 'move') {
      const dx = nativePt.x - inter.startX;
      const dy = nativePt.y - inter.startY;
      const box = state.crops.find(c => c.id === inter.boxId);
      if (box) {
        let newX = inter.initialBox.x + dx;
        let newY = inter.initialBox.y + dy;
        // Begrenzung innerhalb der Seite
        newX = Math.max(0, Math.min(state.nativeWidth - box.width, newX));
        newY = Math.max(0, Math.min(state.nativeHeight - box.height, newY));
        box.x = Math.round(newX);
        box.y = Math.round(newY);
        updateBoxElement(box);
      }
      return;
    }

    if (inter.type === 'resize') {
      const box = state.crops.find(c => c.id === inter.boxId);
      if (box) {
        resizeBox(box, inter.handle, nativePt.x, nativePt.y, inter.initialBox);
        updateBoxElement(box);
      }
    }
  }

  function onPointerUp(e) {
    state.activePointers.delete(e.pointerId);

    const inter = state.interaction;
    if (!inter.type) return;

    if (inter.type === 'draw') {
      removeDrawingBox();
      const x1 = Math.min(inter.startX, inter.currentX);
      const y1 = Math.min(inter.startY, inter.currentY);
      const x2 = Math.max(inter.startX, inter.currentX);
      const y2 = Math.max(inter.startY, inter.currentY);
      const w = x2 - x1;
      const h = y2 - y1;

      if (w >= MIN_BOX_SIZE && h >= MIN_BOX_SIZE) {
        const newBox = {
          id: 'crop_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
          page: state.currentPage,
          x: Math.round(x1),
          y: Math.round(y1),
          width: Math.round(w),
          height: Math.round(h),
          label: `Aufgabe ${state.nextCropIndex++}`
        };
        state.crops.push(newBox);
        state.selectedCropId = newBox.id;
        renderSelectionBoxes();
        updateSidebar();
      }
    } else if (inter.type === 'move' || inter.type === 'resize') {
      updateSidebarPreviews();
    }

    state.interaction = { type: null };
  }

  // Multi-Touch Pinch Zoom Unterstützung
  let previousTouchDistance = null;
  let previousTouchMidpoint = null;

  function handlePinchZoom() {
    const pointers = Array.from(state.activePointers.values());
    if (pointers.length < 2) return;

    const p1 = pointers[0];
    const p2 = pointers[1];

    const dx = p2.clientX - p1.clientX;
    const dy = p2.clientY - p1.clientY;
    const distance = Math.hypot(dx, dy);
    const midpoint = {
      x: (p1.clientX + p2.clientX) / 2,
      y: (p1.clientY + p2.clientY) / 2
    };

    if (previousTouchDistance) {
      const factor = distance / previousTouchDistance;
      const rect = dom.viewportWrapper.getBoundingClientRect();
      const midX = midpoint.x - rect.left;
      const midY = midpoint.y - rect.top;

      zoomAroundPoint(factor, midX, midY);

      if (previousTouchMidpoint) {
        state.panX += midpoint.x - previousTouchMidpoint.x;
        state.panY += midpoint.y - previousTouchMidpoint.y;
        updateTransform();
      }
    }

    previousTouchDistance = distance;
    previousTouchMidpoint = midpoint;
  }

  // --- Rahmen-Größenänderung (Resize) ---
  function resizeBox(box, handle, curX, curY, initBox) {
    let x1 = initBox.x;
    let y1 = initBox.y;
    let x2 = initBox.x + initBox.width;
    let y2 = initBox.y + initBox.height;

    if (handle.includes('e')) x2 = Math.min(state.nativeWidth, Math.max(x1 + MIN_BOX_SIZE, curX));
    if (handle.includes('s')) y2 = Math.min(state.nativeHeight, Math.max(y1 + MIN_BOX_SIZE, curY));
    if (handle.includes('w')) x1 = Math.max(0, Math.min(x2 - MIN_BOX_SIZE, curX));
    if (handle.includes('n')) y1 = Math.max(0, Math.min(y2 - MIN_BOX_SIZE, curY));

    box.x = Math.round(x1);
    box.y = Math.round(y1);
    box.width = Math.round(x2 - x1);
    box.height = Math.round(y2 - y1);
  }

  // --- Virtuelle Zeichnung beim Ziehen ---
  let drawingBoxEl = null;

  function updateDrawingBox() {
    if (!drawingBoxEl) {
      drawingBoxEl = document.createElement('div');
      drawingBoxEl.className = 'crop-box-drawing';
      dom.selectionLayer.appendChild(drawingBoxEl);
    }

    const inter = state.interaction;
    const x = Math.min(inter.startX, inter.currentX);
    const y = Math.min(inter.startY, inter.currentY);
    const w = Math.abs(inter.currentX - inter.startX);
    const h = Math.abs(inter.currentY - inter.startY);

    drawingBoxEl.style.left = `${x}px`;
    drawingBoxEl.style.top = `${y}px`;
    drawingBoxEl.style.width = `${w}px`;
    drawingBoxEl.style.height = `${h}px`;
  }

  function removeDrawingBox() {
    if (drawingBoxEl) {
      drawingBoxEl.remove();
      drawingBoxEl = null;
    }
  }

  // --- Rendern der Zuschnittsrahmen auf der Leinwand ---
  function renderSelectionBoxes() {
    dom.selectionLayer.innerHTML = '';

    const pageBoxes = state.crops.filter(c => c.page === state.currentPage);
    pageBoxes.forEach(box => {
      const boxEl = createBoxElement(box);
      dom.selectionLayer.appendChild(boxEl);
    });
  }

  function createBoxElement(box) {
    const el = document.createElement('div');
    el.className = `crop-box ${box.id === state.selectedCropId ? 'selected' : ''}`;
    el.id = `el_${box.id}`;
    el.dataset.boxId = box.id;

    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;

    // Titel-Badge
    const tag = document.createElement('div');
    tag.className = 'box-tag';
    tag.textContent = box.label;
    el.appendChild(tag);

    // Lösch-Button
    const delBtn = document.createElement('button');
    delBtn.className = 'box-delete-btn';
    delBtn.title = 'Rahmen löschen';
    delBtn.innerHTML = '&times;';
    el.appendChild(delBtn);

    // 8 Griffe (NW, N, NE, E, SE, S, SW, W)
    const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    handles.forEach(pos => {
      const h = document.createElement('div');
      h.className = `handle ${pos}`;
      h.dataset.handle = pos;
      h.dataset.boxId = box.id;
      el.appendChild(h);
    });

    return el;
  }

  function updateBoxElement(box) {
    const el = document.getElementById(`el_${box.id}`);
    if (el) {
      el.style.left = `${box.x}px`;
      el.style.top = `${box.y}px`;
      el.style.width = `${box.width}px`;
      el.style.height = `${box.height}px`;
      const tag = el.querySelector('.box-tag');
      if (tag) tag.textContent = box.label;
    }
  }

  function deleteCropBox(boxId) {
    state.crops = state.crops.filter(c => c.id !== boxId);
    if (state.selectedCropId === boxId) {
      state.selectedCropId = null;
    }
    renderSelectionBoxes();
    updateSidebar();
  }

  function clearCurrentPageBoxes() {
    if (!confirm(`Möchtest du alle Rahmen auf Seite ${state.currentPage} wirklich entfernen?`)) return;
    state.crops = state.crops.filter(c => c.page !== state.currentPage);
    state.selectedCropId = null;
    renderSelectionBoxes();
    updateSidebar();
  }

  // --- Tastaturkürzel ---
  function onKeyDown(e) {
    if (e.target.tagName === 'INPUT') return;

    if (e.code === 'Space' && !state.isSpacePressed) {
      state.isSpacePressed = true;
      dom.canvasStage.classList.add('pan-mode');
    } else if (e.key === 'c' || e.key === 'C') {
      setTool('crop');
    } else if (e.key === 'h' || e.key === 'H') {
      setTool('pan');
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (state.selectedCropId) {
        deleteCropBox(state.selectedCropId);
      }
    } else if (e.key === '+' || e.key === '=') {
      zoomBy(1.2);
    } else if (e.key === '-' || e.key === '_') {
      zoomBy(1 / 1.2);
    } else if (e.key === '0' || e.key === 'f' || e.key === 'F') {
      fitToScreen();
    } else if (e.key === 'ArrowLeft') {
      if (state.docType === 'pdf') goToPage(state.currentPage - 1);
    } else if (e.key === 'ArrowRight') {
      if (state.docType === 'pdf') goToPage(state.currentPage + 1);
    }
  }

  function onKeyUp(e) {
    if (e.code === 'Space') {
      state.isSpacePressed = false;
      if (state.currentTool !== 'pan') {
        dom.canvasStage.classList.remove('pan-mode');
      }
    }
  }

  // --- Hochauflösende Ausschnittserzeugung (Originalauflösung!) ---
  async function generateCropCanvas(box) {
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = box.width;
    cropCanvas.height = box.height;
    const ctx = cropCanvas.getContext('2d');

    if (state.docType === 'pdf') {
      let pageCanvas = state.pageCanvases.get(box.page);
      if (!pageCanvas) {
        // Falls Seite noch nicht gerendert wurde, jetzt in hoher Auflösung rendern
        const page = await state.pdfDoc.getPage(box.page);
        const viewport = page.getViewport({ scale: PDF_SCALE_FACTOR });
        pageCanvas = document.createElement('canvas');
        pageCanvas.width = viewport.width;
        pageCanvas.height = viewport.height;
        await page.render({
          canvasContext: pageCanvas.getContext('2d'),
          viewport: viewport
        }).promise;
        state.pageCanvases.set(box.page, pageCanvas);
      }

      ctx.drawImage(
        pageCanvas,
        box.x, box.y, box.width, box.height,
        0, 0, box.width, box.height
      );
    } else if (state.docType === 'image' && state.originalImage) {
      ctx.drawImage(
        state.originalImage,
        box.x, box.y, box.width, box.height,
        0, 0, box.width, box.height
      );
    }

    return cropCanvas;
  }

  // --- Seitenleiste aktualisieren ---
  function updateSidebar() {
    const count = state.crops.length;
    dom.cropBadgeCount.textContent = count;
    dom.totalCropsCount.textContent = count;
    dom.btnDownloadAllZip.disabled = count === 0;

    if (count === 0) {
      dom.emptyCropsState.style.display = 'block';
      dom.cropsList.querySelectorAll('.crop-card').forEach(el => el.remove());
      return;
    }

    dom.emptyCropsState.style.display = 'none';

    // Vorhandene Karten aktualisieren / Neue Karten anlegen
    const existingCards = new Map();
    dom.cropsList.querySelectorAll('.crop-card').forEach(card => {
      existingCards.set(card.dataset.boxId, card);
    });

    state.crops.forEach(box => {
      let card = existingCards.get(box.id);
      if (!card) {
        card = createCropCard(box);
        dom.cropsList.appendChild(card);
      } else {
        existingCards.delete(box.id);
      }
      updateCardContent(card, box);
    });

    // Überschüssige Karten löschen
    existingCards.forEach(card => card.remove());

    updateSidebarActive();
  }

  function createCropCard(box) {
    const card = document.createElement('div');
    card.className = 'crop-card';
    card.dataset.boxId = box.id;

    card.innerHTML = `
      <div class="crop-card-header">
        <input type="text" class="crop-title-input" value="${escapeHtml(box.label)}" title="Name bearbeiten">
        ${state.docType === 'pdf' ? `<span class="crop-page-badge">Seite ${box.page}</span>` : ''}
      </div>
      <div class="crop-preview-wrapper" title="Klicken, um diesen Rahmen anzuzeigen">
        <img class="crop-preview-img" alt="${escapeHtml(box.label)}">
      </div>
      <div class="crop-card-meta">
        <span class="crop-dims">${box.width} &times; ${box.height} px</span>
        <span class="crop-dpi">${state.docType === 'pdf' ? '~216 DPI' : 'Original'}</span>
      </div>
      <div class="crop-card-actions">
        <button class="btn-card copy-btn" title="Als PNG in Zwischenablage kopieren">
          <span>📋 Kopieren</span>
        </button>
        <button class="btn-card save-btn" title="Als JPEG herunterladen (Qualität 0.92)">
          <span>💾 JPEG</span>
        </button>
        <button class="btn-card delete-btn" title="Ausschnitt löschen">
          <span>🗑</span>
        </button>
      </div>
    `;

    // Events für die Karte
    const input = card.querySelector('.crop-title-input');
    input.addEventListener('change', (e) => {
      box.label = e.target.value.trim() || `Aufgabe`;
      e.target.value = box.label;
      updateBoxElement(box);
    });

    const preview = card.querySelector('.crop-preview-wrapper');
    preview.addEventListener('click', () => {
      if (state.docType === 'pdf' && box.page !== state.currentPage) {
        goToPage(box.page).then(() => focusCropBox(box));
      } else {
        focusCropBox(box);
      }
    });

    const copyBtn = card.querySelector('.copy-btn');
    copyBtn.addEventListener('click', () => copyCropToClipboard(box, copyBtn));

    const saveBtn = card.querySelector('.save-btn');
    saveBtn.addEventListener('click', () => downloadCropAsJpeg(box));

    const delBtn = card.querySelector('.delete-btn');
    delBtn.addEventListener('click', () => deleteCropBox(box.id));

    return card;
  }

  function updateCardContent(card, box) {
    const input = card.querySelector('.crop-title-input');
    if (document.activeElement !== input) {
      input.value = box.label;
    }

    const dims = card.querySelector('.crop-dims');
    if (dims) dims.innerHTML = `${box.width} &times; ${box.height} px`;

    // Thumbnail asynchron erzeugen
    generateCropCanvas(box).then(canvas => {
      const img = card.querySelector('.crop-preview-img');
      if (img) img.src = canvas.toDataURL('image/jpeg', 0.85);
    });
  }

  function updateSidebarPreviews() {
    state.crops.forEach(box => {
      const card = dom.cropsList.querySelector(`.crop-card[data-box-id="${box.id}"]`);
      if (card) updateCardContent(card, box);
    });
  }

  function updateSidebarActive() {
    dom.cropsList.querySelectorAll('.crop-card').forEach(card => {
      const isSelected = card.dataset.boxId === state.selectedCropId;
      card.classList.toggle('active', isSelected);
      if (isSelected) {
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  function focusCropBox(box) {
    state.selectedCropId = box.id;
    renderSelectionBoxes();
    updateSidebarActive();

    // Sanft zentrieren
    const viewportRect = dom.viewportWrapper.getBoundingClientRect();
    const boxCenterX = (box.x + box.width / 2) * state.scale;
    const boxCenterY = (box.y + box.height / 2) * state.scale;

    state.panX = (viewportRect.width / 2) - boxCenterX;
    state.panY = (viewportRect.height / 2) - boxCenterY;
    updateTransform();
  }

  // --- Einzelner Export: In Zwischenablage kopieren (PNG) ---
  async function copyCropToClipboard(box, btnEl) {
    try {
      const canvas = await generateCropCanvas(box);
      canvas.toBlob(async (blob) => {
        if (!blob) {
          showToast('Fehler bei der Bilderzeugung', 'error');
          return;
        }

        try {
          // navigator.clipboard.write mit ClipboardItem 'image/png'
          const item = new ClipboardItem({ 'image/png': blob });
          await navigator.clipboard.write([item]);

          // Visuelles Feedback am Button
          if (btnEl) {
            btnEl.classList.add('copied-success');
            const origHtml = btnEl.innerHTML;
            btnEl.innerHTML = '<span>✓ Kopiert!</span>';
            setTimeout(() => {
              btnEl.classList.remove('copied-success');
              btnEl.innerHTML = origHtml;
            }, 1600);
          }

          showToast(`"${box.label}" in die Zwischenablage kopiert!`);
        } catch (clipErr) {
          console.error('Zwischenablage-Fehler:', clipErr);
          showToast('Kopieren in Zwischenablage nicht gestattet oder unterstützt', 'error');
        }
      }, 'image/png');
    } catch (err) {
      console.error(err);
      showToast('Fehler beim Kopieren', 'error');
    }
  }

  // --- Einzelner Export: Als JPEG speichern ---
  async function downloadCropAsJpeg(box) {
    try {
      const canvas = await generateCropCanvas(box);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const filename = `${sanitizeFilename(box.label)}.jpg`;
        downloadBlob(blob, filename);
        showToast(`"${filename}" gespeichert`);
      }, 'image/jpeg', JPEG_EXPORT_QUALITY);
    } catch (err) {
      console.error('Download-Fehler:', err);
      showToast('Fehler beim Herunterladen', 'error');
    }
  }

  // --- Alle als ZIP herunterladen ---
  async function downloadAllAsZip() {
    if (state.crops.length === 0) return;

    showLoading(true, 'Erstelle ZIP-Archiv aus allen Aufgaben...');

    try {
      const zip = new JSZip();
      const usedNames = new Set();

      for (let i = 0; i < state.crops.length; i++) {
        const box = state.crops[i];
        dom.loadingText.textContent = `Erstelle Ausschnitt ${i + 1} von ${state.crops.length}: ${box.label}...`;

        const canvas = await generateCropCanvas(box);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', JPEG_EXPORT_QUALITY));

        let baseName = sanitizeFilename(box.label);
        let finalName = baseName;
        let counter = 2;
        while (usedNames.has(finalName.toLowerCase())) {
          finalName = `${baseName}_${counter++}`;
        }
        usedNames.add(finalName.toLowerCase());

        zip.file(`${finalName}.jpg`, blob);
      }

      dom.loadingText.textContent = 'ZIP-Archiv wird komprimiert...';
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadBlob(zipBlob, 'aufgaben-ausschnitte.zip');

      showToast(`ZIP-Archiv mit ${state.crops.length} Aufgaben erfolgreich heruntergeladen!`);
    } catch (err) {
      console.error('ZIP-Erstellungsfehler:', err);
      showToast('Fehler beim Erstellen der ZIP-Datei', 'error');
    } finally {
      showLoading(false);
    }
  }

  // --- Hilfsfunktionen ---
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  function sanitizeFilename(name) {
    return name
      .replace(/[\/\\:*?"<>|]/g, '_')
      .replace(/\s+/g, '_')
      .trim() || 'aufgabe';
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  let toastTimeout = null;
  function showToast(message, type = 'success') {
    dom.toast.textContent = message;
    dom.toast.className = `toast show ${type}`;
    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      dom.toast.classList.remove('show');
    }, 2800);
  }

  function showLoading(show, text = 'Laden...') {
    dom.loadingOverlay.style.display = show ? 'flex' : 'none';
    dom.loadingText.textContent = text;
  }

  // Anwendungsstart
  init();
})();
