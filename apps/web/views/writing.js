function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function initWritingView({ getCtx, apiFetch, onUpdated }) {
  let prompts = [];

  const studentSelect = document.getElementById('writing-student-select');
  const promptSelect = document.getElementById('writing-prompt-select');
  const promptBox = document.getElementById('writing-prompt-box');
  const draftInput = document.getElementById('writing-draft-input');
  const wordCounter = document.getElementById('writing-word-counter');
  const form = document.getElementById('writing-form');
  const feedbackEl = document.getElementById('writing-feedback');
  const listEl = document.getElementById('writing-submissions-list');

  function countWords(text) {
    const trimmed = (text || '').trim();
    return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
  }

  function renderPromptDetails() {
    const key = promptSelect?.value;
    const prompt = prompts.find((p) => p.promptKey === key) || prompts[0];
    if (!prompt || !promptBox) return;
    promptBox.innerHTML = `
      <strong>${prompt.title} (${prompt.targetGrade}º ano · mínimo sugerido: ${prompt.minWords} palavras)</strong>
      <p style="margin:0.4rem 0;">${prompt.statement}</p>
      <div class="muted" style="font-size:0.9rem;">
        <strong>Checklist:</strong>
        <ul style="margin:0.25rem 0 0 1.2rem;">
          ${prompt.checklist.map((item) => `<li>${item}</li>`).join('')}
        </ul>
      </div>
    `;
    updateWordCounter();
  }

  function updateWordCounter() {
    if (!wordCounter || !draftInput) return;
    const count = countWords(draftInput.value);
    const prompt = prompts.find((p) => p.promptKey === promptSelect?.value) || prompts[0];
    const min = prompt ? prompt.minWords : 50;
    wordCounter.textContent = `${count} palavra(s) (sugerido: ${min}+)`;
  }

  function statusBadge(status, evaluation) {
    if (status === 'EVALUATED') {
      const bandLabel =
        evaluation?.band === 'CONSOLIDATED_READY' ? 'Pronto p/ consolidar' : 'Em desenvolvimento';
      return `<span class="pill ok">${bandLabel}</span>`;
    }
    if (status === 'REVISION_REQUESTED') {
      return '<span class="pill amber">Revisão solicitada</span>';
    }
    return '<span class="pill">Aguardando rubrica</span>';
  }

  async function loadPrompts() {
    const res = await apiFetch('/v1/pedagogy/writing-prompts');
    prompts = res.prompts || [];
    if (promptSelect) {
      promptSelect.innerHTML = prompts
        .map((p) => `<option value="${p.promptKey}">${p.targetGrade}º ano · ${p.title}</option>`)
        .join('');
    }
    renderPromptDetails();
  }

  async function loadSubmissions(studentId) {
    if (!studentId || !listEl) return;
    const res = await apiFetch(`/v1/students/${studentId}/writing-submissions`);
    const items = res.submissions || [];
    if (items.length === 0) {
      listEl.innerHTML = '<p class="muted">Nenhuma redação enviada para este estudante ainda.</p>';
      return;
    }

    listEl.innerHTML = items
      .map(
        (sub) => `
        <article class="card" style="margin-bottom:0.75rem;background:var(--bg);">
          <div class="section-header" style="margin-bottom:0.35rem;">
            <strong>${escapeHtml(sub.promptTitle)}</strong>
            ${statusBadge(sub.status, sub.evaluation)}
          </div>
          <div class="muted" style="margin-bottom:0.5rem;">
            ${sub.wordCount} palavras · ${escapeHtml(sub.submittedAt.slice(0, 10))}
            ${sub.totalScore !== null ? ` · <strong>Nota: ${sub.totalScore}/20</strong>` : ''}
          </div>
          <p style="white-space:pre-wrap;margin:0.5rem 0;font-size:0.95rem;">${escapeHtml(sub.draftText)}</p>
          ${
            sub.evaluation
              ? `
                <div class="muted" style="font-size:0.9rem;margin-top:0.5rem;">
                  Tese: ${sub.rubricScores.thesisClarity}/5 ·
                  Argumentos: ${sub.rubricScores.argumentEvidence}/5 ·
                  Coesão: ${sub.rubricScores.cohesionCoherence}/5 ·
                  Norma padrão: ${sub.rubricScores.standardNorm}/5
                  ${sub.feedbackSummary ? `<div><em>Feedback:</em> ${escapeHtml(sub.feedbackSummary)}</div>` : ''}
                  ${
                    sub.evaluation.guidance?.length
                      ? `<ul style="margin:0.25rem 0 0 1.2rem;">${sub.evaluation.guidance
                          .map((g) => `<li>${escapeHtml(g)}</li>`)
                          .join('')}</ul>`
                      : ''
                  }
                </div>
              `
              : ''
          }
          ${
            sub.status !== 'EVALUATED'
              ? `
                <form class="writing-eval-form" data-sub-id="${sub.id}" style="margin-top:0.75rem;display:grid;gap:0.4rem;">
                  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:0.4rem;">
                    <label>Tese (0–5)<input type="number" name="thesisClarity" min="0" max="5" value="4" required /></label>
                    <label>Argumentos (0–5)<input type="number" name="argumentEvidence" min="0" max="5" value="4" required /></label>
                    <label>Coesão (0–5)<input type="number" name="cohesionCoherence" min="0" max="5" value="4" required /></label>
                    <label>Norma (0–5)<input type="number" name="standardNorm" min="0" max="5" value="4" required /></label>
                  </div>
                  <input type="text" name="feedbackSummary" placeholder="Comentário de feedback para o estudante (opcional)" />
                  <button type="submit" class="btn-secondary">Salvar avaliação por rubrica</button>
                </form>
              `
              : ''
          }
        </article>
      `,
      )
      .join('');

    listEl.querySelectorAll('.writing-eval-form').forEach((evalForm) => {
      evalForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(evalForm);
        const submissionId = evalForm.dataset.subId;
        await apiFetch(`/v1/students/${studentId}/writing-submissions/${submissionId}/evaluate`, {
          method: 'POST',
          body: JSON.stringify({
            scores: {
              thesisClarity: Number(fd.get('thesisClarity')),
              argumentEvidence: Number(fd.get('argumentEvidence')),
              cohesionCoherence: Number(fd.get('cohesionCoherence')),
              standardNorm: Number(fd.get('standardNorm')),
            },
            feedbackSummary: String(fd.get('feedbackSummary') || '').trim() || null,
          }),
        });
        await loadSubmissions(studentId);
        if (onUpdated) await onUpdated();
      });
    });
  }

  if (promptSelect) {
    promptSelect.addEventListener('change', renderPromptDetails);
  }
  if (draftInput) {
    draftInput.addEventListener('input', updateWordCounter);
  }
  if (studentSelect) {
    studentSelect.addEventListener('change', (e) => {
      void loadSubmissions(e.target.value);
    });
  }
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ctx = getCtx();
      const studentId = studentSelect?.value || ctx?.students?.[0]?.id;
      const prompt = prompts.find((p) => p.promptKey === promptSelect?.value) || prompts[0];
      if (!studentId || !prompt) return;
      try {
        await apiFetch(`/v1/students/${studentId}/writing-submissions`, {
          method: 'POST',
          body: JSON.stringify({
            skillKey: prompt.skillKey,
            promptTitle: prompt.title,
            promptStatement: prompt.statement,
            draftText: draftInput.value,
          }),
        });
        draftInput.value = '';
        updateWordCounter();
        feedbackEl.textContent = 'Redação enviada para avaliação por rubrica.';
        await loadSubmissions(studentId);
        if (onUpdated) await onUpdated();
      } catch (err) {
        feedbackEl.textContent = `Erro: ${err.message}`;
      }
    });
  }

  return {
    async loadWriting(studentId) {
      if (prompts.length === 0) {
        await loadPrompts();
      }
      const targetId = studentId || studentSelect?.value || getCtx()?.students?.[0]?.id;
      if (targetId) {
        await loadSubmissions(targetId);
      }
    },
  };
}
