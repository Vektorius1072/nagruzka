'use strict';
const fs = require('fs');
const vm = require('vm');

function page() {
  const calls = [];
  const controls = { 'form': {}, '#previewCancel': {}, '#previewAccept': {}, '#previewError': {} };
  const dialog = {
    open: false, innerHTML: '',
    classList: { add() {}, remove() {} },
    setAttribute() {}, removeAttribute() {}, addEventListener() {},
    querySelector: (selector) => controls[selector],
    showModal() { this.open = true; }, close() { this.open = false; },
  };
  const preview = {
    before: { group_name: 'Группа <А>', expected: 120, target: 144, deficit: 24 },
    after: { expected: 138, target: 144, deficit: 6, until: '2027-05-31' },
    covered_hours: 18,
    changes: [{
      label: 'Замена педагога',
      before: { date: '2027-02-11', start_time: '10:00', teacher_name: 'Педагог А', hours: 2 },
      after: { date: '2027-02-11', start_time: '10:00', teacher_name: 'Педагог Б', hours: 2 },
    }],
    teacher_weeks: [{
      teacher_name: 'Педагог Б', week_start: '2027-02-08', before: 12, after: 14, delta: 2, max_hours: 18,
    }],
    version: 'test-current-preview',
  };
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8').split('/* ---------- запуск ---------- */')[0];
  const context = vm.createContext({
    window: { addEventListener() {} },
    document: { querySelector: () => dialog },
    location: { hash: '#/recs' },
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      return opts.method === 'POST'
        ? { ok: false, status: 409, json: async () => ({ error: 'Последствия изменились. Откройте предпросмотр заново.' }) }
        : { ok: true, status: 200, json: async () => preview };
    },
  });
  vm.runInContext(source + "\nstate.user = { role: 'admin' };", context);
  return { calls, dialog, controls, context };
}

test('открытие предпросмотра не отправляет POST; последствия читаются до подтверждения', async () => {
  const { calls, dialog, controls, context } = page();
  await vm.runInContext('openRecommendationPreview(7)', context);
  expect(dialog.open).toBe(true);
  expect(dialog.innerHTML).toContain('120 → 138 ч.');
  expect(dialog.innerHTML).toContain('24 → 6 ч.');
  expect(dialog.innerHTML).toContain('12 → 14 ч. (+2)');
  expect(dialog.innerHTML).toContain('Группа &lt;А&gt;');
  expect(calls.map((x) => x.opts.method)).toEqual(['GET']);
  await controls.form.onsubmit({ preventDefault() {} });
  expect(calls.map((x) => x.opts.method)).toEqual(['GET', 'POST']);
  expect(JSON.parse(calls[1].opts.body)).toEqual({ preview_version: 'test-current-preview' });
  expect(dialog.open).toBe(true);
  expect(controls['#previewAccept'].disabled).toBe(true);
  expect(controls['#previewError'].textContent).toMatch(/Последствия изменились/);
});
