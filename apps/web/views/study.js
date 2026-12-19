import { enqueueOfflineEvent, flushOfflineQueue } from '../offline-queue.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderLessonMarkdown(md) {
  const escaped = escapeHtml(md);
  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inList = false;

  const formatInline = (text) =>
    text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      continue;
    }
    if (line.startsWith('## ')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<h4>${formatInline(line.slice(3))}</h4>`);
      continue;
    }
    if (line.startsWith('### ')) {
      if (inList) { out.push('</ul>'); inList = false; }
      out.push(`<h5>${formatInline(line.slice(4))}</h5>`);
      continue;
    }
    if (line.startsWith('- ')) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${formatInline(line.slice(2))}</li>`);
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    out.push(`<p>${formatInline(line)}</p>`);
  }
  if (inList) out.push('</ul>');
  return out.join('');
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

function friendlySubject(code) {
  return SUBJECT_NAMES[code] || code;
}

export function initStudyView({ getCtx, apiFetch, statePill, onAfterSync, onOpenMaterial }) {
  const studentSelect = document.getElementById('study-student-select');
  const contextSelect = document.getElementById('study-context-select');
  const skillsContainer = document.getElementById('study-skills-list');
  const runnerContainer = document.getElementById('study-runner');

  let allSkills = [];
  let currentStudentId = null;
  let subjectFilter = 'ALL'; // ALL | PORTUGUES | MATEMATICA | RING_2
  let gradeFilter = 'STUDENT'; // STUDENT | ALL
  let selectedSkillKey = null;
  let currentStep = 'LEARN'; // LEARN | PRACTICE | CHECKPOINT
  let currentLessonData = null;

  let currentItems = [];
  let currentIdx = 0;
  let itemStartMs = Date.now();
  let sessionId = crypto.randomUUID();
  let assessmentId = crypto.randomUUID();
  let assessmentOpened = false;

  function stopSpeech() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  function speakText(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.lang = 'pt-BR';
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
  }

  function getFilteredSkills() {
    const ctx = getCtx();
    const student = ctx?.students?.find((s) => s.id === currentStudentId);
    const studentGrade = student?.gradeLevel ?? null;

    return allSkills.filter((sk) => {
      if (subjectFilter === 'PORTUGUES' && sk.subject !== 'PORTUGUES') return false;
      if (subjectFilter === 'MATEMATICA' && sk.subject !== 'MATEMATICA') return false;
      if (subjectFilter === 'RING_2' && sk.defaultRing !== 'RING_2') return false;
      if (gradeFilter === 'STUDENT' && studentGrade !== null) {
        if (sk.defaultRing === 'RING_2' && subjectFilter !== 'RING_2') return false;
        if (sk.targetGrade > studentGrade) return false;
      }
      return true;
    });
  }

  function findNextSkillKey(afterSkillKey) {
    const list = getFilteredSkills();
    const idx = list.findIndex((s) => s.skillKey === afterSkillKey);
    if (idx >= 0) {
      for (let i = idx + 1; i < list.length; i++) {
        if (list[i].isUnlocked) return list[i].skillKey;
      }
    }
    return list.find((s) => s.isUnlocked && s.masteryState !== 'CONSOLIDATED')?.skillKey || list[0]?.skillKey || null;
  }

  function findAdjacentSkills(skillKey) {
    const list = getFilteredSkills();
    const idx = list.findIndex((s) => s.skillKey === skillKey);
    return {
      prevKey: idx > 0 ? list[idx - 1].skillKey : null,
      nextKey: idx >= 0 && idx < list.length - 1 ? list[idx + 1].skillKey : null,
    };
  }

  function renderTrail() {
    const filtered = getFilteredSkills();
    const completed = filtered.filter((s) => s.masteryState === 'CONSOLIDATED').length;
    const readCount = filtered.filter((s) => s.lessonCompleted).length;
    const pct = filtered.length > 0 ? Math.round((Math.max(completed, readCount) / filtered.length) * 100) : 0;

    skillsContainer.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:0.5rem;">
        <h3 style="margin:0;color:var(--primary);">Caminho de Aprendizado</h3>
        <span class="muted" style="font-size:0.78rem;">${readCount} lida(s) · ${completed}/${filtered.length}</span>
      </div>
      <div class="progress-bar-track" style="margin-bottom:0.85rem;">
        <div class="progress-bar-fill" style="width:${pct}%;"></div>
      </div>

      <div class="trail-filters" aria-label="Filtrar por disciplina">
        <button type="button" class="filter-chip ${subjectFilter === 'ALL' ? 'active' : ''}" data-subj="ALL">Todas</button>
        <button type="button" class="filter-chip ${subjectFilter === 'PORTUGUES' ? 'active' : ''}" data-subj="PORTUGUES">Português</button>
        <button type="button" class="filter-chip ${subjectFilter === 'MATEMATICA' ? 'active' : ''}" data-subj="MATEMATICA">Matemática</button>
        <button type="button" class="filter-chip ${subjectFilter === 'RING_2' ? 'active' : ''}" data-subj="RING_2">Anel 2</button>
      </div>
      <div style="display:flex;gap:0.35rem;margin-bottom:0.85rem;">
        <button type="button" class="filter-chip ${gradeFilter === 'STUDENT' ? 'active' : ''}" data-grade="STUDENT">Até a série do aluno</button>
        <button type="button" class="filter-chip ${gradeFilter === 'ALL' ? 'active' : ''}" data-grade="ALL">Todas as séries</button>
      </div>

      ${
        filtered.length === 0
          ? '<p class="muted">Nenhuma aula para este filtro. Experimente "Todas as séries".</p>'
          : `<div class="trail-list">
              ${filtered
                .map((sk, idx) => {
                  const isDone = sk.masteryState === 'CONSOLIDATED';
                  const isProv = sk.masteryState === 'PROVISIONAL';
                  const isRisk = sk.masteryState === 'AT_RISK';
                  const isLocked = !sk.isUnlocked;
                  const stateCls = isDone
                    ? 'done'
                    : isRisk
                      ? 'at-risk'
                      : isProv
                        ? 'provisional'
                        : sk.isUnlocked
                          ? 'unlocked'
                          : 'locked';
                  const activeCls = sk.skillKey === selectedSkillKey ? 'active' : '';
                  const dotLabel = isDone ? '✓' : isRisk ? '!' : isLocked ? '🔒' : idx + 1;
                  const humanTitle = sk.title || sk.skillKey;

                  return `
                    <div class="trail-item ${stateCls} ${activeCls}">
                      <div class="trail-dot">${dotLabel}</div>
                      <button type="button" class="trail-card-btn" data-skill="${escapeHtml(sk.skillKey)}" data-locked="${isLocked ? '1' : '0'}">
                        <span class="trail-title">${escapeHtml(humanTitle)}</span>
                        <span class="trail-meta">
                          <span>${friendlySubject(sk.subject)}</span>
                          <span>· ${sk.targetGrade}º ano</span>
                          <span>· ~${sk.estimatedMinutes || 15} min</span>
                          ${sk.lessonCompleted ? '<span class="pill ok">📖 Lida</span>' : ''}
                          ${isLocked ? '<span class="pill">Bloqueada</span>' : statePill(sk.masteryState)}
                        </span>
                      </button>
                    </div>
                  `;
                })
                .join('')}
            </div>`
      }
    `;

    skillsContainer.querySelectorAll('[data-subj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        subjectFilter = btn.dataset.subj;
        renderTrail();
      });
    });

    skillsContainer.querySelectorAll('[data-grade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        gradeFilter = btn.dataset.grade;
        renderTrail();
      });
    });

    skillsContainer.querySelectorAll('.trail-card-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const skKey = btn.dataset.skill;
        void openLesson(currentStudentId, skKey, 'LEARN');
      });
    });
  }

  function renderStepper() {
    const learnActive = currentStep === 'LEARN';
    const practiceActive = currentStep === 'PRACTICE';
    const checkActive = currentStep === 'CHECKPOINT';

    return `
      <div class="lesson-stepper" role="tablist" aria-label="Etapas da aula">
        <button type="button" class="step-pill ${learnActive ? 'active' : 'done'}" data-step="LEARN">
          1. 📖 Aprender
        </button>
        <button type="button" class="step-pill ${practiceActive ? 'active' : ''}" data-step="PRACTICE">
          2. ✏️ Praticar com apoio
        </button>
        <button type="button" class="step-pill ${checkActive ? 'active' : ''}" data-step="CHECKPOINT">
          3. 🎯 Conferir domínio
        </button>
      </div>
    `;
  }

  function bindStepperEvents() {
    runnerContainer.querySelectorAll('[data-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopSpeech();
        const step = btn.dataset.step;
        if (step === 'LEARN') {
          currentStep = 'LEARN';
          renderLearnStep();
        } else {
          void startPracticeStep(currentStudentId, selectedSkillKey, step);
        }
      });
    });
  }

  function renderLearnStep() {
    if (!currentLessonData) {
      runnerContainer.innerHTML =
        '<h3>Escolha uma aula na trilha</h3><p class="muted">Selecione um módulo à esquerda para ler a explicação passo a passo, ver exemplos resolvidos e depois praticar com apoio.</p>';
      return;
    }

    const { skill, lesson, mediationCard, relatedMaterials, practiceCount, note } = currentLessonData;
    const { prevKey, nextKey } = findAdjacentSkills(skill.skillKey);
    const lockedBanner = !skill.isUnlocked
      ? `<div class="banner banner-flex">
          <span><strong>Pré-requisito sugerido:</strong> recomendamos concluir antes as aulas anteriores da trilha.</span>
          <button type="button" id="btn-lesson-override" class="btn-secondary">Liberar manualmente (pais)</button>
        </div>`
      : '';

    const oralQ = mediationCard?.oralCheckQuestions?.[0];
    const oralFlashcard = oralQ
      ? `<div class="lesson-callout" style="margin-top:1.1rem;">
          <strong style="color:var(--primary);">Autoavaliação em voz alta</strong>
          <p style="margin:0.3rem 0 0.5rem;">${escapeHtml(oralQ.question)}</p>
          <button type="button" id="btn-reveal-oral" class="btn-secondary" style="font-size:0.82rem;padding:0.3rem 0.7rem;">👁️ Revelar resposta esperada</button>
          <div id="oral-answer-box" class="hidden" style="margin-top:0.5rem;color:var(--ok);font-size:0.93rem;">
            <strong>Resposta esperada:</strong> ${escapeHtml(oralQ.expectedAnswer)}
          </div>
        </div>`
      : '';

    const notebookBox = `
      <form id="lesson-notebook-form" class="card" style="background:var(--bg);margin-top:1.15rem;box-shadow:none;">
        <div class="section-header" style="margin-bottom:0.5rem;">
          <h4 style="margin:0;color:var(--primary);">📝 Meu Caderno nesta aula</h4>
          <label style="display:inline-flex;align-items:center;gap:0.4rem;margin:0;font-weight:600;font-size:0.86rem;cursor:pointer;">
            <input type="checkbox" name="lessonCompleted" ${note?.lessonCompleted ? 'checked' : ''} style="width:auto;" />
            Marcar aula como lida
          </label>
        </div>
        <label style="display:block;font-size:0.85rem;font-weight:600;margin-bottom:0.5rem;">
          Resumo com suas palavras (o que você aprendeu?)
          <textarea name="noteText" rows="3" placeholder="Ex.: Hoje entendi que..." style="width:100%;margin-top:0.25rem;">${escapeHtml(note?.noteText || '')}</textarea>
        </label>
        <label style="display:block;font-size:0.85rem;font-weight:600;margin-bottom:0.65rem;">
          Dúvidas para perguntar aos pais ou tutor
          <input type="text" name="questionsText" value="${escapeHtml(note?.questionsText || '')}" placeholder="Ex.: Ainda fiquei em dúvida no exemplo 2..." style="width:100%;margin-top:0.25rem;" />
        </label>
        <div style="display:flex;gap:0.65rem;align-items:center;flex-wrap:wrap;">
          <button type="submit" class="btn-secondary">Salvar anotações</button>
          <span id="notebook-feedback" class="muted"></span>
        </div>
      </form>
    `;

    const parentBox = mediationCard
      ? `<details class="parent-guide-box">
          <summary>👨‍👩‍👧 Guia rápido para pais e tutores (3 minutos)</summary>
          <div style="margin-top:0.65rem;font-size:0.93rem;">
            <p><strong>O que observar:</strong> ${escapeHtml(mediationCard.whatToMaster)}</p>
            <p><strong>Como ajudar sem dar a resposta:</strong> ${escapeHtml(mediationCard.howToHelpWithoutGivingAnswer)}</p>
            <p><strong>Quando voltar ao básico:</strong> ${escapeHtml(mediationCard.whenToSeekHelp)}</p>
          </div>
        </details>`
      : '';

    const relatedBox =
      relatedMaterials && relatedMaterials.length > 0
        ? `<div style="margin-top:1.15rem;">
            <h4 style="margin:0 0 0.45rem;color:var(--primary);">Materiais extras desta aula</h4>
            <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
              ${relatedMaterials
                .map(
                  (m) =>
                    `<button type="button" class="btn-secondary btn-open-related" data-skill="${escapeHtml(skill.skillKey)}">📄 ${escapeHtml(m.title)}</button>`,
                )
                .join('')}
            </div>
          </div>`
        : '';

    runnerContainer.innerHTML = `
      ${renderStepper()}
      ${lockedBanner}

      <div class="section-header" style="margin-bottom:0.4rem;">
        <div>
          <span class="pill" style="margin-bottom:0.35rem;">${friendlySubject(skill.subject)} · ${skill.targetGrade}º ano · ~${lesson.estimatedMinutes} min</span>
          <h2 style="margin:0.15rem 0 0;font-size:1.45rem;color:var(--primary);">${escapeHtml(lesson.title)}</h2>
        </div>
        <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
          ${'speechSynthesis' in window ? '<button type="button" id="btn-listen-lesson" class="btn-secondary">🔊 Ouvir aula</button>' : ''}
          <button type="button" id="btn-open-study-material" class="btn-secondary">📚 Abrir na Biblioteca</button>
        </div>
      </div>

      <p class="muted" style="margin-top:0.2rem;font-size:0.98rem;">${escapeHtml(lesson.summary)}</p>

      <article class="lesson-article">
        ${renderLessonMarkdown(lesson.bodyMarkdown)}
      </article>

      ${oralFlashcard}
      ${notebookBox}
      ${parentBox}
      ${relatedBox}

      <div style="margin-top:1.5rem;padding-top:1.1rem;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
        <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
          ${prevKey ? `<button type="button" id="btn-prev-lesson" class="btn-secondary">← Aula anterior</button>` : ''}
          ${nextKey ? `<button type="button" id="btn-next-lesson-footer" class="btn-secondary">Próxima aula →</button>` : ''}
        </div>
        <button type="button" id="btn-go-practice" class="btn-accent">Entendi! Ir para a Prática Guiada →</button>
      </div>
    `;

    bindStepperEvents();

    document.getElementById('btn-reveal-oral')?.addEventListener('click', (e) => {
      const box = document.getElementById('oral-answer-box');
      if (!box) return;
      const hidden = box.classList.toggle('hidden');
      e.currentTarget.textContent = hidden ? '👁️ Revelar resposta esperada' : '🙈 Esconder resposta';
    });

    document.getElementById('lesson-notebook-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const lessonCompleted = Boolean(e.currentTarget.querySelector('input[name="lessonCompleted"]')?.checked);
      const noteText = String(fd.get('noteText') || '');
      const questionsText = String(fd.get('questionsText') || '');
      const saved = await apiFetch(
        `/v1/students/${currentStudentId}/lessons/${encodeURIComponent(skill.skillKey)}/note`,
        {
          method: 'PUT',
          body: JSON.stringify({ lessonCompleted, noteText, questionsText }),
        },
      );
      currentLessonData.note = saved;
      const skObj = allSkills.find((s) => s.skillKey === skill.skillKey);
      if (skObj) skObj.lessonCompleted = saved.lessonCompleted;
      renderTrail();
      const fb = document.getElementById('notebook-feedback');
      if (fb) fb.textContent = saved.lessonCompleted ? 'Anotações salvas e aula marcada como lida!' : 'Anotações salvas!';
      if (onAfterSync) void onAfterSync();
    });

    document.getElementById('btn-prev-lesson')?.addEventListener('click', () => {
      if (prevKey) void openLesson(currentStudentId, prevKey, 'LEARN');
    });
    document.getElementById('btn-next-lesson-footer')?.addEventListener('click', () => {
      if (nextKey) void openLesson(currentStudentId, nextKey, 'LEARN');
    });

    document.getElementById('btn-listen-lesson')?.addEventListener('click', () => {
      const plain = `${lesson.title}. ${lesson.summary}. ${lesson.bodyMarkdown.replace(/[#*-]+/g, ' ')}`;
      speakText(plain);
    });

    document.getElementById('btn-open-study-material')?.addEventListener('click', () => {
      stopSpeech();
      if (onOpenMaterial) onOpenMaterial(skill.skillKey);
    });

    runnerContainer.querySelectorAll('.btn-open-related').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopSpeech();
        if (onOpenMaterial) onOpenMaterial(btn.dataset.skill);
      });
    });

    document.getElementById('btn-lesson-override')?.addEventListener('click', async () => {
      await apiFetch(`/v1/students/${currentStudentId}/gating-overrides`, {
        method: 'POST',
        body: JSON.stringify({
          skillKey: skill.skillKey,
          reason: 'Liberação manual pela família na Trilha de Estudo',
        }),
      });
      await loadStudy(currentStudentId, skill.skillKey);
    });

    document.getElementById('btn-go-practice')?.addEventListener('click', () => {
      stopSpeech();
      void startPracticeStep(currentStudentId, skill.skillKey, 'PRACTICE');
    });
  }

  async function ensureAssessmentOpened(studentId, item) {
    if (assessmentOpened) return;
    assessmentOpened = true;
    await enqueueOfflineEvent({
      event_table: 'assessment_events',
      student_id: studentId,
      payload: {
        assessment_id: assessmentId,
        event_type: 'OPENED',
        context_type: currentStep === 'CHECKPOINT' ? 'CHECKPOINT' : 'PRACTICE',
        unit_key: currentStep === 'CHECKPOINT' ? `U_${item.skillKey}` : null,
        skill_keys: [item.skillKey],
        detour_run_id: null,
        session_id: sessionId,
        curriculum_version_id: item.curriculumVersionId,
      },
    });
  }

  function renderPracticeStep(studentId) {
    const lessonTitle = currentLessonData?.lesson?.title || selectedSkillKey || 'Aula';

    if (currentItems.length === 0) {
      runnerContainer.innerHTML = `
        ${renderStepper()}
        <h3>${escapeHtml(lessonTitle)}</h3>
        <p class="muted">Nenhuma atividade disponível para esta etapa agora. Você pode reler a explicação ou avançar para a próxima aula da trilha.</p>
        <button type="button" class="btn-secondary" id="btn-back-to-learn">← Voltar para a leitura</button>
      `;
      bindStepperEvents();
      document.getElementById('btn-back-to-learn')?.addEventListener('click', () => {
        currentStep = 'LEARN';
        renderLearnStep();
      });
      return;
    }

    if (currentIdx >= currentItems.length) {
      const nextKey = findNextSkillKey(selectedSkillKey);
      runnerContainer.innerHTML = `
        ${renderStepper()}
        <div class="lesson-callout">
          <h3 style="margin:0 0 0.35rem;color:var(--ok);">Muito bem! Etapa concluída 🎉</h3>
          <p style="margin:0;">Suas respostas foram salvas com segurança. ${
            currentStep === 'PRACTICE'
              ? 'Agora você pode conferir seu domínio ou seguir para a próxima aula.'
              : 'Seu progresso foi atualizado na trilha!'
          }</p>
        </div>
        <div style="display:flex;gap:0.6rem;flex-wrap:wrap;margin-top:1rem;">
          <button type="button" class="btn-secondary" id="btn-back-to-learn">← Reler aula</button>
          ${
            currentStep === 'PRACTICE'
              ? '<button type="button" class="btn-primary" id="btn-go-checkpoint">Ir para Conferir Domínio →</button>'
              : ''
          }
          ${
            nextKey && nextKey !== selectedSkillKey
              ? '<button type="button" class="btn-accent" id="btn-next-lesson">Próxima aula da trilha →</button>'
              : ''
          }
        </div>
      `;
      bindStepperEvents();
      document.getElementById('btn-back-to-learn')?.addEventListener('click', () => {
        currentStep = 'LEARN';
        renderLearnStep();
      });
      document.getElementById('btn-go-checkpoint')?.addEventListener('click', () => {
        void startPracticeStep(studentId, selectedSkillKey, 'CHECKPOINT');
      });
      document.getElementById('btn-next-lesson')?.addEventListener('click', () => {
        void openLesson(studentId, nextKey, 'LEARN');
      });
      return;
    }

    const item = currentItems[currentIdx];
    itemStartMs = Date.now();
    const prompt = item.content?.prompt || item.content?.question || item.itemKey;

    runnerContainer.innerHTML = `
      ${renderStepper()}
      <div class="section-header" style="margin-bottom:0.4rem;">
        <div>
          <span class="muted" style="font-size:0.82rem;">${escapeHtml(lessonTitle)}</span>
          <h3 style="margin:0.1rem 0 0;">Questão ${currentIdx + 1} de ${currentItems.length}</h3>
        </div>
        <button type="button" class="btn-secondary" id="btn-back-to-learn">← Rever explicação</button>
      </div>

      <div class="study-prompt" style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.75rem;">
        <span>${escapeHtml(prompt)}</span>
        ${'speechSynthesis' in window ? '<button type="button" id="btn-read-aloud" class="btn-secondary" style="white-space:nowrap;padding:0.25rem 0.6rem;font-size:0.8rem;">🔊 Ouvir</button>' : ''}
      </div>

      <div class="checkbox-row" style="margin-bottom:0.8rem;">
        <label><input type="checkbox" id="chk-hint-used" /> Precisei de uma dica</label>
        <label><input type="checkbox" id="chk-with-help" /> Fiz com ajuda de um adulto</label>
      </div>

      <div id="study-options" class="study-options">
        ${item.options
          .map(
            (opt) =>
              `<button type="button" class="milestone-btn study-option-btn" data-opt="${escapeHtml(opt.optionKey)}">
                <span><strong>${escapeHtml(opt.optionKey)})</strong> ${escapeHtml(item.content?.options?.[opt.optionKey] || opt.label || opt.text || opt.optionKey)}</span>
              </button>`,
          )
          .join('')}
      </div>
      <p id="study-item-feedback" class="muted" style="min-height:1.4rem;margin-top:0.65rem;"></p>
    `;

    bindStepperEvents();

    document.getElementById('btn-back-to-learn')?.addEventListener('click', () => {
      stopSpeech();
      currentStep = 'LEARN';
      renderLearnStep();
    });

    document.getElementById('btn-read-aloud')?.addEventListener('click', () => {
      speakText(prompt);
    });

    runnerContainer.querySelectorAll('.study-option-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        stopSpeech();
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
            item_key: item.itemKey,
            item_revision: item.itemRevision,
            skill_key: item.skillKey,
            skill_id: item.skillId,
            curriculum_version_id: item.curriculumVersionId,
            chosen_option_key: chosenKey,
            client_is_correct: Boolean(optObj?.isCorrect),
            raw_response: { option_key: chosenKey },
            response_time_ms: responseTimeMs,
            hint_used: hintUsed,
            with_help: withHelp,
            is_offline: !navigator.onLine,
          },
        });

        const feedbackEl = document.getElementById('study-item-feedback');
        feedbackEl.innerHTML = optObj?.isCorrect
          ? `<strong style="color:var(--ok);">✓ Muito bem!</strong> ${escapeHtml(optObj.feedbackText || 'Raciocínio correto.')}`
          : `<strong style="color:var(--amber);">Quase lá!</strong> ${escapeHtml(optObj?.feedbackText || 'Vale reler a explicação da aula para fixar este ponto.')}`;

        if (currentIdx === currentItems.length - 1) {
          await enqueueOfflineEvent({
            event_table: 'assessment_events',
            student_id: studentId,
            payload: {
              assessment_id: assessmentId,
              event_type: 'CLOSED',
              context_type: currentStep === 'CHECKPOINT' ? 'CHECKPOINT' : 'PRACTICE',
              unit_key: currentStep === 'CHECKPOINT' ? `U_${item.skillKey}` : null,
              skill_keys: [item.skillKey],
              detour_run_id: null,
              session_id: sessionId,
              curriculum_version_id: item.curriculumVersionId,
            },
          });
          void flushOfflineQueue(getCtx, () => {
            if (onAfterSync) void onAfterSync();
          });
        } else if (navigator.onLine) {
          void flushOfflineQueue(getCtx, () => {
            if (onAfterSync) void onAfterSync();
          });
        }

        runnerContainer.querySelectorAll('.study-option-btn').forEach((b) => {
          b.disabled = true;
        });

        setTimeout(() => {
          currentIdx += 1;
          renderPracticeStep(studentId);
        }, 700);
      });
    });
  }

  async function startPracticeStep(studentId, skillKey, step) {
    if (!studentId || !skillKey) return;
    currentStep = step;
    if (contextSelect) contextSelect.value = step;
    sessionId = crypto.randomUUID();
    assessmentId = crypto.randomUUID();
    assessmentOpened = false;
    currentIdx = 0;

    runnerContainer.innerHTML = `${renderStepper()}<p class="muted">Preparando atividades...</p>`;
    const ctxParam = step === 'CHECKPOINT' ? 'CHECKPOINT' : 'PRACTICE';
    const data = await apiFetch(
      `/v1/students/${studentId}/next-items?context=${ctxParam}&limit=5&skill_key=${encodeURIComponent(skillKey)}`,
    );
    currentItems = data.items || [];
    renderPracticeStep(studentId);
  }

  async function openLesson(studentId, skillKey, step = 'LEARN') {
    if (!studentId || !skillKey) return;
    stopSpeech();
    currentStudentId = studentId;
    selectedSkillKey = skillKey;
    currentStep = step;
    renderTrail();

    runnerContainer.innerHTML = '<p class="muted">Carregando aula didática...</p>';
    currentLessonData = await apiFetch(
      `/v1/students/${studentId}/lessons/${encodeURIComponent(skillKey)}`,
    );
    if (step === 'LEARN') {
      renderLearnStep();
    } else {
      await startPracticeStep(studentId, skillKey, step);
    }
  }

  async function loadStudy(studentId, forceSkillKey = null) {
    if (!studentId) return;
    currentStudentId = studentId;
    if (studentSelect && studentSelect.value !== studentId) {
      studentSelect.value = studentId;
    }

    const res = await apiFetch(`/v1/students/${studentId}/skills`);
    allSkills = res.skills || [];

    const targetKey =
      forceSkillKey ||
      (selectedSkillKey && allSkills.some((s) => s.skillKey === selectedSkillKey)
        ? selectedSkillKey
        : findNextSkillKey(null));

    selectedSkillKey = targetKey;
    renderTrail();

    if (targetKey) {
      await openLesson(studentId, targetKey, 'LEARN');
    } else {
      currentLessonData = null;
      renderLearnStep();
    }
  }

  studentSelect?.addEventListener('change', (e) => {
    selectedSkillKey = null;
    void loadStudy(e.target.value, null);
  });

  return { loadStudy, openLesson };
}
