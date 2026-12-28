import { useSyncExternalStore } from 'react'
import type { RoleKey } from './roles'
import { createSyncConfig } from '@/lib/supabase/syncTable'

// Top-level module keys used for navigation + access gating.
export type ModuleKey =
  | 'dashboard'
  | 'fleet'
  | 'drivers'
  | 'speed'
  | 'operations'
  | 'mileage'
  | 'fuel'
  | 'safety'
  | 'workshop'
  | 'payroll'
  | 'hr'
  | 'petty_cash'
  | 'tracking'
  | 'documents'
  | 'admin'

export type Permission = 'none' | 'view' | 'edit'
export type PermMap = Partial<Record<ModuleKey, Permission>>

export const MODULE_LABEL: Record<ModuleKey, string> = {
  dashboard: 'Dashboard', fleet: 'Fleet', drivers: 'Drivers', speed: 'Speed Management',
  operations: 'Operations', mileage: 'Mileage', fuel: 'Fuel', safety: 'Safety', workshop: 'Workshop', payroll: 'Payroll',
  hr: 'HR', petty_cash: 'Petty Cash', tracking: 'Tracking', documents: 'Documents', admin: 'Admin',
}
/**
 * Retired modules — hidden from everyone (menu, pages, notifications, permission
 * editor), Administrator included. Their code and stored data are left as they
 * are, so a module can come back by taking it off this list. Safety fines and
 * HR files still use Payroll's data code (deductions, tax config) directly.
 */
export const RETIRED_MODULES: ReadonlySet<ModuleKey> = new Set<ModuleKey>(['payroll', 'petty_cash'])
export const isRetired = (m: ModuleKey) => RETIRED_MODULES.has(m)
export const MODULE_KEYS = (Object.keys(MODULE_LABEL) as ModuleKey[]).filter((m) => !RETIRED_MODULES.has(m))

/**
 * Baseline every authenticated role gets. Editable role defaults sit on top of
 * this in `rolePermsStore`; a per-user override (set in Admin) wins over both.
 */
const BASE: PermMap = {
  dashboard: 'view',
  petty_cash: 'edit',
  documents: 'view',
}

// Built-in starting permissions per role — the admin can change these at runtime.
// Every sidebar section is its own module, so access is controlled per section:
// `operations` = planning (Daily/Weekly Plan, Allocation); `mileage` = billing;
// `fuel` = the fuel section.
// `tracking` (live map, trips, drivers, speeding) is for administrators, operations
// managers and trackers; Admin can open it to a role or a person. supabase/functions/vehicle-track
// holds the same default, so keep the two in step.
export const DEFAULT_OVERRIDES: Record<RoleKey, PermMap> = {
  administrator: { fleet: 'edit', drivers: 'edit', speed: 'edit', operations: 'edit', mileage: 'edit', fuel: 'edit', safety: 'edit', workshop: 'edit', payroll: 'edit', hr: 'edit', tracking: 'edit', documents: 'edit', admin: 'edit' },
  board_chairman: { fleet: 'view', drivers: 'view', speed: 'view', operations: 'view', mileage: 'view', fuel: 'view', safety: 'view', workshop: 'view', payroll: 'view', hr: 'view' },
  board_member: { fleet: 'view', drivers: 'view', speed: 'view', operations: 'view', mileage: 'view', fuel: 'view', safety: 'view', workshop: 'view', payroll: 'view', hr: 'view' },
  finance_director: { fleet: 'view', drivers: 'view', speed: 'view', operations: 'view', mileage: 'view', fuel: 'view', safety: 'view', workshop: 'view', payroll: 'view', hr: 'view' },
  // Only the Administrator role manages the system by default. The MD and Ops
  // Manager keep full operational reach but NOT the Admin page — an admin can
  // still grant it per-user via a permission override if they want a deputy.
  managing_director: { fleet: 'view', drivers: 'view', speed: 'view', operations: 'view', mileage: 'view', fuel: 'view', safety: 'view', workshop: 'view', payroll: 'edit', hr: 'view', documents: 'edit' },

  operations_manager: { fleet: 'edit', drivers: 'edit', speed: 'edit', operations: 'edit', mileage: 'edit', fuel: 'edit', safety: 'edit', workshop: 'view', payroll: 'edit', hr: 'view', tracking: 'edit', documents: 'edit' },
  asst_operations_manager: { fleet: 'edit', drivers: 'edit', speed: 'edit', operations: 'edit', mileage: 'edit', fuel: 'edit', safety: 'view', workshop: 'view', payroll: 'view', hr: 'view', documents: 'edit' },

  // HR Manager can view Safety to conclude disciplinary / speeding cases alongside Ops.
  hr_manager: { hr: 'edit', drivers: 'edit', safety: 'view', documents: 'edit' },
  hr_officer: { hr: 'edit', drivers: 'edit' },

  payroll_officer: { payroll: 'edit' },

  safety_officer: { safety: 'edit', drivers: 'edit', hr: 'view', documents: 'edit' },
  workshop_supervisor: { workshop: 'edit', fleet: 'edit', hr: 'view', documents: 'edit' },
  // Route Supervisors are explicitly kept away from mileage totals (spec §4.3.3).
  route_supervisor: { drivers: 'edit', operations: 'view', fuel: 'view' },

  bus_controller: { operations: 'edit', mileage: 'view', fuel: 'view' },
  // The Tracker enters the daily mileage — mileage:edit is their core job.
  tracker: { speed: 'edit', operations: 'edit', mileage: 'edit', fuel: 'view', tracking: 'view' },
  // Fuel staff OWN the Fuel section; they see the day's plans but stay out of
  // billing (their old operations:edit only existed because Fuel lived there).
  fuel_controller: { fuel: 'edit', operations: 'view' },
  fuel_supervisor: { fuel: 'edit', operations: 'view' },

  viewer: { fleet: 'view', drivers: 'view', operations: 'view', mileage: 'view', fuel: 'view', safety: 'view', workshop: 'view' },
}

