// Initialize Icons
lucide.createIcons();

// Configure PDF.js Worker
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.11.338/pdf.worker.min.js`;

// DOM Helper
const el = id => document.getElementById(id);

// --- GLOBAL STATE ---
const STATE = {
    questions: [], 
    answerKey: {},
    testSettings: {
        title: "Untitled Test",
        description: "",
        duration: 180,
        marking: {
            SingleCorrect: {correct: 4, incorrect: -1},
            MultipleCorrect: {correct: 4, incorrect: -1},
            Numerical: {correct: 4, incorrect: 0}
        }
    },
    // Runtime Variables
    currentTestQs: [],
    userResponses: {},
    qStatus: [],
    timerInterval: null,
    timeLeft: 0,
    currentQuestionIndex: 0,
    tempCroppedImages: [],
    timePerQuestion: {},
    lastQuestionChangeTimestamp: null,
    isPaused: false,
    isTestActive: false
};

// --- THEME MANAGEMENT ---
const themeToggle = el('theme-toggle');
const applyTheme = (theme) => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    el('theme-icon-light').classList.toggle('hidden', theme === 'dark');
    el('theme-icon-dark').classList.toggle('hidden', theme !== 'dark');
    localStorage.setItem('theme', theme);
};
themeToggle.addEventListener('click', () => applyTheme(localStorage.getItem('theme') === 'dark' ? 'light' : 'dark'));

// --- MATH TYPESETTING (KaTeX) ---
function renderMath(element) {
    renderMathInElement(element, {
        delimiters: [
            {left: '$$', right: '$$', display: true},
            {left: '$', right: '$', display: false},
            {left: '\\(', right: '\\)', display: false},
            {left: '\\[', right: '\\]', display: true}
        ],
        throwOnError: false
    });
}

// --- LOADING INDICATOR ---
function showLoading(msg) {
    el('loading-text').textContent = msg || 'Processing...';
    const overlay = el('loading-overlay');
    overlay.classList.remove('hidden');
    overlay.style.display = 'flex'; // Explicitly set display
}
function hideLoading() {
    const overlay = el('loading-overlay');
    overlay.classList.add('hidden');
    overlay.style.display = 'none'; // Explicitly hide
}

// --- STORAGE & SESSION PERSISTENCE ---
function saveData() {
    try {
        localStorage.setItem('cbt_qs', JSON.stringify(STATE.questions));
        localStorage.setItem('cbt_key', JSON.stringify(STATE.answerKey));
        localStorage.setItem('cbt_sets', JSON.stringify(STATE.testSettings));
    } catch (e) { alert("Local Storage Full! Clear data or delete questions."); }
}

function loadData() {
    try {
        STATE.questions = JSON.parse(localStorage.getItem('cbt_qs') || '[]');
        STATE.answerKey = JSON.parse(localStorage.getItem('cbt_key') || '{}');
        const savedSettings = JSON.parse(localStorage.getItem('cbt_sets'));
        if (savedSettings) STATE.testSettings = {...STATE.testSettings, ...savedSettings};
        updateDisplayInfo();
    } catch(e) { console.error("Data load error", e); }
    
    renderQuestionsList();
    
    // Check for Resume
    if (localStorage.getItem('cbt_resume_session')) {
        el('resume-modal').classList.remove('hidden');
    }
}

function updateDisplayInfo() {
    el('display-title').textContent = STATE.testSettings.title;
    el('display-desc').textContent = STATE.testSettings.description || "No description provided.";
    el('nav-test-info').textContent = STATE.testSettings.title;
}

// --- SESSION RESUME LOGIC ---
function saveSessionState() {
    if (!STATE.isTestActive) return;
    const session = {
        currentTestQs: STATE.currentTestQs,
        userResponses: STATE.userResponses,
        qStatus: STATE.qStatus,
        timeLeft: STATE.timeLeft,
        currentQuestionIndex: STATE.currentQuestionIndex,
        timePerQuestion: STATE.timePerQuestion,
        lastQuestionChangeTimestamp: STATE.lastQuestionChangeTimestamp,
        isPaused: STATE.isPaused,
        timestamp: Date.now()
    };
    localStorage.setItem('cbt_resume_session', JSON.stringify(session));
}

function clearSessionState() {
    localStorage.removeItem('cbt_resume_session');
    STATE.isTestActive = false;
}

el('resume-session-btn').onclick = () => {
    try {
        const s = JSON.parse(localStorage.getItem('cbt_resume_session'));
        if (!s) return;
        
        // Restore State
        STATE.currentTestQs = s.currentTestQs;
        STATE.userResponses = s.userResponses;
        STATE.qStatus = s.qStatus;
        STATE.timeLeft = s.timeLeft;
        STATE.currentQuestionIndex = s.currentQuestionIndex;
        STATE.timePerQuestion = s.timePerQuestion;
        STATE.isPaused = s.isPaused;
        STATE.isTestActive = true;
        STATE.lastQuestionChangeTimestamp = Date.now(); 

        el('resume-modal').classList.add('hidden');
        
        // Restore UI
        showPage('test');
        renderNavGrid();
        loadQuestion(STATE.currentQuestionIndex);
        startTimer();
        if (STATE.isPaused) {
            STATE.isPaused = false; // togglePause flips it back to true
            togglePause();
        }
    } catch (e) {
        clearSessionState();
        el('resume-modal').classList.add('hidden');
    }
};

el('discard-session-btn').onclick = () => {
    clearSessionState();
    el('resume-modal').classList.add('hidden');
};

window.addEventListener('beforeunload', () => saveSessionState());
document.addEventListener('visibilitychange', () => { if(document.hidden) saveSessionState(); });

// --- VIEW MANAGEMENT ---
const pages = { setup: el('setup-page'), test: el('test-page'), result: el('result-page') };

function showPage(pageName) {
    Object.values(pages).forEach(p => p.classList.add('hidden'));
    pages[pageName].classList.remove('hidden');
    
    if(pageName === 'test') {
        el('test-timer-container').classList.remove('hidden');
        el('pause-test-btn').classList.remove('hidden');
    } else {
        el('test-timer-container').classList.add('hidden');
        el('pause-test-btn').classList.add('hidden');
    }
    window.scrollTo(0,0);
}

// --- PDF VIEWER (Original Robust Logic) ---
let pdfDoc = null, pageNum = 1, scale = 1.2, canvasCtx = el('pdf-canvas').getContext('2d');
let cropping = false, cropStart = {}, cropEnd = {};

el('pdf-upload').addEventListener('change', function(e) {
    const file = e.target.files[0];
    if(file && file.type === 'application/pdf') {
        showLoading("Loading PDF...");
        const fr = new FileReader();
        fr.onload = function() {
            const ta = new Uint8Array(this.result);
            pdfjsLib.getDocument(ta).promise.then(pdf => {
                pdfDoc = pdf;
                el('page-count').textContent = pdf.numPages;
                el('pdf-controls').classList.remove('hidden');
                el('empty-state').classList.add('hidden');
                el('pdf-viewer').classList.remove('hidden');
                el('crop-hint').classList.remove('hidden');
                setTimeout(() => el('crop-hint').classList.add('hidden'), 5000);
                renderPage(1);
                hideLoading();
            });
        };
        fr.readAsArrayBuffer(file);
    }
});

function renderPage(num) {
    if(!pdfDoc) return;
    pdfDoc.getPage(num).then(page => {
        const containerWidth = el('pdf-scroll-container').clientWidth - 64; // padding
        const unscaledViewport = page.getViewport({scale: 1});
        const fitScale = containerWidth / unscaledViewport.width;
        const finalScale = scale * (fitScale > 1 ? fitScale : 1.5); 
        
        const viewport = page.getViewport({ scale: finalScale });
        el('pdf-canvas').height = viewport.height;
        el('pdf-canvas').width = viewport.width;
        el('text-layer').style.width = viewport.width + 'px';
        el('text-layer').style.height = viewport.height + 'px';
        el('zoom-level').textContent = Math.round(finalScale * 100) + '%';
        el('page-num').textContent = num;

        const renderContext = { canvasContext: canvasCtx, viewport: viewport };
        page.render(renderContext);
        
        page.getTextContent().then(textContent => {
            el('text-layer').innerHTML = '';
            pdfjsLib.renderTextLayer({
                textContentSource: textContent, container: el('text-layer'), viewport: viewport, textDivs: []
            });
        });
    });
}

el('prev-page').onclick = () => { if(pageNum > 1) renderPage(--pageNum); };
el('next-page').onclick = () => { if(pdfDoc && pageNum < pdfDoc.numPages) renderPage(++pageNum); };
el('zoom-in-btn').onclick = () => { scale += 0.2; renderPage(pageNum); };
el('zoom-out-btn').onclick = () => { if(scale > 0.6) scale -= 0.2; renderPage(pageNum); };

// --- CROP HANDLER ---
const canvas = el('pdf-canvas');
canvas.addEventListener('mousedown', e => {
    if(!pdfDoc) return;
    cropping = true;
    const r = canvas.getBoundingClientRect();
    cropStart = { x: e.clientX - r.left, y: e.clientY - r.top };
    Object.assign(el('crop-box').style, { left: cropStart.x+'px', top: cropStart.y+'px', width:0, height:0, display:'block' });
});

canvas.addEventListener('mousemove', e => {
    if(!cropping) return;
    const r = canvas.getBoundingClientRect();
    cropEnd = { x: e.clientX - r.left, y: e.clientY - r.top };
    const w = Math.abs(cropEnd.x - cropStart.x), h = Math.abs(cropEnd.y - cropStart.y);
    const l = Math.min(cropStart.x, cropEnd.x), t = Math.min(cropStart.y, cropEnd.y);
    Object.assign(el('crop-box').style, { left: l+'px', top: t+'px', width: w+'px', height: h+'px' });
});

canvas.addEventListener('mouseup', async e => {
    if(!cropping) return;
    cropping = false;
    el('crop-box').style.display = 'none';
    const r = canvas.getBoundingClientRect();
    cropEnd = { x: e.clientX - r.left, y: e.clientY - r.top };
    const w = Math.abs(cropEnd.x - cropStart.x), h = Math.abs(cropEnd.y - cropStart.y);
    if(w < 10 || h < 10) return; 

    const l = Math.min(cropStart.x, cropEnd.x), t = Math.min(cropStart.y, cropEnd.y);
    
    // Capture High-Res from Canvas
    const tempC = document.createElement('canvas');
    const s = 2; // Supersample
    tempC.width = w * s; tempC.height = h * s;
    const tCtx = tempC.getContext('2d');
    tCtx.fillStyle = 'white'; tCtx.fillRect(0,0,tempC.width,tempC.height);
    tCtx.drawImage(canvas, l, t, w, h, 0, 0, tempC.width, tempC.height);

    STATE.tempCroppedImages.push(tempC.toDataURL('image/jpeg', 0.9));
    updateCropPreviews();
    
    el('question-setup-form').classList.remove('hidden');
    el('setup-placeholder').classList.add('hidden');
    el('question-setup-form').scrollIntoView({behavior: 'smooth', block: 'center'});
});

function updateCropPreviews() {
    const c = el('crop-preview-container'); c.innerHTML = '';
    STATE.tempCroppedImages.forEach((img, idx) => {
        const div = document.createElement('div');
        div.className = 'relative group flex-shrink-0';
        div.innerHTML = `<img src="${img}" class="h-20 w-auto rounded-lg border border-slate-300 shadow-sm bg-white object-contain">
        <button onclick="removeCrop(${idx})" class="absolute -top-2 -right-2 bg-red-500 hover:bg-red-600 text-white rounded-full p-1 w-6 h-6 flex items-center justify-center text-xs shadow-md opacity-0 group-hover:opacity-100 transition-opacity">×</button>`;
        c.appendChild(div);
    });
    if(STATE.tempCroppedImages.length===0) {
        el('question-setup-form').classList.add('hidden');
        el('setup-placeholder').classList.remove('hidden');
    }
}
window.removeCrop = idx => { STATE.tempCroppedImages.splice(idx, 1); updateCropPreviews(); };
el('cancel-crop-btn').onclick = () => { STATE.tempCroppedImages = []; updateCropPreviews(); };

el('add-question-btn').onclick = async () => {
    if(STATE.tempCroppedImages.length === 0) return;
    // Stitch images vertically if multiple
    const imgs = await Promise.all(STATE.tempCroppedImages.map(src => new Promise(r => {const i=new Image(); i.onload=()=>r(i); i.src=src;})));
    const w = Math.max(...imgs.map(i => i.width));
    const h = imgs.reduce((a,b) => a + b.height + 10, 0);
    const cvs = document.createElement('canvas');
    cvs.width = w; cvs.height = h;
    const ctx = cvs.getContext('2d');
    ctx.fillStyle='white'; ctx.fillRect(0,0,w,h);
    let y=0;
    imgs.forEach(i => { ctx.drawImage(i, 0, y); y += i.height + 10; });
    
    const q = {
        id: 'q'+Date.now() + Math.random().toString(36).substr(2,5),
        mode: 'image',
        subject: el('q-subject').value,
        type: el('q-type').value,
        image: cvs.toDataURL('image/jpeg', 0.85),
        options: el('q-type').value === 'Numerical' ? [] : ['A','B','C','D']
    };
    STATE.questions.push(q);
    saveData();
    renderQuestionsList();
    STATE.tempCroppedImages = []; updateCropPreviews();
};

// --- MANUAL ADD (Text/KaTeX) ---
el('manual-add-btn').onclick = () => {
    el('manual-q-text').value = ''; 
    el('opt-a').value = ''; el('opt-b').value = ''; el('opt-c').value = ''; el('opt-d').value = '';
    updateManualPreview();
    el('manual-add-modal').classList.remove('hidden');
    toggleManualOptions();
};

el('manual-cancel-btn').onclick = () => el('manual-add-modal').classList.add('hidden');
el('manual-q-type').onchange = toggleManualOptions;

function toggleManualOptions() {
    const type = el('manual-q-type').value;
    el('manual-options-container').style.display = type === 'Numerical' ? 'none' : 'block';
    updateManualPreview();
}

// Live Preview
['manual-q-text', 'opt-a', 'opt-b', 'opt-c', 'opt-d'].forEach(id => {
    el(id).addEventListener('input', updateManualPreview);
});

function updateManualPreview() {
    const text = el('manual-q-text').value;
    const type = el('manual-q-type').value;
    const prevText = el('preview-q-text');
    const prevOpts = el('preview-options');

    // Render Text
    prevText.innerHTML = text ? text.replace(/\n/g, '<br>') : '<span class="text-slate-300 italic">Question text will appear here...</span>';
    renderMath(prevText);

    // Render Options
    prevOpts.innerHTML = '';
    if(type !== 'Numerical') {
        ['A','B','C','D'].forEach(lbl => {
            const val = el('opt-'+lbl.toLowerCase()).value;
            if(val) {
                const div = document.createElement('div');
                div.className = "flex items-start gap-3 p-3 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50";
                div.innerHTML = `<span class="font-bold text-indigo-600 text-sm mt-0.5 w-6 text-center">(${lbl})</span> <div class="text-sm text-slate-700 dark:text-slate-300 flex-grow">${val}</div>`;
                renderMath(div.querySelector('div'));
                prevOpts.appendChild(div);
            }
        });
    } else {
        prevOpts.innerHTML = `<div class="p-4 text-sm font-medium text-slate-400 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-xl text-center">Numerical Input Field</div>`;
    }
}

el('manual-save-btn').onclick = () => {
    const text = el('manual-q-text').value;
    if(!text.trim()) { alert("Please enter question text"); return; }
    
    const q = {
        id: 'q'+Date.now(),
        mode: 'text',
        text: text,
        subject: el('manual-q-subject').value,
        type: el('manual-q-type').value,
        options: el('manual-q-type').value === 'Numerical' ? [] : [
            el('opt-a').value, el('opt-b').value, el('opt-c').value, el('opt-d').value
        ]
    };
    STATE.questions.push(q);
    saveData(); renderQuestionsList();
    el('manual-add-modal').classList.add('hidden');
};

// --- QUESTION LIST & METADATA EDIT ---
let editIdx = null;

function openEditMetadata(idx) {
    editIdx = idx;
    const q = STATE.questions[idx];
    el('edit-meta-subject').value = q.subject;
    el('edit-meta-type').value = q.type;
    el('edit-metadata-modal').classList.remove('hidden');
}

el('edit-meta-cancel').onclick = () => el('edit-metadata-modal').classList.add('hidden');

el('edit-meta-save').onclick = () => {
    if (editIdx === null) return;
    const q = STATE.questions[editIdx];
    const newSub = el('edit-meta-subject').value;
    const newType = el('edit-meta-type').value;

    // Logic: if type changes, reset answer key and options logic if needed
    if (q.type !== newType) {
            delete STATE.answerKey[q.id];
            if (newType === 'Numerical') q.options = [];
            else if (q.mode === 'image' || !q.options.length) {
                // If converting image/numerical to MCQ, add defaults
                q.options = ['A','B','C','D']; 
            }
    }
    q.subject = newSub;
    q.type = newType;
    
    saveData(); 
    renderQuestionsList();
    el('edit-metadata-modal').classList.add('hidden');
};

function renderQuestionsList() {
    const list = el('question-list'); list.innerHTML = '';
    STATE.questions.forEach((q, idx) => {
        const item = document.createElement('div');
        item.className = 'flex items-center gap-3 p-3 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 group border border-transparent hover:border-slate-200 dark:hover:border-slate-700 transition-all cursor-pointer';
        
        // Click to Edit Metadata (except delete button)
        item.onclick = (e) => {
            if (e.target.closest('.delete-btn')) return;
            openEditMetadata(idx);
        };

        let thumb = '';
        if(q.mode === 'image') {
            thumb = `<div class="w-10 h-10 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden"><img src="${q.image}" class="max-w-full max-h-full object-contain"></div>`;
        } else {
            thumb = `<div class="w-10 h-10 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-100 dark:border-indigo-900 flex items-center justify-center text-indigo-600 dark:text-indigo-400 font-bold text-xs">TXT</div>`;
        }

        item.innerHTML = `
            ${thumb}
            <div class="flex-grow min-w-0">
                <div class="flex items-center gap-2 mb-0.5">
                    <span class="font-bold text-sm text-slate-700 dark:text-slate-200">Q${idx+1}</span>
                    <span class="text-[10px] bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded text-slate-500 font-bold uppercase tracking-wide">${q.subject.substr(0,3)}</span>
                    <span class="text-[10px] border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 rounded text-slate-400 font-medium">${q.type === 'SingleCorrect' ? 'SCQ' : q.type === 'MultipleCorrect' ? 'MCQ' : 'NUM'}</span>
                </div>
                <p class="text-xs text-slate-400 truncate">${q.mode==='text' ? q.text : 'Image Question'}</p>
            </div>
            <button onclick="deleteQ(${idx})" class="delete-btn text-slate-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 p-2 rounded-lg transition-colors"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
        `;
        list.appendChild(item);
    });
    el('question-count-display').textContent = STATE.questions.length;
    el('start-test-btn').disabled = STATE.questions.length === 0;
    lucide.createIcons();
}

window.deleteQ = idx => { 
    if(confirm('Are you sure you want to delete this question?')) { 
        delete STATE.answerKey[STATE.questions[idx].id];
        STATE.questions.splice(idx, 1); 
        saveData(); renderQuestionsList(); 
    } 
};

// --- ANSWER KEY ---
el('set-answer-key-btn').onclick = () => {
    const lst = el('answer-key-list'); lst.innerHTML = '';
    STATE.questions.forEach((q, i) => {
        const val = STATE.answerKey[q.id] || [];
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-100 dark:border-slate-700 shadow-sm';
        
        let inp = '';
        if(q.type === 'Numerical') {
            inp = `<input type="number" step="any" class="w-28 p-2 border border-slate-200 dark:border-slate-600 rounded-lg text-sm bg-transparent outline-none focus:border-indigo-500 font-mono" onchange="updateKey('${q.id}', 'num', this)" value="${val[0]||''}" placeholder="Value">`;
        } else {
            inp = `<div class="flex gap-3">${['A','B','C','D'].map(opt => `
                <label class="cursor-pointer flex items-center gap-1.5 text-sm select-none group">
                    <input type="${q.type==='SingleCorrect'?'radio':'checkbox'}" name="k-${q.id}" value="${opt}" ${val.includes(opt)?'checked':''} class="accent-indigo-600 w-4 h-4" onchange="updateKey('${q.id}', 'opt', this)"> 
                    <span class="font-bold text-slate-600 dark:text-slate-400 group-hover:text-indigo-600">${opt}</span>
                </label>`).join('')}</div>`;
        }
        row.innerHTML = `<span class="font-bold text-sm text-slate-700 dark:text-slate-200">Q${i+1} <span class="text-xs font-normal text-slate-400 ml-1">(${q.type})</span></span> ${inp}`;
        lst.appendChild(row);
    });
    el('answer-key-modal').classList.remove('hidden');
};
el('answer-key-cancel-btn').onclick = () => el('answer-key-modal').classList.add('hidden');
el('answer-key-save-btn').onclick = () => { saveData(); el('answer-key-modal').classList.add('hidden'); };

window.updateKey = (qid, type, elem) => {
    if(type === 'num') {
        STATE.answerKey[qid] = [elem.value];
    } else {
        const chk = document.querySelectorAll(`input[name="k-${qid}"]:checked`);
        STATE.answerKey[qid] = Array.from(chk).map(c=>c.value);
    }
};

// --- TEST FLOW ---
el('start-test-btn').onclick = () => {
    if(STATE.questions.length === 0) return;
    STATE.currentTestQs = [...STATE.questions];
    
    el('instr-title').textContent = STATE.testSettings.title;
    el('instr-desc').textContent = STATE.testSettings.description;
    el('instructions-content').innerHTML = `
        <div class="grid grid-cols-2 gap-4 mb-4">
            <div class="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl text-center">
                <div class="text-2xl font-bold text-indigo-600">${STATE.testSettings.duration}</div>
                <div class="text-xs uppercase font-bold text-slate-400">Minutes</div>
            </div>
            <div class="bg-slate-50 dark:bg-slate-800 p-4 rounded-xl text-center">
                <div class="text-2xl font-bold text-indigo-600">${STATE.currentTestQs.length}</div>
                <div class="text-xs uppercase font-bold text-slate-400">Questions</div>
            </div>
        </div>
        <div class="space-y-2 text-slate-600 dark:text-slate-300">
            <p>• Ensure you have a stable internet connection.</p>
            <p>• Don't refresh the page during the test.</p>
            <p>• Use the "Review" button to flag questions for later.</p>
        </div>
    `;
    el('instructions-modal').classList.remove('hidden');
};

el('instructions-cancel-btn').onclick = () => el('instructions-modal').classList.add('hidden');
el('instructions-start-btn').onclick = () => {
    el('instructions-modal').classList.add('hidden');
    STATE.userResponses = {};
    STATE.qStatus = new Array(STATE.currentTestQs.length).fill('not-visited');
    STATE.timeLeft = STATE.testSettings.duration * 60;
    STATE.currentQuestionIndex = 0;
    STATE.timePerQuestion = {};
    STATE.currentTestQs.forEach(q => STATE.timePerQuestion[q.id] = 0);
    STATE.lastQuestionChangeTimestamp = Date.now();
    STATE.isPaused = false;
    STATE.isTestActive = true;
    
    startTimer();
    loadQuestion(0);
    renderNavGrid();
    showPage('test');
    saveSessionState();
};

function loadQuestion(idx) {
    if(idx < 0 || idx >= STATE.currentTestQs.length) return;
    // Record time for previous
    if(STATE.lastQuestionChangeTimestamp && !STATE.isPaused) {
        const now = Date.now();
        const prevQ = STATE.currentTestQs[STATE.currentQuestionIndex];
        STATE.timePerQuestion[prevQ.id] = (STATE.timePerQuestion[prevQ.id] || 0) + (now - STATE.lastQuestionChangeTimestamp)/1000;
        STATE.lastQuestionChangeTimestamp = now;
    }

    STATE.currentQuestionIndex = idx;
    const q = STATE.currentTestQs[idx];
    
    if(STATE.qStatus[idx] === 'not-visited') STATE.qStatus[idx] = 'not-answered';
    
    // Header
    el('q-number-subject').textContent = `Q${idx+1}. ${q.subject}`;
    el('q-type-badge').textContent = q.type === 'SingleCorrect' ? 'SCQ' : q.type === 'MultipleCorrect' ? 'MCQ' : 'NUM';
    el('q-time-spent').textContent = Math.round(STATE.timePerQuestion[q.id] || 0) + 's';

    // Content
    const area = el('q-content-area');
    if(q.mode === 'text') {
        area.innerHTML = `<div class="text-xl leading-relaxed text-slate-800 dark:text-slate-100 font-serif">${q.text.replace(/\n/g, '<br>')}</div>`;
        renderMath(area);
    } else {
        area.innerHTML = `<img src="${q.image}" class="max-w-full h-auto rounded-xl shadow-sm border border-slate-100 dark:border-slate-800 mx-auto">`;
    }

    // Options
    const optsArea = el('q-options-area');
    const numArea = el('q-numerical-area');
    const numInput = el('q-numerical-input');
    const existingResp = STATE.userResponses[q.id] || [];

    optsArea.innerHTML = '';
    if(q.type === 'Numerical') {
        optsArea.classList.add('hidden');
        numArea.classList.remove('hidden');
        numInput.value = existingResp[0] || '';
        numInput.oninput = (e) => { 
            STATE.userResponses[q.id] = [e.target.value];
            saveSessionState();
        };
    } else {
        numArea.classList.add('hidden');
        optsArea.classList.remove('hidden');
        
        const labels = ['A','B','C','D'];
        const optionTexts = q.mode === 'text' ? q.options : labels; 

        labels.forEach((label, i) => {
            // Safety check
            if(q.mode === 'text' && !optionTexts[i]) return;

            const isSelected = existingResp.includes(label);
            const btn = document.createElement('div');
            const baseClass = "cursor-pointer p-5 rounded-2xl border transition-all flex items-start gap-5 select-none hover:shadow-md";
            const activeClass = "bg-indigo-50 border-indigo-500 dark:bg-indigo-900/30 dark:border-indigo-500 shadow-md ring-1 ring-indigo-500/50";
            const inactiveClass = "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800";
            btn.className = `${baseClass} ${isSelected ? activeClass : inactiveClass}`;
            
            const textContent = q.mode === 'text' ? optionTexts[i] : `Option ${label}`;
            
            btn.innerHTML = `
                <div class="w-8 h-8 rounded-lg border ${isSelected ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 dark:border-slate-600 text-slate-400 bg-white dark:bg-slate-900'} flex items-center justify-center text-sm font-bold shrink-0 shadow-sm">${label}</div>
                <div class="text-base font-medium text-slate-700 dark:text-slate-200 flex-grow pt-1 leading-relaxed">${textContent}</div>
            `;
            
            if(q.mode === 'text') renderMath(btn);

            btn.onclick = () => {
                if(STATE.isPaused) return;
                if(q.type === 'SingleCorrect') STATE.userResponses[q.id] = [label];
                else {
                    let curr = STATE.userResponses[q.id] || [];
                    if(curr.includes(label)) curr = curr.filter(x => x !== label); else curr.push(label);
                    STATE.userResponses[q.id] = curr;
                }
                loadQuestion(STATE.currentQuestionIndex);
                saveSessionState();
            };
            optsArea.appendChild(btn);
        });
    }
    updateNavGridUI();
}

function renderNavGrid() {
    const p = el('q-nav-panel'); p.innerHTML = '';
    STATE.currentTestQs.forEach((q, i) => {
        const b = document.createElement('button');
        b.id = `nav-btn-${i}`;
        b.textContent = i+1;
        b.className = `w-10 h-10 rounded-xl text-sm font-bold transition-all border transform hover:scale-105`;
        b.onclick = () => { if(!STATE.isPaused) loadQuestion(i); };
        p.appendChild(b);
    });
    updateNavGridUI();
}

function updateNavGridUI() {
    STATE.currentTestQs.forEach((q, i) => {
        const b = el(`nav-btn-${i}`);
        if(!b) return;
        
        // Reset classes
        b.className = `w-10 h-10 rounded-xl text-sm font-bold transition-all border transform hover:scale-105`;
        
        const s = STATE.qStatus[i];
        if(s === 'answered') b.classList.add('q-status-answered');
        else if(s === 'review') b.classList.add('q-status-review');
        else if(s === 'not-answered') b.classList.add('q-status-not-answered');
        else b.classList.add('q-status-not-visited');
        
        if(i === STATE.currentQuestionIndex) b.classList.add('q-status-current');
    });
}

el('save-next-btn').onclick = () => {
    const idx = STATE.currentQuestionIndex;
    const hasResp = (STATE.userResponses[STATE.currentTestQs[idx].id]||[]).length > 0;
    STATE.qStatus[idx] = hasResp ? 'answered' : 'not-answered';
    if(idx < STATE.currentTestQs.length - 1) loadQuestion(idx + 1); else updateNavGridUI();
};

el('mark-review-btn').onclick = () => {
    STATE.qStatus[STATE.currentQuestionIndex] = 'review';
    if(STATE.currentQuestionIndex < STATE.currentTestQs.length - 1) loadQuestion(STATE.currentQuestionIndex + 1); else updateNavGridUI();
};

el('clear-response-btn').onclick = () => {
    delete STATE.userResponses[STATE.currentTestQs[STATE.currentQuestionIndex].id];
    el('q-numerical-input').value = '';
    loadQuestion(STATE.currentQuestionIndex);
};

el('submit-test-btn').onclick = () => {
    if(confirm("Are you sure you want to submit the test?")) finishTest();
};

// --- TIMER ---
function startTimer() {
    if(STATE.timerInterval) clearInterval(STATE.timerInterval);
    STATE.timerInterval = setInterval(() => {
        if(STATE.isPaused) return;
        STATE.timeLeft--;
        const h = Math.floor(STATE.timeLeft / 3600);
        const m = Math.floor((STATE.timeLeft % 3600) / 60);
        const s = STATE.timeLeft % 60;
        el('test-timer').textContent = `${h}:${m.toString().padStart(2,'0')}:${s.toString().padStart(2,'0')}`;
        if(STATE.timeLeft <= 0) finishTest();
    }, 1000);
}

window.togglePause = () => {
    STATE.isPaused = !STATE.isPaused;
    if (STATE.isPaused) {
        // Just paused: save accumulated time
        const now = Date.now();
        const qId = STATE.currentTestQs[STATE.currentQuestionIndex].id;
        STATE.timePerQuestion[qId] = (STATE.timePerQuestion[qId] || 0) + (now - STATE.lastQuestionChangeTimestamp)/1000;
        STATE.lastQuestionChangeTimestamp = null;
    } else {
        // Resume
        STATE.lastQuestionChangeTimestamp = Date.now();
    }
    
    el('pause-overlay').classList.toggle('hidden', !STATE.isPaused);
    el('pause-test-btn').innerHTML = STATE.isPaused 
        ? `<i data-lucide="play-circle" class="w-4 h-4"></i> Resume` 
        : `<i data-lucide="pause-circle" class="w-4 h-4"></i> Pause`;
    lucide.createIcons();
    saveSessionState();
};
el('pause-test-btn').onclick = togglePause;

// --- RESULT ENGINE ---
function finishTest() {
    clearInterval(STATE.timerInterval);
    if (STATE.lastQuestionChangeTimestamp) {
        const now = Date.now();
        const qId = STATE.currentTestQs[STATE.currentQuestionIndex].id;
        STATE.timePerQuestion[qId] = (STATE.timePerQuestion[qId] || 0) + (now - STATE.lastQuestionChangeTimestamp)/1000;
    }
    clearSessionState();
    
    let score = 0, c = 0, w = 0, u = 0;
    const stats = { Physics: {c:0,w:0,u:0}, Chemistry: {c:0,w:0,u:0}, Math: {c:0,w:0,u:0} };

    STATE.currentTestQs.forEach(q => {
        const ans = STATE.userResponses[q.id] || [];
        const key = STATE.answerKey[q.id] || [];
        const mk = STATE.testSettings.marking[q.type];
        
        if(!stats[q.subject]) stats[q.subject] = {c:0,w:0,u:0};

        if(!ans.length || ans[0]==='') {
            u++; stats[q.subject].u++;
        } else {
            let correct = false;
            if(q.type === 'Numerical') {
                correct = Math.abs(parseFloat(ans[0]) - parseFloat(key[0])) < 0.001;
            } else {
                correct = JSON.stringify([...ans].sort()) === JSON.stringify([...key].sort());
            }
            
            if(correct) { score += mk.correct; c++; stats[q.subject].c++; }
            else { score += mk.incorrect; w++; stats[q.subject].w++; }
        }
    });

    // Update UI
    el('total-score').textContent = score;
    el('correct-count').textContent = c;
    el('incorrect-count').textContent = w;
    el('unattempted-count').textContent = u;

    // Time Analysis
    const totalTime = Object.values(STATE.timePerQuestion).reduce((a,b)=>a+b,0);
    el('avg-time-overall').textContent = (totalTime / STATE.currentTestQs.length).toFixed(1) + 's';
    
    ['Physics','Chemistry','Math'].forEach(sub => {
        const qs = STATE.currentTestQs.filter(q=>q.subject===sub);
        const t = qs.reduce((acc,q)=>acc+(STATE.timePerQuestion[q.id]||0),0);
        const avg = qs.length ? (t/qs.length).toFixed(1) : 0;
        
        const idPrefix = sub.toLowerCase() === 'math' ? 'math' : sub.toLowerCase(); 
        if(el(`avg-time-${idPrefix}`)) el(`avg-time-${idPrefix}`).textContent = avg+'s';
        
        const resDiv = el(`${sub.toLowerCase()}-results`);
        if(resDiv) {
            resDiv.innerHTML = `
                <h5 class="font-bold mb-3 text-slate-700 dark:text-slate-200 border-b pb-2 dark:border-slate-700">${sub}</h5>
                <div class="space-y-2 text-sm">
                    <div class="flex justify-between items-center"><span class="text-green-600 font-medium">Correct</span> <span class="font-bold">${stats[sub].c}</span></div>
                    <div class="flex justify-between items-center"><span class="text-red-500 font-medium">Incorrect</span> <span class="font-bold">${stats[sub].w}</span></div>
                    <div class="flex justify-between items-center"><span class="text-slate-400 font-medium">Unattempted</span> <span class="font-bold">${stats[sub].u}</span></div>
                </div>`;
        }
    });

    renderCharts(c, w, u, stats);
    renderDetailedReview('all');
    showPage('result');
}

let charts = {};
function renderCharts(c, w, u, stats) {
    if(charts.dist) charts.dist.destroy();
    if(charts.sub) charts.sub.destroy();

    const commonOptions = {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, padding: 20 } } }
    };

    charts.dist = new Chart(el('chart-distribution'), {
        type: 'doughnut',
        data: {
            labels: ['Correct','Incorrect','Unattempted'],
            datasets: [{ data: [c,w,u], backgroundColor: ['#22c55e','#ef4444','#94a3b8'], borderWidth:0, hoverOffset: 4 }]
        },
        options: commonOptions
    });

    const subjects = Object.keys(stats);
    charts.sub = new Chart(el('chart-subjects'), {
        type: 'bar',
        data: {
            labels: subjects,
            datasets: [
                { label:'Correct', data: subjects.map(s=>stats[s].c), backgroundColor:'#22c55e', borderRadius: 4 },
                { label:'Incorrect', data: subjects.map(s=>stats[s].w), backgroundColor:'#ef4444', borderRadius: 4 }
            ]
        },
        options: { ...commonOptions, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, grid: { color: '#e2e8f0' } } } }
    });
}

function renderDetailedReview(filter) {
    const cont = el('review-section'); cont.innerHTML = '';
    STATE.currentTestQs.forEach((q, i) => {
        const u = STATE.userResponses[q.id] || [];
        const k = STATE.answerKey[q.id] || [];
        let status = 'unattempted';
        if(u.length && u[0]!=='') {
                if(q.type==='Numerical') status = Math.abs(parseFloat(u[0])-parseFloat(k[0]))<0.001 ? 'correct' : 'incorrect';
                else status = JSON.stringify([...u].sort()) === JSON.stringify([...k].sort()) ? 'correct' : 'incorrect';
        }
        
        if(filter!=='all' && filter!==status) return;

        const card = document.createElement('div');
        const colorClass = status==='correct' ? 'border-green-500 bg-green-50/20' : status==='incorrect' ? 'border-red-500 bg-red-50/20' : 'border-slate-300 bg-white dark:bg-slate-800';
        const icon = status==='correct' ? '<i data-lucide="check" class="text-green-500"></i>' : status==='incorrect' ? '<i data-lucide="x" class="text-red-500"></i>' : '<i data-lucide="minus" class="text-slate-400"></i>';

        let contentHTML = '';
        if(q.mode === 'text') {
            contentHTML = `<div class="p-4 bg-white dark:bg-slate-950/50 border rounded-xl text-lg font-medium">${q.text}</div>`;
        } else {
            contentHTML = `<img src="${q.image}" class="max-h-40 border rounded-xl bg-white mx-auto">`;
        }

        card.className = `p-6 rounded-2xl border-l-4 shadow-sm ${colorClass} bg-white dark:bg-slate-900 border border-t-slate-100 border-r-slate-100 border-b-slate-100 dark:border-t-slate-800 dark:border-r-slate-800 dark:border-b-slate-800`;
        card.innerHTML = `
            <div class="flex justify-between items-center mb-4">
                <div class="flex items-center gap-3">
                    <span class="font-bold text-lg">Q${i+1}</span>
                    <span class="text-xs uppercase font-bold text-slate-500 bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded">${q.subject}</span>
                </div>
                <div class="flex items-center gap-2 font-bold uppercase text-xs">
                    ${icon} ${status}
                </div>
            </div>
            ${contentHTML}
            <div class="mt-4 grid grid-cols-3 gap-4 text-sm bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl">
                <div class="text-center"><div class="text-xs text-slate-400 font-bold uppercase">You</div> <div class="font-mono font-bold text-lg">${u.join(', ')||'-'}</div></div>
                <div class="text-center border-l border-r border-slate-200 dark:border-slate-700"><div class="text-xs text-slate-400 font-bold uppercase">Key</div> <div class="font-mono font-bold text-lg text-green-600">${k.join(', ')}</div></div>
                <div class="text-center"><div class="text-xs text-slate-400 font-bold uppercase">Time</div> <div class="font-mono font-bold text-lg">${(STATE.timePerQuestion[q.id]||0).toFixed(1)}s</div></div>
            </div>
        `;
        if(q.mode==='text') renderMath(card);
        cont.appendChild(card);
    });
    lucide.createIcons();
}

// --- EXPORT/IMPORT & SETTINGS ---
document.querySelectorAll('.review-filter-btn').forEach(btn => {
    btn.onclick = function() {
        document.querySelectorAll('.review-filter-btn').forEach(b=>{
            b.classList.remove('bg-indigo-600','text-white');
            b.classList.add('bg-white','text-slate-500');
            if(document.documentElement.classList.contains('dark')) b.classList.add('dark:bg-slate-800');
        });
        this.classList.remove('bg-white','text-slate-500','dark:bg-slate-800');
        this.classList.add('bg-indigo-600','text-white');
        renderDetailedReview(this.dataset.filter);
    }
});

el('review-answers-btn').onclick = () => { el('review-controls').classList.remove('hidden'); el('review-controls').scrollIntoView({behavior:'smooth'}); };
el('back-to-home-btn').onclick = () => showPage('setup');

el('settings-btn').onclick = () => {
    el('set-title').value = STATE.testSettings.title;
    el('set-desc').value = STATE.testSettings.description;
    el('test-duration').value = STATE.testSettings.duration;
    el('scq-correct').value = STATE.testSettings.marking.SingleCorrect.correct;
    el('scq-incorrect').value = STATE.testSettings.marking.SingleCorrect.incorrect;
    el('mcq-correct').value = STATE.testSettings.marking.MultipleCorrect.correct;
    el('mcq-incorrect').value = STATE.testSettings.marking.MultipleCorrect.incorrect;
    el('num-correct').value = STATE.testSettings.marking.Numerical.correct;
    el('num-incorrect').value = STATE.testSettings.marking.Numerical.incorrect;
    el('settings-modal').classList.remove('hidden');
};
el('settings-cancel-btn').onclick = () => el('settings-modal').classList.add('hidden');
el('settings-save-btn').onclick = () => {
    STATE.testSettings.title = el('set-title').value;
    STATE.testSettings.description = el('set-desc').value;
    STATE.testSettings.duration = el('test-duration').value;
    STATE.testSettings.marking.SingleCorrect.correct = parseFloat(el('scq-correct').value)||4;
    STATE.testSettings.marking.SingleCorrect.incorrect = parseFloat(el('scq-incorrect').value)||-1;
    STATE.testSettings.marking.MultipleCorrect.correct = parseFloat(el('mcq-correct').value)||4;
    STATE.testSettings.marking.MultipleCorrect.incorrect = parseFloat(el('mcq-incorrect').value)||-1;
    STATE.testSettings.marking.Numerical.correct = parseFloat(el('num-correct').value)||4;
    STATE.testSettings.marking.Numerical.incorrect = parseFloat(el('num-incorrect').value)||0;
    saveData();
    updateDisplayInfo();
    el('settings-modal').classList.add('hidden');
};
el('clear-data-btn').onclick = () => { if(confirm("DANGER: This will delete ALL questions and settings. Are you sure?")) { localStorage.clear(); location.reload(); }};

el('export-json-btn').onclick = () => {
    const blob = new Blob([JSON.stringify(STATE)], {type:'application/json'});
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download='CBT_Backup.json'; a.click();
};
el('import-json-input').onchange = (e) => {
    const fr = new FileReader();
    fr.onload = (ev) => {
        const d = JSON.parse(ev.target.result);
        if(d.questions) STATE.questions = d.questions;
        if(d.answerKey) STATE.answerKey = d.answerKey;
        if(d.testSettings) STATE.testSettings = d.testSettings;
        saveData(); loadData();
    };
    fr.readAsText(e.target.files[0]);
};

// --- NEW DETAILED PDF REPORT GENERATOR ---
el('download-result-btn').onclick = () => {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();
    
    // --- HEADER ---
    doc.setFillColor(79, 70, 229); 
    doc.rect(0, 0, 210, 30, 'F');
    doc.setTextColor(255, 255, 255); 
    doc.setFontSize(22); 
    doc.setFont("helvetica", "bold");
    doc.text("Performance Report", 14, 20);
    
    doc.setFontSize(10); 
    doc.setFont("helvetica", "normal");
    doc.text(`Test: ${STATE.testSettings.title}`, 140, 15, {align: 'right'});
    doc.text(`Date: ${new Date().toLocaleDateString()}`, 140, 22, {align: 'right'});

    // --- SCORE CARD SUMMARY ---
    const totalQ = STATE.currentTestQs.length;
    const score = el('total-score').textContent;
    const correct = el('correct-count').textContent;
    const incorrect = el('incorrect-count').textContent;
    const accuracy = totalQ > 0 ? Math.round((correct / totalQ) * 100) : 0;
    const timeStr = el('avg-time-overall').textContent;

    // Stats Box
    doc.setFillColor(245, 247, 255);
    doc.setDrawColor(200, 200, 255);
    doc.roundedRect(14, 40, 182, 35, 3, 3, 'FD');

    doc.setTextColor(60, 60, 60);
    doc.setFontSize(10);
    doc.text("Total Score", 30, 50);
    doc.setFontSize(16); doc.setTextColor(79, 70, 229); doc.setFont("helvetica", "bold");
    doc.text(score, 30, 65);

    doc.setFontSize(10); doc.setTextColor(60, 60, 60); doc.setFont("helvetica", "normal");
    doc.text("Accuracy", 80, 50);
    doc.setFontSize(16); doc.setTextColor(34, 197, 94); doc.setFont("helvetica", "bold");
    doc.text(accuracy + "%", 80, 65);

    doc.setFontSize(10); doc.setTextColor(60, 60, 60); doc.setFont("helvetica", "normal");
    doc.text("Attempted", 130, 50);
    doc.setFontSize(16); doc.setTextColor(60, 60, 60); doc.setFont("helvetica", "bold");
    doc.text(`${parseInt(correct) + parseInt(incorrect)} / ${totalQ}`, 130, 65);
    
    // --- SUBJECT BREAKDOWN TABLE ---
    doc.setFontSize(12); doc.setTextColor(0,0,0); doc.setFont("helvetica", "bold");
    doc.text("Subject Breakdown", 14, 90);
    
    const subjects = ['Physics', 'Chemistry', 'Math'];
    const subData = subjects.map(sub => {
        const qs = STATE.currentTestQs.filter(q => q.subject === sub);
        if(qs.length === 0) return null;
        
        let c = 0, w = 0, u = 0, s = 0;
        qs.forEach(q => {
            const mk = STATE.testSettings.marking[q.type];
            const usr = STATE.userResponses[q.id];
            const key = STATE.answerKey[q.id];
            if(!usr || usr[0]==='') u++;
            else {
                let isC = false;
                if(q.type==='Numerical') isC = Math.abs(parseFloat(usr[0])-parseFloat(key[0])) < 0.001;
                else isC = JSON.stringify([...usr].sort()) === JSON.stringify([...key].sort());
                
                if(isC) { c++; s += mk.correct; } else { w++; s += mk.incorrect; }
            }
        });
        return [sub, qs.length, c, w, s];
    }).filter(Boolean);

    doc.autoTable({
        startY: 95,
        head: [['Subject', 'Questions', 'Correct', 'Incorrect', 'Score']],
        body: subData,
        theme: 'striped',
        headStyles: { fillColor: [79, 70, 229] },
    });

    // --- DETAILED QUESTION LOG ---
    const finalY = doc.lastAutoTable.finalY + 15;
    doc.setFontSize(12); doc.text("Detailed Question Log", 14, finalY);

    const detailRows = STATE.currentTestQs.map((q,i) => {
        const u = STATE.userResponses[q.id]||[];
        const k = STATE.answerKey[q.id]||[];
        let status = 'Unattempted';
        if(u.length && u[0]!=='') {
            if(q.type==='Numerical') status = Math.abs(parseFloat(u[0])-parseFloat(k[0]))<0.001 ? 'Correct' : 'Incorrect';
            else status = JSON.stringify([...u].sort()) === JSON.stringify([...k].sort()) ? 'Correct' : 'Incorrect';
        }
        return [i+1, q.subject, q.type, status, u.join(', ') || '-', k.join(', ')];
    });
    
    doc.autoTable({
        startY: finalY + 5,
        head: [['#','Subject','Type','Status','User Ans','Key']],
        body: detailRows,
        headStyles: { fillColor: [100, 100, 100] },
        alternateRowStyles: { fillColor: [240, 240, 240] },
        columnStyles: {
            3: { fontStyle: 'bold' } // Status column
        },
        didParseCell: function(data) {
            if (data.section === 'body' && data.column.index === 3) {
                if (data.cell.raw === 'Correct') data.cell.styles.textColor = [34, 197, 94];
                if (data.cell.raw === 'Incorrect') data.cell.styles.textColor = [239, 68, 68];
            }
        }
    });
    
    doc.save('Detailed_Report.pdf');
};

// --- NEW 16:9 SLIDES PDF GENERATOR ---
el('download-slides-btn').onclick = async () => {
    if(!STATE.questions.length) return alert("No questions to export!");
    
    const btn = el('download-slides-btn');
    const originalText = btn.innerHTML;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i> Processing...`;
    showLoading("Generating High-Res Slides...");

    try {
        const { jsPDF } = window.jspdf;
        // 16:9 aspect ratio in points. Width 842pt (A4 Landscape width), Height ~474pt.
        const doc = new jsPDF({orientation: 'l', unit: 'pt', format: [842, 474]}); 
        const W = 842, H = 474;

        const ghost = el('ghost-render-container');

        for (let i = 0; i < STATE.questions.length; i++) {
            const q = STATE.questions[i];
            if (i > 0) doc.addPage();

            // --- SLIDE BACKGROUND ---
            doc.setFillColor(252, 252, 253); // Very light slate/white
            doc.rect(0, 0, W, H, 'F');
            
            // --- HEADER ---
            doc.setFillColor(79, 70, 229); // Brand Indigo
            doc.rect(0, 0, W, 50, 'F'); // Top bar
            
            doc.setFontSize(20); doc.setTextColor(255, 255, 255); doc.setFont("helvetica", "bold");
            doc.text(`Question ${i+1}`, 30, 32);
            
            doc.setFontSize(12); doc.setFont("helvetica", "normal");
            doc.text(`${q.subject}  |  ${q.type}`, W - 30, 32, {align: 'right'});

            // --- CONTENT RENDERING ---
            const margin = 40;
            const contentW = W - (margin * 2);
            const contentH = H - 100; // Space for header and footer

            if (q.mode === 'image') {
                // --- Image Logic ---
                // Load image to get dimensions
                const img = new Image();
                img.src = q.image;
                await new Promise(r => img.onload = r);

                // Calculate aspect ratio to fit in content area
                const imgRatio = img.width / img.height;
                const areaRatio = contentW / contentH;
                
                let finalW, finalH;
                if (imgRatio > areaRatio) {
                    // Image is wider than area
                    finalW = contentW;
                    finalH = contentW / imgRatio;
                } else {
                    // Image is taller than area
                    finalH = contentH;
                    finalW = contentH * imgRatio;
                }
                
                // Center image
                const x = (W - finalW) / 2;
                const y = 50 + (contentH - finalH) / 2 + 10; // +10 for visual balance below header

                doc.addImage(q.image, 'JPEG', x, y, finalW, finalH);

            } else {
                // --- Text/KaTeX Logic using Ghost Container ---
                
                // 1. Build HTML in Ghost Container
                let html = `
                    <div style="font-size: 28px; color: #1e293b; line-height: 1.5; margin-bottom: 40px;">
                        ${q.text.replace(/\n/g, '<br>')}
                    </div>
                `;
                
                if(q.type !== 'Numerical' && q.options) {
                    html += `<div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px;">`;
                    q.options.forEach((opt, idx) => {
                        if(opt) html += `
                            <div style="background: #f8fafc; border: 2px solid #e2e8f0; padding: 20px; border-radius: 12px; font-size: 22px; display: flex; align-items: flex-start; gap: 15px;">
                                <span style="background: #4f46e5; color: white; padding: 2px 10px; border-radius: 6px; font-weight: bold; font-size: 18px; margin-top: 2px;">${['A','B','C','D'][idx]}</span> 
                                <span style="color: #334155;">${opt}</span>
                            </div>`;
                    });
                    html += `</div>`;
                } else if (q.type === 'Numerical') {
                        html += `<div style="margin-top: 40px; border: 3px dashed #cbd5e1; padding: 30px; border-radius: 12px; text-align: center; color: #94a3b8; font-size: 24px; font-weight: bold;">NUMERICAL ANSWER TYPE</div>`;
                }

                ghost.innerHTML = html;
                
                // 2. Render Math
                renderMathInElement(ghost, {
                    delimiters: [{left: '$$', right: '$$', display: true}, {left: '$', right: '$', display: false}],
                    throwOnError: false
                });

                // 3. Capture with html2canvas
                // Important: wait a tick for rendering
                await new Promise(r => setTimeout(r, 100));
                const canvas = await html2canvas(ghost, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
                
                // 4. Add to PDF
                const imgData = canvas.toDataURL('image/jpeg', 0.95);
                const imgRatio = canvas.width / canvas.height;
                
                let finalW = contentW;
                let finalH = contentW / imgRatio;
                
                if (finalH > contentH) {
                        finalH = contentH;
                        finalW = contentH * imgRatio;
                }

                const x = (W - finalW) / 2;
                const y = 70; // Fixed top margin

                doc.addImage(imgData, 'JPEG', x, y, finalW, finalH);
            }

            // --- FOOTER ---
            doc.setFontSize(10); doc.setTextColor(148, 163, 184); // Slate-400
            doc.text("Generated by CledBT Simulator", 30, H - 20);
            
            // Answer Key (Small, bottom right)
            const k = STATE.answerKey[q.id] ? STATE.answerKey[q.id].join(', ') : 'Not Set';
            doc.setFontSize(10); doc.setTextColor(148, 163, 184);
            doc.text(`Key: ${k}`, W - 30, H - 20, {align: 'right'});
        }
        
        doc.save(`${(STATE.testSettings.title||'Test').replace(/\s+/g,'_')}_Slides.pdf`);
    } catch(e) {
        console.error(e);
        alert("Error generating slides. Please check console.");
    } finally {
        hideLoading();
        btn.innerHTML = originalText;
        el('ghost-render-container').innerHTML = ''; // Cleanup
    }
};

// --- INIT ---
loadData();