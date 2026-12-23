(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const fields = [...el('record').querySelectorAll('textarea')];
  const visits = {
    'DEMO-001': {
      name: '模拟甲', gender: '男', age: '24岁', marriage: '未婚', weight: '65 kg',
      status: '复诊', time: '2026-10-12 08:03', onset: '', disposition: '',
      services: '未开立', notes: ''
    },
    'DEMO-002': {
      name: '模拟乙', gender: '女', age: '36岁', marriage: '已婚', weight: '53 kg',
      status: '初诊', time: '2026-10-12 08:15', onset: '', disposition: '',
      services: '未开立', notes: ''
    },
    'DEMO-003': {
      name: '示例丙', gender: '女', age: '28岁', marriage: '未婚', weight: '59 kg',
      status: '复诊', time: '2026-10-12 08:34', onset: '2026-09-12', disposition: '离院',
      services: '视力检查（普通）　　2　单眼', notes: '以上均为演示记录。'
    }
  };
  const completed = {
    chief: '双眼看远模糊 1 个月。',
    present: '1 个月前出现双眼看远模糊，近距离阅读无明显不适。自述无眼痛、畏光，今日复诊。',
    past: '自述有近视史，平时佩戴框架眼镜。',
    allergy: '患者否认已知药物过敏史。',
    exam: '裸眼视力　右眼 0.5，左眼 0.6。\n眼压　右眼 16 mmHg，左眼 15 mmHg。\n双眼结膜无明显充血，角膜透明。',
    tests: '验光记录　右眼 −1.50 DS，左眼 −1.25 DS。\n双眼矫正视力均为 1.0。',
    diagnosis: '双眼近视（模拟记录）',
    plan: '已完成视力检查及验光，记录检查结果。'
  };
  const drafts = new Map();
  const initial = id => Object.fromEntries(fields.map(field =>
    [field.id, id === 'DEMO-003' ? completed[field.id] : '']));
  const snapshot = () => Object.fromEntries(fields.map(field => [field.id, field.value]));
  const storageKey = id => 'clinic-lab:simulator:1:' + id;
  let visit = '';
  let magnification = 100;

  // 只有点击暂存才使用当前标签页的会话存储。禁用本地存储时仍可在内存中切换患者。
  function loadDraft(id) {
    const values = initial(id);
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey(id)));
      if (saved && Object.keys(values).every(key => typeof saved[key] === 'string')) {
        return { values: saved, message: '已恢复本窗口暂存' };
      }
    } catch { /* 当前窗口不提供会话存储 */ }
    return { values, message: '仅保留在本窗口' };
  }
  function fit(field) {
    field.style.height = 'auto';
    if (field.scrollHeight > field.clientHeight) {
      field.style.height = (field.scrollHeight + field.offsetHeight - field.clientHeight + 1) + 'px';
    }
  }
  function fitAll() { fields.forEach(fit); }
  function updateCount() {
    el('summary').textContent = '已填写 ' + fields.filter(field => field.value.trim()).length + ' / ' + fields.length + ' 项';
  }
  function showVisit(id) {
    if (!Object.hasOwn(visits, id)) return;
    if (visit && visit !== id) {
      drafts.set(visit, { values: snapshot(), message: el('saveMessage').textContent });
    }
    visit = id;
    el('patient').value = id;
    for (const [key, value] of Object.entries(visits[id])) el(key).textContent = value;
    el('visitId').textContent = id;
    const draft = drafts.get(id) || loadDraft(id);
    for (const field of fields) field.value = draft.values[field.id];
    el('viewport').scrollTo(0, 0);
    el('saveMessage').textContent = draft.message;
    updateCount();
    fitAll();
  }
  function save() {
    try {
      sessionStorage.setItem(storageKey(visit), JSON.stringify(snapshot()));
      el('saveMessage').textContent = '已暂存，关闭窗口后清除';
    } catch {
      el('saveMessage').textContent = '仅保留在内存，刷新后清除';
    }
  }
  function requestReset() {
    el('resetHint').textContent = '将恢复' + visits[visit].name + '（' + visit + '）的初始病历，清除本次编辑和暂存内容。其他患者的记录不变。';
    el('resetDialog').showModal();
  }
  function confirmReset() {
    drafts.set(visit, { values: initial(visit), message: '已重置当前病历' });
    try { sessionStorage.removeItem(storageKey(visit)); } catch { /* 会话存储不可用 */ }
    el('resetDialog').close();
    showVisit(visit);
  }

  // 预览使用纯文本快照，避免出现第二套同名输入框，保留空白行以及医生输入的换行。
  function preview() {
    const clone = el('record').cloneNode(true);
    clone.style.removeProperty('zoom');
    for (const field of clone.querySelectorAll('textarea')) {
      const source = el(field.id);
      const label = field.previousElementSibling;
      const caption = document.createElement('span');
      caption.textContent = label.textContent;
      caption.className = 'printedLabel' + (field.id === 'tests' ? ' long' : '');
      label.replaceWith(caption);
      const value = document.createElement('span');
      value.className = 'printedValue';
      value.style.minHeight = (source.rows * 1.55 + .52) + 'em';
      value.textContent = source.value;
      field.replaceWith(value);
    }
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach(item => item.removeAttribute('id'));
    el('previewArea').replaceChildren(clone);
    el('previewDialog').showModal();
    el('previewArea').scrollTo(0, 0);
  }
  function zoom(value) {
    magnification = Math.max(70, Math.min(160, value));
    el('record').style.zoom = (magnification / 100).toString();
    el('actual').textContent = magnification + '%';
    el('smaller').disabled = magnification === 70;
    el('larger').disabled = magnification === 160;
    fitAll();
  }
  fields.forEach(field => field.addEventListener('input', () => {
    fit(field);
    updateCount();
    el('saveMessage').textContent = '编辑中，尚未暂存';
  }));
  el('patient').addEventListener('change', event => showVisit(event.target.value));
  el('save').addEventListener('click', save);
  el('reset').addEventListener('click', requestReset);
  el('cancelReset').addEventListener('click', () => el('resetDialog').close());
  el('confirmReset').addEventListener('click', confirmReset);
  el('preview').addEventListener('click', preview);
  el('closePreview').addEventListener('click', () => el('previewDialog').close());
  el('previewDialog').addEventListener('close', () => el('previewArea').replaceChildren());
  el('smaller').addEventListener('click', () => zoom(magnification - 10));
  el('actual').addEventListener('click', () => zoom(100));
  el('larger').addEventListener('click', () => zoom(magnification + 10));
  window.addEventListener('resize', fitAll);
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (!['p', 's'].includes(key)) return;
    event.preventDefault();
    if (document.querySelector('dialog[open]')) return;
    if (key === 'p') preview();
    else save();
  });
  showVisit('DEMO-001');
})();
