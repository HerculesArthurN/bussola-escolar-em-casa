function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const SUBJECT_NAMES = {
  PORTUGUES: 'Português',
  MATEMATICA: 'Matemática',
  FISICA: 'Física',
  QUIMICA: 'Química',
  BIOLOGIA: 'Biologia',
  HISTORIA: 'História',
  GEOGRAFIA: 'Geografia',
  FILOSOFIA: 'Filosofia',
  SOCIOLOGIA: 'Sociologia',
  INGLES: 'Inglês',
};

const ERROR_LABELS = {
  CONCEPT_GAP: 'Lacuna conceitual',
  READING_MISINTERPRETATION: 'Interpretação de leitura',
  CALCULATION_SLIP: 'Deslize de cálculo',
  TIME_PRESSURE: 'Pressão de tempo',
  GUESS: 'Chute / chute rápido',
};

const CAT_LABELS = {
  ARTS: 'Artes',
  MUSIC: 'Música',
  SPORTS: 'Esportes',
  MAKER: 'Maker / Robótica',
  LANGUAGES: 'Idiomas',
  VALUES: 'Valores / Voluntariado',
  NATURE: 'Natureza',
  OTHER: 'Outro',
};

export function initPhase2View({ getCtx, apiFetch }) {
  const studentSel = document.getElementById('phase2-student-select');
  const simForm = document.getElementById('sim-start-form');
  const simRunner = document.getElementById('sim-runner');
  const simHistory = document.getElementById('sim-history');
  const ring3Form = document.getElementById('ring3-form');
  const ring3List = document.getElementById('ring3-list');
  const tutorForm = document.getElementById('tutor-form');
  const tutorList = document.getElementById('tutor-list');

  let activeSim = null;
  let simTimer = null;
  let simStartedAtMs = 0;

  function stopTimer() {
    if (simTimer) {
      clearInterval(simTimer);
      simTimer = null;
    }
  }

  function renderSimRunner(studentId) {
    if (!simRunner) return;
    if (!activeSim) {
      simRunner.innerHTML =
        '<p class="muted">Configure as disciplinas e o tempo acima para iniciar um simulado formativo.</p>';
      return;
    }
    const { run, items } = activeSim;
    simRunner.innerHTML = `
      <div class="section-header" style="margin-bottom:0.5rem;">
        <strong>${escapeHtml(run.title)} (${items.length} questões)</strong>
        <span id="sim-countdown" class="pill amber">${run.timeLimitSec}s restantes</span>
      </div>
      <p class="muted" style="font-size:0.85rem;margin-top:0;">Simulado formativo — não é nota oficial do ENEM ou vestibular.</p>
      <form id="sim-submit-form" style="display:grid;gap:0.75rem;">
        ${items
          .map(
            (item, idx) => `
          <div class="card" style="background:var(--bg);margin:0;">
            <div class="muted" style="font-size:0.8rem;">Questão ${idx + 1} · ${escapeHtml(SUBJECT_NAMES[item.subject] || item.subject)}</div>
            <p style="margin:0.3rem 0;"><strong>${escapeHtml(item.content?.prompt || item.itemKey)}</strong></p>
            <div style="display:grid;gap:0.25rem;">
              ${item.options
                .map(
                  (opt) => `
                <label style="display:flex;gap:0.4rem;align-items:center;margin:0;font-weight:400;">
                  <input type="radio" name="ans_${escapeHtml(item.itemKey)}" value="${escapeHtml(opt.optionKey)}" style="width:auto;" />
                  <span><strong>${escapeHtml(opt.optionKey)})</strong> ${escapeHtml(item.content?.options?.[opt.optionKey] || opt.optionKey)}</span>
                </label>
              `,
                )
                .join('')}
            </div>
          </div>
        `,
          )
          .join('')}
        <button type="submit" class="btn-primary">Finalizar e corrigir simulado</button>
      </form>
    `;

    stopTimer();
    simStartedAtMs = Date.now();
    const countdownEl = document.getElementById('sim-countdown');
    const tick = () => {
      const elapsed = Math.floor((Date.now() - simStartedAtMs) / 1000);
      const rem = Math.max(0, run.timeLimitSec - elapsed);
      if (countdownEl) countdownEl.textContent = `${rem}s restantes`;
      if (rem === 0) stopTimer();
    };
    simTimer = setInterval(tick, 1000);

    document.getElementById('sim-submit-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      stopTimer();
      const fd = new FormData(e.currentTarget);
      const elapsedSec = Math.max(1, Math.floor((Date.now() - simStartedAtMs) / 1000));
      const perItemMs = Math.round((elapsedSec * 1000) / Math.max(1, items.length));
      const answers = items.map((item) => ({
        itemKey: item.itemKey,
        chosenOption: fd.get(`ans_${item.itemKey}`) ? String(fd.get(`ans_${item.itemKey}`)) : null,
        responseTimeMs: perItemMs,
      }));
      await apiFetch(`/v1/students/${studentId}/simulations/${run.id}/submit`, {
        method: 'POST',
        body: JSON.stringify({ elapsedSec, answers }),
      });
      activeSim = null;
      renderSimRunner(studentId);
      await loadSimulations(studentId);
    });
  }

  async function loadSimulations(studentId) {
    if (!simHistory || !studentId) return;
    const res = await apiFetch(`/v1/students/${studentId}/simulations`);
    const sims = res.simulations || [];
    if (sims.length === 0) {
      simHistory.innerHTML = '<p class="muted">Nenhum simulado realizado ainda.</p>';
      return;
    }
    simHistory.innerHTML = sims
      .map(({ run, answers }) => {
        const wrongs = (answers || []).filter((a) => !a.isCorrect);
        return `
          <article class="card" style="background:var(--bg);margin-bottom:0.65rem;">
            <div class="section-header" style="margin-bottom:0.25rem;">
              <strong>${escapeHtml(run.title)}</strong>
              <span class="pill ${run.status === 'COMPLETED' ? 'ok' : 'amber'}">${run.status === 'COMPLETED' ? `${run.correctCount}/${run.totalItems} acertos` : 'Em andamento'}</span>
            </div>
            <div class="muted" style="font-size:0.85rem;">
              ${escapeHtml(run.subjects.map((s) => SUBJECT_NAMES[s] || s).join(', '))}
              ${run.coherenceIndex !== null ? ` · Coerência: <strong>${Math.round(run.coherenceIndex * 100)}%</strong>` : ''}
              ${run.elapsedSec !== null ? ` · Tempo: ${run.elapsedSec}s` : ''}
            </div>
            ${
              wrongs.length > 0
                ? `<div style="margin-top:0.5rem;display:grid;gap:0.35rem;">
                    <strong style="font-size:0.85rem;">Classificar erros (${wrongs.length}):</strong>
                    ${wrongs
                      .map(
                        (w) => `
                      <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;font-size:0.82rem;">
                        <span class="pill">${escapeHtml(SUBJECT_NAMES[w.subject] || w.subject)}</span>
                        <span>Marcou: ${escapeHtml(w.chosenOption || '—')} · Correta: ${escapeHtml(w.correctOption)}</span>
                        <select class="sim-err-select" data-sim="${run.id}" data-ans="${w.id}" style="padding:0.2rem 0.4rem;">
                          ${Object.entries(ERROR_LABELS)
                            .map(
                              ([k, label]) =>
                                `<option value="${k}" ${w.errorCategory === k ? 'selected' : ''}>${label}</option>`,
                            )
                            .join('')}
                        </select>
                        ${w.errorConfirmedByUser ? '<span class="pill ok">Confirmado</span>' : ''}
                      </div>
                    `,
                      )
                      .join('')}
                  </div>`
                : ''
            }
          </article>
        `;
      })
      .join('');

    simHistory.querySelectorAll('.sim-err-select').forEach((sel) => {
      sel.addEventListener('change', async () => {
        await apiFetch(
          `/v1/students/${studentId}/simulations/${sel.dataset.sim}/answers/${sel.dataset.ans}/classify`,
          { method: 'POST', body: JSON.stringify({ errorCategory: sel.value }) },
        );
        await loadSimulations(studentId);
      });
    });
  }

  async function loadRing3(studentId) {
    if (!ring3List || !studentId) return;
    const res = await apiFetch(`/v1/students/${studentId}/ring3-projects`);
    const projects = res.projects || [];
    if (projects.length === 0) {
      ring3List.innerHTML =
        '<p class="muted">Nenhum projeto livre do Anel 3 cadastrado. (Zero alertas e sem impacto no IDB!)</p>';
      return;
    }
    ring3List.innerHTML = projects
      .map(
        (p) => `
        <article class="card" style="background:var(--bg);margin-bottom:0.65rem;">
          <div class="section-header" style="margin-bottom:0.25rem;">
            <strong>${escapeHtml(p.title)}</strong>
            <span class="pill">${CAT_LABELS[p.category] || p.category}</span>
          </div>
          ${p.description ? `<p class="muted" style="margin:0.2rem 0;">${escapeHtml(p.description)}</p>` : ''}
          <div class="muted" style="font-size:0.82rem;margin-bottom:0.4rem;">
            ${p.logEntries.length} registro(s) · ${p.logEntries.reduce((s, e) => s + (e.minutes || 0), 0)} min dedicados
          </div>
          <form class="ring3-log-form" data-proj="${p.id}" style="display:flex;gap:0.4rem;flex-wrap:wrap;">
            <input type="text" name="note" placeholder="O que foi feito hoje?" required style="flex:1;min-width:160px;padding:0.35rem 0.5rem;" />
            <input type="number" name="minutes" min="1" max="600" value="30" required style="width:80px;padding:0.35rem 0.5rem;" />
            <button type="submit" class="btn-secondary">Registrar</button>
          </form>
        </article>
      `,
      )
      .join('');

    ring3List.querySelectorAll('.ring3-log-form').forEach((f) => {
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        await apiFetch(`/v1/students/${studentId}/ring3-projects/${f.dataset.proj}/logs`, {
          method: 'POST',
          body: JSON.stringify({
            note: String(fd.get('note')),
            minutes: Number(fd.get('minutes')),
          }),
        });
        await loadRing3(studentId);
      });
    });
  }

  async function loadTutors(studentId) {
    if (!tutorList || !studentId) return;
    const res = await apiFetch(`/v1/students/${studentId}/tutors`);
    const tutors = res.tutors || [];
    if (tutors.length === 0) {
      tutorList.innerHTML = '<p class="muted">Nenhum tutor convidado ativo.</p>';
      return;
    }
    tutorList.innerHTML = tutors
      .map(
        (t) => `
        <div class="card" style="background:var(--bg);margin-bottom:0.5rem;display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
          <div>
            <strong>${escapeHtml(t.tutorAuthSubject)}</strong>
            <div class="muted" style="font-size:0.82rem;">Disciplinas: ${escapeHtml(t.subjects.join(', '))} · Expira em ${t.expiresAt.slice(0, 10)}</div>
          </div>
          ${
            t.active
              ? `<button type="button" class="btn-secondary btn-revoke-tutor" data-grant="${t.id}" style="color:var(--red);">Revogar</button>`
              : '<span class="pill red">Revogado / expirado</span>'
          }
        </div>
      `,
      )
      .join('');

    tutorList.querySelectorAll('.btn-revoke-tutor').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await apiFetch(`/v1/students/${studentId}/tutors/${btn.dataset.grant}/revoke`, {
          method: 'POST',
        });
        await loadTutors(studentId);
      });
    });
  }

  studentSel?.addEventListener('change', (e) => {
    const id = e.target.value;
    activeSim = null;
    stopTimer();
    renderSimRunner(id);
    void Promise.all([loadSimulations(id), loadRing3(id), loadTutors(id)]);
  });

  simForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = studentSel?.value || getCtx()?.students?.[0]?.id;
    const fd = new FormData(simForm);
    const subjects = [...simForm.querySelectorAll('input[name="subjects"]:checked')].map((el) => el.value);
    if (!studentId || subjects.length === 0) return;
    const started = await apiFetch(`/v1/students/${studentId}/simulations`, {
      method: 'POST',
      body: JSON.stringify({
        title: String(fd.get('title') || 'Simulado formativo'),
        subjects,
        timeLimitSec: Number(fd.get('timeLimitMin') || 15) * 60,
        itemLimit: Number(fd.get('itemLimit') || 6),
      }),
    });
    activeSim = started;
    renderSimRunner(studentId);
  });

  ring3Form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = studentSel?.value || getCtx()?.students?.[0]?.id;
    const fd = new FormData(ring3Form);
    if (!studentId) return;
    await apiFetch(`/v1/students/${studentId}/ring3-projects`, {
      method: 'POST',
      body: JSON.stringify({
        title: String(fd.get('title')),
        category: String(fd.get('category')),
        description: String(fd.get('description') || ''),
      }),
    });
    ring3Form.reset();
    await loadRing3(studentId);
  });

  tutorForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = studentSel?.value || getCtx()?.students?.[0]?.id;
    const fd = new FormData(tutorForm);
    const subjects = String(fd.get('subjects') || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (!studentId || subjects.length === 0) return;
    await apiFetch(`/v1/students/${studentId}/tutors`, {
      method: 'POST',
      body: JSON.stringify({
        tutorAuthSubject: String(fd.get('tutorAuthSubject')),
        subjects,
        expiresInDays: Number(fd.get('expiresInDays') || 30),
      }),
    });
    tutorForm.reset();
    await loadTutors(studentId);
  });

  return {
    async loadPhase2(studentId) {
      const targetId = studentId || studentSel?.value || getCtx()?.students?.[0]?.id;
      if (!targetId) return;
      renderSimRunner(targetId);
      await Promise.all([loadSimulations(targetId), loadRing3(targetId), loadTutors(targetId)]);
    },
  };
}
