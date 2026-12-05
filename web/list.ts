// Front-end list page: create from a template, flip visibility, delete.
const api = '/sheets/api/sheets';

document.querySelectorAll<HTMLElement>('[data-tpl]').forEach((btn) => {
  btn.addEventListener('click', () =>
    create(btn.dataset.tpl!, btn.querySelector('strong')?.textContent ?? '未命名表格'),
  );
});

document.getElementById('new-sheet')?.addEventListener('click', () => {
  const title = window.prompt('表格名称', '未命名表格');
  if (title !== null) void create('', title.trim() || '未命名表格');
});

document.querySelectorAll<HTMLInputElement>('input[type=file][name=file]').forEach((input) => {
  input.addEventListener('change', () => {
    if (input.files?.length) input.form?.submit();
  });
});

async function create(template: string, title: string): Promise<void> {
  const res = await fetch(api, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, template }),
  });
  if (res.status === 401) {
    window.location.href = '/admin/login?next=%2Fsheets';
    return;
  }
  const data = (await res.json()) as { ok?: boolean; id?: string };
  if (data.ok && data.id) window.location.href = `/sheets/${data.id}`;
}

document.querySelectorAll<HTMLInputElement>('[data-vis]').forEach((box) => {
  const row = box.closest<HTMLElement>('.doccard');
  box.addEventListener('change', async () => {
    const res = await fetch(`${api}/${encodeURIComponent(box.dataset.vis!)}/visibility`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: box.checked ? 'public' : 'private' }),
    });
    if (!res.ok) {
      box.checked = !box.checked;
      return;
    }
    row?.classList.toggle('is-public', box.checked);
    const label = row?.querySelector<HTMLElement>('.switch-label');
    if (label) label.textContent = box.checked ? '公开' : '私密';
  });
});

document.querySelectorAll<HTMLElement>('[data-del]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const row = btn.closest('.doccard');
    const title = row?.querySelector('.doccard-title')?.textContent ?? '这个表格';
    if (!window.confirm(`删除「${title}」？版本快照一起删除。`)) return;
    await fetch(`${api}/${encodeURIComponent(btn.dataset.del!)}/trash`, { method: 'POST' });
    row?.remove();
  });
});
