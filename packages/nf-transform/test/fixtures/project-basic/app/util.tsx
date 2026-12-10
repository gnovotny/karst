// Same private name as app/tasks.tsx's formatTitle — file-scoped identity.
function formatTitle(title: string) {
  return title.toUpperCase();
}

export function utilLabel(title: string) {
  return formatTitle(title);
}
