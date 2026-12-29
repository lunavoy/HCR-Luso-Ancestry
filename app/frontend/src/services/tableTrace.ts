const pages = new Map<string, Set<string>>()

export function recordTables(page: string, header: string | null) {
  if (!header) return
  const tables = pages.get(page) ?? new Set<string>()
  for (const name of header.split(',')) if (/^(rpc:)?\w+$/.test(name)) tables.add(name)
  pages.set(page, tables)
  if (pages.size > 50) pages.delete(pages.keys().next().value!)
  window.dispatchEvent(new Event('workspace-tables'))
}

export function pageTables(page: string) {
  return [...(pages.get(page) ?? [])].sort()
}
