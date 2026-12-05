// Workbench home: template cards create a sheet and jump straight into it.
document.querySelectorAll<HTMLElement>('[data-tpl]').forEach((btn) => {
  btn.addEventListener('click', () => create(btn.dataset.tpl!, btn.querySelector('strong')?.textContent ?? ''));
});
document.getElementById('blank-tpl')?.addEventListener('click', () => {
  const title = window.prompt('表格名称', '未命名表格');
  if (title !== null) void create('', title);
});

async function create(template: string, title: string): Promise<void> {
  const res = await fetch('/app/api/sheets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, template }),
  });
  const data = (await res.json()) as { ok?: boolean; id?: string };
  if (data.ok && data.id) window.location.href = `/app/sheets/${data.id}`;
}
