const PREF_KEY = 'bussola_a11y_prefs';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const TELEMETRY_LABELS = {
  attempt_submitted: 'Atividades respondidas',
  checkpoint_completed: 'Checkpoints concluídos',
  review_completed: 'Revisões concluídas',
  mastery_state_changed: 'Avanços de domínio',
  detour_started: 'Reforços iniciados',
  detour_finished: 'Reforços concluídos',
  plan_recalculated: 'Planos recalculados',
  plan_infeasible_option_chosen: 'Ajustes de prazo escolhidos',
  dashboard_opened: 'Aberturas do painel',
  action_clicked: 'Ações acionadas',
  alert_emitted: 'Alertas emitidos',
  session_planned: 'Sessões planejadas',
  session_completed: 'Sessões concluídas',
  day_off_declared: 'Folgas registradas',
  oral_check_recorded: 'Verificações orais',
  sync_completed: 'Sincronizações',
  rum_metric: 'Métricas de desempenho',
};

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
  } catch {
    return {};
  }
}

function applyPrefs(prefs) {
  document.body.classList.toggle('dyslexia-mode', Boolean(prefs.dyslexia));
  document.body.classList.toggle('high-contrast', Boolean(prefs.highContrast));
  document.body.classList.toggle('focus-mode', Boolean(prefs.focusMode));
}

export function initSettingsView({ getCtx, setChildMode, exitChildMode, apiFetch, onStudentErased }) {
  const chkDyslexia = document.getElementById('a11y-dyslexia');
  const chkContrast = document.getElementById('a11y-contrast');
  const chkFocus = document.getElementById('a11y-focus');

  const pinSetForm = document.getElementById('settings-pin-set-form');
  const pinSetFeedback = document.getElementById('settings-pin-set-feedback');
  const pinLoginForm = document.getElementById('settings-pin-login-form');
  const pinLoginFeedback = document.getElementById('settings-pin-login-feedback');
  const childBanner = document.getElementById('child-mode-banner');
  const exitChildBtn = document.getElementById('btn-exit-child-mode');

  const telemetryBtn = document.getElementById('btn-refresh-telemetry');
  const telemetryBox = document.getElementById('settings-telemetry-box');

  const eraseForm = document.getElementById('settings-lgpd-erase-form');
  const eraseFeedback = document.getElementById('settings-lgpd-feedback');

  const prefs = loadPrefs();
  applyPrefs(prefs);
  if (chkDyslexia) chkDyslexia.checked = Boolean(prefs.dyslexia);
  if (chkContrast) chkContrast.checked = Boolean(prefs.highContrast);
  if (chkFocus) chkFocus.checked = Boolean(prefs.focusMode);

  const syncPrefs = () => {
    const next = {
      dyslexia: Boolean(chkDyslexia?.checked),
      highContrast: Boolean(chkContrast?.checked),
      focusMode: Boolean(chkFocus?.checked),
    };
    localStorage.setItem(PREF_KEY, JSON.stringify(next));
    applyPrefs(next);
  };

  chkDyslexia?.addEventListener('change', syncPrefs);
  chkContrast?.addEventListener('change', syncPrefs);
  chkFocus?.addEventListener('change', syncPrefs);

  pinSetForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(pinSetForm);
    const studentId = String(fd.get('studentId') || '');
    const pin = String(fd.get('pin') || '').trim();
    if (!studentId) return;
    try {
      await apiFetch(`/v1/students/${studentId}/pin`, {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      pinSetFeedback.textContent = 'PIN infantil salvo com sucesso!';
      pinSetForm.reset();
    } catch (err) {
      pinSetFeedback.textContent = `Erro: ${err.message}`;
    }
  });

  pinLoginForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ctx = getCtx();
    const fd = new FormData(pinLoginForm);
    const studentId = String(fd.get('studentId') || '');
    const pin = String(fd.get('pin') || '').trim();
    if (!ctx || !studentId) return;
    try {
      const res = await fetch('/v1/auth/child-pin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ familyId: ctx.familyId, studentId, pin }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      setChildMode(body.token, studentId);
      childBanner?.classList.remove('hidden');
      pinLoginFeedback.textContent = 'Modo Estudante ativado (JWT escopado).';
      pinLoginForm.reset();
    } catch (err) {
      pinLoginFeedback.textContent = `Erro: ${err.message}`;
    }
  });

  exitChildBtn?.addEventListener('click', () => {
    exitChildMode();
    childBanner?.classList.add('hidden');
    if (pinLoginFeedback) pinLoginFeedback.textContent = 'Voltou ao modo Responsável.';
  });

  async function loadTelemetry() {
    const ctx = getCtx();
    if (!ctx || !telemetryBox) return;
    try {
      const sum = await apiFetch(`/v1/families/${ctx.familyId}/telemetry/summary`);
      const entries = Object.entries(sum.countsByEvent || {});
      telemetryBox.innerHTML =
        entries.length === 0
          ? '<p class="muted">Nenhum evento registrado ainda.</p>'
          : `<p style="margin:0 0 0.4rem;"><strong>Total:</strong> ${sum.totalEvents} evento(s)</p>
             <div style="display:flex;flex-wrap:wrap;gap:0.4rem;">
               ${entries.map(([k, v]) => `<span class="pill">${escapeHtml(TELEMETRY_LABELS[k] || k)}: ${Number(v)}</span>`).join('')}
             </div>`;
    } catch (err) {
      telemetryBox.innerHTML = `<p class="muted">Não disponível no modo atual (${escapeHtml(err.message)}).</p>`;
    }
  }

  telemetryBtn?.addEventListener('click', () => {
    void loadTelemetry();
  });

  eraseForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(eraseForm);
    const studentId = String(fd.get('studentId') || '');
    if (!studentId) return;
    try {
      const res = await apiFetch(`/v1/students/${studentId}`, { method: 'DELETE' });
      eraseFeedback.textContent = `Perfil excluído (LGPD) e chave destruída: ${res.keyRef}`;
      eraseForm.reset();
      if (onStudentErased) await onStudentErased(studentId);
    } catch (err) {
      eraseFeedback.textContent = `Erro: ${err.message}`;
    }
  });

  return {
    loadSettings: loadTelemetry,
  };
}
