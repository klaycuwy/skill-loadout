// Crisp inline Lucide-style SVG icons used across the Skill Loadout HTML panel.

function svg(size: number, body: string, className = 'icon'): string {
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}

export function iconRefresh(size = 15): string {
  return svg(
    size,
    '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>'
  )
}

export function iconStethoscope(size = 15): string {
  return svg(
    size,
    '<path d="M11 2v2"/><path d="M5 2v2"/><path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1"/><path d="M8 15a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>'
  )
}

export function iconWrench(size = 14): string {
  return svg(
    size,
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'
  )
}

export function iconGlobe(size = 13, filled = false): string {
  if (filled) {
    return `<svg class="icon icon-globe-filled" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="2"/><path d="M2 12h20" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>`
  }
  return svg(
    size,
    '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/>'
  )
}

export function iconLayers(size = 14): string {
  return svg(
    size,
    '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 12.5-8.97 4.08a2 2 0 0 1-1.66 0L2 12.5"/><path d="m22 17-8.97 4.08a2 2 0 0 1-1.66 0L2 17"/>'
  )
}

export function iconPencil(size = 13): string {
  return svg(
    size,
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>'
  )
}

export function iconTrash(size = 13): string {
  return svg(
    size,
    '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>'
  )
}

export function iconRotateCcw(size = 13): string {
  return svg(
    size,
    '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>'
  )
}

export function iconDownload(size = 13): string {
  return svg(
    size,
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>'
  )
}

export function iconCopy(size = 13): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>`
}

export function iconCheck(size = 13): string {
  return svg(size, '<path d="M20 6 9 17l-5-5"/>')
}

export function iconChevronRight(size = 12): string {
  return svg(size, '<path d="m9 18 6-6-6-6"/>')
}

export function iconCircleDashed(size = 12): string {
  return svg(size, '<path d="M10.1 2.18a9.93 9.93 0 0 1 3.8 0"/><path d="M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7"/><path d="M21.82 10.1a9.93 9.93 0 0 1 0 3.8"/><path d="M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69"/><path d="M13.9 21.82a9.94 9.94 0 0 1-3.8 0"/><path d="M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7"/><path d="M2.18 13.9a9.93 9.93 0 0 1 0-3.8"/><path d="M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69"/>')
}

export function iconCircleCheck(size = 12): string {
  return svg(size, '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>')
}

export function iconPlus(size = 15): string {
  return svg(size, '<path d="M12 5v14"/><path d="M5 12h14"/>')
}

export function iconSearch(size = 13): string {
  return svg(size, '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>')
}

export function iconClose(size = 13): string {
  return svg(size, '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>')
}

export function iconUnlink(size = 14): string {
  return svg(
    size,
    '<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" x2="8" y1="2" y2="5"/><line x1="2" x2="5" y1="8" y2="8"/><line x1="16" x2="16" y1="19" y2="22"/><line x1="19" x2="22" y1="16" y2="16"/>'
  )
}

export function iconPackage(size = 28): string {
  return svg(
    size,
    '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>'
  )
}

export function iconAlertTriangle(size = 13): string {
  return svg(
    size,
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>'
  )
}

export function iconSpinner(size = 14): string {
  return `<span class="spinner" style="width:${size}px;height:${size}px" aria-hidden="true"></span>`
}

/**
 * Skill Loadout brand glyph: Lucide "backpack" (a loadout is the gear you pack before setting out).
 * Replaced Lucide "blocks", which is identical to Orca's own plugins icon in the left sidebar.
 * Keep it in sync with the panel icon path in orca-plugin.json and the store/promo images.
 */
export function iconBrand(size = 14): string {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 10h8"/><path d="M8 18h8"/><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>`
}

export function iconMinus(size = 12): string {
  return svg(size, '<path d="M6 12h12"/>')
}

export function iconFolder(size = 12): string {
  return svg(size, '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>')
}

export function iconEye(size = 15): string {
  return svg(size, '<path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>')
}

/** Horizontal, so the count badge in the button's top right corner covers no dot. */
export function iconMore(size = 15): string {
  return svg(size, '<circle cx="5" cy="13" r="1"/><circle cx="12" cy="13" r="1"/><circle cx="19" cy="13" r="1"/>')
}

export function iconPower(size = 13): string {
  return svg(size, '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>')
}
