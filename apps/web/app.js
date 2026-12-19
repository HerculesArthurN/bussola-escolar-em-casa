import {
  enqueueOfflineEvent,
  flushOfflineQueue,
  notifySyncStatus,
  setSyncStatusListener,
  startAutoSync,
} from './offline-queue.js';
import { initOnboardingView } from './views/onboarding.js';
import { initLibraryView } from './views/library.js';
import { initPhase2View } from './views/phase2.js';
import { initPhase3View } from './views/phase3.js';
import { initPlanView } from './views/plan.js';
import { initSettingsView } from './views/settings.js';
import { initStudyView } from './views/study.js';
import { initWritingView } from './views/writing.js';

let ctx = null;
let guardianTokenBackup = null;
let studyView = null;
let planView = null;
let writingView = null;
let libraryView = null;
let phase2View = null;
let phase3View = null;
let settingsView = null;

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const PLAN_OPTION_LABELS = {
  EXTEND_DEADLINE: 'Estender prazo',
  DEFER_SKILLS: 'Adiar habilidades',
  INCREASE_CAPACITY: 'Ampliar disponibilidade',
};

const FLUENCY_BAND_LABELS = {
  BELOW_EXPECTED: 'Abaixo do esperado',
  DEVELOPING: 'Em desenvolvimento',
  ON_TARGET: 'Dentro do esperado',
};

const FLUENCY_TEXT_TITLES = {
  'FLU.EF01.GATO': '1º ano — O gato e a bola',
  'FLU.EF02.HORTA': '2º ano — A horta da vovó',
  'FLU.EF03.RIO': '3º ano — A viagem do rio',
  'FLU.EF04.ESTRELAS': '4º ano — Mapa das estrelas',
  'FLU.EF05.ABELHAS': '5º ano — O trabalho das abelhas',
};

function getCtx() {
  return ctx;
}

function authHeaders(targetCtx) {
  const headers = {
    'content-type': 'application/json',
    'x-account-id': targetCtx.accountId,
    'x-family-id': targetCtx.familyId,
  };
  if (targetCtx.token) {
    headers['authorization'] = `Bearer ${targetCtx.token}`;
  }
  return headers;
}

function trackTelemetry(eventName, properties = {}, studentId = null) {
  if (!ctx) return;
  fetch('/v1/telemetry/events', {
    method: 'POST',
    headers: authHeaders(ctx),
    body: JSON.stringify({ eventName, studentId, properties }),
  }).catch(() => {});
}

