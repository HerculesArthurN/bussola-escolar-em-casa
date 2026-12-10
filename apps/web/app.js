let ctx = null;
let deviceSeq = 100;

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
        await loadDashboard();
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
        ${
          st.weeklyDigestCount > 0
            ? `<p class="muted">+ ${st.weeklyDigestCount} item(ns) agrupados no resumo semanal.</p>`
            : ''
        }
      </article>
    `,
    )
    .join('');
}

async function loadMilestones(studentId) {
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
    view.innerHTML = `<p class="muted">Ainda não há Cartão de Mediação publicado para <strong>${skillKey}</strong> no seed piloto.</p>`;
  }
}

async function loadFluency(studentId) {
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

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function canonicalize(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonicalize(x))).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalize(v[k])}`).join(',')}}`;
}

async function init() {
  const bootRes = await fetch('/v1/dev/bootstrap');
  ctx = await bootRes.json();

  for (const id of ['milestone-student-select', 'fluency-student-select']) {
    const sel = document.getElementById(id);
    sel.innerHTML = ctx.students
      .map((s) => `<option value="${s.id}">${s.displayName} (${s.gradeLevel}º ano)</option>`)
      .join('');
  }

  document.getElementById('milestone-student-select').addEventListener('change', (e) => {
    loadMilestones(e.target.value);
  });
  document.getElementById('fluency-student-select').addEventListener('change', (e) => {
    loadFluency(e.target.value);
  });

  document.getElementById('fluency-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const studentId = document.getElementById('fluency-student-select').value;
    const nowIso = new Date().toISOString();
    const envelope = {
      event_id: crypto.randomUUID(),
      event_table: 'fluency_events',
      student_id: studentId,
      device_id: 'web-parent-demo',
      device_seq: deviceSeq++,
      occurred_at_device: nowIso,
      payload: {
        text_key: String(fd.get('text_key')),
        words_read: Number(fd.get('words_read')),
        errors: Number(fd.get('errors')),
        duration_sec: Number(fd.get('duration_sec')),
        guardian_id: ctx.guardianId,
      },
    };
    const payload_hash = await sha256Hex(canonicalize(envelope));
    await apiFetch('/v1/sync/events', {
      method: 'POST',
      body: JSON.stringify({
        device_id: 'web-parent-demo',
        device_clock_at_send: nowIso,
        client_rules_version: '1.1.0',
        app_version: 'web-0.1.0',
        events: [{ ...envelope, payload_hash }],
      }),
    });
    document.getElementById('fluency-feedback').textContent = 'Leitura sincronizada com sucesso.';
    await loadFluency(studentId);
  });

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
    });
  });

  await loadDashboard();
  await loadMilestones(ctx.students[0].id);
  await loadFluency(ctx.students[0].id);
}

init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div class="banner">Erro ao carregar aplicação: ${err.message}</div>`,
  );
});
