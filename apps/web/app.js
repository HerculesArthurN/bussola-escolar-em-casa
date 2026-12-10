import {
  enqueueOfflineEvent,
  flushOfflineQueue,
  notifySyncStatus,
  setSyncStatusListener,
  startAutoSync,
} from './offline-queue.js';
import { initOnboardingView } from './views/onboarding.js';
import { initPlanView } from './views/plan.js';
import { initStudyView } from './views/study.js';

let ctx = null;
let studyView = null;
let planView = null;

function getCtx() {
  return ctx;
}

async function apiFetch(path, options = {}) {
  const headers = {
    'content-type': 'application/json',
    'x-account-id': ctx.accountId,
    'x-family-id': ctx.familyId,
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
              `<button class="btn-primary resolve-opt" data-run="${dash.pendingPlanResolution.runId}" data-kind="${o.kind}">${o.kind}: ${o.summary}</button>`,
          )
          .join('')}
      </div>
    `;
    banner.querySelectorAll('.resolve-opt').forEach((btn) => {
      btn.addEventListener('click', async () => {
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
  document.getElementById('mediation-bar').innerHTML = med
    ? `<strong>Mediação semanal compartilhada entre irmãos:</strong> ${med.plannedMediationMinutesThisWeek} / ${med.weeklyMediationMinutesCap} min (${pct(med.utilizationPct)})`
    : '<span class="muted">Nenhum responsável configurado.</span>';

  const grid = document.getElementById('students-grid');
  grid.innerHTML = dash.students
    .map(
      (st) => `
      <article class="card">
        <div class="section-header" style="margin-bottom:0.25rem">
          <h3>${st.displayName} (${st.gradeLevel}º ano)</h3>
          <span class="pill">${st.mode === 'FULL_HOMESCHOOL' ? 'Homeschooling' : 'Contraturno'}</span>
        </div>
        <div class="metrics-row">
          <div class="metric-box">
            <span class="metric-label">IDB (Anel 1)</span>
            <span class="metric-value">${pct(st.baseMastery.idb)}</span>
            <span class="muted">Consolidado: ${pct(st.baseMastery.consolidatedPct)}</span>
          </div>
          <div class="metric-box">
            <span class="metric-label">Consistência (4 sem.)</span>
            <span class="metric-value">${pct(st.consistency4Weeks.consistencyPct)}</span>
            <span class="muted">${st.consistency4Weeks.completedBlocks}/${st.consistency4Weeks.plannedBlocks} blocos · ${st.consistency4Weeks.excludedDaysCount} folgas</span>
          </div>
        </div>
        <strong>Próximas ações (1–3)</strong>
        <ul class="actions-list">
          ${st.nextActions
            .map((a) => `<li><strong>${a.title}</strong><div class="muted">${a.description}</div></li>`)
            .join('')}
        </ul>
        <div style="margin-top:0.75rem;display:flex;gap:0.5rem;flex-wrap:wrap;">
          <button type="button" class="btn-secondary btn-gen-report" data-st="${st.studentId}">Gerar portfólio</button>
          <button type="button" class="btn-secondary btn-pdf-report" data-st="${st.studentId}">Exportar PDF</button>
        </div>
        ${
          st.weeklyDigestCount > 0
            ? `<p class="muted">+ ${st.weeklyDigestCount} item(ns) agrupados no resumo semanal.</p>`
            : ''
        }
      </article>
    `,
    )
    .join('');

  grid.querySelectorAll('.btn-gen-report').forEach((btn) => {
    btn.addEventListener('click', () => {
      void generateReportForStudent(btn.dataset.st, false);
    });
  });
  grid.querySelectorAll('.btn-pdf-report').forEach((btn) => {
    btn.addEventListener('click', () => {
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
        <button class="milestone-btn" data-skill="${m.skillKey}" data-cv="${map.curriculumVersionId}">
          <span><strong>${m.skillKey}</strong> · ${m.targetGrade}º ano (${m.axis})</span>
          ${statePill(m.masteryState)}
        </button>
      `,
      )
      .join('')}
  `;
  listEl.querySelectorAll('.milestone-btn').forEach((btn) => {
    btn.addEventListener('click', () => loadMediationCard(btn.dataset.cv, btn.dataset.skill));
  });
}

async function loadMediationCard(cvId, skillKey) {
  const view = document.getElementById('mediation-card-view');
  try {
    const card = await apiFetch(
      `/v1/curriculum/${cvId}/mediation-cards/${encodeURIComponent(skillKey)}`,
    );
    view.innerHTML = `
      <h3>Cartão de Mediação · ${card.skillKey}</h3>
      <p><strong>O que dominar:</strong> ${card.whatToMaster}</p>
      <p><strong>Resumo em 3 minutos:</strong> ${card.threeMinuteSummary}</p>
      <p><strong>Como ajudar sem dar a resposta:</strong> ${card.howToHelpWithoutGivingAnswer}</p>
      <p><strong>Quando procurar ajuda:</strong> ${card.whenToSeekHelp}</p>
      <strong>Perguntas de verificação oral:</strong>
      <ul>${card.oralCheckQuestions
        .map((q) => `<li><em>${q.question}</em><br/><span class="muted">Esperado: ${q.expectedAnswer}</span></li>`)
        .join('')}</ul>
    `;
  } catch {
    view.innerHTML = `<p class="muted">Ainda não há Cartão de Mediação publicado para <strong>${skillKey}</strong>.</p>`;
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
    <h3>Histórico PCPM</h3>
    <p>${rep.entries.length > 0 ? adaptBadge : '<span class="muted">Nenhuma leitura registrada ainda.</span>'}</p>
    <ul class="actions-list">
      ${rep.entries
        .map(
          (e) =>
            `<li><strong>${e.textKey}</strong> — ${e.metrics.wcpm} PCPM (${pct(e.metrics.accuracyPct)} precisão) · ${e.metrics.band}</li>`,
        )
        .join('')}
    </ul>
  `;
}

function populateStudentSelectors() {
  const optionsHtml = ctx.students
    .map((s) => `<option value="${s.id}">${s.displayName} (${s.gradeLevel}º ano)</option>`)
    .join('');
  for (const id of ['milestone-student-select', 'fluency-student-select', 'study-student-select']) {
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
  ]);
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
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
  });
  planView = initPlanView({
    getCtx,
    apiFetch,
    onPlanChanged: () => loadDashboard(),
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

  startAutoSync(getCtx, () => refreshAllViews());
  await notifySyncStatus();
  await refreshAllViews();
}

init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div class="banner">Erro ao carregar aplicação: ${err.message}</div>`,
  );
});
