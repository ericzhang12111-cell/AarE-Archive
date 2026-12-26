import { readonly, writable } from 'svelte/store'

// Studio workspaces are portable. Interface selection belongs to this installation.
export const INTERFACE_KEY = 'aare.interface.v1'
export const interfaces = ['classic', 'fusion'] as const
export type InterfaceStyle = (typeof interfaces)[number]

export function loadInterface(
  storage?: Pick<Storage, 'getItem'>,
  search?: string
): InterfaceStyle | null {
  const query = search ?? (typeof location !== 'undefined' ? location.search : '')
  if (query) {
    try {
      const ui = new URLSearchParams(query).get('ui')?.toLowerCase()
      if (ui === 'fusion') return 'fusion'
      if (ui === 'classic' || ui === 'swiss') return 'classic'
    } catch {
      // ignore malformed query strings
    }
  }
  try {
    const value = (storage ?? localStorage).getItem(INTERFACE_KEY)
    return interfaces.find(style => style === value) ?? null
  } catch {
    return null
  }
}

const choice = writable(loadInterface())
export const interfaceStyle = readonly(choice)
const temporary = writable(false)
export const sessionOnly = readonly(temporary)

export function selectInterface(style: InterfaceStyle, storage?: Pick<Storage, 'setItem'>) {
  try {
    const target = storage ?? localStorage
    target.setItem(INTERFACE_KEY, style)
    temporary.set(false)
  } catch {
    // A storage failure must not block the user from opening the library.
    temporary.set(true)
  }
  choice.set(style)
}
