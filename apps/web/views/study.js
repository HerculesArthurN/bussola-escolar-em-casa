import { enqueueOfflineEvent, flushOfflineQueue } from '../offline-queue.js';

export function initStudyView({ getCtx, apiFetch, statePill, onAfterSync }) {
  const studentSelect = document.getElementById('study-student-select');
  const contextSelect = document.getElementById('study-context-select');
  const skillsContainer = document.getElementById('study-skills-list');
  const runnerContainer = document.getElementById('study-runner');

  let currentItems = [];
  let currentIdx = 0;
  let itemStartMs = Date.now();
  let sessionId = crypto.randomUUID();
  let assessmentId = crypto.randomUUID();
  let assessmentOpened = false;
  let selectedSkillKey = null;

  async function ensureAssessmentOpened(studentId, item) {
    if (assessmentOpened) return;
    assessmentOpened = true;
    await enqueueOfflineEvent({
      event_table: 'assessment_events',
      student_id: studentId,
      payload: {
        assessment_id: assessmentId,
        event_type: 'OPENED',
        context_type: contextSelect.value || 'PRACTICE',
        unit_key: contextSelect.value === 'CHECKPOINT' ? `U_${item.skillKey}` : null,
        skill_keys: [item.skillKey],
        detour_run_id: null,
        session_id: sessionId,
        curriculum_version_id: item.curriculumVersionId,
      },
    });
  }

  function renderCurrentItem(studentId) {
    if (currentItems.length === 0) {
      runnerContainer.innerHTML = `
        <h3>Sessão de Estudo</h3>
        <p class="muted">Nenhum item pendente para os critérios selecionados. Selecione uma habilidade desbloqueada ao lado ou mude o contexto.</p>
      `;
      return;
    }

    if (currentIdx >= currentItems.length) {
      runnerContainer.innerHTML = `
        <h3>Sessão concluída!</h3>
        <p>Todas as respostas foram registradas na fila offline-first e sincronizadas quando houver conexão.</p>
        <button type="button" class="btn-primary" id="btn-reload-study">Buscar próximos itens</button>
      `;
      document.getElementById('btn-reload-study').addEventListener('click', () => {
        void loadStudy(studentId, selectedSkillKey);
      });
      return;
    }

    const item = currentItems[currentIdx];
    itemStartMs = Date.now();
    const prompt = item.content?.prompt || item.content?.question || item.itemKey;

    runnerContainer.innerHTML = `
      <div class="section-header" style="margin-bottom:0.5rem">
        <h3>${item.skillKey} · ${item.subject} (${item.targetGrade}º ano)</h3>
        <span class="pill">${item.format} · Item ${currentIdx + 1}/${currentItems.length}</span>
      </div>
      <p class="study-prompt">${prompt}</p>
      <div class="checkbox-row" style="margin-bottom:0.75rem">
        <label><input type="checkbox" id="chk-hint-used" /> Usei dica</label>
        <label><input type="checkbox" id="chk-with-help" /> Fiz com ajuda</label>
      </div>
      <div id="study-options" class="study-options">
        ${item.options
          .map(
            (opt) =>
              `<button type="button" class="milestone-btn study-option-btn" data-opt="${opt.optionKey}">
                <span><strong>${opt.optionKey})</strong> ${item.content?.options?.[opt.optionKey] || opt.label || opt.text || opt.optionKey}</span>
              </button>`,
          )
          .join('')}
      </div>
      <p id="study-item-feedback" class="muted"></p>
    `;

    runnerContainer.querySelectorAll('.study-option-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const chosenKey = btn.dataset.opt;
        const optObj = item.options.find((o) => o.optionKey === chosenKey);
        const hintUsed = document.getElementById('chk-hint-used').checked;
        const withHelp = document.getElementById('chk-with-help').checked;
        const responseTimeMs = Math.max(250, Date.now() - itemStartMs);

        await ensureAssessmentOpened(studentId, item);
        await enqueueOfflineEvent({
          event_table: 'attempt_events',
          student_id: studentId,
          payload: {
            assessment_id: assessmentId,
            session_id: sessionId,
            skill_key: item.skillKey,
            skill_id: item.skillId,
            curriculum_version_id: item.curriculumVersionId,
            item_key: item.itemKey,
            item_revision: item.itemRevision,
            chosen_option_key: chosenKey,
            client_is_correct: Boolean(optObj?.isCorrect),
            response_time_ms: responseTimeMs,
            hint_used: hintUsed,
            with_help: withHelp,
            is_offline: !navigator.onLine,
          },
        });

        const isLast = currentIdx + 1 >= currentItems.length;
        if (isLast) {
          await enqueueOfflineEvent({
            event_table: 'assessment_events',
            student_id: studentId,
            payload: {
              assessment_id: assessmentId,
              event_type: 'CLOSED',
              context_type: contextSelect.value || 'PRACTICE',
              unit_key: contextSelect.value === 'CHECKPOINT' ? `U_${item.skillKey}` : null,
              skill_keys: [item.skillKey],
              detour_run_id: null,
              session_id: sessionId,
              curriculum_version_id: item.curriculumVersionId,
            },
          });
        }

        const fb = document.getElementById('study-item-feedback');
        fb.textContent = optObj?.isCorrect
          ? `Correto! (${Math.round(responseTimeMs / 1000)}s) — salvo na fila offline.`
          : `Registrado (${optObj?.feedbackText || 'tente revisar o conceito'}) — salvo na fila offline.`;

        if (navigator.onLine) {
          void flushOfflineQueue(getCtx, onAfterSync);
        }

        setTimeout(() => {
          currentIdx += 1;
          renderCurrentItem(studentId);
        }, 500);
      });
    });
  }

  async function loadStudy(studentId, skillFilter = null) {
    if (!studentId) return;
    selectedSkillKey = skillFilter;
    sessionId = crypto.randomUUID();
    assessmentId = crypto.randomUUID();
    assessmentOpened = false;

    const ctxParam = encodeURIComponent(contextSelect.value || 'PRACTICE');
    const skillParam = skillFilter ? `&skill_key=${encodeURIComponent(skillFilter)}` : '';
    const data = await apiFetch(
      `/v1/students/${studentId}/next-items?context=${ctxParam}${skillParam}&limit=6`,
    );

    skillsContainer.innerHTML = `
      <h3>Habilidades da Trilha</h3>
      <p class="muted">Clique em uma habilidade desbloqueada para focar nela, ou libere manualmente se necessário.</p>
      ${data.skills
        .map((sk) => {
          const detours = sk.activeDetours || [];
          const escalated = detours.find((d) => d.status === 'ESCALATED');
          const activeDetour = detours.find((d) => d.status === 'PROBING' || d.status === 'ACTIVE');
          const detourNote = escalated
            ? '<div class="pill red" style="margin-top:0.25rem">Desvio escalonado — atenção do responsável</div>'
            : activeDetour
              ? `<div class="pill amber" style="margin-top:0.25rem">Sondagem/Desvio ativo (${activeDetour.status})</div>`
              : '';
          const lockNote = !sk.isUnlocked
            ? `<div class="muted">Bloqueada por: ${sk.blockingSkillKeys.join(', ')}</div>`
            : sk.viaOverride
              ? '<div class="muted">Liberada manualmente pelo responsável</div>'
              : '';
          return `
            <div class="skill-card-row">
              <div>
                <strong>${sk.skillKey}</strong> · ${sk.targetGrade}º ano
                ${statePill(sk.masteryState)}
                ${lockNote}
                ${detourNote}
              </div>
              <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
                ${
                  sk.isUnlocked
                    ? `<button type="button" class="btn-secondary btn-focus-skill" data-skill="${sk.skillKey}">Praticar</button>`
                    : `<button type="button" class="btn-secondary btn-override-skill" data-skill="${sk.skillKey}">Liberar (Responsável)</button>`
                }
              </div>
            </div>
          `;
        })
        .join('')}
    `;

    skillsContainer.querySelectorAll('.btn-focus-skill').forEach((btn) => {
      btn.addEventListener('click', () => {
        void loadStudy(studentId, btn.dataset.skill);
      });
    });

    skillsContainer.querySelectorAll('.btn-override-skill').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const skillKey = btn.dataset.skill;
        const reason = window.prompt(
          `Motivo da liberação manual para ${skillKey} (não altera o IDB nem o estado de domínio):`,
          'Responsável confirmou prontidão em atividade prática',
        );
        if (!reason) return;
        await apiFetch(`/v1/students/${studentId}/gating-overrides`, {
          method: 'POST',
          body: JSON.stringify({ skillKey, reason, action: 'GRANT' }),
        });
        await loadStudy(studentId, skillKey);
      });
    });

    currentItems = data.items || [];
    currentIdx = 0;
    renderCurrentItem(studentId);
  }

  studentSelect.addEventListener('change', () => {
    void loadStudy(studentSelect.value, null);
  });
  contextSelect.addEventListener('change', () => {
    void loadStudy(studentSelect.value, selectedSkillKey);
  });

  return { loadStudy };
}
