function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderSafeMarkdown(md) {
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
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h4 style="margin:0.85rem 0 0.35rem;">${formatInline(line.slice(3))}</h4>`);
      continue;
    }
    if (line.startsWith('- ')) {
      if (!inList) {
        out.push('<ul style="margin:0.25rem 0 0.5rem 1.25rem;">');
        inList = true;
      }
      out.push(`<li>${formatInline(line.slice(2))}</li>`);
      continue;
    }
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    out.push(`<p style="margin:0.35rem 0;">${formatInline(line)}</p>`);
  }
  if (inList) out.push('</ul>');
  return out.join('');
}

const AUDIENCE_LABEL = {
  STUDENT: 'Aluno',
  PARENT: 'Pais',
  TEACHER: 'Professor/Tutor',
  ALL: 'Todos',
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
  GERAL: 'Geral',
};

const TYPE_LABEL = {
  STUDY_GUIDE: 'Guia de estudo',
  READING_TEXT: 'Texto de leitura',
  WORKED_EXAMPLES: 'Exemplos resolvidos',
  PARENT_GUIDE: 'Guia dos pais',
  TEACHER_PLAN: 'Plano de aula',
  EXTERNAL_LINK: 'Portal externo',
  BOOK_RECOMMENDATION: 'Indicação de leitura',
};

export function initLibraryView({ getCtx, apiFetch }) {
  const audienceEl = document.getElementById('library-audience');
  const subjectEl = document.getElementById('library-subject');
  const gradeEl = document.getElementById('library-grade');
  const typeEl = document.getElementById('library-type');
  const searchEl = document.getElementById('library-search');
  const listEl = document.getElementById('library-list');
  const readerEl = document.getElementById('library-reader');
  const createForm = document.getElementById('library-create-form');
  const createFeedback = document.getElementById('library-create-feedback');

  let cachedMaterials = [];
  let activeSkillFilter = null;

  function renderReader(mat) {
    if (!readerEl) return;
    if (!mat) {
      readerEl.innerHTML =
        '<h3>Leitor Didático</h3><p class="muted">Selecione um material ao lado para ler o guia completo, ver exemplos comentados ou abrir a referência.</p>';
      return;
    }

    const safeUrl =
      mat.externalUrl && /^https?:\/\//i.test(mat.externalUrl) ? mat.externalUrl : null;

    readerEl.innerHTML = `
      <div class="section-header" style="margin-bottom:0.4rem;">
        <h3 style="margin:0;">${escapeHtml(mat.title)}</h3>
        <span class="pill ${mat.isOfficial ? 'ok' : 'amber'}">${mat.isOfficial ? 'Acervo oficial' : 'Da família'}</span>
      </div>
      <div class="muted" style="font-size:0.85rem;margin-bottom:0.65rem;">
        ${AUDIENCE_LABEL[mat.audience] || mat.audience} ·
        ${TYPE_LABEL[mat.materialType] || mat.materialType} ·
        ${escapeHtml(SUBJECT_NAMES[mat.subject] || mat.subject)}
        ${mat.targetGrade ? ` · ${mat.targetGrade}º ano` : ''}
        · ~${mat.estimatedMinutes} min
      </div>
      <div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.85rem;">
        ${
          safeUrl
            ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn-primary" style="text-decoration:none;display:inline-block;padding:0.4rem 0.75rem;border-radius:8px;font-size:0.85rem;">Abrir fonte externa ↗</a>`
            : ''
        }
        <button type="button" id="btn-print-material" class="btn-secondary">Imprimir / PDF</button>
        ${
          !mat.isOfficial
            ? `<button type="button" id="btn-delete-material" class="btn-secondary" style="color:var(--red);">Excluir</button>`
            : ''
        }
      </div>
      <p style="font-weight:600;margin:0.25rem 0 0.75rem;">${escapeHtml(mat.summary)}</p>
      <div class="library-body" style="border-top:1px solid var(--border);padding-top:0.75rem;">
        ${renderSafeMarkdown(mat.bodyMarkdown)}
      </div>
    `;

    document.getElementById('btn-print-material')?.addEventListener('click', () => {
      const win = window.open('', '_blank');
      if (!win) {
        window.print();
        return;
      }
      win.document.write(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>${escapeHtml(mat.title)}</title>
        <style>body{font-family:system-ui,sans-serif;max-width:780px;margin:2rem auto;padding:0 1rem;color:#16202a;line-height:1.6}
        @media print{.no-print{display:none}}</style></head><body>
        <div class="no-print"><button onclick="window.print()">Imprimir / Salvar PDF</button></div>
        <h1>${escapeHtml(mat.title)}</h1>
        <p><strong>Resumo:</strong> ${escapeHtml(mat.summary)}</p>
        ${renderSafeMarkdown(mat.bodyMarkdown)}
        ${safeUrl ? `<p><strong>Fonte:</strong> <a href="${escapeHtml(safeUrl)}">${escapeHtml(safeUrl)}</a></p>` : ''}
        </body></html>`);
      win.document.close();
      win.focus();
    });

    document.getElementById('btn-delete-material')?.addEventListener('click', async () => {
      await apiFetch(`/v1/materials/${mat.id}`, { method: 'DELETE' });
      await loadLibrary();
    });
  }

  function renderList(materials, autoSelectFirst = false) {
    if (!listEl) return;
    if (materials.length === 0) {
      listEl.innerHTML =
        '<h3>Acervo (0)</h3><p class="muted">Nenhum material encontrado com esses filtros.</p>';
      renderReader(null);
      return;
    }

    const skillBanner = activeSkillFilter
      ? `<div style="margin-bottom:0.5rem;display:flex;justify-content:space-between;align-items:center;">
          <span class="pill">Filtrado pela aula selecionada</span>
          <button type="button" id="btn-clear-skill-filter" class="btn-secondary">Ver todos</button>
        </div>`
      : '';

    listEl.innerHTML = `
      <h3 style="margin-top:0;">Acervo (${materials.length})</h3>
      ${skillBanner}
      <div style="display:grid;gap:0.45rem;max-height:520px;overflow-y:auto;padding-right:0.2rem;">
        ${materials
          .map(
            (m) => `
          <button type="button" class="milestone-btn library-item-btn" data-id="${m.id}" style="flex-direction:column;align-items:flex-start;gap:0.2rem;text-align:left;">
            <strong>${escapeHtml(m.title)}</strong>
            <span class="muted" style="font-size:0.8rem;">
              ${AUDIENCE_LABEL[m.audience] || m.audience} · ${TYPE_LABEL[m.materialType] || m.materialType}
              ${m.targetGrade ? ` · ${m.targetGrade}º ano` : ''}
              ${m.isOfficial ? '' : ' · Da família'}
            </span>
          </button>
        `,
          )
          .join('')}
      </div>
    `;

    document.getElementById('btn-clear-skill-filter')?.addEventListener('click', () => {
      activeSkillFilter = null;
      void loadLibrary();
    });

    listEl.querySelectorAll('.library-item-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mat = cachedMaterials.find((x) => x.id === btn.dataset.id);
        renderReader(mat || null);
      });
    });

    if (autoSelectFirst && materials[0]) {
      renderReader(materials[0]);
    }
  }

  async function loadLibrary({ autoSelectFirst = false } = {}) {
    if (!getCtx()) return;
    const params = new URLSearchParams();
    if (audienceEl?.value) params.set('audience', audienceEl.value);
    if (subjectEl?.value) params.set('subject', subjectEl.value);
    if (gradeEl?.value) params.set('grade', gradeEl.value);
    if (typeEl?.value) params.set('type', typeEl.value);
    if (searchEl?.value?.trim()) params.set('q', searchEl.value.trim());
    if (activeSkillFilter) params.set('skill_key', activeSkillFilter);

    const qs = params.toString();
    const res = await apiFetch(`/v1/materials${qs ? `?${qs}` : ''}`);
    cachedMaterials = res.materials || [];
    renderList(cachedMaterials, autoSelectFirst);
  }

  for (const el of [audienceEl, subjectEl, gradeEl, typeEl]) {
    el?.addEventListener('change', () => {
      activeSkillFilter = null;
      void loadLibrary();
    });
  }

  let searchTimer = null;
  searchEl?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void loadLibrary();
    }, 200);
  });

  createForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(createForm);
    const gradeRaw = String(fd.get('targetGrade') || '').trim();
    const externalUrlRaw = String(fd.get('externalUrl') || '').trim();
    const skillKeyRaw = String(fd.get('skillKey') || '').trim();
    try {
      await apiFetch('/v1/materials', {
        method: 'POST',
        body: JSON.stringify({
          title: String(fd.get('title') || ''),
          summary: String(fd.get('summary') || ''),
          bodyMarkdown: String(fd.get('bodyMarkdown') || ''),
          subject: String(fd.get('subject') || 'GERAL'),
          audience: String(fd.get('audience') || 'ALL'),
          materialType: String(fd.get('materialType') || 'STUDY_GUIDE'),
          targetGrade: gradeRaw ? Number(gradeRaw) : null,
          externalUrl: externalUrlRaw || null,
          skillKey: skillKeyRaw || null,
        }),
      });
      createForm.reset();
      if (createFeedback) createFeedback.textContent = 'Material adicionado ao acervo da família!';
      activeSkillFilter = null;
      await loadLibrary({ autoSelectFirst: true });
    } catch (err) {
      if (createFeedback) createFeedback.textContent = `Erro: ${err.message}`;
    }
  });

  return {
    loadLibrary,
    async openForSkill(skillKey) {
      activeSkillFilter = skillKey || null;
      if (audienceEl) audienceEl.value = '';
      if (subjectEl) subjectEl.value = '';
      if (gradeEl) gradeEl.value = '';
      if (typeEl) typeEl.value = '';
      if (searchEl) searchEl.value = '';
      await loadLibrary({ autoSelectFirst: true });
    },
  };
}
