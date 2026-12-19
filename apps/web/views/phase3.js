function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const AREA_LABELS = {
  languages: 'Linguagens',
  math: 'Matemática',
  nature: 'Ciências da Natureza',
  humanities: 'Ciências Humanas',
  essay: 'Redação',
};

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
  GUESS: 'Chute rápido',
};

export function initPhase3View({ getCtx, apiFetch, onOpenMaterial }) {
  const studentSel = document.getElementById('phase3-student-select');
  const presetSel = document.getElementById('exam-preset-select');
  const profileForm = document.getElementById('exam-profile-form');
  const estimateBox = document.getElementById('exam-estimate-box');
  const essayForm = document.getElementById('enem-essay-form');
  const essayList = document.getElementById('enem-essay-list');
  const reinforcementBox = document.getElementById('reinforcement-list');

  let presets = [];

  async function loadPresets() {
    const res = await apiFetch('/v1/vestibular/presets');
    presets = res.presets || [];
    if (presetSel) {
      presetSel.innerHTML =
        `<option value="">Personalizado...</option>` +
        presets
          .map(
            (p) =>
              `<option value="${escapeHtml(p.presetKey)}">${escapeHtml(p.courseName)} (${escapeHtml(p.examName)})</option>`,
          )
          .join('');
    }
  }

  function applyPreset(presetKey) {
    const p = presets.find((x) => x.presetKey === presetKey);
    if (!p || !profileForm) return;
    profileForm.elements['examName'].value = p.examName;
    profileForm.elements['courseName'].value = p.courseName;
    profileForm.elements['w_languages'].value = p.weights.languages;
    profileForm.elements['w_math'].value = p.weights.math;
    profileForm.elements['w_nature'].value = p.weights.nature;
    profileForm.elements['w_humanities'].value = p.weights.humanities;
    profileForm.elements['w_essay'].value = p.weights.essay;
    profileForm.elements['targetCutoff'].value = p.targetCutoff;
  }

  async function loadEstimate(studentId) {
    if (!estimateBox || !studentId) return;
    const est = await apiFetch(`/v1/students/${studentId}/exam-estimate`);
    const gapText =
      est.gapToCutoff !== null
        ? est.gapToCutoff >= 0
          ? `<span class="pill ok">+${est.gapToCutoff} pts vs corte</span>`
          : `<span class="pill amber">${est.gapToCutoff} pts vs corte</span>`
        : '';
    estimateBox.innerHTML = `
      <div class="section-header" style="margin-bottom:0.4rem;">
        <strong>Faixa Ponderada: ${est.weightedMin}–${est.weightedMax} pts (centro: ${est.weightedMid})</strong>
        ${gapText}
      </div>
      <div class="muted" style="font-size:0.84rem;margin-bottom:0.5rem;">
        ${est.profile ? `${escapeHtml(est.profile.examName)} · ${escapeHtml(est.profile.courseName)}` : 'Sem perfil ativo (pesos iguais)'}
        · Coerência média: ${Math.round(est.coherenceIndex * 100)}%
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:0.45rem;">
        ${est.areaBands
          .map(
            (b) => `
          <div class="metric-box">
            <span class="metric-label">${AREA_LABELS[b.area] || b.area}</span>
            <span style="font-weight:700;">${b.min}–${b.max}</span>
            <span class="muted" style="font-size:0.75rem;">${b.sampleCount} resp.</span>
          </div>
        `,
          )
          .join('')}
      </div>
      <p class="muted" style="font-size:0.78rem;margin:0.5rem 0 0;">${escapeHtml(est.disclaimer)}</p>
    `;
  }

  async function loadEssays(studentId) {
    if (!essayList || !studentId) return;
    const res = await apiFetch(`/v1/students/${studentId}/enem-essays`);
    const items = res.evaluations || [];
    if (items.length === 0) {
      essayList.innerHTML = '<p class="muted">Nenhuma redação ENEM analisada ainda.</p>';
      return;
    }
    essayList.innerHTML = items
      .map(
        (ev) => `
        <article class="card" style="background:var(--bg);margin-bottom:0.65rem;">
          <div class="section-header" style="margin-bottom:0.25rem;">
            <strong>Assistida: ${ev.assistedTotal}/1000${ev.humanTotal !== null ? ` · Humana: ${ev.humanTotal}/1000` : ''}</strong>
            ${ev.discrepancyFlagged ? '<span class="pill red">Discrepância (&gt;80/100)</span>' : ev.humanTotal !== null ? '<span class="pill ok">Revisada</span>' : '<span class="pill">Aguardando revisão</span>'}
          </div>
          <div class="muted" style="font-size:0.82rem;">
            C1:${ev.assistedScores.c1} · C2:${ev.assistedScores.c2} · C3:${ev.assistedScores.c3} · C4:${ev.assistedScores.c4} · C5:${ev.assistedScores.c5}
          </div>
          ${
            ev.assistedFeedback.length
              ? `<ul style="margin:0.35rem 0 0.5rem 1.2rem;font-size:0.85rem;">${ev.assistedFeedback
                  .map((f) => `<li>${escapeHtml(f)}</li>`)
                  .join('')}</ul>`
              : '<p class="muted" style="font-size:0.85rem;">Excelente estrutura nas 5 competências!</p>'
          }
          <form class="enem-review-form" data-eval="${ev.id}" style="display:grid;gap:0.35rem;margin-top:0.5rem;">
            <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:0.3rem;font-size:0.8rem;">
              <label>C1<input type="number" name="c1" min="0" max="200" step="40" value="${ev.humanScores?.c1 ?? ev.assistedScores.c1}" /></label>
              <label>C2<input type="number" name="c2" min="0" max="200" step="40" value="${ev.humanScores?.c2 ?? ev.assistedScores.c2}" /></label>
              <label>C3<input type="number" name="c3" min="0" max="200" step="40" value="${ev.humanScores?.c3 ?? ev.assistedScores.c3}" /></label>
              <label>C4<input type="number" name="c4" min="0" max="200" step="40" value="${ev.humanScores?.c4 ?? ev.assistedScores.c4}" /></label>
              <label>C5<input type="number" name="c5" min="0" max="200" step="40" value="${ev.humanScores?.c5 ?? ev.assistedScores.c5}" /></label>
            </div>
            <button type="submit" class="btn-secondary" style="width:fit-content;">Salvar revisão humana (C1–C5)</button>
          </form>
        </article>
      `,
      )
      .join('');

    essayList.querySelectorAll('.enem-review-form').forEach((f) => {
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(f);
        await apiFetch(`/v1/students/${studentId}/enem-essays/${f.dataset.eval}/human-review`, {
          method: 'POST',
          body: JSON.stringify({
            scores: {
              c1: Number(fd.get('c1')),
              c2: Number(fd.get('c2')),
              c3: Number(fd.get('c3')),
              c4: Number(fd.get('c4')),
              c5: Number(fd.get('c5')),
            },
          }),
        });
        await Promise.all([loadEssays(studentId), loadEstimate(studentId)]);
      });
    });
  }

  async function loadReinforcement(studentId) {
    if (!reinforcementBox || !studentId) return;
    const res = await apiFetch(`/v1/students/${studentId}/reinforcement-list`);
    const items = res.items || [];
    if (items.length === 0) {
      reinforcementBox.innerHTML =
        '<p class="muted">Nenhum ponto de reforço prioritário detectado ainda. Realize práticas ou simulados para gerar recomendações adaptativas.</p>';
      return;
    }
    reinforcementBox.innerHTML = items
      .map(
        (it) => {
          const cleanTitle = (it.studyGuideTitle || it.skillKey).replace(/^Guia de estudo:\s*/i, '');
          const subjLabel = SUBJECT_NAMES[it.subject] || it.subject;
          const errLabel = it.dominantErrorCategory
            ? (ERROR_LABELS[it.dominantErrorCategory] || it.dominantErrorCategory)
            : null;
          return `
        <div class="card" style="background:var(--bg);margin-bottom:0.5rem;">
          <div class="section-header" style="margin-bottom:0.2rem;">
            <strong>${escapeHtml(cleanTitle)} (${escapeHtml(subjLabel)})</strong>
            <span class="pill amber">${it.errorCount} ponto(s) de atenção</span>
          </div>
          <div class="muted" style="font-size:0.84rem;margin-bottom:0.35rem;">
            ${escapeHtml(it.reason)}${errLabel ? ` · Foco: ${escapeHtml(errLabel)}` : ''}
          </div>
          ${
            it.studyGuideTitle
              ? `<button type="button" class="btn-secondary btn-ref-guide" data-skill="${escapeHtml(it.skillKey)}" style="padding:0.25rem 0.6rem;font-size:0.82rem;">📖 Abrir aula de reforço →</button>`
              : ''
          }
        </div>
      `;
        },
      )
      .join('');

    reinforcementBox.querySelectorAll('.btn-ref-guide').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (onOpenMaterial) onOpenMaterial(btn.dataset.skill);
      });
    });
  }

  presetSel?.addEventListener('change', (e) => applyPreset(e.target.value));
  studentSel?.addEventListener('change', (e) => {
    const id = e.target.value;
    void Promise.all([loadEstimate(id), loadEssays(id), loadReinforcement(id)]);
  });

  profileForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = studentSel?.value || getCtx()?.students?.[0]?.id;
    const fd = new FormData(profileForm);
    if (!studentId) return;
    await apiFetch(`/v1/students/${studentId}/exam-profiles`, {
      method: 'POST',
      body: JSON.stringify({
        examName: String(fd.get('examName')),
        courseName: String(fd.get('courseName')),
        weights: {
          languages: Number(fd.get('w_languages')),
          math: Number(fd.get('w_math')),
          nature: Number(fd.get('w_nature')),
          humanities: Number(fd.get('w_humanities')),
          essay: Number(fd.get('w_essay')),
        },
        targetCutoff: fd.get('targetCutoff') ? Number(fd.get('targetCutoff')) : null,
      }),
    });
    await loadEstimate(studentId);
  });

  essayForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = studentSel?.value || getCtx()?.students?.[0]?.id;
    const fd = new FormData(essayForm);
    if (!studentId) return;
    await apiFetch(`/v1/students/${studentId}/enem-essays`, {
      method: 'POST',
      body: JSON.stringify({ essayText: String(fd.get('essayText') || '') }),
    });
    essayForm.reset();
    await Promise.all([loadEssays(studentId), loadEstimate(studentId)]);
  });

  return {
    async loadPhase3(studentId) {
      if (presets.length === 0) await loadPresets();
      const targetId = studentId || studentSel?.value || getCtx()?.students?.[0]?.id;
      if (!targetId) return;
      await Promise.all([loadEstimate(targetId), loadEssays(targetId), loadReinforcement(targetId)]);
    },
  };
}
