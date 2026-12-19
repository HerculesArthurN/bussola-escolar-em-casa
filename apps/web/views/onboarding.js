export function initOnboardingView({ onFamilyCreated, onResetDemo }) {
  const container = document.getElementById('onboarding-students-list');
  const form = document.getElementById('onboarding-form');
  const feedback = document.getElementById('onboarding-feedback');
  const addBtn = document.getElementById('btn-add-student-row');
  const demoBtn = document.getElementById('btn-reset-demo');

  let rowCounter = 0;

  function addStudentRow(defaults = {}) {
    rowCounter += 1;
    const idx = rowCounter;
    const div = document.createElement('div');
    div.className = 'student-row-card';
    div.dataset.rowIdx = String(idx);
    div.innerHTML = `
      <div class="section-header" style="margin-bottom:0.5rem">
        <strong>Estudante #${idx}</strong>
        <button type="button" class="btn-secondary btn-remove-student">Remover</button>
      </div>
      <div class="split-layout">
        <label>
          Nome
          <input type="text" name="displayName" maxlength="40" required value="${defaults.displayName || ''}" placeholder="Ex.: Sofia" />
        </label>
        <label>
          Data de nascimento
          <input type="date" name="birthDate" required value="${defaults.birthDate || '2018-05-15'}" />
        </label>
        <label>
          Série (Ano)
          <select name="gradeLevel" required>
            <option value="1">1º ano (Fund. I)</option>
            <option value="2">2º ano (Fund. I)</option>
            <option value="3" selected>3º ano (Fund. I)</option>
            <option value="4">4º ano (Fund. I)</option>
            <option value="5">5º ano (Fund. I)</option>
            <option value="6">6º ano (Fund. II)</option>
            <option value="7">7º ano (Fund. II)</option>
            <option value="8">8º ano (Fund. II)</option>
            <option value="9">9º ano (Fund. II)</option>
            <option value="10">1º ano (Ensino Médio)</option>
            <option value="11">2º ano (Ensino Médio)</option>
            <option value="12">3º ano (Ensino Médio)</option>
          </select>
        </label>
        <label>
          Modalidade
          <select name="mode" required>
            <option value="FULL_HOMESCHOOL">Homeschooling Integral</option>
            <option value="SCHOOL_COMPLEMENT">Contraturno Escolar</option>
          </select>
        </label>
      </div>
      <div class="checkbox-row">
        <label><input type="checkbox" name="prefFontLarge" /> Fonte ampliada na interface</label>
        <label><input type="checkbox" name="prefHighContrast" /> Alto contraste</label>
        <label><input type="checkbox" name="prefAudioRead" /> Leitura em áudio dos enunciados</label>
      </div>
    `;
    div.querySelector('.btn-remove-student').addEventListener('click', () => {
      if (container.children.length > 1) {
        div.remove();
      }
    });
    container.appendChild(div);
  }

  addStudentRow({ displayName: 'Sofia', birthDate: '2018-05-15' });

  addBtn.addEventListener('click', () => addStudentRow());
  demoBtn.addEventListener('click', () => {
    void onResetDemo();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    feedback.textContent = 'Salvando cadastro e registrando consentimento LGPD/ECA...';
    feedback.className = 'muted';

    try {
      const fd = new FormData(form);
      const consentAccepted = form.querySelector('input[name="consentAccepted"]').checked;
      const weeklyMediationMinutes = Number(fd.get('weeklyMediationMinutes'));
      const students = [...container.querySelectorAll('.student-row-card')].map((row) => ({
        displayName: row.querySelector('input[name="displayName"]').value.trim(),
        birthDate: row.querySelector('input[name="birthDate"]').value,
        gradeLevel: Number(row.querySelector('select[name="gradeLevel"]').value),
        mode: row.querySelector('select[name="mode"]').value,
        accessibilityPrefs: {
          fontScale: row.querySelector('input[name="prefFontLarge"]').checked ? 1.25 : 1.0,
          highContrast: row.querySelector('input[name="prefHighContrast"]').checked,
          audioReadAloud: row.querySelector('input[name="prefAudioRead"]').checked,
        },
      }));

      const res = await fetch('/v1/families', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          weeklyMediationMinutes,
          consent: {
            accepted: consentAccepted,
            policyVersion: '2026.1',
            scopes: ['CORE'],
          },
          students,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || `HTTP ${res.status}`);
      }

      feedback.textContent = `Família cadastrada! Consentimento registrado em ${data.consentRecordedAt.slice(0, 10)}.`;
      feedback.className = 'pill ok';
      await onFamilyCreated(data);
    } catch (err) {
      feedback.textContent = err instanceof Error ? err.message : 'Erro ao cadastrar família';
      feedback.className = 'pill red';
    }
  });
}
