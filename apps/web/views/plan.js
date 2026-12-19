function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const BLOCK_TYPE_LABEL = {
  NEW_CONTENT: 'Aula nova',
  REVIEW: 'Revisão',
  DETOUR: 'Reforço guiado',
  SCHOOL_SYNC: 'Contraturno',
  FREE_RHYTHM: 'Ritmo livre',
};

const PLAN_OPTION_LABELS = {
  EXTEND_DEADLINE: 'Estender prazo',
  DEFER_SKILLS: 'Adiar habilidades',
  INCREASE_CAPACITY: 'Ampliar disponibilidade',
};

const CALENDAR_KIND_LABELS = {
  DAY_OFF: 'Folga do dia',
  VACATION: 'Férias',
  ILLNESS: 'Saúde / descanso',
  TRAVEL: 'Viagem',
};

export function initPlanView({ getCtx, apiFetch, onPlanChanged, onOpenLesson }) {
  const medSummary = document.getElementById('plan-mediation-summary');
  const plansGrid = document.getElementById('plan-students-grid');
  const calForm = document.getElementById('calendar-form');
  const calStudentSelect = document.getElementById('calendar-student-select');
  const calList = document.getElementById('calendar-events-list');
  const modal = document.getElementById('plan-resolution-modal');
  const modalOptions = document.getElementById('plan-resolution-options');

  function renderResolutionModal(planData) {
    const pending = planData.pendingPlanResolution;
    if (!pending) {
      modal.classList.add('hidden');
      return;
    }
    modal.classList.remove('hidden');
    modalOptions.innerHTML = pending.options
      .map(
        (opt) => `
        <div class="card" style="margin-bottom:0.5rem">
          <strong>${escapeHtml(PLAN_OPTION_LABELS[opt.kind] || opt.kind)}</strong>
          <p class="muted" style="margin:0.25rem 0 0.5rem">${escapeHtml(opt.summary)}</p>
          <button type="button" class="btn-primary btn-choose-resolution" data-run="${escapeHtml(pending.runId)}" data-kind="${escapeHtml(opt.kind)}">
            Escolher: ${escapeHtml(PLAN_OPTION_LABELS[opt.kind] || opt.kind)}
          </button>
        </div>
      `,
      )
      .join('');

    modalOptions.querySelectorAll('.btn-choose-resolution').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ctx = getCtx();
        await apiFetch(`/v1/families/${ctx.familyId}/plan-runs/${btn.dataset.run}/resolve`, {
          method: 'POST',
          body: JSON.stringify({ optionKind: btn.dataset.kind }),
        });
        modal.classList.add('hidden');
        await loadPlan();
        if (onPlanChanged) await onPlanChanged();
      });
    });
  }

  async function loadPlan() {
    const ctx = getCtx();
    if (!ctx) return;
    const data = await apiFetch(`/v1/families/${ctx.familyId}/plan?reference_date=${ctx.referenceDate}`);

    const g = data.guardians[0];
    medSummary.innerHTML = g
      ? `<strong>Semana ${data.weekStartDate} a ${data.weekEndDate} · Mediação compartilhada:</strong> ${g.plannedMediationMinutesThisWeek} / ${g.weeklyMediationMinutesCap} min`
      : '';

    plansGrid.innerHTML = data.students
      .map((st) => {
        const blocks = st.activePlan?.blocks || [];
        const weekBlocks = blocks.slice(0, 14);
        return `
          <article class="card">
            <div class="section-header" style="margin-bottom:0.5rem">
              <h3>${escapeHtml(st.displayName)} (${st.gradeLevel}º ano)</h3>
              <span class="pill">${st.activePlan ? `Plano v${st.activePlan.version}` : 'Sem plano ativo'}</span>
            </div>
            ${
              weekBlocks.length === 0
                ? '<p class="muted">Nenhum bloco agendado no momento.</p>'
                : `<ul class="actions-list">
                    ${weekBlocks
                      .map(
                        (b) => `
                        <li style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
                          <span>
                            <strong>${escapeHtml(b.scheduledDate)}</strong> · ${escapeHtml(BLOCK_TYPE_LABEL[b.blockType] || b.blockType)}${b.skillTitle || b.skillKey ? `: ${escapeHtml(b.skillTitle || b.skillKey)}` : ''}
                          </span>
                          <span style="display:inline-flex;gap:0.35rem;align-items:center;">
                            <span class="pill ${b.completed ? 'ok' : ''}">${b.completed ? 'Concluído' : `${b.plannedMinutes} min`}</span>
                            ${
                              b.skillKey && onOpenLesson
                                ? `<button type="button" class="btn-secondary btn-open-plan-lesson" data-st="${escapeHtml(st.studentId)}" data-skill="${escapeHtml(b.skillKey)}" style="padding:0.2rem 0.55rem;font-size:0.78rem;">Abrir aula →</button>`
                                : ''
                            }
                          </span>
                        </li>
                      `,
                      )
                      .join('')}
                  </ul>`
            }
          </article>
        `;
      })
      .join('');

    plansGrid.querySelectorAll('.btn-open-plan-lesson').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (onOpenLesson) onOpenLesson(btn.dataset.st, btn.dataset.skill);
      });
    });

    calList.innerHTML =
      data.calendarEvents.length === 0
        ? '<p class="muted">Nenhuma folga declarada.</p>'
        : `<ul class="actions-list">
            ${data.calendarEvents
              .map(
                (ev) => `
                <li>
                  <div>
                    <strong>${escapeHtml(CALENDAR_KIND_LABELS[ev.kind] || ev.kind)}</strong> (${escapeHtml(ev.dateFrom)} a ${escapeHtml(ev.dateTo)})
                    ${ev.cancelled ? '<span class="pill">Cancelada</span>' : ''}
                  </div>
                  ${
                    ev.cancelled
                      ? ''
                      : `<button type="button" class="btn-secondary btn-cancel-cal" data-ev="${ev.eventId}" style="margin-top:0.35rem">Cancelar folga</button>`
                  }
                </li>
              `,
              )
              .join('')}
          </ul>`;

    calList.querySelectorAll('.btn-cancel-cal').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await apiFetch(`/v1/families/${ctx.familyId}/calendar-events`, {
          method: 'POST',
          body: JSON.stringify({ action: 'CANCEL', cancelsEventId: btn.dataset.ev }),
        });
        await loadPlan();
        if (onPlanChanged) await onPlanChanged();
      });
    });

    renderResolutionModal(data);
  }

  calForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ctx = getCtx();
    const fd = new FormData(calForm);
    const studentId = calStudentSelect.value || null;
    await apiFetch(`/v1/families/${ctx.familyId}/calendar-events`, {
      method: 'POST',
      body: JSON.stringify({
        action: 'ADD',
        studentId,
        kind: String(fd.get('kind')),
        dateFrom: String(fd.get('dateFrom')),
        dateTo: String(fd.get('dateTo')),
      }),
    });
    await loadPlan();
    if (onPlanChanged) await onPlanChanged();
  });

  return { loadPlan };
}