// ── Editable role-default store (persisted) ─────────────────────────────
const KEY = 'inzu_role_perms'
const permsCfg = createSyncConfig<Record<RoleKey, PermMap>>({
  key: 'role_perms', lsKey: KEY, default: DEFAULT_OVERRIDES,
  merge: (saved) => ({ ...DEFAULT_OVERRIDES, ...saved }),
})
function load(): Record<RoleKey, PermMap> { return permsCfg.get() }
function commit(next: Record<RoleKey, PermMap>) { permsCfg.set(next) }
export const rolePermsStore = {
  get: (): Record<RoleKey, PermMap> => load(),
  setPerm(role: RoleKey, module: ModuleKey, perm: Permission) {
    const cur = load()
    commit({ ...cur, [role]: { ...cur[role], [module]: perm } })
  },
  resetRole(role: RoleKey) {
    const cur = { ...load() }
    cur[role] = { ...DEFAULT_OVERRIDES[role] }
    commit(cur)
  },
  resetAll() { commit({ ...DEFAULT_OVERRIDES }) },
  subscribe: permsCfg.subscribe,
}
export function useRolePerms(): Record<RoleKey, PermMap> {
  return useSyncExternalStore(rolePermsStore.subscribe, rolePermsStore.get, rolePermsStore.get)
}

// ── Active user's per-user overrides (set by AuthContext) ───────────────
// permFor is called as permFor(role, module) throughout the app, always with the
// CURRENT user's role — so we apply that user's overrides here without changing
// every call site.
let activeRole: RoleKey | null = null
let activeOverrides: PermMap = {}
export function setActivePermissions(role: RoleKey | null, overrides: PermMap) {
  activeRole = role
  activeOverrides = overrides ?? {}
}

/**
 * A role's effective map: baseline → built-in defaults → saved admin edits.
 * Built-ins sit UNDER the saved map so a module added after a system's
 * role_perms were first saved (e.g. `fuel`) still gets its default for every
 * role — absence in the saved data means "never configured", while an admin's
 * explicit choice (including 'none') always wins because setPerm stores it.
 */
export function effectiveMap(role: RoleKey): PermMap {
  return { ...BASE, ...DEFAULT_OVERRIDES[role], ...load()[role] }
}

/** Effective permission for a role on a module (role default + active user override). */
export function permFor(role: RoleKey, module: ModuleKey): Permission {
  if (RETIRED_MODULES.has(module)) return 'none'
  // The Administrator always has full access — it can never be locked out.
  if (role === 'administrator') return 'edit'
  let p: Permission = effectiveMap(role)[module] ?? 'none'
  if (role === activeRole && activeOverrides[module] !== undefined) p = activeOverrides[module]!
  return p
}
/** Role default only (ignores per-user overrides) — for the Admin permission editor. */
export function roleDefault(role: RoleKey, module: ModuleKey): Permission {
  return effectiveMap(role)[module] ?? 'none'
}

export function canView(role: RoleKey, module: ModuleKey): boolean {
  const p = permFor(role, module)
  return p === 'view' || p === 'edit'
}
export function canEdit(role: RoleKey, module: ModuleKey): boolean {
  return permFor(role, module) === 'edit'
}
