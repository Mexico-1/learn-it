/* ===========================
   APP LOGIC
   =========================== */
(function () {
  'use strict';

  // ---------- Storage ----------
  const DB_KEY = 'ict1_students_v1';
  const SESSION_KEY = 'ict1_session_v1';
  const THEME_KEY = 'ict1_dark';
  const TEACHER_PASS_KEY = 'ict1_teacher_pass';
  const TEACHER_SESSION = 'ict1_teacher_session';
  function getTeacherPass(){ return localStorage.getItem(TEACHER_PASS_KEY) || '1234'; }
  function setTeacherPass(v){ localStorage.setItem(TEACHER_PASS_KEY, v); }

  function loadDB() {
    try { return JSON.parse(localStorage.getItem(DB_KEY)) || { students: {} }; }
    catch { return { students: {} }; }
  }
  function saveDB(db) { localStorage.setItem(DB_KEY, JSON.stringify(db)); }
  function getSession() { try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; } }
  function setSession(name) { localStorage.setItem(SESSION_KEY, JSON.stringify({ name })); }
  function clearSession() { localStorage.removeItem(SESSION_KEY); }
  function cleanName(name) { return name.trim().replace(/\s+/g, ' '); }

  function getStudent(name) {
    const db = loadDB();
    const key = cleanName(name);
    if (!db.students[key]) {
      db.students[key] = {
        name: key, createdAt: Date.now(), points: 0, badges: [],
        streak: { count: 0, lastDay: null }, lastLessonId: null, lessons: {}
      };
      saveDB(db);
    }
    return db.students[key];
  }
  function updateStudent(name, patcher) {
    const db = loadDB();
    const key = cleanName(name);
    const current = getStudent(name);
    const updated = typeof patcher === 'function' ? patcher(current) : { ...current, ...patcher };
    db.students[key] = updated;
    saveDB(db);
    return updated;
  }
  function getLessonProgress(student, lessonId) {
    return (student && student.lessons && student.lessons[lessonId]) || { completed: false, quizScore: null, activityDone: false, visited: false };
  }

  function todayStr() { return new Date().toISOString().slice(0, 10); }
  function yesterdayStr() { const d = new Date(); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); }

  function touchStreak(name) {
    return updateStudent(name, s => {
      const today = todayStr();
      const last = s.streak && s.streak.lastDay;
      if (last === today) return s;
      let count = (s.streak && s.streak.count) || 0;
      count = (last === yesterdayStr()) ? count + 1 : 1;
      const badges = new Set(s.badges || []);
      if (count >= 3) badges.add('streak3');
      if (count >= 7) badges.add('streak7');
      return { ...s, streak: { count, lastDay: today }, badges: [...badges] };
    });
  }

  function awardBadge(student, badge) {
    const badges = new Set(student.badges || []);
    badges.add(badge);
    return [...badges];
  }

  // ---------- State ----------
  let currentUser = null;
  let currentStudent = null;
  let currentLessonId = null;
  let currentTab = 'learn';
  let activeFilter = 'all';
  let searchQuery = '';

  // audio state — one real Darijat MP3 per lesson, with timed transcript parts
  let audioSegments = [];
  let audioIndex = 0;
  let audioStatus = 'idle'; // idle|playing|paused|ended
  let audioRate = 1;
  let lessonAudio = null;
  let lessonAudioUrl = null;
  let audioPartTimes = []; // { start, end } seconds inside the lesson MP3
  let narrationFallback = false; // true only if the MP3 is missing

  // activity state per lesson
  let activityState = null;
  // quiz state
  let quizAnswers = {};
  let quizSubmitted = false;
  // test state
  let testAnswers = {};
  let testSubmitted = false;
  let testTimer = null;
  let testSeconds = 180;

  // ---------- Helpers ----------
  const $ = (id) => document.getElementById(id);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  function esc(s) { return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }

  // A unique, lightweight SVG illustration for every lesson (no external assets needed).
  function lessonArt(lesson, salt) {
    const gid = 'art-' + lesson.id + '-' + (salt || '0');
    const c = lesson.color || '#0f766e';
    const icon = esc(lesson.icon || '💡');
    return `<svg viewBox="0 0 1200 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${c}" stop-opacity=".18"/><stop offset="1" stop-color="#f59e0b" stop-opacity=".12"/>
      </linearGradient></defs>
      <rect width="1200" height="240" fill="url(#${gid})"/>
      <circle cx="1050" cy="30" r="130" fill="${c}" opacity=".10"/>
      <circle cx="160" cy="230" r="110" fill="#f59e0b" opacity=".10"/>
      <path d="M0 190 Q300 130 600 180 T1200 150" fill="none" stroke="${c}" stroke-width="3" opacity=".18"/>
      <path d="M0 210 Q300 150 600 200 T1200 170" fill="none" stroke="#f59e0b" stroke-width="2" opacity=".16"/>
      <g transform="translate(70 48)">
        <rect width="144" height="144" rx="38" fill="${c}" opacity=".16"/>
        <text x="72" y="98" text-anchor="middle" font-size="74">${icon}</text>
      </g>
      <g fill="${c}" opacity=".22">
        <circle cx="880" cy="120" r="42"/><circle cx="980" cy="120" r="42"/><circle cx="1080" cy="120" r="42"/>
      </g>
    </svg>`;
  }

  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._timer); toast._timer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function showPage(name) {
    if (name !== 'lesson' && typeof stopMotion === 'function') stopMotion();
    $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + name));
    $$('.nav-item[data-route]').forEach(n => n.classList.toggle('active', n.dataset.route === name));
    $('breadcrumb').textContent = {
      home: 'الرئيسية', lessons: 'الدروس', lesson: 'الدرس', tests: 'الاختبارات', progress: 'تقدّمي', help: 'المساعدة', teacher: 'متابعة المعلم'
    }[name] || 'الرئيسية';
    const titles = {
      home: 'أهلًا بيك في رحلتك الرقمية',
      lessons: 'دروس المنهج',
      lesson: currentLesson() ? currentLesson().title : 'الدرس',
      tests: 'الاختبارات',
      progress: 'تقدّمي',
      help: 'المساعدة',
      teacher: 'متابعة المعلم / ولي الأمر'
    };
    $('pageTitle').textContent = titles[name] || titles.home;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    closeSidebar();
    if (name === 'progress') renderProgress();
    if (name === 'teacher') renderTeacher();
    if (name === 'tests') renderTestsPage();
    if (name === 'help') renderHelp();
    if (name === 'home' || name === 'lessons') renderHome();
  }

  let pendingRoute = null;
  function navigate(route, lessonId) {
    if (route === 'lesson' && lessonId) { openLesson(lessonId); return; }
    if (route === 'lessons') { showPage('home'); setActiveNav('lessons'); document.querySelector('.section-title')?.scrollIntoView({behavior:'smooth',block:'start'}); return; }
    if (route === 'home') { showPage('home'); setActiveNav('home'); return; }
    if (['tests', 'progress'].includes(route) && !currentUser) { pendingRoute = route; openLogin(); return; }
    showPage(route);
  }

  function setActiveNav(route) {
    $$('.nav-item[data-route]').forEach(n => n.classList.toggle('active', n.dataset.route === route));
  }

  function currentLesson() { return LESSONS.find(l => l.id === currentLessonId); }
  function lessonById(id) { return LESSONS.find(l => l.id === id); }

  function overallPercent(student) {
    if (!student) return 0;
    const done = LESSONS.filter(l => getLessonProgress(student, l.id).completed).length;
    return Math.round((done / LESSONS.length) * 100);
  }
  function completedCount(student) {
    if (!student) return 0;
    return LESSONS.filter(l => getLessonProgress(student, l.id).completed).length;
  }
  function avgQuiz(student) {
    if (!student) return 0;
    const vals = Object.values(student.lessons || {}).filter(l => l.quizScore != null).map(l => (l.quizScore / (l.quizTotal || 3)) * 100);
    if (!vals.length) return 0;
    return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }

  function refreshStudent() { if (currentUser) currentStudent = getStudent(currentUser); updateChrome(); }

  function updateChrome() {
    const s = currentStudent;
    const name = currentUser || 'طالب جديد';
    $('sidebarName').textContent = name;
    $('sidebarAvatar').textContent = name.trim().charAt(0) || '؟';
    $('sidebarPoints').textContent = s ? (s.points || 0) : 0;
    $('streakCount').textContent = s && s.streak ? (s.streak.count || 0) : 0;
    const pct = overallPercent(s);
    $('globalProgressFill').style.width = pct + '%';
    $('globalProgressText').textContent = pct + '%';
    $('statCompleted').textContent = completedCount(s);
    $('statPoints').textContent = s ? (s.points || 0) : 0;
    $('statBadges').textContent = s ? (s.badges || []).length : 0;
    const last = s && s.lastLessonId ? lessonById(s.lastLessonId) : null;
    $('resumeBtnText').textContent = last ? 'أكمل من حيث توقفت' : 'ابدأ أول درس';
  }

  function setProgress(lessonId, patch) {
    if (!currentUser) return;
    currentStudent = updateStudent(currentUser, s => {
      const lessons = { ...(s.lessons || {}) };
      const prev = lessons[lessonId] || {};
      const next = { ...prev, ...patch, visited: true, lastVisitedAt: Date.now() };
      lessons[lessonId] = next;
      let points = s.points || 0;
      let badges = new Set(s.badges || []);
      if (patch.activityDone && !prev.activityDone) points += 10;
      if (patch.quizScore != null && prev.quizScore == null) points += (patch.quizScore * 5);
      if (patch.completed && !prev.completed) { points += 15; badges.add('first_lesson'); }
      const done = LESSONS.filter(l => lessons[l.id] && lessons[l.id].completed).length;
      if (done >= 3) badges.add('three_lessons');
      if (done >= LESSONS.length) badges.add('all_lessons');
      return { ...s, lessons, points, badges: [...badges], lastLessonId: lessonId };
    });
    updateChrome();
  }
  // ---------- Login ----------
  function openLogin() {
    renderExistingStudents();
    $('loginName').value = '';
    $('loginError').textContent = '';
    $('loginModal').classList.add('show');
    setTimeout(() => $('loginName').focus(), 100);
  }
  function closeLogin() { $('loginModal').classList.remove('show'); }
  function renderExistingStudents() {
    const db = loadDB();
    const names = Object.keys(db.students || {});
    const wrap = $('existingStudents');
    if (!names.length) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = '<div class="muted small" style="width:100%;margin-bottom:6px">أو اختر اسم موجود:</div>' +
      names.map(n => `<button class="student-chip" data-name="${esc(n)}">${esc(n)}</button>`).join('');
    $$('.student-chip', wrap).forEach(btn => btn.addEventListener('click', () => { $('loginName').value = btn.dataset.name; doLogin(); }));
  }
  function doLogin() {
    const name = cleanName($('loginName').value);
    if (name.length < 2) { $('loginError').textContent = 'اكتب اسمك (حرفين على الأقل) عشان نقدر نحفظ تقدمك.'; return; }
    currentUser = name;
    setSession(name);
    currentStudent = getStudent(name);
    currentStudent = touchStreak(name);
    closeLogin();
    updateChrome();
    renderHome();
    toast('أهلًا يا ' + name.split(' ')[0] + ' 👋');
    if (pendingLessonId) { const id = pendingLessonId; pendingLessonId = null; openLesson(id); }
    else if (pendingRoute) { const r = pendingRoute; pendingRoute = null; showPage(r); }
  }
  function logout() {
    stopAudio();
    clearSession();
    currentUser = null;
    currentStudent = null;
    updateChrome();
    renderHome();
    openLogin();
  }

  // ---------- Theme ----------
  function initTheme() {
    const dark = localStorage.getItem(THEME_KEY) === '1';
    document.body.classList.toggle('dark', dark);
    $('toggleThemeBtn').setAttribute('aria-pressed', String(dark));
    $('toggleThemeBtn').querySelector('span:last-child').textContent = dark ? 'الوضع الفاتح' : 'الوضع الليلي';
  }
  function toggleTheme() {
    const dark = !document.body.classList.contains('dark');
    document.body.classList.toggle('dark', dark);
    localStorage.setItem(THEME_KEY, dark ? '1' : '0');
    initTheme();
  }

  // ---------- Sidebar ----------
  function openSidebar() { $('sidebar').classList.add('open'); $('mobileMenuBtn').setAttribute('aria-expanded', 'true'); }
  function closeSidebar() { $('sidebar').classList.remove('open'); $('mobileMenuBtn').setAttribute('aria-expanded', 'false'); }
  function toggleSidebar() { $('sidebar').classList.contains('open') ? closeSidebar() : openSidebar(); }

  // ---------- Home / Lessons grid ----------
  function buildFilters() {
    const units = [...new Set(LESSONS.map(l => l.unit))];
    const wrap = $('unitFilters');
    wrap.innerHTML = '<button class="filter-chip active" data-filter="all">الكل</button>' +
      units.map(u => `<button class="filter-chip" data-filter="${esc(u)}">${esc(u.replace('الوحدة ', ''))}</button>`).join('');
    $$('.filter-chip', wrap).forEach(btn => btn.addEventListener('click', () => {
      $$('.filter-chip', wrap).forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeFilter = btn.dataset.filter;
      renderLessonsGrid();
    }));
  }

  function renderHome() {
    renderLessonsGrid();
  }

  function renderLessonsGrid() {
    const grid = $('lessonsGrid');
    const q = searchQuery.trim().toLowerCase();
    const items = LESSONS.filter(l => {
      const matchFilter = activeFilter === 'all' || l.unit === activeFilter;
      const hay = (l.title + ' ' + l.summary + ' ' + l.unit + ' ' + l.vocab.map(v => v.term + ' ' + v.def).join(' ')).toLowerCase();
      const matchQ = !q || hay.includes(q);
      return matchFilter && matchQ;
    });
    if (!items.length) {
      grid.innerHTML = '<div class="card content-card" style="grid-column:1/-1;text-align:center;color:var(--muted)">مافيش درس مطابق للبحث ده. جرّب كلمة تانية.</div>';
      return;
    }
    grid.innerHTML = items.map(l => {
      const p = getLessonProgress(currentStudent, l.id);
      const status = p.completed ? { text: 'مكتمل', cls: 'done' } : (p.visited ? { text: 'بدأت فيه', cls: 'started' } : { text: 'جديد', cls: '' });
      const prog = p.completed ? 100 : (p.activityDone && p.quizScore != null ? 90 : (p.activityDone || p.quizScore != null ? 60 : (p.visited ? 15 : 0)));
      return `
        <article class="card lesson-card" data-lesson="${l.id}" tabindex="0" role="button" aria-label="فتح درس ${esc(l.title)}">
          <div class="lesson-card-art" aria-hidden="true">${lessonArt(l, 'card')}</div>
          <div class="lesson-card-top">
            <div class="lesson-card-icon" style="background:${l.color}18">${l.icon}</div>
            <span class="lesson-card-status ${status.cls}">${status.text}</span>
          </div>
          <div class="lesson-card-unit">${esc(l.unit)}</div>
          <h3 class="lesson-card-title">${esc(l.title)}</h3>
          <p class="lesson-card-desc">${esc(l.summary)}</p>
          <div class="lesson-card-footer">
            <span>⏱️ ${l.minutes} دقائق</span>
            <span class="go">افتح الدرس <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></span>
          </div>
          <div class="lesson-progress"><span style="width:${prog}%"></span></div>
        </article>`;
    }).join('');
    $$('.lesson-card', grid).forEach(card => {
      const open = () => openLesson(card.dataset.lesson);
      card.addEventListener('click', open);
      card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
  }
  // ---------- Lesson ----------
  let pendingLessonId = null;
  function openLesson(id) {
    const lesson = lessonById(id);
    if (!lesson) return;
    if (!currentUser) { pendingLessonId = id; openLogin(); return; }
    pendingLessonId = null;
    currentLessonId = id;
    setProgress(id, { visited: true });
    currentStudent = touchStreak(currentUser);
    refreshStudent();
    renderLesson(lesson);
    showPage('lesson');
    switchTab('learn');
  }

  function renderLesson(lesson) {
    $('lessonUnit').textContent = lesson.unit;
    $('lessonTitle').textContent = lesson.title;
    $('lessonSummary').textContent = lesson.summary;
    $('lessonIcon').textContent = lesson.icon;
    $('lessonMinutes').textContent = '⏱️ ' + lesson.minutes + ' دقائق';
    const p = getLessonProgress(currentStudent, lesson.id);
    $('lessonStatusPill').textContent = p.completed ? 'مكتمل ✅' : (p.visited ? 'بدأت فيه' : 'جديد');
    $('lessonStatusPill').className = 'pill ' + (p.completed ? 'success' : '');
    $('lessonHero').style.borderTopColor = lesson.color;
    $('lessonArt').innerHTML = lessonArt(lesson, 'hero');
    $('activityArt').innerHTML = lessonArt(lesson, 'activity');
    $('lessonObjectives').innerHTML = lesson.objectives.map(o => `<li>${esc(o)}</li>`).join('');
    $('lessonHook').textContent = lesson.hook;
    $('lessonSections').innerHTML = lesson.sections.map((s, i) => `
      <div class="step-item">
        <div class="step-num">${i + 1}</div>
        <div class="step-body">
          <h4>${esc(s.heading)}</h4>
          <p>${esc(s.text)}</p>
        </div>
      </div>`).join('');
    $('workedSteps').innerHTML = lesson.steps.map((s, i) => `
      <div class="worked-step">
        <h4>خطوة ${i + 1}: ${esc(s.title)}</h4>
        <p class="why"><b>ليه الخطوة دي؟</b> ${esc(s.why)}</p>
        <div class="example"><b>مثال:</b> ${esc(s.example)}</div>
      </div>`).join('');
    $('lessonExamples').innerHTML = (lesson.examples || []).map((e, i) => `
      <div class="real-example">
        <div class="example-badge">${i + 1}</div>
        <div><h4>${esc(e.title)}</h4><p>${esc(e.text)}</p></div>
      </div>`).join('');
    $('lessonTips').innerHTML = (lesson.tips || []).map(t => `<div class="tip-item"><span aria-hidden="true">✔</span><p>${esc(t)}</p></div>`).join('');

    // summary
    const summaryItems = [
      ...(lesson.sections || []).map((s, i) => ({ heading: s.heading, text: s.text })),
      { heading: 'الخطوة الجاية', text: 'طبّق اللي اتعلمته في نشاط الدرس أو في حياتك اليومية.' }
    ];
    $('summaryList').innerHTML = summaryItems.map((s, i) => `<li><span class="summary-num">${i + 1}</span><span><b>${esc(s.heading)}:</b> <span class="muted">${esc(s.text)}</span></span></li>`).join('');
    $('mindmap').innerHTML = lesson.mindmap.map((m, i) => `<span class="mind-node">${esc(m)}</span>${i < lesson.mindmap.length - 1 ? '<span class="mind-arrow">←</span>' : ''}`).join('');
    $('vocabList').innerHTML = lesson.vocab.map(v => `<div class="vocab-item"><div class="vocab-term">${esc(v.term)}</div><div class="vocab-def">${esc(v.def)}</div></div>`).join('');
    $('flashcards').innerHTML = lesson.flashcards.map((f, i) => `
      <button class="flashcard" data-fc="${i}" aria-label="اقلب البطاقة">
        <div class="fc-label">اضغط للقلب</div>
        <div class="fc-text">${esc(f.front)}</div>
      </button>`).join('');
    $$('.flashcard', $('flashcards')).forEach(btn => btn.addEventListener('click', () => {
      const i = Number(btn.dataset.fc);
      const flipped = btn.classList.toggle('flipped');
      btn.querySelector('.fc-label').textContent = flipped ? 'الإجابة' : 'اضغط للقلب';
      btn.querySelector('.fc-text').textContent = flipped ? lesson.flashcards[i].back : lesson.flashcards[i].front;
    }));
    $('homeActivityText').textContent = lesson.homeActivity;

    buildAudio(lesson);
    motionReset();
    buildActivity(lesson);
    buildQuiz(lesson);
    updateCompletionUI();
  }

  function switchTab(tab) {
    currentTab = tab;
    $$('.lesson-tabs .tab').forEach(t => {
      const active = t.dataset.tab === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + tab));
  }

  function updateCompletionUI() {
    const lesson = currentLesson(); if (!lesson) return;
    const p = getLessonProgress(currentStudent, lesson.id);
    const canComplete = p.activityDone && p.quizScore != null;
    const tabDone = { learn: !!p.audioDone, activity: !!p.activityDone, quiz: p.quizScore != null };
    const tabLabels = { learn: 'الشرح', activity: 'التطبيق العملي', quiz: 'اختبر نفسك', summary: 'الملخص' };
    $$('.lesson-tabs .tab').forEach(t => {
      const key = t.dataset.tab;
      t.innerHTML = (tabLabels[key] || 'تبويب') + (tabDone[key] ? ' <span class="tab-done" aria-label="مكتمل">✓</span>' : '');
    });
    $('completionHint').textContent = p.completed ? 'الدرس ده مكتمل ✅ تقدر تراجعه في أي وقت.' : (canComplete ? 'ممتاز! خلّصت التطبيق والاختبار. اضغط إنهاء الدرس.' : 'خلّص التطبيق العملي والاختبار الأول عشان تجمع نقاط أكتر.');
    $('completeLessonBtn').textContent = p.completed ? 'الدرس مكتمل ✅' : 'إنهاء الدرس ✅';
    $('completeLessonBtn').disabled = p.completed;
    const idx = LESSONS.findIndex(l => l.id === lesson.id);
    const next = LESSONS[idx + 1];
    $('nextLessonBtn').style.display = next ? '' : 'none';
    $('nextLessonBtn').textContent = next ? ('الدرس التالي: ' + next.title) : '';
    $('nextLessonBtn').onclick = () => { if (next) openLesson(next.id); };
  }
  // ---------- Audio storage (IndexedDB) ----------
  const AUDIO_DB = 'ict_audio_db_v1';
  const AUDIO_STORE = 'segments';

  function openAudioDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(AUDIO_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function idbSetAudio(key, blob) {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).put(blob, key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { const e = tx.error; db.close(); reject(e); };
    });
  }
  async function idbGetAudio(key) {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readonly');
      const req = tx.objectStore(AUDIO_STORE).get(key);
      req.onsuccess = () => { const v = req.result || null; db.close(); resolve(v); };
      req.onerror = () => { const e = req.error; db.close(); reject(e); };
    });
  }
  async function idbDeleteAudio(key) {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { const e = tx.error; db.close(); reject(e); };
    });
  }
  async function idbListKeys() {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readonly');
      const req = tx.objectStore(AUDIO_STORE).getAllKeys();
      req.onsuccess = () => { const v = req.result || []; db.close(); resolve(v); };
      req.onerror = () => { const e = req.error; db.close(); reject(e); };
    });
  }

  function audioKey(lessonId, segIndex) { return `${lessonId}-${segIndex + 1}`; }

  // ---------- Audio (offline Darijat MP3 + browser speech fallback) ----------
  function isTeacherLogged() { return localStorage.getItem(TEACHER_SESSION) === '1'; }
  function setTeacherLogged(v) { if (v) localStorage.setItem(TEACHER_SESSION,'1'); else localStorage.removeItem(TEACHER_SESSION); }

  function narrationParts(lesson) {
    const out = [];
    out.push(`أهلا بيك يا بطل في درس ${lesson.title}. ${lesson.summary}`);
    (lesson.sections || []).forEach(s => out.push(s.text && s.text.startsWith(s.heading) ? s.text : `${s.heading}. ${s.text}`));
    if ((lesson.examples || []).length) out.push('شوف كده أمثلة من الواقع: ' + lesson.examples.map(e => `${e.title}: ${e.text}`).join('. ') + '.');
    out.push('كلمات مهمة لازم تعرفها: ' + (lesson.vocab || []).map(v => `${v.term} يعني ${v.def}`).join('. ') + '.');
    if ((lesson.tips || []).length) out.push('ونصائح عملية سريعة: ' + lesson.tips.join('. ') + '.');
    out.push('وفي البيت جرّب: ' + lesson.homeActivity);
    out.push('كده خلصنا الشرح. جرّب التطبيق العملي واختبر نفسك. أنا واثق فيك!');
    return out;
  }

  function lessonAudioSrc(lessonId) { return `assets/audio/${lessonId}.mp3`; }

  function buildAudio(lesson) {
    stopAudio();
    audioSegments = narrationParts(lesson);
    audioIndex = 0;
    audioStatus = 'idle';
    narrationFallback = false;
    audioPartTimes = [];
    renderTranscript();
    updateAudioUI();
  }

  function computePartTimes(duration) {
    if (!duration || !audioSegments.length) { audioPartTimes = []; return; }
    const weights = audioSegments.map(s => Math.max(20, String(s).length));
    const total = weights.reduce((a, b) => a + b, 0);
    let acc = 0;
    audioPartTimes = weights.map(w => { const start = acc; acc += duration * w / total; return { start, end: acc }; });
  }

  function activePartForTime(t) {
    if (!audioPartTimes.length) return audioIndex;
    for (let i = 0; i < audioPartTimes.length; i++) if (t < audioPartTimes[i].end) return i;
    return audioPartTimes.length - 1;
  }

  function ensureLessonAudio() {
    const lesson = currentLesson();
    if (!lesson) return null;
    if (lessonAudio && lessonAudio.dataset.lesson === lesson.id) return lessonAudio;
    stopAudio();
    if (lessonAudioUrl) { try { URL.revokeObjectURL(lessonAudioUrl); } catch (e) {} lessonAudioUrl = null; }
    const audio = new Audio();
    audio.dataset.lesson = lesson.id;
    audio.preload = 'auto';
    audio.playbackRate = audioRate;
    audio.addEventListener('loadedmetadata', () => { computePartTimes(audio.duration); updateAudioUI(); });
    audio.addEventListener('timeupdate', () => {
      if (lessonAudio !== audio || narrationFallback) return;
      const i = activePartForTime(audio.currentTime);
      if (i !== audioIndex) { audioIndex = i; highlightTranscript(); }
      updateAudioUI();
    });
    audio.addEventListener('ended', () => {
      audioStatus = 'ended'; updateAudioUI();
      if (currentLessonId) setProgress(currentLessonId, { audioDone: true });
      if (motionPlaying) { motionPlaying = false; const b = $('motionPlayBtn'); if (b) b.textContent = '▶️ إعادة التشغيل'; }
    });
    lessonAudio = audio;
    return audio;
  }

  async function startLessonAudio(fromSeconds) {
    const lesson = currentLesson();
    if (!lesson) return;
    const audio = ensureLessonAudio();
    if (!audio) return;
    let override = null;
    try { override = await idbGetAudio(audioKey(lesson.id, 0)); } catch (e) { /* ignore */ }
    const wanted = override ? (lessonAudioUrl || URL.createObjectURL(override)) : lessonAudioSrc(lesson.id);
    if (override && !lessonAudioUrl) lessonAudioUrl = wanted;
    if (!audio.src || !audio.src.endsWith(String(wanted).split('/').pop())) {
      audio.src = wanted; audio.load();
    }
    if (typeof fromSeconds === 'number' && isFinite(fromSeconds)) {
      const trySeek = () => {
        const dur = audio.duration || 0;
        if (dur > 0) { try { audio.currentTime = Math.max(0, Math.min(fromSeconds, dur - 0.05)); } catch (e) {} }
        else audio.addEventListener('loadedmetadata', trySeek, { once: true });
      };
      trySeek();
    }
    audio.playbackRate = audioRate;
    try {
      await audio.play();
      narrationFallback = false;
      audioStatus = 'playing';
      if (override) toast('شغّال تسجيل المعلم المحفوظ على الجهاز');
    } catch (e) {
      if (!narrationFallback) { narrationFallback = true; toast('ملف الصوت مش متاح — هيشتغل صوت المتصفح.'); }
      playWebSpeech(audioIndex);
      return;
    }
    updateAudioUI();
  }

  function renderTranscript() {
    const list = $('transcriptList');
    list.innerHTML = audioSegments.map((s, i) => `
      <div class="transcript-item ${i === audioIndex ? 'active' : ''}" data-seg="${i}" role="button" tabindex="0">
        <span class="t-num">${i + 1}</span>${esc(s)}
      </div>`).join('');
    $$('.transcript-item', list).forEach(el => {
      const go = () => { playSegment(Number(el.dataset.seg)); };
      el.addEventListener('click', go);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
  }

  function highlightTranscript() {
    $$('.transcript-item', $('transcriptList')).forEach((el, i) => el.classList.toggle('active', i === audioIndex));
    const active = $('transcriptList').querySelector('.transcript-item.active');
    if (active) active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function updateAudioUI() {
    const playing = audioStatus === 'playing';
    $('audioPlayLabel').textContent = playing ? 'إيقاف مؤقت' : (audioStatus === 'paused' ? 'متابعة' : 'شغّل الشرح');
    $('audioPlayIcon').innerHTML = playing
      ? '<rect x="6" y="4" width="3" height="16"/><rect x="13" y="4" width="3" height="16"/>'
      : '<polygon points="6,4 20,12 6,20"/>';
    const a = (!narrationFallback && lessonAudio && lessonAudio.duration) ? lessonAudio : null;
    const pct = a ? Math.round((a.currentTime / a.duration) * 100)
      : audioSegments.length ? Math.round(((audioIndex + (audioStatus === 'ended' ? 1 : 0)) / audioSegments.length) * 100) : 0;
    $('audioProgressFill').style.width = pct + '%';
    $('audioProgressText').textContent = (Math.min(audioIndex + 1, audioSegments.length)) + ' / ' + audioSegments.length;
    const bar = $('audioSeekBar'); if (bar) bar.setAttribute('aria-valuenow', String(pct));
  }

  function stopAudio() {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    if (lessonAudio) { try { lessonAudio.pause(); } catch (e) {} }
    audioStatus = 'idle';
    updateAudioUI();
  }

  function playWebSpeech(i) {
    if (!('speechSynthesis' in window)) { toast('المتصفح لا يدعم تشغيل الصوت. تقدر تقرأ النص المكتوب.'); return; }
    window.speechSynthesis.cancel();
    if (lessonAudio) { try { lessonAudio.pause(); } catch (e) {} }
    audioIndex = i; highlightTranscript();
    const speak = (idx) => {
      if (idx >= audioSegments.length || audioStatus !== 'playing') {
        if (idx >= audioSegments.length) { audioStatus = 'ended'; updateAudioUI(); if (currentLessonId) setProgress(currentLessonId, { audioDone: true }); }
        return;
      }
      audioIndex = idx; highlightTranscript(); updateAudioUI();
      const u = new SpeechSynthesisUtterance(audioSegments[idx]);
      u.lang = 'ar-EG'; u.rate = audioRate; u.pitch = 1;
      const voices = window.speechSynthesis.getVoices();
      const v = voices.find(v => /ar[-_]EG/i.test(v.lang))
        || voices.find(v => /ar/i.test(v.lang) && /Egypt|مصري|Hoda|Salma/i.test(v.name))
        || voices.find(v => /ar/i.test(v.lang)) || null;
      if (v) u.voice = v;
      u.onend = () => speak(idx + 1);
      u.onerror = () => { audioStatus = 'idle'; updateAudioUI(); };
      window.speechSynthesis.speak(u);
    };
    audioStatus = 'playing'; updateAudioUI();
    speak(i);
  }

  function playSegment(i) {
    if (i < 0 || i >= audioSegments.length) return;
    audioIndex = i;
    highlightTranscript();
    updateAudioUI();
    if (narrationFallback) playWebSpeech(i);
    else startLessonAudio(audioPartTimes[i] ? audioPartTimes[i].start : 0);
  }

  function toggleAudio() {
    if (audioStatus === 'playing') {
      if (narrationFallback) { if (window.speechSynthesis && window.speechSynthesis.speaking) window.speechSynthesis.pause(); }
      else if (lessonAudio && !lessonAudio.paused) lessonAudio.pause();
      audioStatus = 'paused'; updateAudioUI(); return;
    }
    if (audioStatus === 'paused') {
      if (narrationFallback) {
        if (window.speechSynthesis && window.speechSynthesis.paused) window.speechSynthesis.resume();
        audioStatus = 'playing'; updateAudioUI(); return;
      }
      if (lessonAudio && lessonAudio.paused) {
        lessonAudio.play().then(() => { audioStatus = 'playing'; updateAudioUI(); }).catch(() => playSegment(audioIndex));
        return;
      }
    }
    playSegment(audioIndex);
  }

  function restartAudio() { stopAudio(); playSegment(0); }
  function prevPart() { const n = Math.max(0, audioIndex - 1); stopAudio(); playSegment(n); }
  function nextPart() { const n = Math.min(audioSegments.length - 1, audioIndex + 1); stopAudio(); playSegment(n); }
  function changeSpeed(v) {
    audioRate = parseFloat(v) || 1;
    if (lessonAudio) lessonAudio.playbackRate = audioRate;
    if (audioStatus === 'playing' && narrationFallback) { const i = audioIndex; stopAudio(); playWebSpeech(i); }
  }

  function seekAudioToRatio(ratio) {
    if (narrationFallback || !lessonAudio || !lessonAudio.duration) return;
    const t = Math.max(0, Math.min(0.999, ratio)) * lessonAudio.duration;
    try { lessonAudio.currentTime = t; } catch (e) {}
    audioIndex = activePartForTime(t);
    highlightTranscript();
    if (lessonAudio.paused) { lessonAudio.play().then(() => { audioStatus = 'playing'; updateAudioUI(); }).catch(() => {}); }
    updateAudioUI();
  }

  // ---------- Motion-graphic video with Darijat voice-over ----------
  const MOTION_FALLBACK_SCENE_MS = 4200;
  let motionRaf = null;
  let motionStart = 0;
  let motionPlaying = false;
  let motionRecorder = null;
  let motionDownloading = false;
  let motionPausedAt = 0;
  let motionScenesCache = [];
  let motionSceneEnds = [];
  let motionAudioCtx = null;

  function motionScenes(lesson) {
    const parts = narrationParts(lesson);
    const scenes = [
      { icon: lesson.icon || '💡', title: lesson.title, lines: [lesson.summary] }
    ];
    (lesson.sections || []).forEach(s => scenes.push({ icon: '📘', title: s.heading, lines: [s.text] }));
    scenes.push({ icon: '🔑', title: 'الكلمات المفتاحية', lines: (lesson.vocab || []).slice(0, 6).map(v => v.term + ' — ' + v.def) });
    scenes.push({ icon: '🏠', title: 'نشاط البيت', lines: [lesson.homeActivity] });
    scenes.push({ icon: '✅', title: 'أحسنت!', lines: ['جرّب التطبيق العملي واختبر نفسك.'] });
    return scenes.slice(0, parts.length);
  }

  function motionSceneEndTimes(lesson, scenes) {
    const duration = (!narrationFallback && lessonAudio && lessonAudio.duration) ? lessonAudio.duration : 0;
    if (duration && audioPartTimes.length === scenes.length) return audioPartTimes.map(p => p.end);
    const step = MOTION_FALLBACK_SCENE_MS / 1000;
    return scenes.map((_, i) => (i + 1) * step);
  }

  function motionTotalMs() { return (motionSceneEnds.length ? motionSceneEnds[motionSceneEnds.length - 1] : 0) * 1000; }

  function motionSceneAt(t) {
    for (let i = 0; i < motionSceneEnds.length; i++) {
      if (t < motionSceneEnds[i]) {
        const prev = i ? motionSceneEnds[i - 1] : 0;
        return { idx: i, local: Math.max(0, Math.min(1, (t - prev) / Math.max(0.001, motionSceneEnds[i] - prev))) };
      }
    }
    return { idx: Math.max(0, motionSceneEnds.length - 1), local: 1 };
  }

  function wrapText(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    words.forEach(w => {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
      else line = test;
    });
    if (line) lines.push(line);
    return lines;
  }

  function drawMotionFrame(lesson, scenes, elapsed) {
    const canvas = $('motionCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const total = Math.max(1, motionTotalMs());
    const t = Math.max(0, Math.min(elapsed, total));
    const { idx, local } = motionSceneAt(t);
    const scene = scenes[idx] || { icon: '💡', title: lesson.title, lines: [] };
    const color = lesson.color || '#0f766e';

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#08201d'); bg.addColorStop(1, '#123f39');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = .10; ctx.fillStyle = color;
    for (let i = 0; i < 9; i++) {
      const x = (i * 173 + elapsed / 24) % (W + 160) - 80;
      const y = (i * 97 + elapsed / 42) % (H + 120) - 60;
      ctx.beginPath(); ctx.arc(x, y, 46 + (i % 3) * 26, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;

    const slide = (1 - Math.min(1, local * 5)) * 42;
    ctx.save();
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#5eead4';
    ctx.font = '700 30px Cairo, Tajawal, sans-serif';
    ctx.fillText('رحلتي الرقمية • ' + (lesson.unit || '').split(':')[0] + ' • تعليق صوتي: عبدالرحمن', W - 80 - slide, 52);

    ctx.font = '800 68px Cairo, Tajawal, sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(scene.title || ''), W - 80 - slide, 110);

    ctx.font = '600 34px Cairo, Tajawal, sans-serif';
    ctx.fillStyle = '#d7f5ef';
    let y = 215;
    (scene.lines || []).slice(0, 4).forEach((line, li) => {
      wrapText(ctx, line, W - 280).slice(0, li === 0 ? 3 : 2).forEach(ln => {
        ctx.fillText(ln, W - 100 - slide + li * 8, y);
        y += 52;
      });
      y += 14;
    });
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, (local - .1) * 4));
    ctx.font = '110px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(scene.icon || '💡'), 132, 300 + Math.sin(elapsed / 340) * 10);
    ctx.restore();

    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.fillRect(0, H - 10, W, 10);
    ctx.fillStyle = '#2dd4bf';
    ctx.fillRect(0, H - 10, W * (t / total), 10);

    const fill = $('motionProgressFill');
    if (fill) fill.style.width = Math.round((t / total) * 100) + '%';
  }

  function motionReset() {
    motionPlaying = false;
    motionPausedAt = 0;
    if (motionRaf) { cancelAnimationFrame(motionRaf); motionRaf = null; }
    const overlay = $('motionOverlay');
    if (overlay) overlay.classList.remove('hidden');
    const fill = $('motionProgressFill'); if (fill) fill.style.width = '0%';
    const lesson = currentLesson();
    if (lesson) {
      motionScenesCache = motionScenes(lesson);
      motionSceneEnds = motionSceneEndTimes(lesson, motionScenesCache);
      drawMotionFrame(lesson, motionScenesCache, 0);
    }
    const btn = $('motionPlayBtn'); if (btn) btn.textContent = '▶️ شغّل الفيديو';
  }

  function playMotion(onDone, startElapsed) {
    const lesson = currentLesson();
    if (!lesson) return;
    stopMotion();
    const audio = ensureLessonAudio();

    const begin = () => {
      motionScenesCache = motionScenes(lesson);
      motionSceneEnds = motionSceneEndTimes(lesson, motionScenesCache);
      const total = motionTotalMs();
      const startMs = Math.max(0, Math.min(startElapsed || 0, Math.max(0, total - 100)));
      const overlay = $('motionOverlay'); if (overlay) overlay.classList.add('hidden');
      const btn = $('motionPlayBtn'); if (btn) btn.textContent = '⏸️ إيقاف مؤقت';
      motionPlaying = true;
      motionStart = performance.now() - startMs;
      startLessonAudio(startMs / 1000);

      const tick = (now) => {
        if (!motionPlaying) return;
        const elapsed = Math.max(0, now - motionStart);
        drawMotionFrame(lesson, motionScenesCache, elapsed);
        if (elapsed >= total) {
          motionPlaying = false; motionRaf = null;
          if (btn) btn.textContent = '▶️ إعادة التشغيل';
          if (onDone) onDone();
          return;
        }
        motionRaf = requestAnimationFrame(tick);
      };
      motionRaf = requestAnimationFrame(tick);
    };

    // Wait for the real MP3 duration so scene changes follow the voice, not a guess.
    if (audio && !narrationFallback && !audio.duration) {
      let started = false;
      const once = () => { if (started) return; started = true; begin(); };
      if (!audio.src) { audio.src = lessonAudioSrc(lesson.id); audio.load(); }
      audio.addEventListener('loadedmetadata', once, { once: true });
      audio.addEventListener('error', once, { once: true });
      const overlay = $('motionOverlay');
      if (overlay) { overlay.textContent = 'جاري تجهيز الفيديو والصوت...'; overlay.classList.remove('hidden'); }
      return;
    }
    begin();
  }

  function stopMotion() {
    motionPlaying = false;
    if (motionRaf) { cancelAnimationFrame(motionRaf); motionRaf = null; }
    if (lessonAudio && !lessonAudio.paused) {
      try { lessonAudio.pause(); } catch (e) {}
      if (audioStatus === 'playing') { audioStatus = 'paused'; updateAudioUI(); }
    }
  }

  function toggleMotion() {
    if (motionPlaying) {
      motionPausedAt = performance.now() - motionStart;
      stopMotion();
      const btn = $('motionPlayBtn'); if (btn) btn.textContent = '▶️ متابعة';
      const overlay = $('motionOverlay');
      if (overlay) { overlay.textContent = 'الفيديو متوقف — اضغط متابعة'; overlay.classList.remove('hidden'); }
      return;
    }
    const lesson = currentLesson();
    if (!lesson) return;
    motionScenesCache = motionScenes(lesson);
    motionSceneEnds = motionSceneEndTimes(lesson, motionScenesCache);
    if (motionPausedAt >= motionTotalMs() - 100) motionPausedAt = 0;
    playMotion(null, motionPausedAt);
  }

  function motionStreamWithAudio(canvas) {
    const stream = canvas.captureStream(30);
    if (!lessonAudio) return stream;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return stream;
      if (!motionAudioCtx) motionAudioCtx = new Ctx();
      if (!motionAudioCtx.__source) {
        motionAudioCtx.__source = motionAudioCtx.createMediaElementSource(lessonAudio);
        motionAudioCtx.__source.connect(motionAudioCtx.destination);
        motionAudioCtx.__dest = motionAudioCtx.createMediaStreamDestination();
        motionAudioCtx.__source.connect(motionAudioCtx.__dest);
      }
      if (motionAudioCtx.state === 'suspended') motionAudioCtx.resume();
      const track = motionAudioCtx.__dest.stream.getAudioTracks()[0];
      if (track && !stream.getAudioTracks().length) stream.addTrack(track);
    } catch (e) { /* video still records without voice */ }
    return stream;
  }

  function downloadMotion() {
    const canvas = $('motionCanvas');
    if (!canvas || !canvas.captureStream || typeof MediaRecorder === 'undefined') {
      toast('متصفحك لا يدعم تحميل الفيديو. شغّل الفيديو داخل الموقع بدلًا من ذلك.');
      return;
    }
    if (motionDownloading) return;
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
      .find(m => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    try {
      motionPausedAt = 0;
      ensureLessonAudio();
      const stream = motionStreamWithAudio(canvas);
      motionRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      motionRecorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      motionRecorder.onstop = () => {
        motionDownloading = false;
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const id = (currentLesson() && currentLesson().id) || 'lesson';
        a.href = url; a.download = 'motion-' + id + '.webm';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        toast('تم تحميل الفيديو بالتعليق الصوتي ✅');
      };
      motionDownloading = true;
      motionRecorder.start();
      playMotion(() => { if (motionRecorder && motionRecorder.state !== 'inactive') motionRecorder.stop(); });
      toast('جاري تسجيل الفيديو بالصوت... هيتحمّل تلقائيًا 😊');
    } catch (e) {
      motionDownloading = false;
      toast('تعذر تحميل الفيديو: ' + e.message);
    }
  }

  // ---------- Feedback sounds (WebAudio) ----------
  function beep(type) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      if (type === 'correct') {
        o.type = 'sine'; o.frequency.setValueAtTime(660, ctx.currentTime);
        o.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.12);
        g.gain.setValueAtTime(0.0001, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.28);
        o.start(); o.stop(ctx.currentTime + 0.3);
      } else {
        o.type = 'triangle'; o.frequency.setValueAtTime(220, ctx.currentTime);
        o.frequency.exponentialRampToValueAtTime(140, ctx.currentTime + 0.15);
        g.gain.setValueAtTime(0.0001, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
        o.start(); o.stop(ctx.currentTime + 0.26);
      }
      setTimeout(() => ctx.close(), 500);
    } catch (e) {}
  }
  function speakFeedback(text) {
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ar-EG'; u.rate = 1;
      const v = window.speechSynthesis.getVoices().find(v => /ar/i.test(v.lang));
      if (v) u.voice = v;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  // ---------- Activity ----------
  function buildActivity(lesson) {
    const a = lesson.activity;
    $('activityTitle').textContent = a.title;
    $('activityInstruction').textContent = a.instruction;
    $('activityFeedback').className = 'feedback-box';
    $('activityFeedback').style.display = 'none';
    $('activitySuccess').style.display = 'none';
    $('activitySuccess').innerHTML = '';
    activityState = { type: a.type, done: false, hintLevel: 0 };

    if (a.type === 'classify') renderClassify(a);
    else if (a.type === 'match') renderMatch(a);
    else if (a.type === 'order') renderOrder(a);
    else if (a.type === 'scenario') renderScenario(a);
    else $('activityContainer').innerHTML = '<p class="muted">النشاط غير متاح.</p>';
  }

  function showFeedback(type, msg) {
    const el = $('activityFeedback');
    el.className = 'feedback-box show ' + type;
    el.style.display = 'block';
    el.textContent = msg;
  }
  function markActivityDone(lesson) {
    if (activityState.done) return;
    activityState.done = true;
    const a = lesson.activity;
    $('activitySuccess').style.display = 'block';
    $('activitySuccess').innerHTML = `<h4>أحسنت! ${esc(a.success)}</h4><p>${esc(a.explanation)}</p>`;
    setProgress(lesson.id, { activityDone: true });
    refreshStudent();
    updateCompletionUI();
    toast('برافو! خلّصت التطبيق العملي +10 نقاط');
  }

  // classify
  function renderClassify(a) {
    activityState.placements = {}; // itemId -> catId
    activityState.selected = null;
    $('activityScore').textContent = `0 / ${a.items.length}`;
    $('activityContainer').innerHTML = `
      <div class="classify-bank" id="classifyBank">
        ${a.items.map(it => `<button class="chip-item" data-id="${it.id}">${esc(it.text)}</button>`).join('')}
      </div>
      <div class="classify-bins">
        ${a.categories.map(c => `
          <div class="bin" data-cat="${c.id}" tabindex="0" role="button" aria-label="صندوق ${esc(c.label)}">
            <h4>${esc(c.label)}</h4>
            <div class="bin-items" id="bin-${c.id}"></div>
          </div>`).join('')}
      </div>
      <p class="muted small" style="margin-top:10px">اضغط على البطاقة ثم اضغط على الصندوق المناسب.</p>
    `;
    $$('.chip-item', $('activityContainer')).forEach(ch => ch.addEventListener('click', () => {
      if (activityState.placements[ch.dataset.id]) return;
      $$('.chip-item', $('activityContainer')).forEach(c => c.classList.remove('selected'));
      ch.classList.add('selected');
      activityState.selected = ch.dataset.id;
      $('activityFeedback').style.display = 'none';
    }));
    $$('.bin', $('activityContainer')).forEach(bin => {
      const place = () => {
        const sel = activityState.selected; if (!sel) { showFeedback('info', 'اختار بطاقة الأول وبعدين اختار الصندوق.'); return; }
        const item = a.items.find(i => i.id === sel);
        const cat = bin.dataset.cat;
        if (item.answer === cat) {
          activityState.placements[sel] = cat;
          $$('.chip-item', $('activityContainer')).forEach(c => { if (c.dataset.id === sel) { c.classList.remove('selected'); c.classList.add('placed'); c.style.display = 'none'; } });
          $('bin-' + cat).insertAdjacentHTML('beforeend', `<div class="bin-item">✅ ${esc(item.text)}</div>`);
          activityState.selected = null;
          beep('correct'); speakFeedback('إجابة صحيحة');
          const score = Object.keys(activityState.placements).length;
          $('activityScore').textContent = `${score} / ${a.items.length}`;
          showFeedback('good', 'صح! اختيار مظبوط.');
          if (score === a.items.length) markActivityDone(currentLesson());
        } else {
          beep('wrong'); speakFeedback('حاول مرة تانية');
          const correctLabel = a.categories.find(c => c.id === item.answer).label;
          showFeedback('bad', `مش هنا. تلميح: ${item.hint} (فكّر: هل ده ${correctLabel}؟)`);
        }
      };
      bin.addEventListener('click', place);
      bin.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); place(); } });
    });
  }
  // match
  function renderMatch(a) {
    activityState.matched = {};
    activityState.leftSel = null;
    const rightShuffled = a.pairs.map((p, i) => ({ text: p.right, idx: i })).sort(() => Math.random() - 0.5);
    $('activityScore').textContent = `0 / ${a.pairs.length}`;
    $('activityContainer').innerHTML = `
      <div class="match-grid">
        <div class="match-col" id="matchLeft">
          <div class="match-col-title">الجزء</div>
          ${a.pairs.map((p, i) => `<button class="match-item" data-left="${i}">${esc(p.left)}</button>`).join('')}
        </div>
        <div class="match-col" id="matchRight">
          <div class="match-col-title">الوظيفة / المعنى</div>
          ${rightShuffled.map((r) => `<button class="match-item" data-right="${r.idx}">${esc(r.text)}</button>`).join('')}
        </div>
      </div>
      <p class="muted small" style="margin-top:10px">اختار من العمود الأول، ثم اختار الإجابة المناسبة من العمود الثاني.</p>`;
    $$('#matchLeft .match-item').forEach(btn => btn.addEventListener('click', () => {
      const i = Number(btn.dataset.left);
      if (activityState.matched[i]) return;
      $$('#matchLeft .match-item').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      activityState.leftSel = i;
      $('activityFeedback').style.display = 'none';
    }));
    $$('#matchRight .match-item').forEach(btn => btn.addEventListener('click', () => {
      const rightIdx = Number(btn.dataset.right);
      const leftSel = activityState.leftSel;
      if (leftSel === null) { showFeedback('info', 'اختار جزء من العمود الأول الأول.'); return; }
      if (activityState.matched[leftSel]) return;
      if (leftSel === rightIdx) {
        activityState.matched[leftSel] = true;
        $$('#matchLeft .match-item').forEach(b => { if (Number(b.dataset.left) === leftSel) { b.classList.remove('selected'); b.classList.add('matched'); b.disabled = true; } });
        btn.classList.add('matched'); btn.disabled = true;
        activityState.leftSel = null;
        beep('correct'); speakFeedback('إجابة صحيحة');
        const score = Object.keys(activityState.matched).length;
        $('activityScore').textContent = `${score} / ${a.pairs.length}`;
        showFeedback('good', 'توصيل صحيح! كمل.');
        if (score === a.pairs.length) markActivityDone(currentLesson());
      } else {
        beep('wrong'); speakFeedback('حاول مرة تانية');
        btn.classList.add('wrong-shake'); setTimeout(() => btn.classList.remove('wrong-shake'), 350);
        showFeedback('bad', `مش مظبوط. تلميح: ${a.pairs[leftSel].hint}`);
      }
    }));
  }

  // order
  function renderOrder(a) {
    activityState.items = a.items.map(x => ({ ...x })).sort(() => Math.random() - 0.5);
    $('activityScore').textContent = `${a.items.length} خطوات`;
    renderOrderList(a);
  }
  function renderOrderList(a) {
    const items = activityState.items;
    $('activityContainer').innerHTML = `
      <div class="order-list" id="orderList">
        ${items.map((it, i) => `
          <div class="order-item ${activityState.done ? 'correct' : ''}" data-i="${i}">
            <span class="order-num">${i + 1}</span>
            <span class="order-text">${esc(it.text)}</span>
            ${!activityState.done ? `<div class="order-controls">
              <button class="order-btn" data-dir="-1" aria-label="تحريك لأعلى">▲</button>
              <button class="order-btn" data-dir="1" aria-label="تحريك لأسفل">▼</button>
            </div>` : ''}
          </div>`).join('')}
      </div>
      ${!activityState.done ? '<button class="btn btn-primary" id="checkOrderBtn" style="margin-top:14px">تحقق من الترتيب</button>' : ''}`;
    $$('#orderList .order-btn').forEach(btn => btn.addEventListener('click', (e) => {
      const row = e.target.closest('.order-item');
      const i = Number(row.dataset.i);
      const dir = Number(btn.dataset.dir);
      const n = i + dir;
      if (n < 0 || n >= activityState.items.length) return;
      const arr = activityState.items;
      [arr[i], arr[n]] = [arr[n], arr[i]];
      $('activityFeedback').style.display = 'none';
      renderOrderList(a);
    }));
    const check = $('checkOrderBtn');
    if (check) check.addEventListener('click', () => {
      const ok = activityState.items.every((it, i) => it.correctIndex === i);
      if (ok) { beep('correct'); speakFeedback('ترتيب ممتاز'); showFeedback('good', 'ترتيب صحيح! أحسنت.'); markActivityDone(currentLesson()); renderOrderList(a); }
      else { beep('wrong'); speakFeedback('راجع الترتيب'); showFeedback('bad', 'قريب! في خطوة أو أكثر مش في مكانها. جرّب تقرأ الخطوات بهدوء ورتّبها من الأول للأخير.'); }
    });
  }

  // scenario
  function renderScenario(a) {
    activityState.idx = 0;
    activityState.answered = false;
    renderScenarioStep(a);
  }
  function renderScenarioStep(a) {
    const idx = activityState.idx;
    const s = a.scenarios[idx];
    $('activityScore').textContent = `${idx + 1} / ${a.scenarios.length}`;
    $('activityContainer').innerHTML = `
      <div class="scenario-box">${esc(s.situation)}</div>
      <div class="scenario-options" id="scenarioOptions">
        ${s.options.map((o, i) => `<button class="option-btn" data-i="${i}">${esc(o.text)}</button>`).join('')}
      </div>
      <div id="scenarioNextWrap" style="margin-top:14px"></div>`;
    $$('#scenarioOptions .option-btn').forEach(btn => btn.addEventListener('click', () => {
      if (activityState.answered) return;
      const i = Number(btn.dataset.i);
      const opt = s.options[i];
      activityState.answered = true;
      $$('#scenarioOptions .option-btn').forEach((b, j) => {
        b.disabled = true;
        if (s.options[j].correct) b.classList.add('correct');
        if (j === i && !opt.correct) b.classList.add('wrong');
      });
      if (opt.correct) { beep('correct'); speakFeedback('تصرف سليم'); showFeedback('good', 'أحسنت! ' + opt.feedback); }
      else { beep('wrong'); speakFeedback('فكر تاني'); showFeedback('bad', 'مش أفضل اختيار. ' + opt.feedback); }
      const wrap = $('scenarioNextWrap');
      if (opt.correct) {
        const last = idx + 1 >= a.scenarios.length;
        wrap.innerHTML = `<button class="btn btn-primary" id="scenarioNextBtn">${last ? 'إنهاء النشاط' : 'الموقف التالي'}</button>`;
        $('scenarioNextBtn').addEventListener('click', () => {
          if (last) { markActivityDone(currentLesson()); }
          else { activityState.idx++; activityState.answered = false; $('activityFeedback').style.display = 'none'; renderScenarioStep(a); }
        });
      } else {
        wrap.innerHTML = `<button class="btn btn-soft" id="scenarioRetryBtn">حاول تاني</button>`;
        $('scenarioRetryBtn').addEventListener('click', () => {
          activityState.answered = false;
          $('activityFeedback').style.display = 'none';
          renderScenarioStep(a);
        });
      }
    }));
  }

  // ---------- Quiz ----------
  function buildQuiz(lesson) {
    quizAnswers = {};
    quizSubmitted = false;
    $('quizResult').textContent = '';
    $('quizResult').className = 'quiz-result';
    renderQuiz(lesson, $('quizContainer'), quizAnswers, false, 'quiz');
  }

  function renderQuiz(lesson, container, answers, submitted, prefix) {
    container.innerHTML = lesson.quiz.map((q, qi) => `
      <div class="quiz-q">
        <div class="quiz-q-text"><span class="quiz-q-num">س${qi + 1}.</span>${esc(q.q)}</div>
        <div class="quiz-options">
          ${q.options.map((opt, oi) => {
            let cls = 'quiz-opt';
            if (submitted) {
              if (oi === q.answer) cls += ' correct';
              else if (answers[qi] === oi) cls += ' wrong';
            } else if (answers[qi] === oi) cls += ' selected';
            const mark = submitted ? (oi === q.answer ? ' ✅' : (answers[qi] === oi ? ' ❌' : '')) : '';
            return `<button class="${cls}" data-qi="${qi}" data-oi="${oi}" ${submitted ? 'disabled' : ''}>
              <span>${esc(opt)}</span><span>${mark}</span>
            </button>`;
          }).join('')}
        </div>
        <div class="quiz-explain ${submitted ? 'show ' + (answers[qi] === q.answer ? 'good' : 'bad') : ''}" id="${prefix}-explain-${qi}">
          ${submitted ? `<b>${answers[qi] === q.answer ? 'إجابة صحيحة.' : 'إجابة محتاجة مراجعة.'}</b> ${esc(q.why)}` : ''}
        </div>
      </div>`).join('');
    if (!submitted) {
      $$('.quiz-opt', container).forEach(btn => btn.addEventListener('click', () => {
        const qi = Number(btn.dataset.qi); const oi = Number(btn.dataset.oi);
        answers[qi] = oi;
        renderQuiz(lesson, container, answers, false, prefix);
      }));
    }
  }

  function submitQuiz() {
    const lesson = currentLesson(); if (!lesson) return;
    if (Object.keys(quizAnswers).length < lesson.quiz.length) { toast('جاوب على كل الأسئلة الأول 🙂'); return; }
    quizSubmitted = true;
    renderQuiz(lesson, $('quizContainer'), quizAnswers, true, 'quiz');
    const score = lesson.quiz.reduce((a, q, i) => a + (quizAnswers[i] === q.answer ? 1 : 0), 0);
    const percent = Math.round((score / lesson.quiz.length) * 100);
    const el = $('quizResult');
    el.textContent = `نتيجتك: ${score} من ${lesson.quiz.length} (${percent}%)`;
    el.className = 'quiz-result ' + (percent >= 66 ? 'good' : 'mid');
    if (score === lesson.quiz.length) { beep('correct'); speakFeedback('ممتاز'); }
    else { beep('correct'); speakFeedback('برافو عليك'); }
    setProgress(lesson.id, { quizScore: score, quizTotal: lesson.quiz.length });
    refreshStudent();
    updateCompletionUI();
    toast(percent === 100 ? 'ممتاز! درجة كاملة 🌟' : 'تم حفظ نتيجتك ✅');
  }

  // ---------- Tests page ----------
  function renderTestsPage() {
    const sel = $('testLessonSelect');
    sel.innerHTML = LESSONS.map(l => `<option value="${l.id}">${l.icon} ${esc(l.title)}</option>`).join('');
    sel.onchange = () => { loadTestLesson(sel.value); };
    loadTestLesson(sel.value || LESSONS[0].id);
    resetTestTimer();
  }
  function loadTestLesson(id) {
    const lesson = lessonById(id); if (!lesson) return;
    testAnswers = {}; testSubmitted = false;
    $('testResult').textContent = ''; $('testResult').className = 'quiz-result';
    renderQuiz(lesson, $('testQuizContainer'), testAnswers, false, 'test');
  }
  function submitTest() {
    const id = $('testLessonSelect').value;
    const lesson = lessonById(id); if (!lesson) return;
    if (Object.keys(testAnswers).length < lesson.quiz.length) { toast('جاوب على كل الأسئلة الأول 🙂'); return; }
    testSubmitted = true;
    renderQuiz(lesson, $('testQuizContainer'), testAnswers, true, 'test');
    const score = lesson.quiz.reduce((a, q, i) => a + (testAnswers[i] === q.answer ? 1 : 0), 0);
    const percent = Math.round((score / lesson.quiz.length) * 100);
    const el = $('testResult');
    el.textContent = `نتيجتك: ${score} من ${lesson.quiz.length} (${percent}%)`;
    el.className = 'quiz-result ' + (percent >= 66 ? 'good' : 'mid');
    if (score === lesson.quiz.length) { beep('correct'); speakFeedback('ممتاز'); }
    else { beep('correct'); speakFeedback('برافو عليك'); }
    if (currentUser) { setProgress(lesson.id, { quizScore: score, quizTotal: lesson.quiz.length }); refreshStudent(); }
    stopTestTimer();
  }

  function resetTestTimer() {
    stopTestTimer();
    testSeconds = 180;
    updateTimerDisplay();
  }
  function startTestTimer() {
    if (!$('testTimerToggle').checked) { toast('فعّل المؤقت الأول.'); return; }
    stopTestTimer();
    testSeconds = 180;
    updateTimerDisplay();
    testTimer = setInterval(() => {
      testSeconds--;
      updateTimerDisplay();
      if (testSeconds <= 0) { stopTestTimer(); toast('انتهى وقت المؤقت ⏱️ — تقدر تكمل عادي.'); }
    }, 1000);
  }
  function stopTestTimer() { if (testTimer) { clearInterval(testTimer); testTimer = null; } }
  function updateTimerDisplay() {
    const m = Math.floor(testSeconds / 60); const s = testSeconds % 60;
    $('testTimerDisplay').textContent = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }
  // ---------- Progress ----------
  const BADGES_DEF = {
    first_lesson: { name: 'أول إنجاز', desc: 'أكملت أول درس', icon: '🌟' },
    three_lessons: { name: 'ماشي صح', desc: 'أكملت 3 دروس', icon: '🚀' },
    all_lessons: { name: 'بطل المنهج', desc: 'أكملت كل الدروس', icon: '🏆' },
    streak3: { name: 'ملتزم 3 أيام', desc: 'تعلمت 3 أيام متتالية', icon: '🔥' },
    streak7: { name: 'أسبوع كامل', desc: 'تعلمت 7 أيام متتالية', icon: '💎' },
  };

  function renderProgress() {
    const s = currentStudent;
    const done = completedCount(s);
    const pct = overallPercent(s);
    $('pPoints').textContent = s ? (s.points || 0) : 0;
    $('pCompleted').textContent = `${done}/${LESSONS.length}`;
    $('pStreak').textContent = `${s && s.streak ? s.streak.count || 0 : 0} يوم`;
    $('pAvg').textContent = avgQuiz(s) + '%';
    $('pPercent').textContent = pct + '%';
    $('pBar').style.width = pct + '%';
    $('pMessage').textContent = pct === 100 ? 'أسطورة! خلصت كل الدروس 🎉' : pct >= 50 ? 'مستواك حلو جدًا، كمّل!' : 'بداية ممتازة، خطوة خطوة.';

    $('progressLessons').innerHTML = LESSONS.map(l => {
      const p = getLessonProgress(s, l.id);
      const status = p.completed ? { t: 'مكتمل', c: 'badge-done' } : (p.visited ? { t: 'بدأت فيه', c: 'badge-started' } : { t: 'لسه', c: 'badge-new' });
      const score = p.quizScore != null ? ` • اختبار: ${p.quizScore}/${p.quizTotal || 3}` : '';
      return `<div class="progress-lesson-item" data-lesson="${l.id}">
        <div class="progress-lesson-icon">${l.icon}</div>
        <div class="progress-lesson-info">
          <div class="progress-lesson-name">${esc(l.title)}</div>
          <div class="progress-lesson-meta">${status.t}${score}</div>
        </div>
        <span class="progress-lesson-badge ${status.c}">${status.t}</span>
      </div>`;
    }).join('');
    $$('.progress-lesson-item', $('progressLessons')).forEach(el => el.addEventListener('click', () => openLesson(el.dataset.lesson)));

    $('badgesGrid').innerHTML = Object.entries(BADGES_DEF).map(([key, b]) => {
      const earned = s && (s.badges || []).includes(key);
      return `<div class="badge-card ${earned ? 'earned' : ''}">
        <div class="badge-emoji">${b.icon}</div>
        <div class="badge-name">${esc(b.name)}</div>
        <div class="badge-desc">${esc(b.desc)}</div>
      </div>`;
    }).join('');

    const recs = LESSONS.filter(l => !getLessonProgress(s, l.id).completed).slice(0, 2);
    $('nextSteps').innerHTML = recs.length
      ? recs.map(l => `<a class="next-step-link" href="#" data-lesson="${l.id}"><span>${l.icon} ${esc(l.title)}</span><span>ابدأ ←</span></a>`).join('')
      : '<p class="muted">خلصت كل الدروس! راجع اللي محتاج تقويه من صفحة الدروس.</p>';
    $$('.next-step-link', $('nextSteps')).forEach(a => a.addEventListener('click', (e) => { e.preventDefault(); openLesson(a.dataset.lesson); }));
  }

  // ---------- Help ----------
  function renderHelp() {
    // FAQ
    const faqs = [
      { q: 'إزاي أسمع الشرح؟', a: 'ادخل على أي درس واضغط زر "شغّل الشرح". تقدر توقف/تكمل وتغيّر السرعة من 0.75x لحد 1.5x، وتضغط على أي فقرة من النص عشان تسمعها.' },
      { q: 'الصوت مش شغال، أعمل إيه؟', a: 'تأكد إن صوت الجهاز مفتوح وجرب متصفح Chrome أو Edge. الشرح مكتوب بالكامل تحت مشغل الصوت، فممكن تتعلم بالقراءة كمان.' },
      { q: 'هل تقدمي بيتحفظ؟', a: 'أيوه. بمجرد ما تكتب اسمك، تقدمك ونقاطك بيتحفظوا على نفس الجهاز (localStorage). استخدم نفس الاسم عشان تكمل.' },
      { q: 'ينفع أستخدم الموقع من الموبايل؟', a: 'أيوه، الموقع متجاوب Mobile-First ويشتغل كويس على الموبايل والتابلت والكمبيوتر.' },
      { q: 'يعني إيه "تطبيق عملي"؟', a: 'ده نشاط صغير بعد الشرح بتجرب فيه بنفسك: تصنيف، توصيل، ترتيب، موقف واقعي، أو تحدي كلمة مرور. ولو غلطت هتاخد تلميح.' },
      { q: 'هل الصوت هو صوت عبدالرحمن من Darijat؟', a: 'أيوه. صوت "عبدالرحمن" (عامية مصرية) من موقع Darijat مولّد ومحفوظ كملفات MP3 جوه الموقع لكل درس، بيشتغل من غير إنترنت أو مفتاح API. كمان هو نفسه التعليق الصوتي بتاع فيديو الموشن جرافك.' },
      { q: 'إزاي أضيف طالب جديد؟', a: 'من زر "تغيير الطالب" في القائمة الجانبية، اكتب اسم جديد وهيتم إنشاء ملف تقدم جديد له.' }
    ];
    $('faqList').innerHTML = faqs.map((f, i) => `
      <div class="faq-item ${i === 0 ? 'open' : ''}">
        <button class="faq-q" aria-expanded="${i === 0}">
          <span>${esc(f.q)}</span>
          <svg class="faq-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
        </button>
        <div class="faq-a">${esc(f.a)}</div>
      </div>`).join('');
    $$('.faq-item', $('faqList')).forEach(item => {
      const btn = item.querySelector('.faq-q');
      btn.addEventListener('click', () => {
        const open = item.classList.toggle('open');
        btn.setAttribute('aria-expanded', String(open));
      });
    });

    // glossary
    const terms = [];
    const seen = new Set();
    LESSONS.forEach(l => l.vocab.forEach(v => { const k = v.term; if (!seen.has(k)) { seen.add(k); terms.push(v); } }));
    $('globalGlossary').innerHTML = terms.map(v => `<div class="vocab-item"><div class="vocab-term">${esc(v.term)}</div><div class="vocab-def">${esc(v.def)}</div></div>`).join('');
  }

  // ---------- Teacher audio recorder ----------
  let recStream = null;
  let mediaRecorder = null;
  let recChunks = [];
  let recBlob = null;
  let recUrl = null;

  function getLessonSegments(lessonId) {
    const lesson = lessonById(lessonId);
    if (!lesson) return [];
    return [narrationParts(lesson).join('\n')];
  }

  function setRecStatus(msg, color) {
    const el = $('recStatus'); if (!el) return;
    el.textContent = msg; el.style.color = color || '';
  }

  function clearRecBlob() {
    recBlob = null;
    if (recUrl) { try { URL.revokeObjectURL(recUrl); } catch(e){} recUrl = null; }
    const playBtn = $('recPlayBtn'); if (playBtn) playBtn.disabled = true;
    const saveBtn = $('recSaveBtn'); if (saveBtn) saveBtn.disabled = true;
  }

  async function refreshRecorderUI() {
    const lessonSel = $('recLessonSelect');
    const segSel = $('recSegmentSelect');
    if (!lessonSel || !segSel) return;
    if (!lessonSel.options.length) {
      lessonSel.innerHTML = LESSONS.map(l => `<option value="${l.id}">${l.icon} ${esc(l.title)}</option>`).join('');
    }
    const lessonId = lessonSel.value || LESSONS[0].id;
    segSel.innerHTML = '<option value="0">الشرح كامل</option>';
    segSel.value = '0';
    await refreshRecorderSegment();
  }

  async function refreshRecorderSegment() {
    const lessonId = $('recLessonSelect') ? $('recLessonSelect').value : null;
    const segIndex = Number($('recSegmentSelect') ? $('recSegmentSelect').value : 0);
    const lesson = lessonById(lessonId);
    if (!lesson) return;
    const segs = getLessonSegments(lessonId);
    const text = segs[segIndex] || '';
    $('recSegmentText').textContent = text;
    clearRecBlob();
    const key = audioKey(lessonId, segIndex);
    let hasSaved = false;
    try { hasSaved = !!(await idbGetAudio(key)); } catch(e) { hasSaved = false; }
    const badge = $('recSavedBadge');
    if (badge) { badge.textContent = hasSaved ? 'محفوظ ✅' : 'غير محفوظ'; badge.className = 'pill ' + (hasSaved ? 'success' : ''); }
    setRecStatus(hasSaved ? 'فيه تسجيل محفوظ لهذا المقطع على هذا الجهاز.' : 'جاهز للتسجيل.', '');
    $('recStartBtn').disabled = false;
    $('recStopBtn').disabled = true;
  }

  async function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setRecStatus('المتصفح لا يدعم تسجيل الميكروفون.', '#dc2626'); return;
    }
    try {
      clearRecBlob();
      recChunks = [];
      recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus'
        : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');
      mediaRecorder = mime ? new MediaRecorder(recStream, { mimeType: mime }) : new MediaRecorder(recStream);
      mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) recChunks.push(e.data); };
      mediaRecorder.onstop = () => {
        recBlob = new Blob(recChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        recUrl = URL.createObjectURL(recBlob);
        $('recPlayBtn').disabled = false;
        $('recSaveBtn').disabled = false;
        setRecStatus('تم تسجيل المقطع. اسمعه ثم اضغط "حفظ على الجهاز".', '#16a34a');
        if (recStream) { recStream.getTracks().forEach(t => t.stop()); recStream = null; }
      };
      mediaRecorder.start();
      $('recStartBtn').disabled = true;
      $('recStopBtn').disabled = false;
      setRecStatus('جاري التسجيل... اقرأ النص ثم اضغط إيقاف.', '#b45309');
    } catch (e) {
      setRecStatus('تعذر فتح الميكروفون. تأكد من السماح للمتصفح.', '#dc2626');
    }
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    $('recStartBtn').disabled = false;
    $('recStopBtn').disabled = true;
  }

  function playRecording() {
    if (!recBlob) { setRecStatus('لا يوجد تسجيل لتشغيله.', '#dc2626'); return; }
    if (!recUrl) recUrl = URL.createObjectURL(recBlob);
    const a = new Audio(recUrl);
    a.play().catch(() => setRecStatus('تعذر تشغيل التسجيل.', '#dc2626'));
  }

  async function saveRecording() {
    const lessonId = $('recLessonSelect').value;
    const segIndex = Number($('recSegmentSelect').value);
    if (!recBlob) { setRecStatus('سجّل الصوت الأول.', '#dc2626'); return; }
    try {
      await idbSetAudio(audioKey(lessonId, segIndex), recBlob);
      setRecStatus('تم حفظ التسجيل على هذا الجهاز ✅ سيُستخدم تلقائيًا للطلاب.', '#16a34a');
      const badge = $('recSavedBadge'); if (badge) { badge.textContent = 'محفوظ ✅'; badge.className = 'pill success'; }
      toast('تم حفظ صوت المقطع على الجهاز');
    } catch (e) {
      setRecStatus('تعذر الحفظ على الجهاز.', '#dc2626');
    }
  }

  async function deleteRecording() {
    const lessonId = $('recLessonSelect').value;
    const segIndex = Number($('recSegmentSelect').value);
    try {
      await idbDeleteAudio(audioKey(lessonId, segIndex));
      clearRecBlob();
      await refreshRecorderSegment();
      setRecStatus('تم حذف التسجيل المحفوظ لهذا المقطع.', '');
      toast('تم حذف التسجيل');
    } catch (e) {
      setRecStatus('تعذر حذف التسجيل.', '#dc2626');
    }
  }

  // ---------- Teacher ----------
  function renderTeacher() {
    const logged = isTeacherLogged();
    const loginCard = $('teacherLoginCard');
    const dash = $('teacherDashboard');
    const logoutBtn = $('teacherLogoutBtn');
    if (loginCard) loginCard.style.display = logged ? 'none' : 'block';
    if (dash) dash.style.display = logged ? 'block' : 'none';
    if (logoutBtn) logoutBtn.style.display = logged ? 'inline-flex' : 'none';
    if (!logged) return;

    const db = loadDB();
    const students = Object.values(db.students || {}).sort((a, b) => (b.points || 0) - (a.points || 0));
    $('tStudents').textContent = students.length;
    $('tLessons').textContent = LESSONS.length;
    const tbody = $('teacherTableBody');
    if (!students.length) { tbody.innerHTML = ''; $('teacherEmpty').style.display = 'block'; return; }
    $('teacherEmpty').style.display = 'none';
    tbody.innerHTML = students.map(s => {
      const done = LESSONS.filter(l => getLessonProgress(s, l.id).completed).length;
      const last = LESSONS.find(l => l.id === s.lastLessonId);
      const avg = avgQuiz(s);
      return `<tr>
        <td><b>${esc(s.name)}</b></td>
        <td>${s.points || 0}</td>
        <td>${done} / ${LESSONS.length}</td>
        <td>${avg}%</td>
        <td>${last ? esc(last.title) : '—'}</td>
        <td>${(s.streak && s.streak.count) || 0} يوم</td>
      </tr>`;
    }).join('');
  }

  // Teacher entry is hidden behind a 5-second hold on the "إشراف المعلم" badge.
  function setupTeacherLongPress() {
    const btn = $('teacherBrandBtn');
    if (!btn) return;
    const HOLD_MS = 5000;
    let timer = null;
    let held = false;
    let startTs = 0;
    let activePointer = null;

    const finish = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      held = false;
      activePointer = null;
      btn.classList.remove('holding');
    };

    const openTeacher = () => {
      finish();
      const modal = $('loginModal');
      if (modal) modal.classList.remove('show');
      if (typeof closeLogin === 'function' && currentUser) closeLogin();
      showPage('teacher');
    };

    const cancel = (e) => {
      if (!held) return;
      if (activePointer !== null && e && e.pointerId !== undefined && e.pointerId !== activePointer) return;
      finish();
    };

    const start = (e) => {
      if (held) return;
      if (e && (e.type === 'pointerdown' || e.type === 'mousedown') && e.button !== 0) return;
      if (e && e.type === 'keydown' && e.repeat) return;
      if (e && e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      held = true;
      startTs = Date.now();
      activePointer = (e && e.pointerId !== undefined) ? e.pointerId : null;
      btn.classList.remove('holding');
      void btn.offsetWidth; // restart the CSS progress animation
      btn.classList.add('holding');
      try { if (e && e.cancelable) e.preventDefault(); } catch (err) { /* noop */ }
      timer = setTimeout(openTeacher, HOLD_MS);
    };

    // Release before 3s cancels; after 3s the timer already opened the page.
    const release = (e) => {
      if (!held) return;
      if (activePointer !== null && e && e.pointerId !== undefined && e.pointerId !== activePointer) return;
      if (Date.now() - startTs >= HOLD_MS) openTeacher();
      else finish();
    };

    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('keydown', start);
    btn.addEventListener('keyup', release);
    btn.addEventListener('blur', cancel);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    // Pointer may leave the badge while the finger/mouse is still down.
    document.addEventListener('pointerup', release);
    document.addEventListener('pointercancel', cancel);
    // Fallbacks for browsers/webviews with incomplete Pointer Events support.
    btn.addEventListener('mousedown', start);
    btn.addEventListener('touchstart', start, { passive: false });
    document.addEventListener('mouseup', release);
    document.addEventListener('touchend', release);
    document.addEventListener('touchcancel', cancel);
    document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });
  }

  function teacherLogin() {
    const pass = ($('teacherPassInput') && $('teacherPassInput').value) || '';
    if (pass === getTeacherPass()) {
      setTeacherLogged(true);
      $('teacherLoginError').textContent = '';
      if ($('teacherPassInput')) $('teacherPassInput').value = '';
      renderTeacher();
      toast('تم تسجيل دخول المعلم ✅');
    } else {
      $('teacherLoginError').textContent = 'كلمة المرور غير صحيحة.';
    }
  }
  function teacherLogout() {
    setTeacherLogged(false);
    renderTeacher();
    toast('تم تسجيل خروج المعلم.');
  }
  function teacherChangePass() {
    const oldP = ($('teacherOldPass') && $('teacherOldPass').value) || '';
    const newP = ($('teacherNewPass') && $('teacherNewPass').value) || '';
    const msg = $('teacherPassMsg');
    if (!isTeacherLogged()) { msg.textContent = 'سجّل الدخول أولاً.'; return; }
    if (oldP !== getTeacherPass()) { msg.textContent = 'كلمة المرور الحالية غير صحيحة.'; msg.style.color = '#dc2626'; return; }
    if (newP.trim().length < 4) { msg.textContent = 'كلمة المرور الجديدة لازم تكون 4 أحرف/أرقام على الأقل.'; msg.style.color = '#dc2626'; return; }
    setTeacherPass(newP.trim());
    $('teacherOldPass').value = ''; $('teacherNewPass').value = '';
    msg.textContent = 'تم تغيير كلمة المرور بنجاح ✅';
    msg.style.color = '#16a34a';
    toast('تم تغيير كلمة المرور');
  }
  // ---------- Events / Init ----------
  function bindEvents() {
    // nav
    $$('.nav-item[data-route]').forEach(btn => btn.addEventListener('click', () => navigate(btn.dataset.route)));
    $('mobileMenuBtn').addEventListener('click', toggleSidebar);
    document.addEventListener('click', (e) => {
      const sb = $('sidebar');
      const btn = $('mobileMenuBtn');
      if (sb.classList.contains('open') && !sb.contains(e.target) && !btn.contains(e.target)) closeSidebar();
    });

    $('toggleThemeBtn').addEventListener('click', toggleTheme);
    $('logoutBtn').addEventListener('click', () => { closeSidebar(); logout(); });

    // home
    $('resumeBtn').addEventListener('click', () => {
      if (!currentUser) { pendingLessonId = (currentStudent && currentStudent.lastLessonId) || LESSONS[0].id; openLogin(); return; }
      const last = currentStudent && currentStudent.lastLessonId ? lessonById(currentStudent.lastLessonId) : null;
      openLesson(last ? last.id : LESSONS[0].id);
    });
    $('goLessonsBtn').addEventListener('click', () => { $('lessonSearch').focus(); window.scrollTo({ top: $('lessonSearch').getBoundingClientRect().top + window.scrollY - 120, behavior: 'smooth' }); });
    $('lessonSearch').addEventListener('input', (e) => { searchQuery = e.target.value; renderLessonsGrid(); });
    $('backToLessons').addEventListener('click', () => showPage('home'));

    // lesson tabs
    $$('.lesson-tabs .tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    $('toActivityBtn').addEventListener('click', () => switchTab('activity'));
    $('toQuizBtn').addEventListener('click', () => switchTab('quiz'));
    $('toSummaryBtn').addEventListener('click', () => switchTab('summary'));
    $('backToLearnBtn').addEventListener('click', () => switchTab('learn'));
    $('backToActivityBtn').addEventListener('click', () => switchTab('activity'));

    // audio
    $('audioPlayBtn').addEventListener('click', toggleAudio);
    $('audioRestartBtn').addEventListener('click', restartAudio);
    $('audioPrevBtn').addEventListener('click', prevPart);
    $('audioNextBtn').addEventListener('click', nextPart);
    $('speedSelect').addEventListener('change', (e) => changeSpeed(e.target.value));
    const seekBar = $('audioSeekBar');
    if (seekBar) {
      seekBar.addEventListener('click', (e) => {
        const r = seekBar.getBoundingClientRect();
        seekAudioToRatio((e.clientX - r.left) / r.width);
      });
      seekBar.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); seekAudioToRatio(Math.min(0.999, (lessonAudio && lessonAudio.duration ? lessonAudio.currentTime / lessonAudio.duration : 0) + 0.05)); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); seekAudioToRatio(Math.max(0, (lessonAudio && lessonAudio.duration ? lessonAudio.currentTime / lessonAudio.duration : 0) - 0.05)); }
      });
    }

    // activity
    $('activityResetBtn').addEventListener('click', () => { const l = currentLesson(); if (l) { $('activityFeedback').style.display = 'none'; buildActivity(l); } });
    $('activityHintBtn').addEventListener('click', () => {
      const l = currentLesson(); if (!l) return;
      const a = l.activity;
      if (a.type === 'classify') {
        const remaining = a.items.find(it => !activityState.placements[it.id]);
        if (remaining) showFeedback('info', 'تلميح: ' + remaining.hint);
        else showFeedback('good', 'خلصت كل البطاقات!');
      } else if (a.type === 'match') {
        const left = a.pairs.find((_, i) => !activityState.matched[i]);
        if (left) showFeedback('info', 'تلميح: ' + left.hint);
        else showFeedback('good', 'خلصت كل التوصيلات!');
      } else if (a.type === 'order') {
        showFeedback('info', 'تلميح: ابدأ بالفكرة اللي بتحصل أولًا، وبعدين اللي بيترتب عليها، وآخر حاجة النتيجة.');
      } else if (a.type === 'scenario') {
        showFeedback('info', 'تلميح: اختار التصرف اللي بيطبّق قاعدة الدرس ويحميك ويحمي غيرك.');
      }
    });

    // quiz
    $('quizSubmitBtn').addEventListener('click', submitQuiz);
    $('quizResetBtn').addEventListener('click', () => { const l = currentLesson(); if (l) buildQuiz(l); });

    // completion
    $('completeLessonBtn').addEventListener('click', () => {
      const l = currentLesson(); if (!l || !currentUser) { openLogin(); return; }
      setProgress(l.id, { completed: true });
      refreshStudent();
      renderLesson(l);
      toast('أحسنت! تم إنهاء الدرس 🎉');
    });

    // tests
    $('testSubmitBtn').addEventListener('click', submitTest);
    $('testTimerStart').addEventListener('click', startTestTimer);
    $('testTimerToggle').addEventListener('change', (e) => { if (!e.target.checked) { stopTestTimer(); resetTestTimer(); } });
    $('testLessonSelect').addEventListener('change', () => { resetTestTimer(); });

    // voice check — plays the saved Darijat narration of the first lesson
    const testVoice = $('testVoiceBtn');
    if (testVoice) testVoice.addEventListener('click', () => {
      const first = LESSONS[0];
      if (!first) return;
      const a = new Audio(lessonAudioSrc(first.id));
      a.play().then(() => toast('صوت عبدالرحمن شغال ✅')).catch(() => toast('ملف الصوت مش موجود، جرّب تحديث الصفحة.'));
    });

    // login
    $('loginBtn').addEventListener('click', doLogin);
    $('loginName').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
    $('loginModal').addEventListener('click', (e) => {
      // don't close when clicking outside - login required
      if (e.target === $('loginModal') && currentUser) closeLogin();
    });

    // motion graphic video
    const mPlay = $('motionPlayBtn'); if (mPlay) mPlay.addEventListener('click', toggleMotion);
    const mDl = $('motionDownloadBtn'); if (mDl) mDl.addEventListener('click', downloadMotion);

    // teacher (hidden behind a 5-second long-press on the navbar badge)
    setupTeacherLongPress();
    const tLogin = $('teacherLoginBtn'); if (tLogin) tLogin.addEventListener('click', teacherLogin);
    const tPass = $('teacherPassInput'); if (tPass) tPass.addEventListener('keydown', (e)=>{ if(e.key==='Enter') teacherLogin(); });
    const tLogout = $('teacherLogoutBtn'); if (tLogout) tLogout.addEventListener('click', teacherLogout);
    const tChange = $('teacherChangePassBtn'); if (tChange) tChange.addEventListener('click', teacherChangePass);
    $('refreshTeacherBtn').addEventListener('click', renderTeacher);

    // teacher recorder
    const recLessonSel = $('recLessonSelect');
    const recSegSel = $('recSegmentSelect');
    if (recLessonSel) recLessonSel.addEventListener('change', refreshRecorderUI);
    if (recSegSel) recSegSel.addEventListener('change', refreshRecorderSegment);
    const rStart = $('recStartBtn'); if (rStart) rStart.addEventListener('click', startRecording);
    const rStop = $('recStopBtn'); if (rStop) rStop.addEventListener('click', stopRecording);
    const rPlay = $('recPlayBtn'); if (rPlay) rPlay.addEventListener('click', playRecording);
    const rSave = $('recSaveBtn'); if (rSave) rSave.addEventListener('click', saveRecording);
    const rDel = $('recDeleteBtn'); if (rDel) rDel.addEventListener('click', deleteRecording);

    // global keyboard: escape closes sidebar
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSidebar(); });
  }

  function init() {
    initTheme();
    buildFilters();
    bindEvents();

    // restore session
    const session = getSession();
    if (session && session.name) {
      currentUser = cleanName(session.name);
      currentStudent = getStudent(currentUser);
      currentStudent = touchStreak(currentUser);
      closeLogin();
    } else {
      openLogin();
    }

    updateChrome();
    renderHome();
    renderHelp();

    // handle pending lesson after login
    const originalDoLogin = doLogin;
    // wrap doLogin to resume pending lesson
  }


  // Start
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