async function apiFetch(path, options = {}) {
  const headers = {
    ...authHeaders(ctx),
    ...(options.headers || {}),
  };
  const res = await fetch(path, { ...options, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error(err.message || `HTTP ${res.status}`);
  }
  return res.json();
}

function pct(v) {
  return `${Math.round(v * 100)}%`;
}

function statePill(state) {
  if (state === 'CONSOLIDATED') return '<span class="pill ok">Consolidado</span>';
  if (state === 'PROVISIONAL') return '<span class="pill">Provisório</span>';
  if (state === 'AT_RISK') return '<span class="pill red">Em risco</span>';
  if (state === 'IN_PROGRESS') return '<span class="pill amber">Em aprendizagem</span>';
  return '<span class="pill">Não iniciada</span>';
}

function openPortfolioWindow(html, autoPrint = false) {
  const win = window.open('', '_blank');
  if (!win) {
    if (autoPrint) window.print();
    return;
  }
  const printableHtml = html.replace(
    '</head>',
    `<style>
      body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#16202a}
      table{width:100%;border-collapse:collapse;margin-top:1rem}
      th,td{border:1px solid #d0d7de;padding:0.45rem 0.6rem;text-align:left}
      th{background:#f6f8fa}
      .no-print{margin-bottom:1rem}
      @media print{.no-print{display:none}}
    </style></head>`,
  ).replace(
    '<body>',
    `<body><div class="no-print"><button onclick="window.print()" style="padding:0.5rem 1rem;cursor:pointer;">Exportar PDF / Imprimir</button></div>`,
  );
  win.document.open();
  win.document.write(printableHtml);
  win.document.close();
  if (autoPrint) {
    win.focus();
    setTimeout(() => win.print(), 200);
  }
}

async function generateReportForStudent(studentId, autoPrint = false) {
  const end = ctx.referenceDate;
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - 30 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const res = await apiFetch(`/v1/students/${studentId}/reports`, {
    method: 'POST',
    body: JSON.stringify({ periodStart: start, periodEnd: end }),
  });
  openPortfolioWindow(res.html, autoPrint);
}

async function loadDashboard() {
  const dash = await apiFetch(
    `/v1/families/${ctx.familyId}/dashboard?reference_date=${ctx.referenceDate}`,
  );
  document.getElementById('ref-date').textContent = `Semana de ${dash.weekStartDate}`;

  const banner = document.getElementById('banner-pending');
  if (dash.pendingPlanResolution) {
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <strong>Cronograma precisa de decisão:</strong> o plano excedeu a capacidade declarada.
      <div style="margin-top:0.5rem;display:flex;gap:0.5rem;flex-wrap:wrap;">
        ${dash.pendingPlanResolution.options
          .map(
            (o) =>
              `<button class="btn-primary resolve-opt" data-run="${escapeHtml(dash.pendingPlanResolution.runId)}" data-kind="${escapeHtml(o.kind)}">${escapeHtml(PLAN_OPTION_LABELS[o.kind] || o.kind)}: ${escapeHtml(o.summary)}</button>`,
          )
          .join('')}
      </div>
    `;
    banner.querySelectorAll('.resolve-opt').forEach((btn) => {
      btn.addEventListener('click', async () => {
        trackTelemetry('action_clicked', { action: 'resolve_plan_option', optionKind: btn.dataset.kind });
        await apiFetch(
          `/v1/families/${ctx.familyId}/plan-runs/${btn.dataset.run}/resolve`,
          { method: 'POST', body: JSON.stringify({ optionKind: btn.dataset.kind }) },
        );
        await refreshAllViews();
      });
    });
  } else {
    banner.classList.add('hidden');
  }

  const med = dash.sharedMediation[0];
  const medPct = med ? Math.min(100, Math.round(med.utilizationPct * 100)) : 0;
  document.getElementById('mediation-bar').innerHTML = med
    ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
         <strong>Dedicação semanal compartilhada entre irmãos</strong>
         <span class="muted">${med.plannedMediationMinutesThisWeek} / ${med.weeklyMediationMinutesCap} min (${medPct}%)</span>
       </div>
       <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${medPct}%;"></div></div>`
    : '<span class="muted">Nenhum responsável configurado.</span>';

  const grid = document.getElementById('students-grid');
  grid.innerHTML = dash.students
    .map(
      (st) => {
        const idbPct = Math.round(st.baseMastery.idb * 100);
        const consPct = Math.round(st.baseMastery.consolidatedPct * 100);
        const firstSkill = st.nextActions.find((a) => a.skillKey)?.skillKey || '';
        return `
      <article class="card">
        <div class="section-header" style="margin-bottom:0.25rem">
          <h3 style="margin:0;font-size:1.15rem;">${escapeHtml(st.displayName)} · ${st.gradeLevel}º ano</h3>
          <span class="pill">${st.mode === 'FULL_HOMESCHOOL' ? 'Homeschooling' : 'Contraturno'}</span>
        </div>
        <div class="metrics-row">
          <div class="metric-box">
            <span class="metric-label">Domínio da base</span>
            <span class="metric-value">${idbPct}%</span>
            <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${idbPct}%;"></div></div>
            <span class="muted" style="font-size:0.78rem;">Consolidado: ${consPct}%</span>
          </div>
          <div class="metric-box">
            <span class="metric-label">Consistência (4 sem.)</span>
            <span class="metric-value">${pct(st.consistency4Weeks.consistencyPct)}</span>
            <span class="muted" style="font-size:0.78rem;">${st.consistency4Weeks.completedBlocks}/${st.consistency4Weeks.plannedBlocks} aulas · ${st.lessonsReadCount || 0} lida(s) · ${st.consistency4Weeks.excludedDaysCount} folgas</span>
          </div>
        </div>
        <strong style="font-size:0.88rem;color:var(--primary);">Próximos passos na trilha</strong>
        <ul class="actions-list">
          ${st.nextActions
            .map((a) => `<li><strong>${escapeHtml(a.title)}</strong><div class="muted" style="font-size:0.83rem;">${escapeHtml(a.description)}</div></li>`)
            .join('')}
        </ul>
        ${
          st.pendingQuestions && st.pendingQuestions.length > 0
            ? `<div class="lesson-callout" style="margin-top:0.85rem;background:var(--amber-soft);border-left-color:var(--amber);">
                <strong style="font-size:0.86rem;color:var(--amber);">❓ Dúvidas anotadas no caderno</strong>
                ${st.pendingQuestions
                  .map(
                    (q) => `<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-top:0.35rem;flex-wrap:wrap;font-size:0.84rem;">
                      <span><strong>${escapeHtml(q.skillTitle)}:</strong> ${escapeHtml(q.questionsText)}</span>
                      <button type="button" class="btn-secondary btn-continue-trail" data-st="${escapeHtml(st.studentId)}" data-skill="${escapeHtml(q.skillKey)}" style="padding:0.2rem 0.55rem;font-size:0.76rem;">Abrir aula →</button>
                    </div>`,
                  )
                  .join('')}
              </div>`
            : ''
        }
        <div style="margin-top:1rem;display:flex;gap:0.5rem;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn-accent btn-continue-trail" data-st="${st.studentId}" data-skill="${firstSkill}">Continuar trilha →</button>
          <button type="button" class="btn-secondary btn-gen-report" data-st="${st.studentId}">Portfólio</button>
          <button type="button" class="btn-secondary btn-pdf-report" data-st="${st.studentId}">PDF</button>
        </div>
        ${
          st.weeklyDigestCount > 0
            ? `<p class="muted" style="margin-bottom:0;">+ ${st.weeklyDigestCount} item(ns) no resumo semanal.</p>`
            : ''
        }
      </article>
    `;
      },
    )
    .join('');

  grid.querySelectorAll('.btn-continue-trail').forEach((btn) => {
    btn.addEventListener('click', () => {
      trackTelemetry('action_clicked', { action: 'continue_trail' }, btn.dataset.st);
      switchTab('study');
      if (studyView) void studyView.loadStudy(btn.dataset.st, btn.dataset.skill || null);
    });
  });

  grid.querySelectorAll('.btn-gen-report').forEach((btn) => {
    btn.addEventListener('click', () => {
      trackTelemetry('action_clicked', { action: 'generate_report' }, btn.dataset.st);
      void generateReportForStudent(btn.dataset.st, false);
    });
  });
  grid.querySelectorAll('.btn-pdf-report').forEach((btn) => {
    btn.addEventListener('click', () => {
      trackTelemetry('action_clicked', { action: 'export_pdf_report' }, btn.dataset.st);
      void generateReportForStudent(btn.dataset.st, true);
    });
  });
}

async function loadMilestones(studentId) {
  if (!studentId) return;
  const map = await apiFetch(`/v1/students/${studentId}/milestones`);
  const listEl = document.getElementById('milestones-list');
  listEl.innerHTML = `
    <h3>Marcos do Anel 1 (${map.consolidatedCount}/${map.totalMilestones} consolidados)</h3>
    ${map.milestones
      .map(
        (m) => `
        <button class="milestone-btn" data-skill="${escapeHtml(m.skillKey)}" data-title="${escapeHtml(m.title || m.skillKey)}" data-cv="${escapeHtml(map.curriculumVersionId)}">
          <span><strong>${escapeHtml(m.title || m.skillKey)}</strong> · ${m.targetGrade}º ano (${escapeHtml(m.axis)})</span>
          ${statePill(m.masteryState)}
        </button>
      `,
      )
      .join('')}
  `;
  listEl.querySelectorAll('.milestone-btn').forEach((btn) => {
    btn.addEventListener('click', () => loadMediationCard(btn.dataset.cv, btn.dataset.skill, btn.dataset.title));
  });
}

async function loadMediationCard(cvId, skillKey, friendlyTitle) {
  const view = document.getElementById('mediation-card-view');
  const label = escapeHtml(friendlyTitle || skillKey);
  try {
    const card = await apiFetch(
      `/v1/curriculum/${cvId}/mediation-cards/${encodeURIComponent(skillKey)}`,
    );
    view.innerHTML = `
      <h3>Cartão de Mediação · ${label}</h3>
      <p><strong>O que dominar:</strong> ${escapeHtml(card.whatToMaster)}</p>
      <p><strong>Resumo em 3 minutos:</strong> ${escapeHtml(card.threeMinuteSummary)}</p>
      <p><strong>Como ajudar sem dar a resposta:</strong> ${escapeHtml(card.howToHelpWithoutGivingAnswer)}</p>
      <p><strong>Quando procurar ajuda:</strong> ${escapeHtml(card.whenToSeekHelp)}</p>
      <strong>Perguntas de verificação oral:</strong>
      <ul>${card.oralCheckQuestions
        .map((q) => `<li><em>${escapeHtml(q.question)}</em><br/><span class="muted">Esperado: ${escapeHtml(q.expectedAnswer)}</span></li>`)
        .join('')}</ul>
    `;
  } catch {
    view.innerHTML = `<p class="muted">Ainda não há Cartão de Mediação publicado para <strong>${label}</strong>.</p>`;
  }
}

async function loadFluency(studentId) {
  if (!studentId) return;
  const rep = await apiFetch(`/v1/students/${studentId}/fluency`);
  const el = document.getElementById('fluency-history');
  const adaptBadge = rep.needsReadingAdaptation
    ? '<span class="pill amber">Adaptação de leitura recomendada no Anel 2 (sem bloqueio)</span>'
    : '<span class="pill ok">Fluência dentro da faixa esperada</span>';
  el.innerHTML = `
    <h3>Histórico de Fluência (PCPM)</h3>
    <p>${rep.entries.length > 0 ? adaptBadge : '<span class="muted">Nenhuma leitura registrada ainda.</span>'}</p>
    <ul class="actions-list">
      ${rep.entries
        .map(
          (e) =>
            `<li><strong>${escapeHtml(FLUENCY_TEXT_TITLES[e.textKey] || e.textKey)}</strong> — ${e.metrics.wcpm} PCPM (${pct(e.metrics.accuracyPct)} precisão) · ${escapeHtml(FLUENCY_BAND_LABELS[e.metrics.band] || e.metrics.band)}</li>`,
        )
        .join('')}
    </ul>
  `;
}

function populateStudentSelectors() {
  const optionsHtml = ctx.students
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.displayName)} (${s.gradeLevel}º ano)</option>`)
    .join('');
  for (const id of [
    'milestone-student-select',
    'fluency-student-select',
    'study-student-select',
    'writing-student-select',
    'phase2-student-select',
    'phase3-student-select',
    'pin-set-student-select',
    'pin-login-student-select',
    'lgpd-erase-student-select',
  ]) {
    const sel = document.getElementById(id);
    if (sel) sel.innerHTML = optionsHtml;
  }
  const calSel = document.getElementById('calendar-student-select');
  if (calSel) {
    calSel.innerHTML = `<option value="">Toda a família</option>${optionsHtml}`;
  }
}

async function refreshAllViews() {
  populateStudentSelectors();
  const firstId = ctx.students[0]?.id;
  await Promise.all([
    loadDashboard(),
    loadMilestones(firstId),
    loadFluency(firstId),
    studyView ? studyView.loadStudy(firstId, null) : Promise.resolve(),
    planView ? planView.loadPlan() : Promise.resolve(),
    writingView ? writingView.loadWriting(firstId) : Promise.resolve(),
    libraryView ? libraryView.loadLibrary() : Promise.resolve(),
    phase2View ? phase2View.loadPhase2(firstId) : Promise.resolve(),
    phase3View ? phase3View.loadPhase3(firstId) : Promise.resolve(),
    settingsView ? settingsView.loadSettings() : Promise.resolve(),
  ]);
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  if (tabName === 'dashboard' && ctx) {
    void loadDashboard();
  }
}

function switchSubTab(subTabId) {
  document.querySelectorAll('.subtab').forEach((t) => {
    t.classList.toggle('active', t.dataset.subtab === subTabId);
  });
  document.querySelectorAll('.subtab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === subTabId);
  });
}

async function init() {
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const badge = document.getElementById('sync-status-badge');
  const syncNowBtn = document.getElementById('btn-sync-now');
  setSyncStatusListener(({ pendingCount, online, syncing, lastError }) => {
    if (syncing) {
      badge.className = 'pill amber';
      badge.textContent = `Sincronizando (${pendingCount})...`;
    } else if (!online) {
      badge.className = 'pill amber';
      badge.textContent = `${pendingCount} pendentes / offline`;
    } else if (pendingCount > 0) {
      badge.className = 'pill amber';
      badge.textContent = lastError
        ? `${pendingCount} pendentes · erro de sync`
        : `${pendingCount} pendentes · online`;
    } else {
      badge.className = 'pill ok';
      badge.textContent = 'Online · 0 pendentes';
    }
    syncNowBtn.classList.toggle('hidden', pendingCount === 0);
  });

  syncNowBtn.addEventListener('click', () => {
    void flushOfflineQueue(getCtx, () => refreshAllViews());
  });

  const loadDemoCtx = async () => {
    const bootRes = await fetch('/v1/dev/bootstrap');
    ctx = await bootRes.json();
    await refreshAllViews();
  };

  const bootRes = await fetch('/v1/dev/bootstrap');
  ctx = await bootRes.json();

  const calForm = document.getElementById('calendar-form');
  if (calForm) {
    calForm.querySelector('input[name="dateFrom"]').value = ctx.referenceDate;
    calForm.querySelector('input[name="dateTo"]').value = ctx.referenceDate;
  }

  studyView = initStudyView({
    getCtx,
    apiFetch,
    statePill,
    onAfterSync: () => refreshAllViews(),
    onOpenMaterial: (skillKey) => {
      switchTab('library');
      if (libraryView) void libraryView.openForSkill(skillKey);
    },
  });
  libraryView = initLibraryView({
    getCtx,
    apiFetch,
  });
  phase2View = initPhase2View({
    getCtx,
    apiFetch,
  });
  phase3View = initPhase3View({
    getCtx,
    apiFetch,
    onOpenMaterial: (skillKey) => {
      switchTab('library');
      if (libraryView) void libraryView.openForSkill(skillKey);
    },
  });
  settingsView = initSettingsView({
    getCtx,
    apiFetch,
    setChildMode: (childToken, studentId) => {
      if (!guardianTokenBackup) guardianTokenBackup = ctx.token;
      ctx = { ...ctx, token: childToken, activeChildId: studentId };
      switchTab('study');
      if (studyView) void studyView.loadStudy(studentId, null);
    },
    exitChildMode: () => {
      if (guardianTokenBackup) {
        ctx = { ...ctx, token: guardianTokenBackup, activeChildId: null };
        guardianTokenBackup = null;
      }
      void refreshAllViews();
    },
    onStudentErased: async (erasedId) => {
      ctx = { ...ctx, students: ctx.students.filter((s) => s.id !== erasedId) };
      await refreshAllViews();
    },
  });
  planView = initPlanView({
    getCtx,
    apiFetch,
    onPlanChanged: () => loadDashboard(),
    onOpenLesson: (studentId, skillKey) => {
      switchTab('study');
      if (studyView) void studyView.loadStudy(studentId, skillKey);
    },
  });
  writingView = initWritingView({
    getCtx,
    apiFetch,
    onUpdated: () => loadDashboard(),
  });
  initOnboardingView({
    onFamilyCreated: async (created) => {
      ctx = {
        accountId: created.accountId,
        familyId: created.familyId,
        guardianId: created.guardianId,
        curriculumVersionId: created.curriculumVersionId,
        referenceDate: ctx.referenceDate,
        students: created.students,
      };
      await refreshAllViews();
      switchTab('dashboard');
    },
    onResetDemo: async () => {
      await loadDemoCtx();
      switchTab('dashboard');
    },
  });

  document.getElementById('milestone-student-select').addEventListener('change', (e) => {
    void loadMilestones(e.target.value);
  });
  document.getElementById('fluency-student-select').addEventListener('change', (e) => {
    void loadFluency(e.target.value);
  });
  document.getElementById('btn-print-dashboard').addEventListener('click', () => {
    window.print();
  });

  document.getElementById('fluency-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const studentId = document.getElementById('fluency-student-select').value;
    await enqueueOfflineEvent({
      event_table: 'fluency_events',
      student_id: studentId,
      payload: {
        text_key: String(fd.get('text_key')),
        words_read: Number(fd.get('words_read')),
        errors: Number(fd.get('errors')),
        duration_sec: Number(fd.get('duration_sec')),
        guardian_id: ctx.guardianId,
      },
    });
    const res = await flushOfflineQueue(getCtx, () => refreshAllViews());
    document.getElementById('fluency-feedback').textContent =
      res.pending === 0
        ? 'Leitura sincronizada com sucesso.'
        : `Salva offline (${res.pending} pendente(s) na fila).`;
    await loadFluency(studentId);
  });

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
  document.querySelectorAll('.subtab').forEach((subtab) => {
    subtab.addEventListener('click', () => switchSubTab(subtab.dataset.subtab));
  });

  startAutoSync(getCtx, () => refreshAllViews());
  await notifySyncStatus();
  await refreshAllViews();
}

init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div class="banner">Erro ao carregar aplicação: ${escapeHtml(err.message)}</div>`,
  );
});
