// Shorten only redundant parts of a display label. Never change metadata or playlist exports.
export function trackLabel(title: string, album: string, number: string) {
  if (!album) return title
  const prefix = [album + ' - ', album + ' · '].find(p => title.startsWith(p))
  if (!prefix) return title
  const name = title.slice(prefix.length)
  return (name.startsWith(number + ' ') ? name.slice(number.length + 1) : name).trim() || title
}
