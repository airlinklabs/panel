import type { ComponentType, ReactNode } from 'react'

// The contract between the panel and themes. Changing a prop in a breaking way needs a new major version and an adapter.
export interface NavItem {
  to: string
  label: string
  icon: ReactNode
  active: boolean
  badge?: number
}
export interface NavGroup {
  label: string | null
  items: NavItem[]
}
export interface ServerCardProps {
  server: {
    id: string
    name: string
    status: string
    address: string
    image: string
    players: { online: number; max: number } | null
    cpu: number
    memory: number
    memoryLimit: number
  }
  href: string
  actions: ReactNode
  label: string
}
export interface ThemeComponents {
  Shell: ComponentType<{ sidebar: ReactNode; topbar: ReactNode; banner: ReactNode; children: ReactNode }>
  Sidebar: ComponentType<{ brand: ReactNode; groups: NavGroup[]; footer: ReactNode }>
  Topbar: ComponentType<{ title: ReactNode; actions: ReactNode; search: ReactNode }>
  ServerCard: ComponentType<ServerCardProps>
  StatusBadge: ComponentType<{ status: string; label: string }>
  EmptyState: ComponentType<{ title: string; hint?: string; action?: ReactNode }>
  PageHeader: ComponentType<{ title: string; description?: ReactNode; actions?: ReactNode }>
  Button: ComponentType<{
    variant: 'primary' | 'default' | 'ghost' | 'danger'
    size: 'sm' | 'md'
    className: string
    children: ReactNode
    [prop: string]: unknown
  }>
  DashboardPage: ComponentType<{ servers: ServerCardProps[]; children: ReactNode }>
  ServerOverviewPage: ComponentType<{ children: ReactNode }>
}
export const defineTheme = (components: Partial<ThemeComponents>) => components
