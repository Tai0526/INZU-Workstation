import {
  LayoutDashboard, Truck, Users, Gauge, Route as RouteIcon, Milestone, Fuel,
  ShieldCheck, Wrench, Wallet, UserCog, ReceiptText, FolderOpen, Settings, MapPinned,
  type LucideIcon,
} from 'lucide-react'
import type { ModuleKey } from './permissions'

export interface NavPage {
  label: string
  path: string
  /** What this page will do — drawn from the spec, shown on the placeholder. */
  blurb: string
}

export interface NavNode {
  module: ModuleKey
  label: string
  icon: LucideIcon
  /** Standalone top-level item (no expandable children). */
  standalone?: boolean
  /** First child is always "Overview" for segments (spec §3.3). */
  pages: NavPage[]
}

/**
 * The complete sidebar, in spec order (§4). Every page renders from here:
 * the sidebar, the router, and the placeholder pages all read this tree.
 * To build a real page later, point its route at a real component (App.tsx).
 */
export const NAV: NavNode[] = [
  {
    module: 'admin', label: 'Admin', icon: Settings, standalone: true,
    pages: [{ label: 'Admin', path: '/admin', blurb: 'User accounts, permissions, login activity, approval order, branch names, and system data.' }],
  },
  {
    module: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, standalone: true,
    pages: [{ label: 'Dashboard', path: '/', blurb: 'Cross-branch executive snapshot — KPIs, pending-approvals queue, and month-on-month trends rolled up live from every module.' }],
  },
  {
    module: 'fleet', label: 'Fleet', icon: Truck,
    pages: [
      { label: 'Overview', path: '/fleet', blurb: 'Branch comparison: fleet size, vehicles grounded, licensing expiring within 30 days, fleet compliance score.' },
      { label: 'Vehicle Register', path: '/fleet/vehicles', blurb: 'One record per bus — the anchor every other module references. Plate, make/model, year, branch, status.' },
      { label: 'Licensing & Documents', path: '/fleet/licensing', blurb: 'Statutory docs per vehicle with mandatory file upload and expiry-driven email reminders.' },
      { label: 'Operated Vehicles', path: '/fleet/operated', blurb: 'Contract vehicles we operate but do not own (Pit, Security, Dewatering) — fleet no, registration, owner and status. We provide the drivers only; no documents required.' },
    ],
  },
  {
    module: 'drivers', label: 'Drivers', icon: Users,
    pages: [
      { label: 'Overview', path: '/drivers', blurb: 'Branch comparison: active drivers, on shift now, in overtime, licence/PSV expiry warnings.' },
      { label: 'Driver Roster', path: '/drivers/roster', blurb: 'Crews and shift patterns — who is on, off, or logging overtime (derived from Fuel entries).' },
      { label: 'Work Schedule', path: '/drivers/schedule', blurb: 'Calendar of each driver’s work/rest rotation (7-7 split, 14-7 and 10-5 continuous) — Day, Night or Off per day, with daily coverage.' },
      { label: 'Driver Profiles', path: '/drivers/profiles', blurb: 'Per-driver record: licence, PSV, crew/shift; links to speed history, compliance and training. Medical & site classes live in Safety → Driver Compliance.' },
    ],
  },
  {
    module: 'speed', label: 'Speed Management', icon: Gauge,
    pages: [
      { label: 'Overview', path: '/speed', blurb: 'Events this month vs last, confirmed/disputed split, repeat-offender leaderboard, clean-record scoreboard, vehicle/route breakdown. (Branch toggle: senior roles only.)' },
      { label: 'Speed Events', path: '/speed/events', blurb: 'The Geotab-flagged event log: flagged → confirmed → disputed → closed, each linked to driver, vehicle and route.' },
    ],
  },
  {
    module: 'operations', label: 'Operations', icon: RouteIcon,
    pages: [
      { label: 'Overview', path: '/operations', blurb: 'Bussing insight from what is being entered: trips per day, which weekdays need more buses, utilisation and pressure days — so the plan keeps improving.' },
      { label: 'Master Plan', path: '/operations/master-plan', blurb: 'The standing set of trips that repeat — bus, route, time, usual driver and the days each runs. The Daily Plan loads it in one click, so each day only needs its small changes.' },
      { label: 'Daily Plan', path: '/operations/daily-plan', blurb: 'The day’s intended movements — driver, bus, from → to (default Main Mine Gate), departure time. Mobile-friendly entry; exportable; total trips at a glance.' },
      { label: 'Weekly Plan', path: '/operations/weekly-plan', blurb: 'Assign drivers to vehicles for the week. Drag (or tap) on-shift drivers onto a bus; pull in off-duty drivers to cover a shortage and it logs overtime automatically.' },
      { label: 'Bus Allocation', path: '/operations/allocation', blurb: 'The actuals report of how buses moved — driver, bus, route, time and passengers carried. Routes are pulled from the Mileage catalogue.' },
      { label: 'Trip Verification', path: '/operations/verification', blurb: 'Geotab checks every planned and logged trip against what the buses actually did — runs made but not logged, runs logged but never made — using business rules on geotab-lab zones.' },
    ],
  },
  {
    module: 'mileage', label: 'Mileage', icon: Milestone,
    pages: [
      { label: 'Overview', path: '/mileage', blurb: 'What is profitable and what isn’t: revenue vs fuel per section (Enterprise / Sentinel) and per bus, paid vs driven km, and the buses to steer.' },
      { label: 'Daily Log', path: '/mileage/log', blurb: 'Daily bus movements split internal/external per project, entered per shift.' },
      { label: 'Vehicle Movements', path: '/mileage/vehicles', blurb: 'The per-bus movement sheet — every day’s routes and kilometres for one vehicle.' },
      { label: 'Billing Summary', path: '/mileage/billing', blurb: 'The costed monthly FQM reconciliation per project, with VAT — Excel workbook + PDF export.' },
      { label: 'Rates & Setup', path: '/mileage/setup', blurb: 'Contract rates per seat class, set for a month and tracked over time, plus routes and signatories.' },
    ],
  },
  {
    module: 'fuel', label: 'Fuel', icon: Fuel,
    pages: [
      { label: 'Overview', path: '/fuel', blurb: 'Who the fuel goes to, monthly: Enterprise vs Sentinel buses, the workshop generator and authorised vehicles — litres, cost and km/L, with last-month deltas.' },
      { label: 'Issuances', path: '/fuel/issuances', blurb: 'Fuel issued per refuel — driver, vehicle, route, odometer — plus generator and authorised-vehicle draws.' },
      { label: 'Stock', path: '/fuel/stock', blurb: 'Depot tank level, days-left estimate and the month-by-month stock ledger.' },
      { label: 'Deliveries', path: '/fuel/deliveries', blurb: 'Fuel received into the depot — supplier, litres, unit cost and the delivery note.' },
      { label: 'Summary', path: '/fuel/summary', blurb: 'The costed monthly fuel picture — consumption by vehicle, economy, rates, and the exportable report.' },
    ],
  },
  {
    module: 'safety', label: 'Safety', icon: ShieldCheck,
    pages: [
      { label: 'Overview', path: '/safety', blurb: 'Branch comparison: open incidents, CAP completion, driver compliance, overdue tool inspections, open hazards.' },
      { label: 'Incidents', path: '/safety/incidents', blurb: 'Full incident workflow draft → submitted → reviewed → closed/rejected, with document upload at every stage.' },
      { label: 'Driver Compliance', path: '/safety/compliance', blurb: 'Per-driver record against compliance categories, with mandatory certificate upload and expiry tracking.' },
      { label: 'Training Records', path: '/safety/training', blurb: 'Training/certification categories (defensive driving, TATA OEM, first aid) with mandatory certificate upload.' },
      { label: 'Hazard Register', path: '/safety/hazards', blurb: 'Near-miss and hazard log: type, severity, likelihood, risk rating, control measures, owner, target close date.' },
      { label: 'CAP Tracker', path: '/safety/cap', blurb: 'The twelve FQM Trident OHS audit findings, each with sub-actions and mandatory evidence upload before "compliant".' },
      { label: 'LOTO Register', path: '/safety/loto', blurb: 'Lock-Out Tag-Out isolation points per asset: label code, procedure reference, labelled status, last audit.' },
      { label: 'Tool Inspections', path: '/safety/tools', blurb: 'Hand-tool and equipment checklist: asset tag, condition, safe-to-use flag, next inspection date.' },
      { label: 'General Workers', path: '/safety/general-workers', blurb: 'Safety’s general-worker register: two teams on an 11-on/3-off cycle, staggered so rest days alternate across Fri/Sat/Sun, plus leave. Also feeds HR.' },
    ],
  },
  {
    module: 'workshop', label: 'Workshop', icon: Wrench,
    pages: [
      { label: 'Overview', path: '/workshop', blurb: 'Overdue PM, critical spares below minimum, open RCA, plus fault insights by driver/vehicle/technician/part.' },
      { label: 'Daily Checklists', path: '/workshop/checklists', blurb: 'One per vehicle per day; any failed item auto-creates a draft Job Card tied to the driver and vehicle.' },
      { label: 'PM Schedules', path: '/workshop/pm', blurb: 'OEM/PM tracker per vehicle and component, with its own inspection form feeding Job Cards.' },
      { label: 'Monthly Inspection', path: '/workshop/inspections', blurb: 'Every bus inspected at least once a month — assign a mechanic on a date, record the detailed findings, and raise Job Cards. Ops see who is overdue.' },
      { label: 'Job Cards', path: '/workshop/jobcards', blurb: 'Raised from checklist, PM inspection, or standalone; multi-mechanic; closure needs evidence; tyre jobs write to Tyre Management.' },
      { label: 'Mechanics Schedule', path: '/workshop/mechanics', blurb: 'Work & rest roster for the workshop mechanics (pulled from HR → Employees) — working days and Day/Night shift per mechanic.' },
      { label: 'Tyre Management', path: '/workshop/tyres', blurb: 'Per-vehicle tyre history, auto-populated from tyre-related Job Card closures and directly editable.' },
      { label: 'Critical Spares', path: '/workshop/spares', blurb: 'Inventory register with minimum-stock flagging, informed by the "parts failing most often" insight.' },
      { label: 'Failure / RCA Log', path: '/workshop/rca', blurb: 'Root-cause analysis for serious failures: findings, corrective and preventive action, status to closure.' },
    ],
  },
  {
    module: 'payroll', label: 'Payroll', icon: Wallet,
    pages: [
      { label: 'Overview', path: '/payroll', blurb: 'Monthly pay run computed live from each employee file — gross (basic + allowances), PAYE/NAPSA/NHIMA and incident fines, with net and branch totals.' },
      { label: 'Pay Runs', path: '/payroll/runs', blurb: 'Per-employee pay from their file salary + statutory deductions + leave days paid out + pending fines; net pay and totals, exportable to Excel with columns you arrange.' },
      { label: 'Payslips', path: '/payroll/payslips', blurb: 'A payslip per employee per month in three templates — identity, bank & pay method, YTD figures, leave rate/days due/taken, and the full payments vs deductions table. Export one or the whole month to PDF or Word.' },
      { label: 'Taxes', path: '/payroll/taxes', blurb: 'NAPSA, NHIS and the PAYE band table (Zambian defaults) — changes apply on the next computed run, not retroactively.' },
      { label: 'Approvals', path: '/payroll/approvals', blurb: 'Dedicated queue of runs awaiting Ops review or MD lock-approval.' },
      { label: 'Reports', path: '/payroll/reports', blurb: 'Payroll summary, employee pay summary, salary statement, deductions and tax summaries.' },
      { label: 'Settings', path: '/payroll/settings', blurb: 'Bank file column order, pay schedule configuration, and other run-level settings.' },
    ],
  },
  {
    module: 'hr', label: 'HR', icon: UserCog,
    pages: [
      { label: 'Overview', path: '/hr', blurb: 'Headcount by department, who’s on leave now, and pending leave at a glance.' },
      { label: 'Employees', path: '/hr/employees', blurb: 'The staff directory grouped by real department — each person with a full file: details, next-of-kin & emergency contacts, documents, contracts (with expiry), salary grade, history log (trainings/promotions), leave balance, conduct & fines, and an at-risk flag.' },
      { label: 'Leave', path: '/hr/leave', blurb: 'Annual-leave balances (24/yr, +2/month, opening balances for existing staff), typed leave set by heads with an over-balance guard, pay-outs & adjustments, and a sick-note-aware history.' },
      { label: 'Staff Schedule', path: '/hr/staff-schedule', blurb: 'Work-rest rotation roster (Working/Off) for system users — 21-on/7-off, or 7-on/7-off for route supervisors & bus controllers.' },
      { label: 'Reports', path: '/hr/reports', blurb: 'Weekly & monthly HR reports — attendance, recruitment, relations, training, movements — auto-filled from live data, exportable to PDF/Word/Excel.' },
    ],
  },
  {
    module: 'petty_cash', label: 'Petty Cash Requisition', icon: ReceiptText, standalone: true,
    pages: [{ label: 'Petty Cash Requisition', path: '/petty-cash', blurb: 'Request-first model: amount, reason, branch, department, date needed. Safety Officer checks; Ops/Asst Ops gives final approval (first to act).' }],
  },
  {
    module: 'tracking', label: 'Tracking', icon: MapPinned, standalone: true,
    pages: [{ label: 'Tracking', path: '/tracking', blurb: 'Where every bus is now, and any bus’s week: paid and unpaid trips, who drove, speeding and anything worth checking, from Geotab.' }],
  },
  {
    module: 'documents', label: 'Documents', icon: FolderOpen, standalone: true,
    pages: [{ label: 'Documents', path: '/documents', blurb: 'Central library for every document — policies, SOPs, risk assessments, licences, permits, IDs, contracts, registers. Versioned, searchable by metadata, approval workflow, expiry/review reminders, and a full audit trail of who filed what and when.' }],
  },
]

/** Flat list of every page with its owning module — used to build routes. */
export const ALL_PAGES = NAV.flatMap((n) => n.pages.map((p) => ({ ...p, module: n.module })))
